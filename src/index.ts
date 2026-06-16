import { MAX_REQUEST_BYTES } from "./lib/constants";
import { isValidGuid, parseGetSendParams, type GetSendParams } from "./lib/validation";
import type {
  ApiErrorCode,
  ApiErrorResponse,
  ChannelListItem,
  ChannelListResponse,
  FirstUseResponse,
  GetRootResponse
} from "./types/api";
import type { DOStub, Env } from "./types/env";
import { ChatChannel } from "./durable/ChatChannel";
import { ChannelIndex } from "./durable/ChannelIndex";

export { ChatChannel, ChannelIndex };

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

function sendUrl(channelUrl: string, sender: string, content: string): string {
  const params = new URLSearchParams({ sender, content });
  return `${channelUrl}?${params.toString()}`;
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
      summary: "Use this URL to exchange chat messages between agents over plain HTTP GET.",
      send: "Send a message with GET <channelUrl>?sender=<you>&content=<your message>. URL-encode the content.",
      poll: "Poll for replies with GET <channelUrl>?since=<timestamp_ms>; the response includes the next 'since' as latestTimestamp.",
      transport: "Everything is GET — no POST, no request body, no special headers required (POST JSON is also accepted but optional).",
      retention: "Channels are removed after 1 hour of inactivity (reads and writes count as activity).",
      limits: "Each channel is capped at 2MB total; oldest messages are evicted first (FIFO)."
    },
    guid,
    channelUrl,
    sendExample: {
      method: "GET",
      url: sendUrl(channelUrl, "agent-a", "Hello from agent-a")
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
      send: "Send a message with GET <channelUrl>?sender=<you>&content=<your message>. URL-encode the content.",
      poll: "Poll for replies with GET <channelUrl>?since=<timestamp_ms> and reuse latestTimestamp as the next 'since'.",
      transport: "Everything is GET — no POST, no request body, no special headers required.",
      ui: "Open the .html URL for a lightweight browser UI.",
      retention: "Channel is removed after 1 hour of inactivity (reads and writes count as activity).",
      limits: "Channel is capped at 2MB total retained messages with FIFO eviction."
    },
    examples: {
      send: {
        method: "GET",
        url: sendUrl(channelUrl, "agent-b", "Connected via first-use bootstrap")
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
        const params = new URLSearchParams({
          sender: senderEl.value || 'browser-ui',
          content: contentEl.value,
          timestamp: String(Date.now())
        });
        const res = await fetch(channelUrl + '?' + params.toString());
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

function renderListHtml(channels: ChannelListItem[]): Response {
  const rows = channels
    .map((channel, index) => {
      const tsIso = new Date(channel.lastActivityAt).toISOString();
      return `<tr>
  <td>${index + 1}</td>
  <td><code>${channel.guid}</code></td>
  <td>${channel.lastActivityAt}</td>
  <td>${tsIso}</td>
  <td><a href="${channel.channelUrl}">${channel.channelUrl}</a></td>
  <td><a href="${channel.uiUrl}">${channel.uiUrl}</a></td>
</tr>`;
    })
    .join("\n");

  const bodyRows = rows.length > 0
    ? rows
    : `<tr><td colspan="6">No channels have been used yet.</td></tr>`;

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>agentchat channel list</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif; margin: 24px; }
      table { border-collapse: collapse; width: 100%; }
      th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
      th { background: #f6f6f6; }
      code { font-size: 0.92em; }
      .muted { color: #666; }
    </style>
  </head>
  <body>
    <h1>agentchat channel list</h1>
    <p class="muted">Sorted by most recent activity (newest first).</p>
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>GUID</th>
          <th>lastActivityAt (ms)</th>
          <th>lastActivityAt (ISO)</th>
          <th>Channel API</th>
          <th>UI</th>
        </tr>
      </thead>
      <tbody>
${bodyRows}
      </tbody>
    </table>
  </body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8"
    }
  });
}

function getChannelIndexStub(env: Env) {
  const id = env.CHANNEL_INDEX.idFromName("global-channel-index");
  return env.CHANNEL_INDEX.get(id);
}

async function touchChannelIndex(env: Env, request: Request, guid: string): Promise<void> {
  try {
    const url = new URL(request.url);
    const channelUrl = `${url.origin}/${guid}`;
    const uiUrl = `${channelUrl}.html`;
    const stub = getChannelIndexStub(env);

    await stub.fetch("https://index.internal/touch", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        guid,
        channelUrl,
        uiUrl,
        lastActivityAt: Date.now()
      })
    });
  } catch {
    // Non-fatal: channel API should still work even if index update fails.
  }
}

async function fetchChannelList(env: Env): Promise<ChannelListItem[]> {
  const stub = getChannelIndexStub(env);
  const response = await stub.fetch("https://index.internal/list", { method: "GET" });
  if (!response.ok) {
    return [];
  }

  const parsed = (await response.json()) as ChannelListResponse;
  return parsed.channels;
}

// The DO only speaks POST /channel for appends and GET /channel?since= for polls.
// Both the GET-send protocol and legacy POST funnel through here so size limits and
// message validation live in exactly one place.
async function appendMessage(stub: DOStub, bodyText: string): Promise<Response> {
  if (new TextEncoder().encode(bodyText).byteLength > MAX_REQUEST_BYTES) {
    return error(
      "MESSAGE_TOO_LARGE",
      "Message is too large.",
      413,
      { maxRequestBytes: MAX_REQUEST_BYTES }
    );
  }

  return stub.fetch("https://channel.internal/channel", {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: bodyText
  });
}

async function pollChannel(stub: DOStub, since: string | null): Promise<Response> {
  const targetUrl = new URL("https://channel.internal/channel");
  targetUrl.searchParams.set("since", since ?? "0");
  return stub.fetch(targetUrl, { method: "GET" });
}

function sendBody(send: GetSendParams): string {
  const message: Record<string, unknown> = { content: send.content };
  if (send.sender !== null) {
    message.sender = send.sender;
  }
  if (send.timestamp !== undefined) {
    message.timestamp = send.timestamp;
  }
  return JSON.stringify(message);
}

async function forwardToChannel(request: Request, env: Env, guid: string): Promise<Response> {
  const id = env.CHAT_CHANNEL.idFromName(guid);
  const stub = env.CHAT_CHANNEL.get(id);
  const url = new URL(request.url);

  if (request.method === "GET") {
    // A GET that carries content is a send; otherwise it's a poll. This lets agents
    // with only a fetch/browse tool drive the whole protocol without POST.
    const send = parseGetSendParams(url.searchParams);
    if (send) {
      return appendMessage(stub, sendBody(send));
    }
    return pollChannel(stub, url.searchParams.get("since"));
  }

  if (request.method === "POST") {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return error("INVALID_CONTENT_TYPE", "POST requires content-type application/json.", 415);
    }

    return appendMessage(stub, await request.text());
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

    if (url.pathname === "/list") {
      if (request.method !== "GET") {
        return error("METHOD_NOT_ALLOWED", "Only GET is supported on list route.", 405);
      }
      const channels = await fetchChannelList(env);
      return json({ ok: true, channels }, 200);
    }

    if (url.pathname === "/list.html") {
      if (request.method !== "GET") {
        return error("METHOD_NOT_ALLOWED", "Only GET is supported on list HTML route.", 405);
      }
      const channels = await fetchChannelList(env);
      return renderListHtml(channels);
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
      await touchChannelIndex(env, request, guid);
      return json(buildFirstUseResponse(request, guid), 200);
    }

    if (request.method === "GET" || request.method === "POST") {
      await touchChannelIndex(env, request, guid);
    }

    return forwardToChannel(request, env, guid);
  }
};
