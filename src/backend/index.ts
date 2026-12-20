import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";

/**
 * Backend entry. Nothing is registered yet: the gliff-server check route
 * (Phase 1) and the SSH to WebSocket bridge (Phase 2) land here, together
 * with the capabilities they need. See PLAN.md.
 */
export async function activate(_ctx: PluginContext): Promise<void> {
  // Intentionally empty for 0.1.0.
}

export async function deactivate(): Promise<void> {
  // Everything registered through ctx is disposed by core.
}
