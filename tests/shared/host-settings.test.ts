import { describe, expect, it } from "vitest";
import {
  ENABLE_KEY,
  KEYBOARD_KEY,
  LOW_BANDWIDTH_KEY,
  OUTPUT_KEY,
  PLUGIN_ID,
  SCREEN_CHOICES,
  SCREEN_KEY,
  VIDEO_CHOICES,
  VIDEO_KEY,
  checkKeyboardLayout,
  checkOutputName,
  gliffEnabled,
  hostSessionOptions,
  hostSettingsOf,
  keymapForLayout,
  mergeSessionOptions,
  readHostSettings,
  screenOptions,
  type GliffHostSettings,
} from "../../src/shared/gliff/host-settings";
import manifest from "../../manifest.json";

const DEFAULTS: GliffHostSettings = {
  enabled: false,
  video: "auto",
  lowBandwidth: false,
  screen: "focused",
  outputName: "",
  keyboardLayout: "",
};

const settings = (over: Partial<GliffHostSettings>): GliffHostSettings => ({
  ...DEFAULTS,
  ...over,
});

describe("host settings", () => {
  it("defaults to off, auto video, normal bandwidth, focused screen", () => {
    for (const raw of [undefined, null, 3, "x", [], {}]) {
      expect(readHostSettings(raw)).toEqual(DEFAULTS);
    }
  });

  it("reads stored values and drops anything unexpected", () => {
    expect(
      readHostSettings({
        enableGliff: true,
        video: "cpu",
        lowBandwidth: true,
        screen: "output",
        outputName: " DP-1 ",
        keyboardLayout: "DE(nodeadkeys)",
      }),
    ).toEqual({
      enabled: true,
      video: "cpu",
      lowBandwidth: true,
      screen: "output",
      outputName: "DP-1",
      keyboardLayout: "de(nodeadkeys)",
    });
    expect(
      readHostSettings({
        enableGliff: "true",
        video: "GPU",
        lowBandwidth: 1,
        screen: "HEADLESS",
        outputName: "DP-1; rm -rf /",
        keyboardLayout: 'us" }; include "evil',
      }),
    ).toEqual(DEFAULTS);
  });

  it("checks monitor names and keyboard layouts strictly", () => {
    expect(checkOutputName("HDMI-A-1")).toBe("HDMI-A-1");
    expect(checkOutputName("auto")).toBe("auto");
    for (const bad of ["", "-x", "a b", "$(id)", "x".repeat(65), 5, null]) {
      expect(checkOutputName(bad)).toBe("");
    }
    expect(checkKeyboardLayout("fr")).toBe("fr");
    expect(checkKeyboardLayout(" US(intl) ")).toBe("us(intl)");
    for (const bad of ["d", "de(", "de()", "de fr", "de+fr", '"', 3]) {
      expect(checkKeyboardLayout(bad)).toBe("");
    }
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

  it("maps a screen choice to session options", () => {
    expect(screenOptions("focused", "DP-1")).toEqual({});
    expect(screenOptions("headless", "DP-1")).toEqual({ headless: true });
    expect(screenOptions("output", "DP-1")).toEqual({ output: "DP-1" });
    expect(screenOptions("output", "")).toEqual({});
    expect(screenOptions("output", "a b")).toEqual({});
  });

  it("turns settings into session options only while enabled", () => {
    expect(
      hostSessionOptions(
        settings({ video: "cpu", lowBandwidth: true, screen: "headless" }),
      ),
    ).toEqual({});
    expect(hostSessionOptions(settings({ enabled: true }))).toEqual({});
    expect(
      hostSessionOptions(
        settings({ enabled: true, video: "cpu", lowBandwidth: true }),
      ),
    ).toEqual({ video: "cpu", lowBandwidth: true });
    expect(
      hostSessionOptions(settings({ enabled: true, screen: "headless" })),
    ).toEqual({ headless: true });
    expect(
      hostSessionOptions(
        settings({ enabled: true, screen: "output", outputName: "DP-2" }),
      ),
    ).toEqual({ output: "DP-2" });
  });

  it("lets browser options win, screen as one choice", () => {
    expect(
      mergeSessionOptions(
        { video: "cpu", lowBandwidth: true },
        { video: "gpu" },
      ),
    ).toEqual({ video: "gpu", lowBandwidth: true });
    expect(mergeSessionOptions({ headless: true }, { output: "DP-1" })).toEqual(
      { output: "DP-1" },
    );
    expect(mergeSessionOptions({ output: "DP-1" }, { headless: true })).toEqual(
      { headless: true },
    );
    expect(mergeSessionOptions({ headless: true }, {})).toEqual({
      headless: true,
    });
  });

  it("builds an XKB keymap for a checked layout only", () => {
    const keymap = keymapForLayout("de(nodeadkeys)");
    expect(keymap).toContain("xkb_keymap {");
    expect(keymap).toContain('include "pc+de(nodeadkeys)+inet(evdev)"');
    expect(keymap).toContain('include "evdev+aliases(qwerty)"');
    expect(keymapForLayout("")).toBe("");
    expect(keymapForLayout('de" }; x')).toBe("");
  });

  it("matches the manifest's host settings section", () => {
    const host = manifest.contributes.settings.host;
    expect(PLUGIN_ID).toBe(manifest.id);
    expect(host.enableKey).toBe(ENABLE_KEY);
    const fields = Object.fromEntries(host.fields.map((f) => [f.key, f]));
    expect(Object.keys(fields).sort()).toEqual(
      [
        LOW_BANDWIDTH_KEY,
        VIDEO_KEY,
        SCREEN_KEY,
        OUTPUT_KEY,
        KEYBOARD_KEY,
      ].sort(),
    );
    expect(fields[VIDEO_KEY]!.options!.map((o) => o.value)).toEqual([
      ...VIDEO_CHOICES,
    ]);
    expect(fields[SCREEN_KEY]!.options!.map((o) => o.value)).toEqual([
      ...SCREEN_CHOICES,
    ]);
    expect(fields[VIDEO_KEY]!.default).toBe("auto");
    expect(fields[SCREEN_KEY]!.default).toBe("focused");
    expect(fields[OUTPUT_KEY]!.default).toBe("");
    expect(fields[KEYBOARD_KEY]!.default).toBe("");
    expect(fields[LOW_BANDWIDTH_KEY]!.default).toBe(false);
    for (const field of host.fields) expect(field.requires).toBe(ENABLE_KEY);
  });
});
