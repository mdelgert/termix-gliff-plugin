import { describe, expect, it } from "vitest";
import {
  ERROR_ENDED_BY_HOST,
  ERROR_NO_CHROMA,
  ERROR_NO_CODEC,
  ERROR_SETUP,
  ERROR_VERSION,
  type RelayErrorCode,
  type SessionState,
} from "../../../src/shared/gliff/types";
import {
  MAX_RECONNECT_ATTEMPTS,
  errorRetryable,
  reconnectDelay,
  relayErrorRetryable,
} from "../../../src/frontend/player/backoff";
import { NO_WEBCODECS, errorText } from "../../../src/frontend/player/errors";
import locales from "../../../locales/en.json";

function keyExists(key: string): boolean {
  let node: unknown = locales;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || !(part in node))
      return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string";
}

const RELAY_CODES: RelayErrorCode[] = [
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
];

describe("reconnect backoff", () => {
  it("doubles from 1 s up to 30 s, with +-25% jitter", () => {
    const mid = () => 0.5;
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => reconnectDelay(n, mid))).toEqual(
      [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000],
    );
    expect(reconnectDelay(1, () => 0)).toBe(750);
    expect(reconnectDelay(1, () => 1)).toBe(1250);
    expect(MAX_RECONNECT_ATTEMPTS).toBeGreaterThan(0);
  });

  it("never retries a fatal gliff code (1-255) or an ended session (257)", () => {
    const gliff = (
      code: number,
      cls: "fatal" | "retry" | "ended-by-host" | "unknown",
    ) =>
      ({
        source: "gliff",
        code,
        class: cls,
        message: "",
      }) as SessionState["error"];
    for (const code of [
      ERROR_VERSION,
      ERROR_NO_CHROMA,
      ERROR_NO_CODEC,
      42,
      255,
    ]) {
      expect(errorRetryable(gliff(code, "fatal"))).toBe(false);
    }
    expect(errorRetryable(gliff(ERROR_ENDED_BY_HOST, "ended-by-host"))).toBe(
      false,
    );
    expect(errorRetryable(gliff(999, "unknown"))).toBe(false);
    expect(errorRetryable(gliff(ERROR_SETUP, "retry"))).toBe(true);
  });

  it("retries only transient relay errors", () => {
    const retryable = RELAY_CODES.filter(relayErrorRetryable);
    expect(retryable.sort()).toEqual([
      "internal",
      "server_exited",
      "ssh_failed",
    ]);
    for (const code of [
      "host_key_unverified",
      "host_key_changed",
      "forbidden",
      "server_missing",
    ] as const) {
      expect(errorRetryable({ source: "relay", code, message: "" })).toBe(
        false,
      );
    }
    expect(errorRetryable({ source: "decoder", message: "x" })).toBe(false);
    expect(errorRetryable(undefined)).toBe(false);
  });
});

describe("error text", () => {
  it("has a locale string for every relay code", () => {
    for (const code of RELAY_CODES) {
      const { key } = errorText({ source: "relay", code, message: "m" });
      expect(key).toBe(`session.errors.${code}`);
      expect(keyExists(key)).toBe(true);
    }
    expect(
      keyExists(
        errorText({ source: "relay", code: "nope" as never, message: "" }).key,
      ),
    ).toBe(true);
  });

  it("has a locale string for every gliff code and decoder error", () => {
    const keys = [
      ERROR_VERSION,
      ERROR_NO_CHROMA,
      ERROR_NO_CODEC,
      ERROR_SETUP,
      ERROR_ENDED_BY_HOST,
      77,
    ].map(
      (code) =>
        errorText({ source: "gliff", code, class: "fatal", message: "m" }).key,
    );
    expect(keys).toEqual([
      "session.errors.version",
      "session.errors.noChroma",
      "session.errors.noCodec",
      "session.errors.setup",
      "session.errors.endedByHost",
      "session.errors.gliff",
    ]);
    for (const key of keys) expect(keyExists(key)).toBe(true);
    expect(errorText({ source: "decoder", message: "avc1.640028" }).key).toBe(
      "session.errors.decoder",
    );
    expect(errorText({ source: "decoder", message: NO_WEBCODECS }).key).toBe(
      "session.errors.noWebCodecs",
    );
    expect(keyExists("session.errors.decoder")).toBe(true);
    expect(keyExists("session.errors.noWebCodecs")).toBe(true);
  });

  it("shows host key messages exactly as core sent them", () => {
    expect(locales.session.errors.host_key_unverified).toBe("{{message}}");
    expect(locales.session.errors.host_key_changed).toBe("{{message}}");
    const text = errorText({
      source: "relay",
      code: "host_key_changed",
      message: "The host key for desk changed.",
    });
    expect(text.values.message).toBe("The host key for desk changed.");
  });
});
