import { describe, expect, it } from "vitest";
import {
  mapSshError,
  parseHostId,
  parseServerCheck,
} from "../../src/backend/server-check.js";

const base = { stderr: "", truncated: false, timedOut: false };

describe("parseServerCheck", () => {
  it("does not count a non-path answer (alias, function) as installed", () => {
    expect(
      parseServerCheck({ ...base, stdout: "gliff-server\n", code: 0 }),
    ).toEqual({ installed: false });
  });

  it("caps an overlong version line", () => {
    const long = "v".repeat(500);
    const out = parseServerCheck({
      ...base,
      stdout: `/usr/bin/gliff-server\n${long}`,
      code: 0,
    });
    expect(out.version).toHaveLength(200);
  });
});

describe("mapSshError", () => {
  it("handles non-Error throws", () => {
    expect(mapSshError("boom")).toEqual({
      status: 502,
      body: { error: "ssh_failed", message: "boom" },
    });
    expect(mapSshError(undefined).body.message).toBe("SSH connection failed");
  });
});

describe("parseHostId", () => {
  it("takes only positive integers", () => {
    expect(parseHostId("42")).toBe(42);
    expect(parseHostId("042")).toBeNull();
    expect(parseHostId(42)).toBeNull();
    expect(parseHostId("99999999999999999")).toBeNull();
  });
});
