/**
 * Maps session errors to locale keys. No DOM imports. Host key messages are
 * shown as core sent them (the locale value is just `{{message}}`).
 */

import {
  ERROR_ENDED_BY_HOST,
  ERROR_NO_CHROMA,
  ERROR_NO_CODEC,
  ERROR_SETUP,
  ERROR_VERSION,
  type SessionState,
} from "../../shared/gliff/types.js";

export interface ErrorText {
  key: string;
  values: Record<string, string>;
}

/** `message` of the decoder error for a browser with no WebCodecs. */
export const NO_WEBCODECS = "WebCodecs";

const RELAY_KEYS = new Set([
  "bad_request",
  "forbidden",
  "host_not_found",
  "data_locked",
  "host_key_unverified",
  "host_key_changed",
  "ssh_failed",
  "server_missing",
  "server_exited",
  "bad_frame",
  "too_many_sessions",
  "internal",
]);

/** The locale key (under `session.errors`) and values for a session error. */
export function errorText(
  error: NonNullable<SessionState["error"]>,
): ErrorText {
  const message = error.message ?? "";
  if (error.source === "relay") {
    return {
      key: RELAY_KEYS.has(error.code)
        ? `session.errors.${error.code}`
        : "session.errors.unknown",
      values: { message },
    };
  }
  if (error.source === "decoder") {
    if (message === NO_WEBCODECS) {
      return { key: "session.errors.noWebCodecs", values: { message } };
    }
    return { key: "session.errors.decoder", values: { message } };
  }
  switch (error.code) {
    case ERROR_VERSION:
      return { key: "session.errors.version", values: { message } };
    case ERROR_NO_CHROMA:
      return { key: "session.errors.noChroma", values: { message } };
    case ERROR_NO_CODEC:
      return { key: "session.errors.noCodec", values: { message } };
    case ERROR_SETUP:
      return { key: "session.errors.setup", values: { message } };
    case ERROR_ENDED_BY_HOST:
      return { key: "session.errors.endedByHost", values: { message } };
    default:
      return { key: "session.errors.gliff", values: { message } };
  }
}
