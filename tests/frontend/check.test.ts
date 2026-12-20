import { describe, expect, it } from "vitest";
import {
  errorMessage,
  resultMessage,
  serverCheckPath,
} from "../../src/frontend/check";
import locales from "../../locales/en.json";

function keyExists(key: string): boolean {
  let node: unknown = locales;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || !(part in node))
      return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string";
}

describe("check messages", () => {
  it("builds the route path", () => {
    expect(serverCheckPath(12)).toBe("/hosts/12/server");
  });

  it("maps every result to a locale key", () => {
    for (const result of [
      { installed: false },
      { installed: true, path: "/usr/bin/gliff-server" },
      { installed: true, path: "/usr/bin/gliff-server", version: "x" },
    ]) {
      expect(keyExists(resultMessage(result).key)).toBe(true);
    }
  });

  it("maps every route error, 403 and unknown failures to a locale key", () => {
    const codes = [
      "bad_request",
      "host_not_found",
      "host_key_unverified",
      "host_key_changed",
      "timeout",
      "ssh_failed",
    ];
    for (const error of codes) {
      const msg = errorMessage({
        response: { status: 500, data: { error, message: "m" } },
      });
      expect(msg.key).toBe(`check.errors.${error}`);
      expect(keyExists(msg.key)).toBe(true);
    }
    expect(
      errorMessage({ response: { status: 403, data: { error: "x" } } }).key,
    ).toBe("check.errors.forbidden");
    expect(errorMessage(new Error("network")).key).toBe("check.errors.unknown");
  });
});
