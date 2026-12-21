import { describe, expect, it, vi } from "vitest";
import {
  RETIRED_STORAGE_KEYS,
  forgetRetiredSettings,
  lockKeyboard,
  unlockKeyboard,
} from "../../src/frontend/fullscreen";

describe("keyboard lock", () => {
  it("locks every key (no list) and reports it", async () => {
    const lock = vi.fn(async () => {});
    expect(await lockKeyboard({ lock })).toBe(true);
    expect(lock).toHaveBeenCalledWith();
  });

  it("never throws when the API is missing or refuses", async () => {
    expect(await lockKeyboard(undefined)).toBe(false);
    expect(await lockKeyboard({})).toBe(false);
    expect(
      await lockKeyboard({
        lock: async () => {
          throw new DOMException("not allowed", "NotAllowedError");
        },
      }),
    ).toBe(false);
    expect(() => unlockKeyboard(undefined)).not.toThrow();
    expect(() => unlockKeyboard({})).not.toThrow();
    expect(() =>
      unlockKeyboard({
        unlock: () => {
          throw new Error("x");
        },
      }),
    ).not.toThrow();
    const unlock = vi.fn();
    unlockKeyboard({ unlock });
    expect(unlock).toHaveBeenCalledTimes(1);
  });
});

describe("retired settings", () => {
  it("removes the 1.2.1/1.2.2 Super remap keys, quietly", () => {
    const removed: string[] = [];
    forgetRetiredSettings({ removeItem: (k) => void removed.push(k) });
    expect(removed).toEqual(["gliff.superKey", "gliff.rightAltSuper"]);
    expect(RETIRED_STORAGE_KEYS).toEqual(removed);
    expect(() =>
      forgetRetiredSettings({
        removeItem: () => {
          throw new Error("SecurityError");
        },
      }),
    ).not.toThrow();
    expect(() => forgetRetiredSettings(undefined)).not.toThrow();
  });
});
