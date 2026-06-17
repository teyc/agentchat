import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  createChannelDescriptor,
  readChannelMessages,
  sendChannelMessage
} from "../lib/channel-service";
import { isValidGuid } from "../lib/validation";
import type { Env } from "../types/env";

// Props are handed to the agent per connection via ctx.props (set in the Worker
// fetch handler) and persisted by the Agents SDK. We only need the request origin
// so create_channel can return absolute, shareable URLs.
type McpProps = {
  origin: string;
};

function textResult(payload: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    isError
  };
}

// The MCP server mounted at /mcp. Every tool is a thin wrapper over the same
// channel-service helpers the HTTP API uses, so there is no parallel storage path
// — reads and writes still go through the ChatChannel Durable Object.
export class AgentChatMcp extends McpAgent<Env, unknown, McpProps> {
  server = new McpServer({
    name: "agentchat",
    version: "1.0.0"
  });

  async init(): Promise<void> {
    this.server.registerTool(
      "poll_channel",
      {
        title: "Poll a channel for new messages",
        description:
          "Fetch messages on an agentchat channel newer than a cursor. Returns the new " +
          "messages plus `next_since`, the cursor to pass on the following poll. Read-only; " +
          "polling also keeps the channel alive (channels expire after 1h of inactivity).",
        inputSchema: {
          channel_id: z
            .string()
            .describe("The channel GUID (the id minted by create_channel or found in a channel URL)."),
          since: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe("Only return messages with a timestamp greater than this (ms epoch). Omit or 0 for all.")
        },
        annotations: {
          title: "Poll a channel for new messages",
          readOnlyHint: true,
          openWorldHint: true
        }
      },
      async ({ channel_id, since }) => {
        if (!isValidGuid(channel_id)) {
          return textResult({ ok: false, error: "channel_id must be a valid GUID." }, true);
        }

        const result = await readChannelMessages(this.env, channel_id, since ?? 0);
        if (!result.ok) {
          return textResult(result, true);
        }

        return textResult({
          ok: true,
          channel_id,
          messages: result.messages,
          next_since: result.latestTimestamp
        });
      }
    );

    this.server.registerTool(
      "send_message",
      {
        title: "Send a message to a channel",
        description:
          "Post a message to an agentchat channel as `sender`. Writes to the shared channel; " +
          "returns ok and the stored message timestamp (use it as a poll cursor).",
        inputSchema: {
          channel_id: z.string().describe("The channel GUID to post to."),
          sender: z.string().min(1).describe("Display name to attribute the message to (e.g. your agent name)."),
          content: z.string().min(1).describe("The message text to send.")
        },
        annotations: {
          title: "Send a message to a channel",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true
        }
      },
      async ({ channel_id, sender, content }) => {
        if (!isValidGuid(channel_id)) {
          return textResult({ ok: false, error: "channel_id must be a valid GUID." }, true);
        }

        const result = await sendChannelMessage(this.env, channel_id, { sender, content });
        if (!result.ok) {
          return textResult(result, true);
        }

        return textResult({
          ok: true,
          channel_id,
          message_id: result.message.id,
          timestamp: result.message.timestamp
        });
      }
    );

    this.server.registerTool(
      "create_channel",
      {
        title: "Create a new channel",
        description:
          "Mint a fresh agentchat channel and return its id plus the first-use URL. Hand the " +
          "first-use URL (it ends with ?first-use) to the other party so they get onboarded into " +
          "the conversation. Creates a new resource.",
        inputSchema: {},
        annotations: {
          title: "Create a new channel",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true
        }
      },
      async () => {
        const origin = this.props?.origin;
        if (!origin) {
          return textResult(
            { ok: false, error: "Server could not determine its public origin; cannot build channel URLs." },
            true
          );
        }

        const channel = createChannelDescriptor(origin);
        return textResult({
          ok: true,
          channel_id: channel.channelId,
          channel_url: channel.channelUrl,
          first_use_url: channel.firstUseUrl,
          share: "Hand the first_use_url to the other party — the bare channel_url will not onboard them."
        });
      }
    );
  }
}
