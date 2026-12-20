/**
 * Stand-in for `src/frontend/protocol.ts`, the one file that imports the
 * protocol modules (`src/shared/gliff/handshake.ts` and `messages.ts`) that
 * are not in this branch yet. Import this file first in any test that loads
 * the tab or the plugin index: it registers a `vi.mock` for protocol.ts, so
 * the original (and its unresolved imports) is never loaded.
 *
 * `stubClientSession()` replaces `createClientSession` per test.
 *
 * Kept after the merge on purpose: the tab and frame tests check rendering
 * and registration, not CBOR, and a scripted client session lets them drive
 * every UI state. The real protocol modules are exercised end to end in
 * tests/backend/e2e.test.ts (player + relay + golden bytes) and in
 * tests/shared/.
 */
import { vi } from "vitest";
import type { CreateClientSession } from "../../src/shared/gliff/types";

const stub = vi.hoisted(() => ({
  createClientSession: (() => {
    throw new Error("createClientSession is stubbed in this test");
  }) as CreateClientSession,
}));

/** Replaces what `createClientSession` does for the rest of the test. */
export function stubClientSession(fn: CreateClientSession): void {
  stub.createClientSession = fn;
}

vi.mock("../../src/frontend/protocol.js", () => ({
  protocol: {
    createClientSession: (options: Parameters<CreateClientSession>[0]) =>
      stub.createClientSession(options),
    encodeClientFrame: () => new Uint8Array(),
    classifyGliffError: () => "unknown",
  },
}));
