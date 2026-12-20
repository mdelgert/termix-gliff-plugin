/**
 * Reconnect policy. No DOM imports.
 *
 * Never reconnect after a fatal gliff error (codes 1-255), after the remote
 * user ended the session (257), or after a refusal that retrying cannot fix
 * (permission, host, host key, missing server).
 */

import type {
  GliffErrorClass,
  RelayErrorCode,
  SessionState,
} from "../../shared/gliff/types.js";

export const MAX_RECONNECT_ATTEMPTS = 5;
const BASE_MS = 1000;
const MAX_MS = 30_000;

/** Delay before attempt `attempt` (1-based): 1 s, 2 s, 4 s ... up to 30 s, with jitter. */
export function reconnectDelay(
  attempt: number,
  random: () => number = Math.random,
): number {
  const exp = Math.min(MAX_MS, BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(exp * (0.75 + random() * 0.5));
}

const RETRYABLE_RELAY: ReadonlySet<RelayErrorCode> = new Set([
  "server_exited",
  "ssh_failed",
  "internal",
]);

/** Whether a relay error may clear up by itself. */
export function relayErrorRetryable(code: RelayErrorCode): boolean {
  return RETRYABLE_RELAY.has(code);
}

/** Whether a gliff `Error` class allows an automatic reconnect. */
export function gliffClassRetryable(cls: GliffErrorClass): boolean {
  return cls === "retry";
}

/** Whether to reconnect after the session ended in `error`. */
export function errorRetryable(error: SessionState["error"]): boolean {
  if (!error) return false;
  if (error.source === "relay") return relayErrorRetryable(error.code);
  if (error.source === "gliff") return gliffClassRetryable(error.class);
  return false;
}
