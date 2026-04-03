import type { PostMessageRequest, StoredMessage } from "../types/api";

const encoder = new TextEncoder();

export function computeStoredMessageSizeBytes(message: Omit<StoredMessage, "sizeBytes">): number {
  return encoder.encode(JSON.stringify(message)).byteLength;
}

export function computeIncomingMessageSizeBytes(message: PostMessageRequest): number {
  return encoder.encode(JSON.stringify(message)).byteLength;
}
