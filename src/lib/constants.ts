export const MAX_CHANNEL_BYTES = 2 * 1024 * 1024;
export const INACTIVITY_TTL_MS = 60 * 60 * 1000;
export const MAX_REQUEST_BYTES = 512 * 1024;

// Long-poll bounds. A poll may ask to block until a message arrives; the DO
// clamps the requested wait to MAX_WAIT_MS so a client can't pin a connection
// open longer than is safe under Cloudflare's limits and typical read timeouts.
export const MAX_WAIT_MS = 25_000;
