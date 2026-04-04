import type { ApiErrorCode, ApiErrorResponse, ChannelListItem, ChannelListResponse } from "../types/api";
import type { DOState, Env } from "../types/env";

interface ChannelIndexState {
  channelsByGuid: Record<string, ChannelListItem>;
}

export class ChannelIndex {
  private stateKey = "channel-index-v1";
  private state: DOState;

  constructor(ctx: DOState, env: Env) {
    this.state = ctx;
    void env;
  }

  public async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);

      if (url.pathname === "/touch" && request.method === "POST") {
        return this.handleTouch(request);
      }

      if (url.pathname === "/list" && request.method === "GET") {
        return this.handleList();
      }

      return this.error("METHOD_NOT_ALLOWED", "Supported routes: POST /touch, GET /list", 405);
    } catch {
      return this.error("INTERNAL_ERROR", "Unexpected channel index error.", 500);
    }
  }

  private async handleTouch(request: Request): Promise<Response> {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return this.error("INVALID_JSON", "Unable to parse JSON body.", 400);
    }

    if (!payload || typeof payload !== "object") {
      return this.error("INVALID_JSON", "Touch payload must be a JSON object.", 400);
    }

    const candidate = payload as Record<string, unknown>;
    if (
      typeof candidate.guid !== "string" ||
      typeof candidate.channelUrl !== "string" ||
      typeof candidate.uiUrl !== "string" ||
      typeof candidate.lastActivityAt !== "number"
    ) {
      return this.error("INVALID_JSON", "Touch payload is missing required fields.", 400, {
        required: ["guid", "channelUrl", "uiUrl", "lastActivityAt"]
      });
    }

    const current = (await this.readState()) ?? { channelsByGuid: {} };
    current.channelsByGuid[candidate.guid] = {
      guid: candidate.guid,
      channelUrl: candidate.channelUrl,
      uiUrl: candidate.uiUrl,
      lastActivityAt: candidate.lastActivityAt
    };

    await this.writeState(current);
    return this.json({ ok: true }, 200);
  }

  private async handleList(): Promise<Response> {
    const current = (await this.readState()) ?? { channelsByGuid: {} };
    const channels = Object.values(current.channelsByGuid).sort(
      (a, b) => b.lastActivityAt - a.lastActivityAt
    );

    const response: ChannelListResponse = {
      ok: true,
      channels
    };

    return this.json(response, 200);
  }

  private async readState(): Promise<ChannelIndexState | null> {
    const existing = await this.state.storage.get<ChannelIndexState>(this.stateKey);
    return existing ?? null;
  }

  private async writeState(state: ChannelIndexState): Promise<void> {
    await this.state.storage.put(this.stateKey, state);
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
