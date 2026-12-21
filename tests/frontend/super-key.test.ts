import { describe, expect, it } from "vitest";
import {
  LEGACY_RIGHT_ALT_STORAGE,
  SUPER_KEY_CHOICES,
  SUPER_KEY_STORAGE,
  isSuperKeyChoice,
  readSuperKeyChoice,
  storeSuperKeyChoice,
  superKeyCode,
} from "../../src/frontend/super-key";

function memory(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe("super key choice", () => {
  it("offers Off, Right Ctrl, Right Alt and Menu", () => {
    expect([...SUPER_KEY_CHOICES]).toEqual([
      "off",
      "right-ctrl",
      "right-alt",
      "menu",
    ]);
    expect(SUPER_KEY_CHOICES.map(superKeyCode)).toEqual([
      null,
      "ControlRight",
      "AltRight",
      "ContextMenu",
    ]);
    expect(isSuperKeyChoice("menu")).toBe(true);
    expect(isSuperKeyChoice("left-alt")).toBe(false);
  });

  it("reads and stores the choice", () => {
    const storage = memory();
    expect(readSuperKeyChoice(storage)).toBe("off");
    storeSuperKeyChoice(storage, "right-ctrl");
    expect(storage.data.get(SUPER_KEY_STORAGE)).toBe("right-ctrl");
    expect(readSuperKeyChoice(storage)).toBe("right-ctrl");
  });

  it("moves 1.2.1's Right Alt switch over once", () => {
    const on = memory({ [LEGACY_RIGHT_ALT_STORAGE]: "1" });
    expect(readSuperKeyChoice(on)).toBe("right-alt");
    expect(on.data.get(SUPER_KEY_STORAGE)).toBe("right-alt");
    expect(on.data.has(LEGACY_RIGHT_ALT_STORAGE)).toBe(false);

    const off = memory({ [LEGACY_RIGHT_ALT_STORAGE]: "0" });
    expect(readSuperKeyChoice(off)).toBe("off");
    expect(off.data.get(SUPER_KEY_STORAGE)).toBe("off");
    expect(off.data.has(LEGACY_RIGHT_ALT_STORAGE)).toBe(false);

    // A new choice wins over a left-over old switch.
    const both = memory({
      [SUPER_KEY_STORAGE]: "menu",
      [LEGACY_RIGHT_ALT_STORAGE]: "1",
    });
    expect(readSuperKeyChoice(both)).toBe("menu");
  });

  it("falls back to Off for junk or refused storage", () => {
    expect(readSuperKeyChoice(memory({ [SUPER_KEY_STORAGE]: "x" }))).toBe(
      "off",
    );
    expect(readSuperKeyChoice(undefined)).toBe("off");
    const refusing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
      removeItem: () => {},
    };
    expect(readSuperKeyChoice(refusing)).toBe("off");
    expect(() => storeSuperKeyChoice(refusing, "menu")).not.toThrow();
  });
});
