/**
 * Per-host gliff settings: the keys declared in manifest.json
 * `contributes.settings.host` and pure helpers both sides use. Termix draws
 * the section in the host editor (advanced view, SSH strip) and stores the
 * values; the frontend sees them on `host.pluginSettings.gliff`, the backend
 * reads them with `ctx.settings.getHost`. No Termix or DOM imports.
 */
import { OUTPUT_NAME_PATTERN, type GliffSessionOptions } from "./types.js";

export const PLUGIN_ID = "gliff";

/** The section's on/off switch (`enableKey`). Off until a host saves it. */
export const ENABLE_KEY = "enableGliff";
/** `auto` (gliff-server picks), `gpu` or `cpu`: becomes `--video`. */
export const VIDEO_KEY = "video";
/** Becomes `--low-bandwidth`. */
export const LOW_BANDWIDTH_KEY = "lowBandwidth";
/** `focused`, `headless` or `output` (1.2.0). */
export const SCREEN_KEY = "screen";
/** The monitor name used when `screen` is `output`, like `DP-1` (1.2.0). */
export const OUTPUT_KEY = "outputName";
/** An XKB layout for the remote keyboard, or "" for the remote's own (1.2.0). */
export const KEYBOARD_KEY = "keyboardLayout";

export const VIDEO_CHOICES = ["auto", "gpu", "cpu"] as const;
export type VideoChoice = (typeof VIDEO_CHOICES)[number];

/**
 * Which remote screen a session shows:
 * - `focused`: gliff-server's default, the focused monitor (no flag);
 * - `headless`: a private screen sized to the tab (`--headless`);
 * - `output`: one named monitor (`--output <name>`).
 */
export const SCREEN_CHOICES = ["focused", "headless", "output"] as const;
export type ScreenChoice = (typeof SCREEN_CHOICES)[number];

/**
 * An XKB layout name with an optional variant: `de`, `fr(azerty)`,
 * `us(intl)`, `ch(fr)`. Strict on purpose: it is spliced into a keymap.
 */
export const KEYBOARD_LAYOUT_PATTERN = /^[a-z]{2,8}(\([a-z0-9_]{1,32}\))?$/;

export interface GliffHostSettings {
  enabled: boolean;
  video: VideoChoice;
  lowBandwidth: boolean;
  screen: ScreenChoice;
  /** A checked monitor name, or "" when none (or a bad one) is stored. */
  outputName: string;
  /** A checked XKB layout, or "" for the remote's own layout. */
  keyboardLayout: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function pick<T extends string>(
  value: unknown,
  choices: readonly T[],
  fallback: T,
): T {
  return choices.includes(value as T) ? (value as T) : fallback;
}

/** A monitor name gliff-server accepts, trimmed, or "" if it is not one. */
export function checkOutputName(value: unknown): string {
  if (typeof value !== "string") return "";
  const name = value.trim();
  return OUTPUT_NAME_PATTERN.test(name) ? name : "";
}

/** An XKB layout as {@link KEYBOARD_LAYOUT_PATTERN} allows, or "". */
export function checkKeyboardLayout(value: unknown): string {
  if (typeof value !== "string") return "";
  const layout = value.trim().toLowerCase();
  return KEYBOARD_LAYOUT_PATTERN.test(layout) ? layout : "";
}

/**
 * Reads raw stored values (any shape) into checked settings. Anything
 * unexpected falls back to the default, so a bad stored value can never
 * reach the remote command line or the keymap.
 */
export function readHostSettings(raw: unknown): GliffHostSettings {
  const values = asRecord(raw);
  return {
    enabled: values[ENABLE_KEY] === true,
    video: pick(values[VIDEO_KEY], VIDEO_CHOICES, "auto"),
    lowBandwidth: values[LOW_BANDWIDTH_KEY] === true,
    screen: pick(values[SCREEN_KEY], SCREEN_CHOICES, "focused"),
    outputName: checkOutputName(values[OUTPUT_KEY]),
    keyboardLayout: checkKeyboardLayout(values[KEYBOARD_KEY]),
  };
}

/** A host record's own gliff settings (`host.pluginSettings.gliff`). */
export function hostSettingsOf(host: unknown): GliffHostSettings {
  return readHostSettings(asRecord(asRecord(host).pluginSettings)[PLUGIN_ID]);
}

/** Whether gliff is switched on for this host in the host editor. */
export function gliffEnabled(host: unknown): boolean {
  return hostSettingsOf(host).enabled;
}

/**
 * The session options a screen choice stands for. `output` with no usable
 * name falls back to the focused screen rather than failing the session.
 */
export function screenOptions(
  screen: ScreenChoice,
  outputName: string,
): GliffSessionOptions {
  if (screen === "headless") return { headless: true };
  if (screen === "output") {
    const name = checkOutputName(outputName);
    return name ? { output: name } : {};
  }
  return {};
}

/**
 * The session options a host's settings stand for. Empty when gliff is off
 * for the host, so a host nobody set up behaves exactly as before.
 */
export function hostSessionOptions(
  settings: GliffHostSettings,
): GliffSessionOptions {
  if (!settings.enabled) return {};
  return {
    ...(settings.video !== "auto" ? { video: settings.video } : {}),
    ...(settings.lowBandwidth ? { lowBandwidth: true } : {}),
    ...screenOptions(settings.screen, settings.outputName),
  };
}

/**
 * The host's options with the browser's on top: anything the browser sent
 * (already checked against the allow-list) wins over the host default. The
 * screen is one choice: when the browser picked one (`output`, including
 * `output: "auto"` for the focused screen, or `headless`), the host's screen
 * is dropped so the two can never conflict.
 */
export function mergeSessionOptions(
  host: GliffSessionOptions,
  browser: GliffSessionOptions,
): GliffSessionOptions {
  const browserPicksScreen =
    browser.output !== undefined || browser.headless !== undefined;
  const base = { ...host };
  if (browserPicksScreen) {
    delete base.output;
    delete base.headless;
  }
  return { ...base, ...browser };
}

/**
 * The XKB keymap text a layout stands for, sent in Hello (and Keymap) so
 * the remote's virtual keyboard types what the local keys say. gliff-server
 * compiles it with xkbcommon, which resolves these includes from the
 * remote's own XKB data, the way `setxkbmap -print` writes them. "" (no
 * layout, or one that does not pass the check) keeps the remote's keymap.
 */
export function keymapForLayout(layout: string): string {
  const checked = checkKeyboardLayout(layout);
  if (!checked) return "";
  return [
    "xkb_keymap {",
    '\txkb_keycodes  { include "evdev+aliases(qwerty)" };',
    '\txkb_types     { include "complete" };',
    '\txkb_compat    { include "complete" };',
    `\txkb_symbols   { include "pc+${checked}+inet(evdev)" };`,
    '\txkb_geometry  { include "pc(pc105)" };',
    "};",
    "",
  ].join("\n");
}
