import { describe, expect, it } from "vitest";
import {
  KEYBOARD_LAYOUTS,
  planLaunch,
  type LaunchChoices,
} from "../../src/frontend/launch";
import {
  checkKeyboardLayout,
  keymapForLayout,
  type GliffHostSettings,
} from "../../src/shared/gliff/host-settings";

const OFF: GliffHostSettings = {
  enabled: false,
  video: "auto",
  lowBandwidth: false,
  screen: "focused",
  outputName: "",
  keyboardLayout: "",
};
const host = (over: Partial<GliffHostSettings>) => ({ ...OFF, ...over });
const HOST_DEFAULTS: LaunchChoices = {
  screen: "host",
  outputName: "",
  keyboard: "host",
};

describe("planLaunch", () => {
  it("sends nothing when everything follows the host", () => {
    expect(planLaunch(HOST_DEFAULTS, OFF)).toEqual({
      ok: true,
      options: {},
      screen: "focused",
      keymap: "",
    });
  });

  it("knows the host's own screen without sending it", () => {
    const headless = host({ enabled: true, screen: "headless" });
    expect(planLaunch(HOST_DEFAULTS, headless)).toMatchObject({
      options: {},
      screen: "headless",
    });
    // Off for the host: the stored screen is not used.
    expect(
      planLaunch(HOST_DEFAULTS, host({ screen: "headless" })),
    ).toMatchObject({ screen: "focused" });
    // A monitor with no usable name falls back to the focused screen.
    expect(
      planLaunch(HOST_DEFAULTS, host({ enabled: true, screen: "output" })),
    ).toMatchObject({ screen: "focused" });
    expect(
      planLaunch(
        HOST_DEFAULTS,
        host({ enabled: true, screen: "output", outputName: "DP-1" }),
      ),
    ).toMatchObject({ screen: "output", options: {} });
  });

  it("overrides the host's screen for this session", () => {
    const headless = host({ enabled: true, screen: "headless" });
    expect(
      planLaunch({ ...HOST_DEFAULTS, screen: "focused" }, headless),
    ).toMatchObject({ options: { output: "auto" }, screen: "focused" });
    expect(
      planLaunch({ ...HOST_DEFAULTS, screen: "headless" }, OFF),
    ).toMatchObject({ options: { headless: true }, screen: "headless" });
    expect(
      planLaunch(
        { ...HOST_DEFAULTS, screen: "output", outputName: " HDMI-A-1 " },
        headless,
      ),
    ).toMatchObject({ options: { output: "HDMI-A-1" }, screen: "output" });
    expect(
      planLaunch(
        { ...HOST_DEFAULTS, screen: "output", outputName: "auto" },
        OFF,
      ),
    ).toMatchObject({ options: { output: "auto" }, screen: "focused" });
  });

  it("refuses a bad monitor name before connecting", () => {
    for (const name of ["", " ", "DP 1", "$(reboot)", "-o"]) {
      expect(
        planLaunch(
          { ...HOST_DEFAULTS, screen: "output", outputName: name },
          OFF,
        ),
      ).toEqual({ ok: false, error: "badOutput" });
    }
  });

  it("picks the keymap from the session, the host or the remote", () => {
    const de = host({ enabled: true, keyboardLayout: "de" });
    expect(planLaunch(HOST_DEFAULTS, de)).toMatchObject({
      keymap: keymapForLayout("de"),
    });
    expect(
      planLaunch(HOST_DEFAULTS, host({ keyboardLayout: "de" })),
    ).toMatchObject({ keymap: "" });
    expect(
      planLaunch({ ...HOST_DEFAULTS, keyboard: "remote" }, de),
    ).toMatchObject({ keymap: "" });
    expect(planLaunch({ ...HOST_DEFAULTS, keyboard: "fr" }, de)).toMatchObject({
      keymap: keymapForLayout("fr"),
    });
    expect(
      planLaunch({ ...HOST_DEFAULTS, keyboard: 'fr" };' }, de),
    ).toMatchObject({ keymap: "" });
  });

  it("offers only layouts that pass the check", () => {
    for (const layout of KEYBOARD_LAYOUTS) {
      expect(checkKeyboardLayout(layout)).toBe(layout);
    }
    expect(new Set(KEYBOARD_LAYOUTS).size).toBe(KEYBOARD_LAYOUTS.length);
  });
});
