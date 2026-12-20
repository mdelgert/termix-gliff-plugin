import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";

/**
 * The `app` this frame's `activate` got. A tab view needs `app.wsUrl`, which
 * no hook exposes. Every frame runs `activate` with its own copy of this
 * module, so the value is always the one for the frame the view runs in.
 */
let current: TermixApp | null = null;

export function setApp(app: TermixApp | null): void {
  current = app;
}

export function getApp(): TermixApp | null {
  return current;
}
