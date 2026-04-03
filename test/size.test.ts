import { describe, expect, test } from "vitest";
import { computeIncomingMessageSizeBytes, computeStoredMessageSizeBytes } from "../src/lib/size";

describe("size helpers", () => {
  test("computes deterministic sizes", () => {
    const incoming = computeIncomingMessageSizeBytes({
      sender: "agent-a",
      content: "hello",
      timestamp: 1
    });

    const stored = computeStoredMessageSizeBytes({
      id: "id-1",
      sender: "agent-a",
      content: "hello",
      timestamp: 1
    });

    expect(incoming).toBeGreaterThan(0);
    expect(stored).toBeGreaterThan(0);
    expect(stored).toBeGreaterThanOrEqual(incoming);
  });
});
