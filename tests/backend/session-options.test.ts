import { describe, expect, it } from "vitest";
import {
  BadRequestError,
  buildServerCommand,
  parseRelayOpen,
  parseSessionOptions,
} from "../../src/backend/session-options.js";

describe("parseSessionOptions", () => {
  it("takes no options", () => {
    expect(parseSessionOptions(undefined)).toEqual({});
    expect(parseSessionOptions(null)).toEqual({});
  });

  it("keeps every allow-listed option", () => {
    expect(
      parseSessionOptions({
        output: "DP-1",
        lowBandwidth: true,
        video: "cpu",
        capture: "shm",
        bitrate: 8_000_000,
      }),
    ).toEqual({
      output: "DP-1",
      lowBandwidth: true,
      video: "cpu",
      capture: "shm",
      bitrate: 8_000_000,
    });
    expect(parseSessionOptions({ headless: true })).toEqual({ headless: true });
  });

  it.each([
    [{ instance: "x" }, /unknown option/],
    [{ renderNode: "/dev/dri/renderD128" }, /unknown option/],
    [{ output: "DP-1; rm -rf /" }, /output/],
    [{ output: "-x" }, /output/],
    [{ output: 5 }, /output/],
    [{ output: "DP-1", headless: true }, /together/],
    [{ headless: "yes" }, /headless/],
    [{ lowBandwidth: 1 }, /lowBandwidth/],
    [{ video: "vulkan" }, /video/],
    [{ capture: "pipewire" }, /capture/],
    [{ bitrate: 99_999 }, /bitrate/],
    [{ bitrate: 200_000_001 }, /bitrate/],
    [{ bitrate: 1.5e6 + 0.5 }, /bitrate/],
    [{ bitrate: "1000000" }, /bitrate/],
    [[], /object/],
    ["x", /object/],
  ])("refuses %j", (raw, message) => {
    expect(() => parseSessionOptions(raw)).toThrow(BadRequestError);
    expect(() => parseSessionOptions(raw)).toThrow(message);
  });

  it("refuses inherited keys like __proto__ tricks as unknown", () => {
    const raw = JSON.parse('{"__proto__": {"x": 1}}');
    expect(() => parseSessionOptions(raw)).toThrow(/unknown option/);
  });
});

describe("parseRelayOpen", () => {
  it("checks the version and host id", () => {
    expect(parseRelayOpen({ type: "open", v: 1, hostId: 7 })).toEqual({
      type: "open",
      v: 1,
      hostId: 7,
      options: {},
    });
    expect(() => parseRelayOpen({ type: "open", v: 2, hostId: 7 })).toThrow(
      /version/,
    );
    for (const hostId of [0, -1, 1.5, "7", null, 2 ** 53]) {
      expect(() => parseRelayOpen({ type: "open", v: 1, hostId })).toThrow(
        /hostId/,
      );
    }
  });
});

describe("buildServerCommand", () => {
  it("runs gliff-server --stdio with no flags by default", () => {
    expect(buildServerCommand({})).toBe("exec 'gliff-server' '--stdio'");
  });

  it("adds each flag, every word shell-quoted", () => {
    expect(
      buildServerCommand({
        output: "HDMI-A-1",
        lowBandwidth: true,
        video: "gpu",
        capture: "dmabuf",
        bitrate: 5_000_000,
      }),
    ).toBe(
      "exec 'gliff-server' '--stdio' '--output' 'HDMI-A-1' '--low-bandwidth' " +
        "'--video' 'gpu' '--capture' 'dmabuf' '--bitrate' '5000000'",
    );
    expect(buildServerCommand({ headless: true, lowBandwidth: false })).toBe(
      "exec 'gliff-server' '--stdio' '--headless'",
    );
  });
});
