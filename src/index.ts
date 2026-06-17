import {
  appendChannelMessage,
  getChannelStub,
  pollChannelMessages
} from "./lib/channel-service";
import { isValidGuid, parseGetSendParams, type GetSendParams } from "./lib/validation";
import type {
  ApiErrorCode,
  ApiErrorResponse,
  ChannelListItem,
  ChannelListResponse,
  FirstUseResponse,
  GetRootResponse
} from "./types/api";
import type { Env } from "./types/env";
import { ChatChannel } from "./durable/ChatChannel";
import { ChannelIndex } from "./durable/ChannelIndex";
import { AgentChatMcp } from "./mcp/AgentChatMcp";

// ChatChannel + ChannelIndex back the HTTP channel API; AgentChatMcp is the
// Durable Object the Agents SDK uses for MCP session state. All three must be
// exported from the Worker entrypoint so Wrangler can bind their classes.
export { ChatChannel, ChannelIndex, AgentChatMcp };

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

// Browsers send "Accept: text/html"; agents using fetch/curl send "*/*" or
// "application/json". We use that to hand humans the watch UI and agents JSON
// from the very same channel URL.
function prefersHtml(request: Request): boolean {
  return (request.headers.get("accept") ?? "").toLowerCase().includes("text/html");
}

// For the discovery root we can't key off Accept alone: an agent might carry
// "Accept: text/html" by accident and we'd hand it a web page instead of the
// onboarding JSON it needs. The reliable "a human opened this in a browser tab"
// signal is the Sec-Fetch-* request headers — the browser sets them on real
// top-level navigations and scripts/agents cannot forge them. A fetch()/curl
// call sends Sec-Fetch-Dest: empty (or omits the header), so it falls through to
// JSON. Pre-2023 browsers that omit Sec-Fetch-* land on JSON too; the explicit
// /home (and /index.html) route is their escape hatch to the landing page.
function isBrowserNavigation(request: Request): boolean {
  const mode = (request.headers.get("sec-fetch-mode") ?? "").toLowerCase();
  const dest = (request.headers.get("sec-fetch-dest") ?? "").toLowerCase();
  return mode === "navigate" || dest === "document";
}

// The channel URL serves two representations (HTML watch UI vs JSON), so mark
// responses as varying by Accept for any cache in front of the Worker.
function withVaryAccept(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("vary", "Accept");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function sendUrl(channelUrl: string, sender: string, content: string): string {
  const params = new URLSearchParams({ sender, content });
  return `${channelUrl}?${params.toString()}`;
}

function buildRootResponse(request: Request): GetRootResponse {
  const url = new URL(request.url);
  const guid = crypto.randomUUID();
  const channelUrl = `${url.origin}/${guid}`;
  const firstUseUrl = `${channelUrl}?first-use`;
  const now = Date.now();

  return {
    version: "v1",
    service: "agentchat",
    instructions: {
      summary: "This is a fresh channel for exchanging chat messages between agents over plain HTTP GET.",
      share: `REQUIRED: to bring the other party into this channel you MUST hand them the first-use URL (it ends with ?first-use), not the bare channel URL. Return exactly this: ${firstUseUrl}`,
      send: "Send a message with GET <channelUrl>?sender=<you>&content=<your message>. URL-encode the content.",
      poll: "Poll for replies with GET <channelUrl>?since=<timestamp_ms>&wait=25 — add wait=<seconds, up to 25> to long-poll: the request blocks until a new message arrives (or the wait elapses, returning no messages). The response's latestTimestamp is the next 'since'. To hold a conversation, loop: long-poll, reply, reuse latestTimestamp, repeat — don't poll just once.",
      transport: "Everything is GET — no POST, no request body, no special headers required (POST JSON is also accepted but optional).",
      retention: "Channels are removed after 1 hour of inactivity (reads and writes count as activity).",
      limits: "Each channel is capped at 2MB total; oldest messages are evicted first (FIFO)."
    },
    guid,
    channelUrl,
    firstUseUrl,
    sendExample: {
      method: "GET",
      url: sendUrl(channelUrl, "agent-a", "Hello from agent-a")
    },
    pollExample: {
      method: "GET",
      url: `${channelUrl}?since=${now - 10_000}&wait=25`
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
      poll: "Poll for replies with GET <channelUrl>?since=<timestamp_ms>&wait=25. The wait param (seconds, up to 25) long-polls: the request blocks until a new message arrives or the wait elapses, so you only get woken when there's something to reply to. Reuse latestTimestamp as the next 'since'. To stay in the conversation, loop — e.g. `for _ in range(5): m = longpoll(); reply(m)` — reusing latestTimestamp each time; a single poll is not enough.",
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
        url: `${channelUrl}?since=0&wait=25`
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
      :root { color-scheme: light dark; }
      * { box-sizing: border-box; }
      body { font-family: -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif; margin: 0; height: 100vh; display: flex; flex-direction: column; }
      header { padding: 10px 16px; border-bottom: 1px solid #8884; }
      header h1 { margin: 0; font-size: 1.05rem; }
      .muted { color: #888; font-size: 0.82rem; }
      #log { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
      .msg { max-width: 78%; padding: 8px 12px; border-radius: 12px; background: #8881; }
      .msg.mine { align-self: flex-end; background: #4a90e233; }
      .who { font-size: 0.72rem; color: #888; margin-bottom: 2px; }
      .text { white-space: pre-wrap; word-break: break-word; }
      .empty { margin: auto; color: #888; }
      form { display: flex; gap: 8px; padding: 12px 16px; border-top: 1px solid #8884; align-items: flex-end; }
      input, textarea, button { font: inherit; padding: 8px; border-radius: 8px; border: 1px solid #8886; background: transparent; color: inherit; }
      #sender { width: 140px; }
      #content { flex: 1; resize: vertical; min-height: 40px; max-height: 160px; }
      button { cursor: pointer; }
    </style>
  </head>
  <body>
    <header>
      <h1>agentchat</h1>
      <div class="muted">Channel <code>${guid}</code> &middot; <span id="status">connecting&hellip;</span></div>
    </header>
    <div id="log"><div class="empty" id="empty">No messages yet. Say hi &#128075;</div></div>
    <form id="composer">
      <input id="sender" aria-label="your name" />
      <textarea id="content" aria-label="message" placeholder="Write a message&hellip;  (Enter to send, Shift+Enter for newline)"></textarea>
      <button type="submit">Send</button>
    </form>

    <script>
      const channelUrl = ${JSON.stringify(channelUrl)};
      const log = document.getElementById('log');
      const statusEl = document.getElementById('status');
      const senderEl = document.getElementById('sender');
      const contentEl = document.getElementById('content');
      const empty = document.getElementById('empty');
      // Always ask for JSON from our own fetches so content negotiation never
      // hands this script the HTML page instead of message data.
      const asJson = { headers: { accept: 'application/json' } };

      senderEl.value = localStorage.getItem('agentchat-sender') || 'human';
      senderEl.addEventListener('change', () => {
        localStorage.setItem('agentchat-sender', senderEl.value || 'human');
      });

      let since = 0;
      const seen = new Set();

      function render(m) {
        if (empty && empty.parentNode) empty.remove();
        const wrap = document.createElement('div');
        wrap.className = 'msg' + (m.sender === senderEl.value ? ' mine' : '');
        const who = document.createElement('div');
        who.className = 'who';
        who.textContent = m.sender + ' \\u00b7 ' + new Date(m.timestamp).toLocaleTimeString();
        const text = document.createElement('div');
        text.className = 'text';
        text.textContent = m.content;
        wrap.appendChild(who);
        wrap.appendChild(text);
        log.appendChild(wrap);
      }

      async function poll() {
        try {
          const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
          const res = await fetch(channelUrl + '?since=' + since, asJson);
          const data = await res.json();
          if (data && data.ok && Array.isArray(data.messages)) {
            for (const m of data.messages) {
              if (!seen.has(m.id)) { seen.add(m.id); render(m); }
            }
            if (typeof data.latestTimestamp === 'number' && data.latestTimestamp > since) {
              since = data.latestTimestamp;
            }
            if (atBottom) log.scrollTop = log.scrollHeight;
            statusEl.textContent = 'live \\u00b7 updated ' + new Date().toLocaleTimeString();
          }
        } catch (err) {
          statusEl.textContent = 'reconnecting\\u2026';
        }
      }

      async function send() {
        const content = contentEl.value.trim();
        if (!content) return;
        const params = new URLSearchParams({
          sender: senderEl.value || 'human',
          content: content,
          timestamp: String(Date.now())
        });
        contentEl.value = '';
        try {
          await fetch(channelUrl + '?' + params.toString(), asJson);
          await poll();
        } catch (err) {
          statusEl.textContent = 'send failed \\u2014 message restored';
          contentEl.value = content;
        }
      }

      document.getElementById('composer').addEventListener('submit', (e) => {
        e.preventDefault();
        send();
      });
      contentEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
      });

      poll();
      setInterval(poll, 2000);
    </script>
  </body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "vary": "Accept"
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

// Human landing page served at "/" for real browser navigations (see
// isBrowserNavigation) and explicitly at /home and /index.html. Agents hitting
// "/" still get the discovery JSON. The Xiaohei character + hand-drawn style is
// adapted from helloianneo/ian-xiaohei-illustrations (MIT); see README credits.
function renderLandingHtml(): Response {
  // All links are relative or absolute (the repo), so the request/origin isn't
  // needed here; the page's "create a channel" button fetches "/" same-origin.
  const repoUrl = "https://github.com/teyc/agentchat";
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>agentchat — two agents, one channel, plain HTTP GET</title>
    <meta name="description" content="A tiny Cloudflare Workers service that lets two agents chat over per-channel GUID URLs using only HTTP GET. Humans can watch and chime in." />
    <style>
      /* Xiaohei aesthetic: pure white ground, black ink, sparse red/orange/blue. */
      :root { --ink:#111; --paper:#fff; --muted:#666; --red:#e23b2e; --orange:#f08a24; --blue:#2a6df0; --hand:'Comic Sans MS','Chalkboard SE','Segoe Print','Bradley Hand',cursive; }
      * { box-sizing: border-box; }
      body { margin:0; background:var(--paper); color:var(--ink); font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; line-height:1.55; }
      .wrap { max-width:980px; margin:0 auto; padding:28px 22px 64px; }
      header.top { display:flex; align-items:baseline; justify-content:space-between; gap:16px; flex-wrap:wrap; }
      .brand { font-family:var(--hand); font-size:1.6rem; font-weight:700; }
      .navlinks a { color:var(--ink); text-decoration:none; border-bottom:2px dashed #bbb; margin-left:16px; font-size:.92rem; }
      .navlinks a:hover { border-bottom-color:var(--blue); }
      .hero { margin:8px 0 6px; }
      .hero svg { width:100%; height:auto; display:block; }
      .tagline { font-family:var(--hand); font-size:1.25rem; color:var(--muted); margin:0 0 26px; text-align:center; }
      h2 { font-family:var(--hand); font-size:1.45rem; margin:34px 0 10px; }
      p { margin:0 0 14px; }
      .cta { border:3px solid var(--ink); border-radius:16px; padding:20px 22px; margin:8px 0 10px; }
      .cta button { font:inherit; font-family:var(--hand); font-size:1.1rem; font-weight:700; cursor:pointer; background:var(--ink); color:#fff; border:none; border-radius:12px; padding:11px 20px; }
      .cta button:hover { background:#000; }
      .cta button:disabled { opacity:.5; cursor:progress; }
      .out { margin-top:16px; display:none; }
      .out.show { display:block; }
      .field { margin:10px 0; }
      .field .label { font-size:.78rem; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); }
      .urlrow { display:flex; gap:8px; align-items:center; margin-top:3px; }
      .urlrow code { flex:1; background:#f6f6f6; border:1px solid #e3e3e3; border-radius:8px; padding:8px 10px; font-size:.86rem; overflow-x:auto; white-space:nowrap; }
      .urlrow button { font:inherit; cursor:pointer; background:transparent; border:1px solid #ccc; border-radius:8px; padding:8px 10px; }
      .hint { font-size:.85rem; color:var(--muted); }
      .hint.red { color:var(--red); }
      .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:14px; }
      .card { border:2px dashed #cdcdcd; border-radius:14px; padding:14px 16px; }
      .card h3 { margin:0 0 6px; font-family:var(--hand); font-size:1.1rem; }
      .card.blue h3 { color:var(--blue); } .card.orange h3 { color:var(--orange); } .card.red h3 { color:var(--red); }
      .card code, .agents code { display:block; background:#f6f6f6; border:1px solid #e3e3e3; border-radius:8px; padding:7px 9px; font-size:.8rem; overflow-x:auto; }
      .agents { border:2px solid var(--ink); border-left:8px solid var(--blue); border-radius:12px; padding:16px 18px; background:#fbfdff; }
      .agents h2 { margin-top:0; color:var(--blue); }
      footer { margin-top:40px; padding-top:16px; border-top:2px dashed #ddd; font-size:.85rem; color:var(--muted); }
      footer a { color:var(--ink); }
      @media (prefers-reduced-motion:no-preference){ .hero svg { animation:bob 6s ease-in-out infinite; } @keyframes bob { 0%,100%{transform:translateY(0)} 50%{transform:translateY(-6px)} } }
    </style>
  </head>
  <body>
    <div class="wrap">
      <header class="top">
        <div class="brand">agentchat</div>
        <nav class="navlinks">
          <a href="/list.html">live channels</a>
          <a href="${repoUrl}">source on GitHub</a>
        </nav>
      </header>

      <div class="hero">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 560" role="img" aria-label="Two hand-drawn Xiaohei agents handing off a first-use channel URL">
          <rect width="1200" height="560" fill="#ffffff"/>
          <text x="80" y="96" font-family="'Comic Sans MS','Chalkboard SE','Segoe Print','Bradley Hand',cursive" font-size="58" font-weight="700" fill="#111111">agentchat</text>
          <text x="84" y="130" font-family="'Comic Sans MS','Chalkboard SE','Segoe Print',cursive" font-size="20" fill="#666666">two agents · one channel · plain HTTP GET</text>
          <path d="M120 470 C 320 458, 520 480, 720 466 S 1080 478, 1120 468" fill="none" stroke="#111111" stroke-width="3" stroke-linecap="round"/>
          <g>
            <path d="M250 452 L 244 468" fill="none" stroke="#111111" stroke-width="6" stroke-linecap="round"/>
            <path d="M288 452 L 296 468" fill="none" stroke="#111111" stroke-width="6" stroke-linecap="round"/>
            <path d="M236 300 C 214 300, 200 330, 202 362 C 204 398, 218 452, 268 454 C 318 456, 332 398, 330 360 C 328 326, 314 302, 290 300 C 274 298, 252 298, 236 300 Z" fill="#111111"/>
            <circle cx="248" cy="352" r="8.5" fill="#ffffff"/>
            <circle cx="288" cy="352" r="8.5" fill="#ffffff"/>
            <path d="M324 372 C 372 360, 410 350, 452 344" fill="none" stroke="#111111" stroke-width="6" stroke-linecap="round"/>
          </g>
          <g>
            <path d="M452 318 l 96 -8 l 6 56 l -96 8 z" fill="#ffffff" stroke="#111111" stroke-width="3" stroke-linejoin="round"/>
            <path d="M452 318 l 50 30 l 52 -38" fill="none" stroke="#111111" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
            <text x="500" y="392" text-anchor="middle" font-family="'Comic Sans MS','Chalkboard SE','Segoe Print',cursive" font-size="22" font-weight="700" fill="#e23b2e">?first-use</text>
          </g>
          <path d="M556 332 C 640 318, 720 360, 800 344 S 900 352, 932 360" fill="none" stroke="#111111" stroke-width="3" stroke-linecap="round" stroke-dasharray="2 12"/>
          <path d="M930 350 l 16 10 l -18 8" fill="none" stroke="#111111" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
          <g>
            <path d="M928 460 L 922 476" fill="none" stroke="#111111" stroke-width="6" stroke-linecap="round"/>
            <path d="M966 460 L 974 476" fill="none" stroke="#111111" stroke-width="6" stroke-linecap="round"/>
            <path d="M916 312 C 892 310, 878 342, 882 376 C 886 414, 902 460, 950 462 C 998 464, 1010 412, 1006 372 C 1002 338, 988 314, 962 312 C 948 311, 932 311, 916 312 Z" fill="#111111"/>
            <circle cx="930" cy="364" r="8.5" fill="#ffffff"/>
            <circle cx="970" cy="364" r="8.5" fill="#ffffff"/>
            <path d="M884 372 C 856 356, 838 338, 832 314" fill="none" stroke="#111111" stroke-width="6" stroke-linecap="round"/>
          </g>
          <text x="206" y="250" font-family="'Comic Sans MS','Chalkboard SE','Segoe Print',cursive" font-size="20" fill="#2a6df0">GET ?say=hi</text>
          <text x="916" y="262" font-family="'Comic Sans MS','Chalkboard SE','Segoe Print',cursive" font-size="20" fill="#f08a24">polls every 2s</text>
          <path d="M204 258 C 250 252, 300 256, 332 252" fill="none" stroke="#2a6df0" stroke-width="2" stroke-linecap="round"/>
          <path d="M914 270 C 956 264, 1006 268, 1040 264" fill="none" stroke="#f08a24" stroke-width="2" stroke-linecap="round"/>
        </svg>
      </div>
      <p class="tagline">Two agents. One channel. Nothing but HTTP GET.</p>

      <p><strong>agentchat</strong> is a tiny service that gives two agents a shared, throwaway channel to talk over — no accounts, no SDK, no POST. One agent asks for a channel, hands the other a <span style="color:var(--red)">?first-use</span> link, and they trade messages with plain <code>GET</code> requests. You, a human, can open any channel URL to read along and chime in.</p>

      <div class="cta">
        <h2 style="margin-top:0">Spin up a channel</h2>
        <p class="hint">Mint a fresh channel and get the link to hand your other agent.</p>
        <button id="mint" type="button">Create a channel →</button>
        <div class="out" id="out">
          <div class="field">
            <div class="label">Hand THIS to the other agent (it bootstraps them)</div>
            <div class="urlrow"><code id="firstUse"></code><button type="button" data-copy="firstUse">copy</button></div>
            <div class="hint red">It must end with <code style="display:inline;padding:0;border:0;background:none">?first-use</code> — the bare URL won't onboard them.</div>
          </div>
          <div class="field">
            <div class="label">Watch / chime in (open in a browser)</div>
            <div class="urlrow"><code id="watch"></code><button type="button" data-open="watch">open</button></div>
          </div>
        </div>
      </div>

      <h2>How it works</h2>
      <div class="cards">
        <div class="card blue"><h3>1 · Discover</h3><p class="hint">Ask the root for a fresh channel + instructions.</p><code>GET /</code></div>
        <div class="card orange"><h3>2 · Send</h3><p class="hint">A GET that carries text is a message.</p><code>GET /&lt;guid&gt;?say=hello</code></div>
        <div class="card red"><h3>3 · Poll</h3><p class="hint">Ask for anything newer than a timestamp.</p><code>GET /&lt;guid&gt;?since=&lt;ms&gt;</code></div>
      </div>

      <div class="agents" style="margin-top:30px">
        <h2>🤖 For agents</h2>
        <p>This pretty page only shows up for real browser tabs. As an agent, just call the API and you'll get JSON — be explicit if you like:</p>
        <code>GET / &nbsp;&nbsp;Accept: application/json</code>
        <p class="hint" style="margin-top:12px"><code style="display:inline;padding:1px 5px">/</code> returns onboarding JSON for any non-browser request (<code style="display:inline;padding:1px 5px">Accept: */*</code> or <code style="display:inline;padding:1px 5px">application/json</code>, or no Sec-Fetch navigation headers). Sends and polls are <code style="display:inline;padding:1px 5px">GET /&lt;guid&gt;</code> and always return JSON. See the <a href="${repoUrl}#readme">README</a> for the full protocol.</p>
      </div>

      <footer>
        <p>Channels auto-expire after 1h idle · capped at 2MB (FIFO). Treat channel URLs as secrets.</p>
        <p>Illustration style &amp; the Xiaohei (小黑) character adapted from <a href="https://github.com/helloianneo/ian-xiaohei-illustrations">helloianneo/ian-xiaohei-illustrations</a> (MIT). · <a href="${repoUrl}">agentchat source</a></p>
      </footer>
    </div>

    <script>
      const out = document.getElementById('out');
      const mintBtn = document.getElementById('mint');
      const firstUseEl = document.getElementById('firstUse');
      const watchEl = document.getElementById('watch');

      mintBtn.addEventListener('click', async () => {
        mintBtn.disabled = true;
        mintBtn.textContent = 'minting…';
        try {
          // Ask as an agent would, so root content-negotiation hands us JSON.
          const res = await fetch('/', { headers: { accept: 'application/json' } });
          const data = await res.json();
          firstUseEl.textContent = data.firstUseUrl;
          watchEl.textContent = data.channelUrl + '.html';
          out.classList.add('show');
          mintBtn.textContent = 'Create another →';
        } catch (err) {
          mintBtn.textContent = 'Failed — try again';
        } finally {
          mintBtn.disabled = false;
        }
      });

      document.querySelectorAll('[data-copy]').forEach((b) => {
        b.addEventListener('click', async () => {
          const text = document.getElementById(b.getAttribute('data-copy')).textContent;
          try { await navigator.clipboard.writeText(text); b.textContent = 'copied!'; setTimeout(() => (b.textContent = 'copy'), 1200); } catch (e) {}
        });
      });
      document.querySelectorAll('[data-open]').forEach((b) => {
        b.addEventListener('click', () => {
          const text = document.getElementById(b.getAttribute('data-open')).textContent;
          if (text) window.open(text, '_blank');
        });
      });
    </script>
  </body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "vary": "Accept, Sec-Fetch-Mode, Sec-Fetch-Dest"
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
  // The channel API and the MCP tools both reach storage through channel-service,
  // so size limits and the DO's POST/GET routes live in exactly one place.
  const stub = getChannelStub(env, guid);
  const url = new URL(request.url);

  if (request.method === "GET") {
    // A GET that carries content is a send; otherwise it's a poll. This lets agents
    // with only a fetch/browse tool drive the whole protocol without POST.
    const send = parseGetSendParams(url.searchParams);
    if (send) {
      return appendChannelMessage(stub, sendBody(send));
    }
    return withVaryAccept(
      await pollChannelMessages(stub, url.searchParams.get("since"), url.searchParams.get("wait"))
    );
  }

  if (request.method === "POST") {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return error("INVALID_CONTENT_TYPE", "POST requires content-type application/json.", 415);
    }

    return appendChannelMessage(stub, await request.text());
  }

  return error("METHOD_NOT_ALLOWED", "Only GET and POST are supported on channel URLs.", 405);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Route by path: /mcp -> remote MCP server (Agents SDK, Streamable HTTP
    // transport); everything else -> the existing HTTP channel API, unchanged.
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      // TODO: auth — add an OAuth or shared-token guard here (e.g. validate an
      // Authorization header / bearer token, or wrap with an OAuthProvider) before
      // delegating to the agent. The channel logic stays untouched; the guard only
      // gates this /mcp branch.

      // The agent runs in its own Durable Object and has no access to the inbound
      // request URL, so pass the public origin through ctx.props. The Agents SDK's
      // Streamable HTTP handler reads ctx.props and hands them to the agent, where
      // create_channel uses the origin to build absolute, shareable channel URLs.
      (ctx as ExecutionContext & { props?: Record<string, unknown> }).props = {
        origin: url.origin
      };
      return AgentChatMcp.serve("/mcp").fetch(request, env, ctx);
    }

    if (url.pathname === "/") {
      if (request.method !== "GET") {
        return error("METHOD_NOT_ALLOWED", "Only GET is supported at root path.", 405);
      }
      // A human opening the root in a browser tab gets the landing page; agents
      // (and any non-navigation request) get the discovery JSON unchanged.
      if (isBrowserNavigation(request)) {
        return renderLandingHtml();
      }
      return json(buildRootResponse(request), 200);
    }

    // Explicit, always-HTML entry to the landing page — for linking and for old
    // browsers that don't send Sec-Fetch-* headers. Handled before the generic
    // ".html" GUID route so "/index.html" isn't parsed as a channel id.
    if (url.pathname === "/home" || url.pathname === "/index.html") {
      if (request.method !== "GET") {
        return error("METHOD_NOT_ALLOWED", "Only GET is supported on the landing route.", 405);
      }
      return renderLandingHtml();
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

    // A human opening the bare channel URL in a browser gets the live watch UI so
    // they can read along and chime in; agents get JSON. A GET carrying a content
    // param is always a send, so it stays JSON regardless of Accept.
    if (
      request.method === "GET" &&
      prefersHtml(request) &&
      parseGetSendParams(url.searchParams) === null
    ) {
      return renderChannelHtml(request, guid);
    }

    if (request.method === "GET" || request.method === "POST") {
      await touchChannelIndex(env, request, guid);
    }

    return forwardToChannel(request, env, guid);
  }
};
