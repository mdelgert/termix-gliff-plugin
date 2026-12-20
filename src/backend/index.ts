import type { Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { registerRoutes } from "./routes.js";

/**
 * Backend entry. Registers the gliff-server check route (Phase 1). The SSH
 * to WebSocket session relay (`/plugin-ws/gliff/session`, Phase 2) lands
 * here too; its contract is in src/shared/gliff/types.ts.
 */
export async function activate(ctx: PluginContext): Promise<void> {
  registerRoutes(ctx.http.router<Router>(), ctx);
}

export async function deactivate(): Promise<void> {
  // Everything registered through ctx is disposed by core.
}
