import { INACTIVITY_TTL_MS, MAX_CHANNEL_BYTES } from "../lib/constants";
import { appendMessageWithFifoEviction } from "../lib/channel-state";
import { computeStoredMessageSizeBytes } from "../lib/size";
import { parseSinceParam, validatePostBody } from "../lib/validation";
import type {
  ApiErrorCode,
  ApiErrorResponse,
  PollMessagesResponse,
  PostMessageResponse,
  PostMessageRequest,
  StoredMessage
} from "../types/api";
import type { DOState, Env } from "../types/env";

interface ChannelState {
  createdAt: number;
  lastActivityAt: number;
  sizeBytes: number;
  messages: StoredMessage[];
}

export class ChatChannel {
  private stateKey = "channel-state";
  private state: DOState;

  constructor(ctx: DOState, env: Env) {
    this.state = ctx;
    void env;
  }

  public async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);

      if (url.pathname !== "/channel") {
        return this.error("METHOD_NOT_ALLOWED", "Unsupported internal route.", 405);
      }

      if (request.method === "POST") {
        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().includes("application/json")) {
          return this.error(
            "INVALID_CONTENT_TYPE",
            "POST requires content-type application/json.",
            415
          );
        }

        let parsedJson: unknown;
        try {
          parsedJson = await request.json();
        } catch {
          return this.error("INVALID_JSON", "Unable to parse JSON body.", 400);
        }

        const validated = validatePostBody(parsedJson);
        if ("code" in validated) {
          return this.error(validated.code, validated.message, 400, validated.details ?? null);
        }

        return this.handlePost(validated);
      }

      if (request.method === "GET") {
        const sinceResult = parseSinceParam(url.searchParams.get("since"));
        if (typeof sinceResult !== "number") {
          return this.error(sinceResult.code, sinceResult.message, 400, sinceResult.details ?? null);
        }

        return this.handleGet(sinceResult);
      }

      return this.error("METHOD_NOT_ALLOWED", "Only GET and POST are supported.", 405);
    } catch {
      return this.error("INTERNAL_ERROR", "Unexpected channel error.", 500);
    }
  }

  public async alarm(): Promise<void> {
    const current = await this.readState();
    if (!current) {
      return;
    }

    const now = Date.now();
    const idleFor = now - current.lastActivityAt;

    if (idleFor >= INACTIVITY_TTL_MS) {
      await this.state.storage.delete(this.stateKey);
      return;
    }

    await this.state.storage.setAlarm(current.lastActivityAt + INACTIVITY_TTL_MS);
  }

  private async handlePost(payload: PostMessageRequest): Promise<Response> {
    const now = Date.now();
    const existing = (await this.readState()) ?? {
      createdAt: now,
      lastActivityAt: now,
      sizeBytes: 0,
      messages: []
    } satisfies ChannelState;

    const baseMessage = {
      id: crypto.randomUUID(),
      sender: payload.sender,
      content: payload.content,
      timestamp: payload.timestamp ?? now
    };

    const sizeBytes = computeStoredMessageSizeBytes(baseMessage);
    if (sizeBytes > MAX_CHANNEL_BYTES) {
      return this.error(
        "MESSAGE_TOO_LARGE",
        "Single message exceeds channel capacity limit (2MB).",
        413,
        { sizeBytes, maxChannelBytes: MAX_CHANNEL_BYTES }
      );
    }

    const message: StoredMessage = {
      ...baseMessage,
      sizeBytes
    };

    const evictionResult = appendMessageWithFifoEviction(existing, message, MAX_CHANNEL_BYTES);
    existing.messages = evictionResult.state.messages;
    existing.sizeBytes = evictionResult.state.sizeBytes;
    const evictedMessages = evictionResult.evictedMessages;

    existing.lastActivityAt = now;
    await this.writeState(existing);

    const response: PostMessageResponse = {
      ok: true,
      channelId: this.state.id.toString(),
      message,
      channel: {
        messageCount: existing.messages.length,
        sizeBytes: existing.sizeBytes,
        evictedMessages,
        lastActivityAt: existing.lastActivityAt
      }
    };

    return this.json(response, 201);
  }

  private async handleGet(since: number): Promise<Response> {
    const current = await this.readState();

    if (!current) {
      const empty: PollMessagesResponse = {
        ok: true,
        channelId: this.state.id.toString(),
        since,
        messages: [],
        latestTimestamp: 0,
        channel: {
          messageCount: 0,
          sizeBytes: 0,
          lastActivityAt: Date.now()
        }
      };
      return this.json(empty, 200);
    }

    current.lastActivityAt = Date.now();
    await this.writeState(current);

    const messages = current.messages.filter((msg) => msg.timestamp > since);
    const latestTimestamp =
      current.messages.length === 0
        ? 0
        : current.messages[current.messages.length - 1].timestamp;

    const response: PollMessagesResponse = {
      ok: true,
      channelId: this.state.id.toString(),
      since,
      messages,
      latestTimestamp,
      channel: {
        messageCount: current.messages.length,
        sizeBytes: current.sizeBytes,
        lastActivityAt: current.lastActivityAt
      }
    };

    return this.json(response, 200);
  }

  private async readState(): Promise<ChannelState | null> {
    const existing = await this.state.storage.get<ChannelState>(this.stateKey);
    return existing ?? null;
  }

  private async writeState(state: ChannelState): Promise<void> {
    await this.state.storage.put(this.stateKey, state);
    await this.state.storage.setAlarm(state.lastActivityAt + INACTIVITY_TTL_MS);
  }

  private json(payload: unknown, status = 200): Response {
    return new Response(JSON.stringify(payload), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8"
      }
    });
  }

  private error(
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

    return this.json(response, status);
  }
}
