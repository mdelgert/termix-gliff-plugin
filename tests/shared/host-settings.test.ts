import { describe, expect, it } from "vitest";
import {
  ENABLE_KEY,
  LOW_BANDWIDTH_KEY,
  PLUGIN_ID,
  VIDEO_CHOICES,
  VIDEO_KEY,
  gliffEnabled,
  hostSessionOptions,
  hostSettingsOf,
  mergeSessionOptions,
  readHostSettings,
} from "../../src/shared/gliff/host-settings";
import manifest from "../../manifest.json";

describe("host settings", () => {
  it("defaults to off, auto video, normal bandwidth", () => {
    for (const raw of [undefined, null, 3, "x", [], {}]) {
      expect(readHostSettings(raw)).toEqual({
        enabled: false,
        video: "auto",
        lowBandwidth: false,
      });
    }
  });

  it("reads stored values and drops anything unexpected", () => {
    expect(
      readHostSettings({ enableGliff: true, video: "cpu", lowBandwidth: true }),
    ).toEqual({ enabled: true, video: "cpu", lowBandwidth: true });
    expect(
      readHostSettings({ enableGliff: "true", video: "GPU", lowBandwidth: 1 }),
    ).toEqual({ enabled: false, video: "auto", lowBandwidth: false });
  });

  it("reads a host record's own pluginSettings", () => {
    const host = {
      id: "7",
      pluginSettings: { gliff: { enableGliff: true, video: "gpu" } },
    };
    expect(gliffEnabled(host)).toBe(true);
    expect(hostSettingsOf(host).video).toBe("gpu");
    expect(gliffEnabled({ id: "7" })).toBe(false);
    expect(
      gliffEnabled({ pluginSettings: { docker: { enableGliff: true } } }),
    ).toBe(false);
    expect(gliffEnabled(null)).toBe(false);
  });

  it("turns settings into session options only while enabled", () => {
    expect(
      hostSessionOptions({ enabled: false, video: "cpu", lowBandwidth: true }),
    ).toEqual({});
    expect(
      hostSessionOptions({ enabled: true, video: "auto", lowBandwidth: false }),
    ).toEqual({});
    expect(
      hostSessionOptions({ enabled: true, video: "cpu", lowBandwidth: true }),
    ).toEqual({ video: "cpu", lowBandwidth: true });
  });

  it("lets browser options win", () => {
    expect(
      mergeSessionOptions(
        { video: "cpu", lowBandwidth: true },
        { video: "gpu" },
      ),
    ).toEqual({ video: "gpu", lowBandwidth: true });
  });

  it("matches the manifest's host settings section", () => {
    const host = manifest.contributes.settings.host;
    expect(PLUGIN_ID).toBe(manifest.id);
    expect(host.enableKey).toBe(ENABLE_KEY);
    const fields = Object.fromEntries(host.fields.map((f) => [f.key, f]));
    expect(Object.keys(fields).sort()).toEqual(
      [LOW_BANDWIDTH_KEY, VIDEO_KEY].sort(),
    );
    expect(fields[VIDEO_KEY]!.options!.map((o) => o.value)).toEqual([
      ...VIDEO_CHOICES,
    ]);
    expect(fields[VIDEO_KEY]!.default).toBe("auto");
    expect(fields[LOW_BANDWIDTH_KEY]!.default).toBe(false);
    for (const field of host.fields) expect(field.requires).toBe(ENABLE_KEY);
  });
});
