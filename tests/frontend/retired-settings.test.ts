import { describe, expect, it } from "vitest";
import {
  RETIRED_STORAGE_KEYS,
  forgetRetiredSettings,
} from "../../src/frontend/retired-settings";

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
