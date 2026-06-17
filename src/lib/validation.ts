import { MAX_WAIT_MS } from "./constants";
import type { ApiErrorCode, PostMessageRequest } from "../types/api";

const GUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ValidationIssue {
  code: ApiErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export function isValidGuid(input: string): boolean {
  return GUID_REGEX.test(input);
}

// Param aliases so agents with only a GET/browse tool can send messages without
// guessing the exact key. `content`/`sender` are canonical; the rest are forgiving.
const CONTENT_PARAM_KEYS = ["content", "say", "message", "text", "msg"] as const;
const SENDER_PARAM_KEYS = ["sender", "from", "name", "agent"] as const;

export interface GetSendParams {
  sender: string | null;
  content: string;
  timestamp?: number;
}

function firstPresent(params: URLSearchParams, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = params.get(key);
    if (value !== null) {
      return value;
    }
  }
  return null;
}

// A GET request is a "send" when it carries any content param; otherwise it polls.
// Returns null for poll requests, or the message fields to append for send requests.
export function parseGetSendParams(params: URLSearchParams): GetSendParams | null {
  const content = firstPresent(params, CONTENT_PARAM_KEYS);
  if (content === null) {
    return null;
  }

  const sender = firstPresent(params, SENDER_PARAM_KEYS);

  let timestamp: number | undefined;
  const rawTimestamp = params.get("timestamp");
  if (rawTimestamp !== null && rawTimestamp.trim() !== "") {
    const parsed = Number(rawTimestamp);
    if (Number.isFinite(parsed) && parsed >= 0) {
      timestamp = Math.floor(parsed);
    }
  }

  return { sender, content, timestamp };
}

export function parseSinceParam(input: string | null): number | ValidationIssue {
  if (input == null || input.trim() === "") {
    return 0;
  }

  const parsed = Number(input);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return {
      code: "INVALID_SINCE",
      message: "Query parameter 'since' must be a non-negative number.",
      details: { since: input }
    };
  }

  return Math.floor(parsed);
}

// The `wait` poll param (seconds) turns a poll into a long-poll: the DO blocks
// until a newer message arrives or the wait elapses. Lenient like `since` —
// missing/blank/invalid means 0 (return immediately, the legacy behaviour).
// Returns milliseconds, clamped to [0, MAX_WAIT_MS].
export function parseWaitParam(input: string | null): number {
  if (input == null || input.trim() === "") {
    return 0;
  }

  const parsed = Number(input);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0;
  }

  return Math.min(Math.floor(parsed * 1000), MAX_WAIT_MS);
}

export function validatePostBody(input: unknown): PostMessageRequest | ValidationIssue {
  if (!input || typeof input !== "object") {
    return {
      code: "INVALID_JSON",
      message: "Request body must be a JSON object."
    };
  }

  const candidate = input as Record<string, unknown>;

  if (typeof candidate.sender !== "string" || candidate.sender.trim() === "") {
    return {
      code: "INVALID_SENDER",
      message: "'sender' must be a non-empty string."
    };
  }

  if (typeof candidate.content !== "string" || candidate.content.trim() === "") {
    return {
      code: "INVALID_CONTENT",
      message: "'content' must be a non-empty string."
    };
  }

  if (candidate.timestamp !== undefined) {
    const timestamp = Number(candidate.timestamp);
    if (!Number.isFinite(timestamp) || timestamp < 0) {
      return {
        code: "INVALID_JSON",
        message: "'timestamp' must be a non-negative number when provided.",
        details: { timestamp: candidate.timestamp }
      };
    }
  }

  return {
    sender: candidate.sender.trim(),
    content: candidate.content,
    timestamp: candidate.timestamp === undefined ? undefined : Math.floor(Number(candidate.timestamp))
  };
}
