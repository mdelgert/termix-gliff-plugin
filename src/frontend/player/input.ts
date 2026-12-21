/**
 * Keyboard, pointer and wheel capture for the canvas. The canvas is
 * focusable: while it has focus every mapped key goes to the remote and is
 * kept from the browser. Shift+Escape (gliff's default release chord)
 * releases the keyboard; clicking the picture captures it again.
 *
 * Auto-repeat keydowns are not forwarded: the player does not advertise the
 * `client-repeat` feature, so the server repeats held keys itself.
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
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

const WHEEL_STOP_MS = 150;

export class InputController {
  private readonly pressedKeys = new Set<number>();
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

  /** Releases every key and button the remote thinks is down. */
  releaseAll(): void {
    for (const key of this.pressedKeys) this.o.sink.key(key, false);
    this.pressedKeys.clear();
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
      if (e.repeat || this.pressedKeys.has(keycode)) return;
      this.sendLocks(e);
      this.pressedKeys.add(keycode);
      this.o.sink.key(keycode, true);
    } else if (this.pressedKeys.delete(keycode)) {
      this.o.sink.key(keycode, false);
    }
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
