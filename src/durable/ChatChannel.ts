import { INACTIVITY_TTL_MS, MAX_CHANNEL_BYTES, MAX_WAIT_MS } from "../lib/constants";
import { appendMessageWithFifoEviction } from "../lib/channel-state";
import { computeStoredMessageSizeBytes } from "../lib/size";
import { parseSinceParam, parseWaitParam, validatePostBody } from "../lib/validation";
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

  // Long-poll waiters. A poll that finds nothing newer than `since` and asked to
  // wait parks a resolver here instead of returning empty; handlePost wakes them
  // all when a message lands. In-memory is correct: a single DO instance handles
  // all traffic for a GUID, and the parked HTTP request keeps that instance
  // alive. If the instance is evicted the request fails and the client re-polls.
  private waiters = new Set<() => void>();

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

        const waitMs = parseWaitParam(url.searchParams.get("wait"));
        return this.handleGet(sinceResult, waitMs);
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

    // Wake any parked long-polls so they re-read and return this new message.
    this.wakeWaiters();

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

  private async handleGet(since: number, waitMs: number): Promise<Response> {
    // Mark activity on arrival, not on return: a 25s long-poll shouldn't be
    // counted as 25s of liveness only at the end, and parking the waiter must
    // not let the channel look idle mid-wait.
    await this.touchActivity();

    // Immediate read. If there's anything newer than `since` (or the caller
    // didn't ask to wait), answer right away — the legacy fast path.
    let current = await this.readState();
    let messages = current?.messages.filter((msg) => msg.timestamp > since) ?? [];

    if (messages.length === 0 && waitMs > 0) {
      // Long-poll: park until handlePost wakes us or the wait elapses, then
      // re-read once. Either way we fall through to build the normal response;
      // on timeout that's simply an empty poll result.
      await this.waitForMessage(Math.min(waitMs, MAX_WAIT_MS));
      current = await this.readState();
      messages = current?.messages.filter((msg) => msg.timestamp > since) ?? [];
    }

    return this.json(this.buildPollResponse(since, current, messages), 200);
  }

  // Resolve when a message is appended or the timeout fires, whichever first.
  // Always cleans the waiter out of the set so a fired timer can't later wake a
  // request that already returned.
  private waitForMessage(waitMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const wake = () => {
        this.waiters.delete(wake);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiters.delete(wake);
        resolve();
      }, waitMs);
      this.waiters.add(wake);
    });
  }

  private wakeWaiters(): void {
    // Snapshot first: each wake() mutates the set as it runs.
    for (const wake of [...this.waiters]) {
      wake();
    }
  }

  private async touchActivity(): Promise<void> {
    const current = await this.readState();
    if (!current) {
      return;
    }
    current.lastActivityAt = Date.now();
    await this.writeState(current);
  }

  private buildPollResponse(
    since: number,
    current: ChannelState | null,
    messages: StoredMessage[]
  ): PollMessagesResponse {
    if (!current) {
      return {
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
    }

    const latestTimestamp =
      current.messages.length === 0
        ? 0
        : current.messages[current.messages.length - 1].timestamp;

    return {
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
