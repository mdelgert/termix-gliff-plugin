/**
 * Keyboard, pointer and wheel capture for the canvas. The canvas is
 * focusable: while it has focus every mapped key goes to the remote and is
 * kept from the browser. Shift+Escape (gliff's default release chord)
 * releases the keyboard; clicking the picture captures it again.
 *
 * Auto-repeat keydowns are not forwarded: the player does not advertise the
 * `client-repeat` feature, so the server repeats held keys itself.
 *
 * Remote keys are held by *source*: a physical key (its `KeyboardEvent.code`)
 * or the toolbar's one-shot Super. Both can hold KEY_LEFTMETA; the remote
 * sees one press when the first source takes it and one release when the
 * last lets go. Window blur, canvas blur, Shift+Escape and detach let go of
 * every source, the one-shot Super included.
 *
 * One-shot Super (the toolbar button): arming holds remote Super at once.
 * Modifier presses (Shift, Ctrl, Alt, Super) leave it armed; the first
 * other key is sent with Super held, and Super is let go right after that
 * key's release. So Super+W, Super+Return and Super+Shift+2 all work.
 * Locked Super (a double click) holds it across any number of keys until
 * cancelled; the same safety releases let go of it.
 */

import { Axis } from "../../shared/gliff/types.js";
import { evdevButton, evdevKey } from "./evdev.js";
import {
  pointerToRemote,
  wheelToAxis,
  type Size,
  type StreamGeometry,
  type WheelState,
} from "./geometry.js";

export interface InputSink {
  key(keycode: number, pressed: boolean): void;
  motion(x: number, y: number): void;
  button(button: number, pressed: boolean): void;
  axis(
    axis: Axis,
    value: number,
    discrete: number | undefined,
    stop: boolean,
  ): void;
  /** Only called when `wantsLocks()` is true. */
  locks(caps: boolean, num: boolean): void;
}

export interface InputOptions {
  /** The focusable element the picture is drawn on. */
  element: HTMLElement;
  sink: InputSink;
  /** Current stream geometry, or null before a StreamConfig. */
  geometry(): StreamGeometry | null;
  /** True when the server listed the `lock-state` feature. */
  wantsLocks(): boolean;
  /** Keyboard capture started or ended. */
  onCapture?(captured: boolean): void;
  /** The Super latch went on or off (also when released for safety). */
  onSuperLatch?(latched: boolean): void;
  /** The toolbar Super changed between off, one-shot and locked. */
  onSuperMode?(mode: SuperMode): void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

const WHEEL_STOP_MS = 150;

/** Linux KEY_LEFTMETA: the remote's Super key. */
export const KEY_LEFTMETA = 125;

/** The toolbar Super: off, armed for one key, or locked on. */
export type SuperMode = "off" | "oneShot" | "locked";

/** The source name of the toolbar's one-shot Super. */
const LATCH = "latch:super";

/** Keys that do not use up a one-shot Super. */
const MODIFIER_CODES: ReadonlySet<string> = new Set([
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
  "CapsLock",
  "NumLock",
]);

export class InputController {
  /** Remote key held by each source. */
  private readonly sources = new Map<string, number>();
  /** How many sources hold each remote key. */
  private readonly holders = new Map<number, number>();
  /** The key sent with a one-shot Super; Super goes when it is released. */
  private oneShotKey: string | null = null;
  private superLock = false;
  private readonly pressedButtons = new Set<number>();
  private readonly wheel: WheelState = { x: 0, y: 0 };
  private wheelAxes = new Set<Axis>();
  private wheelTimer: unknown = null;
  private locksPending = false;
  private _captured = false;
  private cleanups: Array<() => void> = [];

  constructor(private readonly o: InputOptions) {}

  get captured(): boolean {
    return this._captured;
  }

  /** Whether the toolbar Super (one-shot or locked) holds remote Super. */
  get superLatched(): boolean {
    return this.sources.has(LATCH);
  }

  get superMode(): SuperMode {
    if (!this.superLatched) return "off";
    return this.superLock ? "locked" : "oneShot";
  }

  /**
   * Locks the toolbar Super on until cancelled. From one-shot (the first
   * click of a double click) Super is already down, so nothing is sent
   * again; it just stops waiting for a key.
   */
  setSuperLock(): void {
    if (this.superMode === "locked") return;
    this.oneShotKey = null;
    this.superLock = true;
    if (!this.superLatched) {
      this.hold(LATCH, KEY_LEFTMETA);
      this.o.onSuperLatch?.(true);
    }
    this.o.onSuperMode?.("locked");
  }

  /**
   * Arms (or cancels) the toolbar's one-shot Super: remote Super goes down
   * at once and is let go after the next non-modifier key, or now when
   * cancelled. Works without keyboard capture.
   */
  setSuperLatch(on: boolean): void {
    if (on === this.superLatched) return;
    this.oneShotKey = null;
    this.superLock = false;
    if (on) this.hold(LATCH, KEY_LEFTMETA);
    else this.letGo(LATCH);
    this.o.onSuperLatch?.(on);
    this.o.onSuperMode?.(on ? "oneShot" : "off");
  }

  attach(): void {
    const el = this.o.element;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, handler as EventListener, options);
      this.cleanups.push(() =>
        el.removeEventListener(type, handler as EventListener, options),
      );
    };
    on("focus", () => this.onFocus());
    on("blur", () => this.onBlur());
    on("keydown", (e) => this.onKey(e, true));
    on("keyup", (e) => this.onKey(e, false));
    on("pointerdown", (e) => this.onPointerDown(e));
    on("pointermove", (e) => this.onPointerMove(e));
    on("pointerup", (e) => this.onPointerUp(e));
    on("pointercancel", (e) => this.onPointerUp(e));
    on("wheel", (e) => this.onWheel(e), { passive: false });
    on("contextmenu", (e) => e.preventDefault());
    // Leaving the window (alt-tab, another frame) must not leave keys held
    // on the remote.
    const view = el.ownerDocument?.defaultView;
    if (view) {
      const release = () => this.releaseAll();
      view.addEventListener("blur", release);
      this.cleanups.push(() => view.removeEventListener("blur", release));
    }
  }

  detach(): void {
    this.releaseAll();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.clearWheelTimer();
    this.setCaptured(false);
  }

  /**
   * Releases every key and button the remote thinks is down, the Super
   * latch included.
   */
  releaseAll(): void {
    const latched = this.superLatched;
    this.oneShotKey = null;
    this.superLock = false;
    for (const key of this.holders.keys()) this.o.sink.key(key, false);
    this.holders.clear();
    this.sources.clear();
    if (latched) {
      this.o.onSuperLatch?.(false);
      this.o.onSuperMode?.("off");
    }
    for (const button of this.pressedButtons) this.o.sink.button(button, false);
    this.pressedButtons.clear();
  }

  private setCaptured(value: boolean): void {
    if (this._captured === value) return;
    this._captured = value;
    this.o.onCapture?.(value);
  }

  private onFocus(): void {
    this.locksPending = true;
    this.setCaptured(true);
  }

  private onBlur(): void {
    this.releaseAll();
    this.setCaptured(false);
  }

  private sendLocks(e: KeyboardEvent | MouseEvent): void {
    if (!this.locksPending) return;
    this.locksPending = false;
    if (!this.o.wantsLocks() || typeof e.getModifierState !== "function") {
      return;
    }
    this.o.sink.locks(
      e.getModifierState("CapsLock"),
      e.getModifierState("NumLock"),
    );
  }

  private onKey(e: KeyboardEvent, pressed: boolean): void {
    if (!this._captured) return;
    if (
      pressed &&
      e.code === "Escape" &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey
    ) {
      e.preventDefault();
      this.releaseAll();
      this.o.element.blur();
      this.setCaptured(false);
      return;
    }
    // An input method is composing: its keys are not physical presses.
    if (e.isComposing) return;
    const keycode = evdevKey(e.code);
    if (keycode === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    if (pressed) {
      if (e.repeat || this.sources.has(e.code)) return;
      this.sendLocks(e);
      this.hold(e.code, keycode);
      // The key a one-shot Super goes with.
      if (
        this.superLatched &&
        !this.superLock &&
        this.oneShotKey === null &&
        !MODIFIER_CODES.has(e.code)
      ) {
        this.oneShotKey = e.code;
      }
    } else {
      this.letGo(e.code);
      if (this.oneShotKey === e.code) this.setSuperLatch(false);
    }
  }

  /** `source` holds `keycode`; the remote hears it if nothing held it yet. */
  private hold(source: string, keycode: number): void {
    if (this.sources.has(source)) return;
    this.sources.set(source, keycode);
    const count = (this.holders.get(keycode) ?? 0) + 1;
    this.holders.set(keycode, count);
    if (count === 1) this.o.sink.key(keycode, true);
  }

  /** `source` lets go; the remote hears it once nothing holds the key. */
  private letGo(source: string): void {
    const keycode = this.sources.get(source);
    if (keycode === undefined) return;
    this.sources.delete(source);
    const count = (this.holders.get(keycode) ?? 1) - 1;
    if (count > 0) {
      this.holders.set(keycode, count);
      return;
    }
    this.holders.delete(keycode);
    this.o.sink.key(keycode, false);
  }

  private position(e: MouseEvent): { x: number; y: number } | null {
    const geometry = this.o.geometry();
    if (!geometry) return null;
    const rect = this.o.element.getBoundingClientRect();
    const box: Size = { width: rect.width, height: rect.height };
    return pointerToRemote(
      e.clientX - rect.left,
      e.clientY - rect.top,
      box,
      geometry,
    );
  }

  private motion(e: MouseEvent): void {
    const p = this.position(e);
    if (p) this.o.sink.motion(p.x, p.y);
  }

  private onPointerMove(e: PointerEvent): void {
    this.motion(e);
  }

  private onPointerDown(e: PointerEvent): void {
    const button = evdevButton(e.button);
    // preventScroll: focusing must not jump the tab's scroll position.
    this.o.element.focus({ preventScroll: true });
    try {
      this.o.element.setPointerCapture(e.pointerId);
    } catch {
      // not capturable (synthetic or already released)
    }
    if (button === undefined) return;
    e.preventDefault();
    this.sendLocks(e);
    this.motion(e);
    this.pressedButtons.add(button);
    this.o.sink.button(button, true);
  }

  private onPointerUp(e: PointerEvent): void {
    const button = evdevButton(e.button);
    if (e.type === "pointercancel") {
      for (const b of this.pressedButtons) this.o.sink.button(b, false);
      this.pressedButtons.clear();
      return;
    }
    if (button === undefined || !this.pressedButtons.delete(button)) return;
    this.motion(e);
    this.o.sink.button(button, false);
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const rect = this.o.element.getBoundingClientRect();
    const events = wheelToAxis(e, this.wheel, rect.height);
    if (events.length === 0) return;
    for (const ev of events) {
      this.wheelAxes.add(ev.axis);
      this.o.sink.axis(ev.axis, ev.value, ev.discrete, false);
    }
    this.clearWheelTimer();
    const timer =
      this.o.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.wheelTimer = timer(() => this.endWheel(), WHEEL_STOP_MS);
  }

  private endWheel(): void {
    this.wheelTimer = null;
    for (const axis of this.wheelAxes)
      this.o.sink.axis(axis, 0, undefined, true);
    this.wheelAxes = new Set();
    this.wheel.x = 0;
    this.wheel.y = 0;
  }

  private clearWheelTimer(): void {
    if (this.wheelTimer === null) return;
    const clear =
      this.o.clearTimeout ?? ((h) => globalThis.clearTimeout(h as number));
    clear(this.wheelTimer);
    this.wheelTimer = null;
  }
}
