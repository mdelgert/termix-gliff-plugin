import { describe, expect, it } from "vitest";
import {
  MAX_FRAME_PAYLOAD,
  MAX_PAYLOAD,
  RELAY_ERROR_CLOSE,
  RELAY_HIGH_WATER,
  RELAY_LOW_WATER,
  RELAY_MAX_FRAME_BYTES,
  RelayCloseCode,
} from "../../src/shared/gliff/types.js";

// Sanity checks on the frozen contract. The protocol worker adds the real
// framing, CBOR and message tests next to this file.
describe("shared contract constants", () => {
  it("keeps upstream's frame limits", () => {
    expect(MAX_PAYLOAD).toBe(64 * 1024 * 1024);
    expect(MAX_FRAME_PAYLOAD).toBe(2 * MAX_PAYLOAD);
  });

  it("keeps the relay limits consistent", () => {
    expect(RELAY_LOW_WATER).toBeLessThan(RELAY_HIGH_WATER);
    expect(RELAY_MAX_FRAME_BYTES).toBeLessThan(MAX_FRAME_PAYLOAD);
  });

  it("closes refused sockets with codes the authz table counts as refusals", () => {
    const refusals = [1008, 4001, 4401, 4403, 4404];
    expect(refusals).toContain(RELAY_ERROR_CLOSE.forbidden);
    expect(refusals).toContain(RELAY_ERROR_CLOSE.host_not_found);
    expect(refusals).toContain(RELAY_ERROR_CLOSE.data_locked);
    // Errors an allowed caller can hit must not look like refusals.
    for (const code of ["ssh_failed", "server_missing", "internal"] as const) {
      expect(refusals).not.toContain(RELAY_ERROR_CLOSE[code]);
    }
    expect(RELAY_ERROR_CLOSE.bad_request).toBe(RelayCloseCode.BadRequest);
  });
});
