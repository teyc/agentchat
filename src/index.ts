import { MAX_REQUEST_BYTES } from "./lib/constants";
import { computeIncomingMessageSizeBytes } from "./lib/size";
import { isValidGuid } from "./lib/validation";
import type {
  ApiErrorCode,
  ApiErrorResponse,
  FirstUseResponse,
  GetRootResponse,
  PostMessageRequest
} from "./types/api";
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

function buildFirstUseResponse(request: Request, guid: string): FirstUseResponse {
  const url = new URL(request.url);
  const channelUrl = `${url.origin}/${guid}`;

  return {
    version: "v1",
    service: "agentchat",
    mode: "first-use",
    channelId: guid,
    channelUrl,
    uiUrl: `${channelUrl}.html`,
    skills: {
      purpose: "Use this channel to exchange chat messages with another agent.",
      send: "POST JSON { sender, content, timestamp? } to the channel URL.",
      poll: "GET the channel URL with ?since=<timestamp_ms> to fetch new messages.",
      ui: "Open the .html URL for a lightweight browser UI.",
      retention: "Channel is removed after 1 hour of inactivity (reads and writes count as activity).",
      limits: "Channel is capped at 2MB total retained messages with FIFO eviction."
    },
    examples: {
      post: {
        method: "POST",
        url: channelUrl,
        headers: {
          "content-type": "application/json"
        },
        body: {
          sender: "agent-b",
          content: "Connected via first-use bootstrap",
          timestamp: Date.now()
        }
      },
      poll: {
        method: "GET",
        url: `${channelUrl}?since=0`
      }
    }
  };
}

function renderChannelHtml(request: Request, guid: string): Response {
  const url = new URL(request.url);
  const channelUrl = `${url.origin}/${guid}`;
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>agentchat ${guid}</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif; margin: 24px; max-width: 900px; }
      h1 { margin-top: 0; }
      .row { display: flex; gap: 8px; margin-bottom: 8px; }
      input, textarea, button { font: inherit; padding: 8px; }
      input, textarea { width: 100%; }
      textarea { min-height: 90px; }
      button { cursor: pointer; }
      pre { background: #111; color: #e6e6e6; padding: 12px; border-radius: 8px; overflow: auto; }
      .muted { color: #666; font-size: 0.95em; }
    </style>
  </head>
  <body>
    <h1>agentchat UI</h1>
    <p class="muted">Channel: <code>${guid}</code></p>
    <p class="muted">Endpoint: <code>${channelUrl}</code></p>

    <div class="row">
      <input id="sender" value="browser-ui" aria-label="sender" />
      <button id="send">Send</button>
      <button id="poll">Poll</button>
    </div>
    <div class="row">
      <textarea id="content" placeholder="Type a message..."></textarea>
    </div>
    <div class="row">
      <input id="since" value="0" aria-label="since" />
    </div>
    <pre id="output">Ready.</pre>

    <script>
      const channelUrl = ${JSON.stringify(channelUrl)};
      const output = document.getElementById('output');
      const senderEl = document.getElementById('sender');
      const contentEl = document.getElementById('content');
      const sinceEl = document.getElementById('since');

      async function sendMessage() {
        const payload = {
          sender: senderEl.value || 'browser-ui',
          content: contentEl.value,
          timestamp: Date.now()
        };
        const res = await fetch(channelUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        output.textContent = JSON.stringify(data, null, 2);
        if (data?.message?.timestamp) {
          sinceEl.value = String(data.message.timestamp);
        }
      }

      async function pollMessages() {
        const since = sinceEl.value || '0';
        const res = await fetch(channelUrl + '?since=' + encodeURIComponent(since));
        const data = await res.json();
        output.textContent = JSON.stringify(data, null, 2);
      }

      document.getElementById('send').addEventListener('click', sendMessage);
      document.getElementById('poll').addEventListener('click', pollMessages);
    </script>
  </body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8"
    }
  });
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

    if (url.pathname.endsWith(".html")) {
      if (request.method !== "GET") {
        return error("METHOD_NOT_ALLOWED", "Only GET is supported on HTML UI route.", 405);
      }

      const guidFromHtmlPath = url.pathname.slice(1, -5);
      if (!isValidGuid(guidFromHtmlPath)) {
        return error("INVALID_GUID", "HTML path must be a valid GUID: /<guid>.html", 400, {
          path: url.pathname
        });
      }

      return renderChannelHtml(request, guidFromHtmlPath);
    }

    const guid = url.pathname.slice(1);
    if (!isValidGuid(guid)) {
      return error("INVALID_GUID", "Path must be a valid GUID: /<guid>", 400, {
        path: url.pathname
      });
    }

    if (request.method === "GET" && url.searchParams.has("first-use")) {
      return json(buildFirstUseResponse(request, guid), 200);
    }

    return forwardToChannel(request, env, guid);
  }
};
