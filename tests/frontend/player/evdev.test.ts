import { describe, expect, it } from "vitest";
import {
  BTN_EXTRA,
  BTN_LEFT,
  BTN_MIDDLE,
  BTN_RIGHT,
  BTN_SIDE,
  MAPPED_KEY_CODES,
  evdevButton,
  evdevKey,
} from "../../../src/frontend/player/evdev";

describe("evdev keys", () => {
  it("maps well-known keys to linux input-event-codes", () => {
    expect(evdevKey("Escape")).toBe(1);
    expect(evdevKey("Digit1")).toBe(2);
    expect(evdevKey("KeyQ")).toBe(16);
    expect(evdevKey("Enter")).toBe(28);
    expect(evdevKey("ControlLeft")).toBe(29);
    expect(evdevKey("KeyA")).toBe(30);
    expect(evdevKey("ShiftLeft")).toBe(42);
    expect(evdevKey("KeyZ")).toBe(44);
    expect(evdevKey("Space")).toBe(57);
    expect(evdevKey("F1")).toBe(59);
    expect(evdevKey("F12")).toBe(88);
    expect(evdevKey("AltRight")).toBe(100);
    expect(evdevKey("ArrowUp")).toBe(103);
    expect(evdevKey("Delete")).toBe(111);
    expect(evdevKey("MetaLeft")).toBe(125);
    expect(evdevKey("NumpadEnter")).toBe(96);
  });

  it("covers the letters, digits and function keys without repeats", () => {
    for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      expect(evdevKey(`Key${c}`)).toBeGreaterThan(0);
    }
    for (let d = 0; d <= 9; d++) {
      expect(evdevKey(`Digit${d}`)).toBeGreaterThan(0);
      expect(evdevKey(`Numpad${d}`)).toBeGreaterThan(0);
    }
    for (let f = 1; f <= 24; f++) {
      expect(evdevKey(`F${f}`)).toBeGreaterThan(0);
    }
    // OSLeft/OSRight are older Firefox names for the Meta keys.
    const values = MAPPED_KEY_CODES.filter((c) => !c.startsWith("OS")).map(
      (c) => evdevKey(c),
    );
    expect(new Set(values).size).toBe(values.length);
    expect(evdevKey("OSLeft")).toBe(evdevKey("MetaLeft"));
    expect(evdevKey("OSRight")).toBe(evdevKey("MetaRight"));
  });

  it("returns undefined for unknown codes, even inherited property names", () => {
    expect(evdevKey("Unidentified")).toBeUndefined();
    expect(evdevKey("")).toBeUndefined();
    expect(evdevKey("constructor")).toBeUndefined();
    expect(evdevKey("toString")).toBeUndefined();
  });
});

describe("evdev buttons", () => {
  it("maps MouseEvent.button to BTN_*", () => {
    expect(evdevButton(0)).toBe(BTN_LEFT);
    expect(evdevButton(1)).toBe(BTN_MIDDLE);
    expect(evdevButton(2)).toBe(BTN_RIGHT);
    expect(evdevButton(3)).toBe(BTN_SIDE);
    expect(evdevButton(4)).toBe(BTN_EXTRA);
    expect([BTN_LEFT, BTN_RIGHT, BTN_MIDDLE, BTN_SIDE, BTN_EXTRA]).toEqual([
      0x110, 0x111, 0x112, 0x113, 0x114,
    ]);
    expect(evdevButton(5)).toBeUndefined();
    expect(evdevButton(-1)).toBeUndefined();
  });
});
