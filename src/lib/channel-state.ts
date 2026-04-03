import type { StoredMessage } from "../types/api";

export interface ChannelRuntimeState {
  messages: StoredMessage[];
  sizeBytes: number;
}

export function appendMessageWithFifoEviction(
  state: ChannelRuntimeState,
  message: StoredMessage,
  maxBytes: number
): { state: ChannelRuntimeState; evictedMessages: number } {
  const nextState: ChannelRuntimeState = {
    messages: [...state.messages, message],
    sizeBytes: state.sizeBytes + message.sizeBytes
  };

  let evictedMessages = 0;
  while (nextState.sizeBytes > maxBytes && nextState.messages.length > 0) {
    const oldest = nextState.messages.shift();
    if (!oldest) {
      break;
    }
    nextState.sizeBytes -= oldest.sizeBytes;
    evictedMessages += 1;
  }

  return { state: nextState, evictedMessages };
}
