import { MAX_REQUEST_BYTES } from "./constants";
import type {
  ApiErrorResponse,
  PollMessagesResponse,
  PostMessageResponse
} from "../types/api";
import type { DOStub, Env } from "../types/env";

// The ChatChannel Durable Object only speaks two internal routes:
//   POST /channel                     -> append a message (FIFO eviction + 2MB cap)
//   GET  /channel?since=...&wait=...   -> poll messages newer than `since`;
//                                         `wait` (seconds) long-polls (blocks)
// Every caller — the HTTP channel API in index.ts and the MCP tools — funnels
// through the helpers below so there is exactly ONE storage path. Do not talk to
// env.CHAT_CHANNEL anywhere else.
const CHANNEL_DO_URL = "https://channel.internal/channel";

// Resolve the Durable Object stub for a channel GUID. One DO instance per GUID.
export function getChannelStub(env: Env, guid: string): DOStub {
  const id = env.CHAT_CHANNEL.idFromName(guid);
  return env.CHAT_CHANNEL.get(id);
}

function messageTooLargeResponse(): Response {
  const body: ApiErrorResponse = {
    ok: false,
    error: {
      code: "MESSAGE_TOO_LARGE",
      message: "Message is too large.",
      details: { maxRequestBytes: MAX_REQUEST_BYTES }
    }
  };
  return new Response(JSON.stringify(body), {
    status: 413,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

// Single source of truth for writes: enforce the request-size cap, then forward
// the already-serialized message body to the DO's POST /channel route.
export async function appendChannelMessage(stub: DOStub, bodyText: string): Promise<Response> {
  if (new TextEncoder().encode(bodyText).byteLength > MAX_REQUEST_BYTES) {
    return messageTooLargeResponse();
  }

  return stub.fetch(CHANNEL_DO_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: bodyText
  });
}

// Single source of truth for reads: poll the DO for messages newer than `since`.
// When `wait` (seconds, as a string) is given the DO long-polls — it blocks until
// a newer message arrives or the wait elapses (clamped server-side).
export async function pollChannelMessages(
  stub: DOStub,
  since: string | null,
  wait: string | null = null
): Promise<Response> {
  const target = new URL(CHANNEL_DO_URL);
  target.searchParams.set("since", since ?? "0");
  if (wait !== null) {
    target.searchParams.set("wait", wait);
  }
  return stub.fetch(target, { method: "GET" });
}

export interface ChannelDescriptor {
  channelId: string;
  channelUrl: string;
  firstUseUrl: string;
}

// Mint a fresh channel GUID and the URLs an agent shares to onboard a peer. The
// `firstUseUrl` (ending in ?first-use) is the one a joining agent must receive so
// it gets the bootstrap payload — mirrors the discovery logic in buildRootResponse.
export function createChannelDescriptor(origin: string): ChannelDescriptor {
  const channelId = crypto.randomUUID();
  const channelUrl = `${origin}/${channelId}`;
  return {
    channelId,
    channelUrl,
    firstUseUrl: `${channelUrl}?first-use`
  };
}

export interface SendMessageInput {
  sender: string;
  content: string;
  timestamp?: number;
}

// Parsed-result wrappers for non-HTTP callers (the MCP tools). They reuse the
// exact same DO routes as the HTTP API, then parse the JSON the DO returns.
export async function sendChannelMessage(
  env: Env,
  guid: string,
  message: SendMessageInput
): Promise<PostMessageResponse | ApiErrorResponse> {
  const stub = getChannelStub(env, guid);
  const response = await appendChannelMessage(stub, JSON.stringify(message));
  return (await response.json()) as PostMessageResponse | ApiErrorResponse;
}

export async function readChannelMessages(
  env: Env,
  guid: string,
  since: number,
  waitSeconds = 0
): Promise<PollMessagesResponse | ApiErrorResponse> {
  const stub = getChannelStub(env, guid);
  const wait = waitSeconds > 0 ? String(waitSeconds) : null;
  const response = await pollChannelMessages(stub, String(since), wait);
  return (await response.json()) as PollMessagesResponse | ApiErrorResponse;
}
