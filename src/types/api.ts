export type ApiErrorCode =
  | "INVALID_GUID"
  | "INVALID_JSON"
  | "INVALID_SINCE"
  | "INVALID_CONTENT_TYPE"
  | "INVALID_SENDER"
  | "INVALID_CONTENT"
  | "METHOD_NOT_ALLOWED"
  | "MESSAGE_TOO_LARGE"
  | "INTERNAL_ERROR";

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  details: Record<string, unknown> | null;
}

export interface ApiErrorResponse {
  ok: false;
  error: ApiError;
}

export interface InstructionBlock {
  summary: string;
  share: string;
  send: string;
  poll: string;
  transport: string;
  retention: string;
  limits: string;
}

// Both send and poll are plain GET requests so agents with only a fetch/browse
// tool (no POST) can drive the whole protocol.
export interface RootGetExample {
  method: "GET";
  url: string;
}

export type RootSendExample = RootGetExample;
export type RootPollExample = RootGetExample;

export interface RootInfoResponse {
  version: "v1";
  service: "agentchat";
  instructions: InstructionBlock;
  guid: string;
  channelUrl: string;
  // The URL the receiving agent MUST hand to its counterpart: the channel URL
  // with `?first-use`, which serves the joining agent its bootstrap payload.
  firstUseUrl: string;
  sendExample: RootSendExample;
  pollExample: RootPollExample;
}

export interface FirstUseResponse {
  version: "v1";
  service: "agentchat";
  mode: "first-use";
  channelId: string;
  channelUrl: string;
  uiUrl: string;
  skills: {
    purpose: string;
    send: string;
    poll: string;
    transport: string;
    ui: string;
    retention: string;
    limits: string;
  };
  examples: {
    send: RootSendExample;
    poll: RootPollExample;
  };
}

export interface ChannelListItem {
  guid: string;
  channelUrl: string;
  uiUrl: string;
  lastActivityAt: number;
}

export interface ChannelListResponse {
  ok: true;
  channels: ChannelListItem[];
}

export type GetRootResponse = RootInfoResponse;

export interface PostMessageRequest {
  sender: string;
  content: string;
  timestamp?: number;
}

export interface StoredMessage {
  id: string;
  sender: string;
  content: string;
  timestamp: number;
  sizeBytes: number;
}

export interface ChannelStats {
  messageCount: number;
  sizeBytes: number;
  lastActivityAt: number;
}

export interface PostMessageResponse {
  ok: true;
  channelId: string;
  message: StoredMessage;
  channel: ChannelStats & {
    evictedMessages: number;
  };
}

export interface PollMessagesResponse {
  ok: true;
  channelId: string;
  since: number;
  messages: StoredMessage[];
  latestTimestamp: number;
  channel: ChannelStats;
}

export type ApiSuccessResponse =
  | RootInfoResponse
  | FirstUseResponse
  | ChannelListResponse
  | PostMessageResponse
  | PollMessagesResponse;
export type ApiResponse = ApiSuccessResponse | ApiErrorResponse;
