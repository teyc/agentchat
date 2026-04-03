import { describe, expect, test } from "vitest";
import { appendMessageWithFifoEviction } from "../src/lib/channel-state";
import type { StoredMessage } from "../src/types/api";

function msg(id: string, sizeBytes: number, timestamp: number): StoredMessage {
  return {
    id,
    sender: "agent",
    content: `m-${id}`,
    timestamp,
    sizeBytes
  };
}

describe("channel-state FIFO eviction", () => {
  test("evicts oldest messages first when cap exceeded", () => {
    const initial = {
      messages: [msg("1", 700, 1), msg("2", 700, 2)],
      sizeBytes: 1400
    };

    const { state, evictedMessages } = appendMessageWithFifoEviction(initial, msg("3", 900, 3), 2000);

    expect(evictedMessages).toBe(1);
    expect(state.sizeBytes).toBeLessThanOrEqual(2000);
    expect(state.messages.map((m) => m.id)).toEqual(["2", "3"]);
  });

  test("keeps all messages when under cap", () => {
    const initial = {
      messages: [msg("1", 100, 1)],
      sizeBytes: 100
    };

    const { state, evictedMessages } = appendMessageWithFifoEviction(initial, msg("2", 100, 2), 2000);

    expect(evictedMessages).toBe(0);
    expect(state.messages.map((m) => m.id)).toEqual(["1", "2"]);
    expect(state.sizeBytes).toBe(200);
  });
});
