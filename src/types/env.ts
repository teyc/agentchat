export interface DOId {
  toString(): string;
}

export interface DOStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
}

export interface DOState {
  id: DOId;
  storage: DOStorage;
}

export interface DOStub {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface DONamespace {
  idFromName(name: string): DOId;
  get(id: DOId): DOStub;
}

export interface Env {
  CHAT_CHANNEL: DONamespace;
  CHANNEL_INDEX: DONamespace;
}
