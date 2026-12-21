import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import {
  ENABLE_KEY,
  LOW_BANDWIDTH_KEY,
  OUTPUT_KEY,
  SCREEN_KEY,
  VIDEO_KEY,
  hostSessionOptions,
  readHostSettings,
} from "../shared/gliff/host-settings.js";
import type { GliffSessionOptions } from "../shared/gliff/types.js";

/** The host fields that become gliff-server flags. */
const KEYS = [
  ENABLE_KEY,
  VIDEO_KEY,
  LOW_BANDWIDTH_KEY,
  SCREEN_KEY,
  OUTPUT_KEY,
] as const;

/**
 * The session options a host's gliff section in Edit Host stands for
 * (`--video`, `--low-bandwidth`, `--headless` or `--output <name>`), read
 * with ctx.settings.getHost, which already resolves host defaults. Values
 * are checked again here, so only allow-listed flags can come out. Reading
 * never throws: on any failure the session runs with gliff-server's own
 * defaults, as before 1.1.0.
 */
export async function loadHostSessionOptions(
  ctx: PluginContext,
  hostId: number,
): Promise<GliffSessionOptions> {
  try {
    const values = await Promise.all(
      KEYS.map((key) => ctx.settings.getHost(hostId, key)),
    );
    return hostSessionOptions(
      readHostSettings(
        Object.fromEntries(KEYS.map((key, i) => [key, values[i]])),
      ),
    );
  } catch {
    return {};
  }
}
