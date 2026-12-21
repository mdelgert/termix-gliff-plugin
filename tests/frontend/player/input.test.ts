import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Axis } from "../../../src/shared/gliff/types";
import {
  InputController,
  type InputSink,
} from "../../../src/frontend/player/input";
import type { StreamGeometry } from "../../../src/frontend/player/geometry";

const GEOMETRY: StreamGeometry = {
  width: 1920,
  height: 1080,
  scaleMilli: 2000,
  viewWidth: 1920,
  viewHeight: 1080,
};

let el: HTMLElement;
let calls: unknown[][];
let sink: InputSink;
let input: InputController;
let captures: boolean[];
let lockFeature: boolean;
let geometry: StreamGeometry | null;
let timers: Array<() => void>;

beforeEach(() => {
  el = document.createElement("canvas");
  el.tabIndex = 0;
  document.body.append(el);
  el.getBoundingClientRect = () =>
    ({
      left: 100,
      top: 50,
      width: 960,
      height: 540,
      right: 1060,
      bottom: 590,
    }) as DOMRect;
  calls = [];
  captures = [];
  lockFeature = true;
  geometry = GEOMETRY;
  timers = [];
  sink = {
    key: (...a) => calls.push(["key", ...a]),
    motion: (...a) => calls.push(["motion", ...a]),
    button: (...a) => calls.push(["button", ...a]),
    axis: (...a) => calls.push(["axis", ...a]),
    locks: (...a) => calls.push(["locks", ...a]),
  };
  input = new InputController({
    element: el,
    sink,
    geometry: () => geometry,
    wantsLocks: () => lockFeature,
    onCapture: (c) => captures.push(c),
    setTimeout: (fn) => (timers.push(fn), timers.length),
    clearTimeout: () => {},
  });
  input.attach();
});

afterEach(() => {
  input.detach();
  el.remove();
});

function key(
  type: "keydown" | "keyup",
  code: string,
  init: KeyboardEventInit = {},
) {
  const e = new KeyboardEvent(type, {
    code,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  el.dispatchEvent(e);
  return e;
}

function pointer(type: string, init: MouseEventInit = {}) {
  const e = Object.assign(
    new MouseEvent(type, { bubbles: true, cancelable: true, ...init }),
    { pointerId: 1 },
  );
  el.dispatchEvent(e);
  return e;
}

describe("keyboard", () => {
  it("ignores keys until the canvas has focus", () => {
    key("keydown", "KeyA");
    expect(calls).toEqual([]);
  });

  it("forwards mapped keys as evdev codes while focused and keeps them from the browser", () => {
    el.focus();
    expect(captures).toEqual([true]);
    const down = key("keydown", "KeyA");
    const up = key("keyup", "KeyA");
    expect(down.defaultPrevented).toBe(true);
    expect(calls).toEqual([
      ["locks", false, false],
      ["key", 30, true],
      ["key", 30, false],
    ]);
    expect(up.defaultPrevented).toBe(true);
  });

  it("leaves unmapped keys to the browser", () => {
    el.focus();
    const e = key("keydown", "Unidentified");
    expect(e.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
  });

  it("does not forward auto-repeat (client-repeat is not advertised)", () => {
    el.focus();
    key("keydown", "KeyA");
    key("keydown", "KeyA", { repeat: true });
    key("keydown", "KeyA");
    expect(calls.filter((c) => c[0] === "key")).toEqual([["key", 30, true]]);
  });

  it("does not forward the release of a key that was never pressed here", () => {
    el.focus();
    key("keyup", "KeyA");
    expect(calls).toEqual([]);
  });

  it("sends the lock state once per capture, and only for lock-state servers", () => {
    el.focus();
    const e = new KeyboardEvent("keydown", {
      code: "KeyA",
      modifierCapsLock: true,
      bubbles: true,
    });
    el.dispatchEvent(e);
    key("keyup", "KeyA");
    key("keydown", "KeyB");
    expect(calls.filter((c) => c[0] === "locks")).toEqual([
      ["locks", true, false],
    ]);

    el.blur();
    lockFeature = false;
    calls.length = 0;
    el.focus();
    key("keydown", "KeyA");
    expect(calls.some((c) => c[0] === "locks")).toBe(false);
  });

  it("releases the keyboard on Shift+Escape, letting go of held keys", () => {
    el.focus();
    key("keydown", "ShiftLeft", { shiftKey: true });
    const esc = key("keydown", "Escape", { shiftKey: true });
    expect(esc.defaultPrevented).toBe(true);
    expect(calls.filter((c) => c[0] === "key")).toEqual([
      ["key", 42, true],
      ["key", 42, false],
    ]);
    expect(captures).toEqual([true, false]);
    expect(input.captured).toBe(false);
    expect(document.activeElement).not.toBe(el);
    // No Escape ever reached the remote.
    expect(calls.some((c) => c[0] === "key" && c[1] === 1)).toBe(false);
  });

  it("forwards a plain Escape", () => {
    el.focus();
    key("keydown", "Escape");
    expect(calls).toContainEqual(["key", 1, true]);
  });

  it("releases everything on blur", () => {
    el.focus();
    key("keydown", "KeyA");
    key("keydown", "ControlLeft");
    el.blur();
    expect(
      calls
        .filter((c) => c[0] === "key" && c[2] === false)
        .map((c) => c[1])
        .sort(),
    ).toEqual([29, 30]);
    expect(captures).toEqual([true, false]);
  });

  it("releases held keys when the window loses focus", () => {
    el.focus();
    key("keydown", "KeyA");
    window.dispatchEvent(new Event("blur"));
    expect(calls.filter((c) => c[0] === "key").at(-1)).toEqual([
      "key",
      30,
      false,
    ]);
  });

  it("leaves keys that compose text (IME) to the browser", () => {
    el.focus();
    const e = key("keydown", "KeyA", { isComposing: true });
    expect(e.defaultPrevented).toBe(false);
    expect(calls.filter((c) => c[0] === "key")).toEqual([]);
  });

  it("forwards the older Firefox names of the Meta keys", () => {
    el.focus();
    key("keydown", "OSLeft");
    expect(calls.filter((c) => c[0] === "key")).toEqual([["key", 125, true]]);
  });

  it("stops listening after detach()", () => {
    input.detach();
    el.focus();
    key("keydown", "KeyA");
    expect(calls).toEqual([]);
  });
});

describe("pointer", () => {
  it("maps the position into the remote's logical space", () => {
    pointer("pointermove", { clientX: 100 + 480, clientY: 50 + 270 });
    expect(calls).toEqual([["motion", 480, 270]]);
  });

  it("sends nothing before a StreamConfig", () => {
    geometry = null;
    pointer("pointermove", { clientX: 200, clientY: 100 });
    expect(calls).toEqual([]);
  });

  it("focuses the canvas without scrolling the page", () => {
    const calls: unknown[] = [];
    const focus = el.focus.bind(el);
    el.focus = (options?: FocusOptions) => {
      calls.push(options);
      focus(options);
    };
    pointer("pointerdown", { clientX: 100, clientY: 50, button: 0 });
    expect(calls).toEqual([{ preventScroll: true }]);
  });

  it("focuses the canvas and sends motion before the button", () => {
    pointer("pointerdown", { clientX: 100, clientY: 50, button: 0 });
    expect(document.activeElement).toBe(el);
    expect(calls.filter((c) => c[0] !== "locks")).toEqual([
      ["motion", 0, 0],
      ["button", 0x110, true],
    ]);
    pointer("pointerup", { clientX: 100 + 960, clientY: 50 + 540, button: 0 });
    expect(calls.at(-1)).toEqual(["button", 0x110, false]);
  });

  it("maps right, middle, back and forward buttons", () => {
    for (const [b, code] of [
      [2, 0x111],
      [1, 0x112],
      [3, 0x113],
      [4, 0x114],
    ]) {
      pointer("pointerdown", { button: b, clientX: 100, clientY: 50 });
      pointer("pointerup", { button: b, clientX: 100, clientY: 50 });
      expect(calls).toContainEqual(["button", code, true]);
      expect(calls).toContainEqual(["button", code, false]);
    }
  });

  it("releases pressed buttons when the pointer is cancelled", () => {
    pointer("pointerdown", { button: 0, clientX: 100, clientY: 50 });
    pointer("pointercancel", { button: 0 });
    expect(calls.at(-1)).toEqual(["button", 0x110, false]);
  });

  it("lets the browser keep an unknown button and sends no release for a stray up", () => {
    pointer("pointerup", { button: 0 });
    expect(calls).toEqual([]);
  });

  it("suppresses the context menu", () => {
    const e = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});

describe("wheel", () => {
  function wheel(init: WheelEventInit) {
    const e = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    el.dispatchEvent(e);
    return e;
  }

  it("sends axis events and a stop after the wheel goes quiet", () => {
    const e = wheel({ deltaY: 2, deltaMode: 1 });
    expect(e.defaultPrevented).toBe(true);
    expect(calls).toEqual([["axis", Axis.Vertical, 30, 2, false]]);
    wheel({ deltaX: 1, deltaMode: 1 });
    timers.at(-1)!();
    expect(calls.slice(2).sort()).toEqual(
      [
        ["axis", Axis.Vertical, 0, undefined, true],
        ["axis", Axis.Horizontal, 0, undefined, true],
      ].sort(),
    );
  });

  it("sends pixel deltas without a discrete step until a notch adds up", () => {
    wheel({ deltaY: 30, deltaMode: 0 });
    expect(calls[0]).toEqual(["axis", Axis.Vertical, 30, undefined, false]);
  });

  it("ignores an empty wheel event but still keeps the page from scrolling", () => {
    const e = wheel({ deltaY: 0 });
    expect(e.defaultPrevented).toBe(true);
    expect(calls).toEqual([]);
  });
});
