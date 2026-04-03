import { describe, expect, test } from "vitest";
import { isValidGuid, parseSinceParam, validatePostBody } from "../src/lib/validation";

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

  test("validates POST body", () => {
    const good = validatePostBody({ sender: "agent-a", content: "hello", timestamp: 1 });
    expect("code" in good).toBe(false);

    const bad = validatePostBody({ sender: "", content: "" });
    expect(typeof bad).toBe("object");
    if ("code" in bad) {
      expect(bad.code).toBe("INVALID_SENDER");
    }
  });
});
