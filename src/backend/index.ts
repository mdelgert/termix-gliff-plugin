import type { Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { registerRoutes } from "./routes.js";
import { registerSessionSocket } from "./session.js";

/**
 * Backend entry. Registers the gliff-server check route (Phase 1) and the
 * SSH to WebSocket session relay `/plugin-ws/gliff/session` (Phase 2, see
 * session.ts; contract in src/shared/gliff/types.ts).
 */
export async function activate(ctx: PluginContext): Promise<void> {
  registerRoutes(ctx.http.router<Router>(), ctx);
  registerSessionSocket(ctx);
}

export async function deactivate(): Promise<void> {
  // Everything registered through ctx is disposed by core.
}
