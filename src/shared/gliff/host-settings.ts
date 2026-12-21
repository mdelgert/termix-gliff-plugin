/**
 * Per-host gliff settings: the keys declared in manifest.json
 * `contributes.settings.host` and pure helpers both sides use. Termix draws
 * the section in the host editor (advanced view, SSH strip) and stores the
 * values; the frontend sees them on `host.pluginSettings.gliff`, the backend
 * reads them with `ctx.settings.getHost`. No Termix or DOM imports.
 */
import type { GliffSessionOptions } from "./types.js";

export const PLUGIN_ID = "gliff";

/** The section's on/off switch (`enableKey`). Off until a host saves it. */
export const ENABLE_KEY = "enableGliff";
/** `auto` (gliff-server picks), `gpu` or `cpu`: becomes `--video`. */
export const VIDEO_KEY = "video";
/** Becomes `--low-bandwidth`. */
export const LOW_BANDWIDTH_KEY = "lowBandwidth";

export const VIDEO_CHOICES = ["auto", "gpu", "cpu"] as const;
export type VideoChoice = (typeof VIDEO_CHOICES)[number];

export interface GliffHostSettings {
  enabled: boolean;
  video: VideoChoice;
  lowBandwidth: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Reads raw stored values (any shape) into checked settings. Anything
 * unexpected falls back to the default, so a bad stored value can never
 * reach the remote command line.
 */
export function readHostSettings(raw: unknown): GliffHostSettings {
  const values = asRecord(raw);
  const video = values[VIDEO_KEY];
  return {
    enabled: values[ENABLE_KEY] === true,
    video: VIDEO_CHOICES.includes(video as VideoChoice)
      ? (video as VideoChoice)
      : "auto",
    lowBandwidth: values[LOW_BANDWIDTH_KEY] === true,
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
  };
}

/**
 * The host's options with the browser's on top: anything the browser sent
 * (already checked against the allow-list) wins over the host default.
 */
export function mergeSessionOptions(
  host: GliffSessionOptions,
  browser: GliffSessionOptions,
): GliffSessionOptions {
  return { ...host, ...browser };
}
