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
