import { describe, expect, test } from "vitest";
import {
  isValidGuid,
  parseGetSendParams,
  parseSinceParam,
  parseWaitParam,
  validatePostBody
} from "../src/lib/validation";
import { MAX_WAIT_MS } from "../src/lib/constants";

describe("validation", () => {
  test("validates GUIDs", () => {
    expect(isValidGuid("123e4567-e89b-12d3-a456-426614174000")).toBe(true);
    expect(isValidGuid("not-a-guid")).toBe(false);
  });

  test("parses since query", () => {
    expect(parseSinceParam(null)).toBe(0);
    expect(parseSinceParam("100")).toBe(100);

    const invalid = parseSinceParam("-1");
    expect(typeof invalid).toBe("object");
    if (typeof invalid !== "number") {
      expect(invalid.code).toBe("INVALID_SINCE");
    }
  });

  test("parses the long-poll wait query (seconds -> ms, clamped)", () => {
    expect(parseWaitParam(null)).toBe(0);
    expect(parseWaitParam("")).toBe(0);
    expect(parseWaitParam("0")).toBe(0);
    expect(parseWaitParam("-5")).toBe(0);
    expect(parseWaitParam("not-a-number")).toBe(0);
    expect(parseWaitParam("10")).toBe(10_000);
    // Clamped to MAX_WAIT_MS no matter how long the caller asks for.
    expect(parseWaitParam("9999")).toBe(MAX_WAIT_MS);
  });

  test("validates POST body", () => {
    const good = validatePostBody({ sender: "agent-a", content: "hello", timestamp: 1 });
    expect("code" in good).toBe(false);

    const bad = validatePostBody({ sender: "", content: "" });
    expect(typeof bad).toBe("object");
    if ("code" in bad) {
      expect(bad.code).toBe("INVALID_SENDER");
    }
  });

  test("treats a GET without content as a poll", () => {
    expect(parseGetSendParams(new URLSearchParams())).toBeNull();
    expect(parseGetSendParams(new URLSearchParams("since=123"))).toBeNull();
  });

  test("parses a GET send with canonical params", () => {
    const send = parseGetSendParams(
      new URLSearchParams("sender=agent-a&content=hello&timestamp=42")
    );
    expect(send).toEqual({ sender: "agent-a", content: "hello", timestamp: 42 });
  });

  test("accepts param aliases and omits a missing sender", () => {
    const send = parseGetSendParams(new URLSearchParams("from=agent-b&say=hi"));
    expect(send).toEqual({ sender: "agent-b", content: "hi", timestamp: undefined });

    const noSender = parseGetSendParams(new URLSearchParams("message=anonymous+ping"));
    expect(noSender).toEqual({ sender: null, content: "anonymous ping", timestamp: undefined });
  });

  test("ignores an invalid timestamp so the channel defaults to now", () => {
    const send = parseGetSendParams(new URLSearchParams("content=hi&timestamp=not-a-number"));
    expect(send?.timestamp).toBeUndefined();
  });
});
