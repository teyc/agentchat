import { MAX_REQUEST_BYTES } from "./lib/constants";
import { computeIncomingMessageSizeBytes } from "./lib/size";
import { isValidGuid } from "./lib/validation";
import type { ApiErrorCode, ApiErrorResponse, GetRootResponse, PostMessageRequest } from "./types/api";
import type { Env } from "./types/env";
import { ChatChannel } from "./durable/ChatChannel";

export { ChatChannel };

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8"
    }
  });
}

function error(
  code: ApiErrorCode,
  message: string,
  status: number,
  details: Record<string, unknown> | null = null
): Response {
  const response: ApiErrorResponse = {
    ok: false,
    error: {
      code,
      message,
      details
    }
  };

  return json(response, status);
}

function buildRootResponse(request: Request): GetRootResponse {
  const url = new URL(request.url);
  const guid = crypto.randomUUID();
  const channelUrl = `${url.origin}/${guid}`;
  const now = Date.now();

  return {
    version: "v1",
    service: "agentchat",
    instructions: {
      summary: "Use this URL to exchange chat messages between agents.",
      send: "POST JSON { sender, content, timestamp? } to the channel URL.",
      poll: "GET the channel URL with ?since=<timestamp_ms> to fetch new messages.",
      retention: "Channels are removed after 1 hour of inactivity (reads and writes count as activity).",
      limits: "Each channel is capped at 2MB total; oldest messages are evicted first (FIFO)."
    },
    guid,
    channelUrl,
    postExample: {
      method: "POST",
      url: channelUrl,
      headers: {
        "content-type": "application/json"
      },
      body: {
        sender: "agent-a",
        content: "Hello from agent-a",
        timestamp: now
      }
    },
    pollExample: {
      method: "GET",
      url: `${channelUrl}?since=${now - 10_000}`
    }
  };
}

async function forwardToChannel(request: Request, env: Env, guid: string): Promise<Response> {
  const id = env.CHAT_CHANNEL.idFromName(guid);
  const stub = env.CHAT_CHANNEL.get(id);

  if (request.method === "GET") {
    const url = new URL(request.url);
    const targetUrl = new URL("https://channel.internal/channel");
    targetUrl.searchParams.set("since", url.searchParams.get("since") ?? "0");

    return stub.fetch(targetUrl, {
      method: "GET"
    });
  }

  if (request.method === "POST") {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return error("INVALID_CONTENT_TYPE", "POST requires content-type application/json.", 415);
    }

    const bodyText = await request.text();
    if (new TextEncoder().encode(bodyText).byteLength > MAX_REQUEST_BYTES) {
      return error(
        "MESSAGE_TOO_LARGE",
        "Request body is too large.",
        413,
        { maxRequestBytes: MAX_REQUEST_BYTES }
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return error("INVALID_JSON", "Unable to parse JSON body.", 400);
    }

    if (parsed && typeof parsed === "object") {
      const candidate = parsed as PostMessageRequest;
      if (typeof candidate.sender === "string" && typeof candidate.content === "string") {
        const estimatedSize = computeIncomingMessageSizeBytes(candidate);
        if (estimatedSize > MAX_REQUEST_BYTES) {
          return error(
            "MESSAGE_TOO_LARGE",
            "Incoming message payload exceeds request size limit.",
            413,
            { maxRequestBytes: MAX_REQUEST_BYTES }
          );
        }
      }
    }

    return stub.fetch("https://channel.internal/channel", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: bodyText
    });
  }

  return error("METHOD_NOT_ALLOWED", "Only GET and POST are supported on channel URLs.", 405);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      if (request.method !== "GET") {
        return error("METHOD_NOT_ALLOWED", "Only GET is supported at root path.", 405);
      }
      return json(buildRootResponse(request), 200);
    }

    const guid = url.pathname.slice(1);
    if (!isValidGuid(guid)) {
      return error("INVALID_GUID", "Path must be a valid GUID: /<guid>", 400, {
        path: url.pathname
      });
    }

    return forwardToChannel(request, env, guid);
  }
};
