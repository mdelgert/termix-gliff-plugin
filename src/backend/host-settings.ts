import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import {
  ENABLE_KEY,
  LOW_BANDWIDTH_KEY,
  VIDEO_KEY,
  hostSessionOptions,
  readHostSettings,
} from "../shared/gliff/host-settings.js";
import type { GliffSessionOptions } from "../shared/gliff/types.js";

/**
 * The session options a host's gliff section in Edit Host stands for
 * (`--video`, `--low-bandwidth`), read with ctx.settings.getHost, which
 * already resolves host defaults. Values are checked again here, so only
 * allow-listed flags can come out. Reading never throws: on any failure the
 * session runs with gliff-server's own defaults, as before 1.1.0.
 */
export async function loadHostSessionOptions(
  ctx: PluginContext,
  hostId: number,
): Promise<GliffSessionOptions> {
  try {
    const [enabled, video, lowBandwidth] = await Promise.all([
      ctx.settings.getHost(hostId, ENABLE_KEY),
      ctx.settings.getHost(hostId, VIDEO_KEY),
      ctx.settings.getHost(hostId, LOW_BANDWIDTH_KEY),
    ]);
    return hostSessionOptions(
      readHostSettings({
        [ENABLE_KEY]: enabled,
        [VIDEO_KEY]: video,
        [LOW_BANDWIDTH_KEY]: lowBandwidth,
      }),
    );
  } catch {
    return {};
  }
}
