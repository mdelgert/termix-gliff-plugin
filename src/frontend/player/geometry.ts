/**
 * Layout, pointer mapping and wheel conversion for the player. No DOM
 * imports: callers pass plain numbers.
 */

import { Axis } from "../../shared/gliff/types.js";

export interface Size {
  width: number;
  height: number;
}

export interface Box extends Size {
  x: number;
  y: number;
}

/**
 * Fits a `content`-shaped picture into `container`, centred, keeping the
 * aspect ratio (letterbox / pillarbox). Empty sizes give an empty box.
 * With a `devicePixelRatio`, the box is snapped to whole device pixels, so
 * a picture that fits 1:1 (a headless screen sized to the tab) is drawn
 * without resampling blur, and never ends up a fraction larger than the
 * container.
 */
export function fitBox(
  content: Size,
  container: Size,
  devicePixelRatio?: number,
): Box {
  if (
    content.width <= 0 ||
    content.height <= 0 ||
    container.width <= 0 ||
    container.height <= 0
  ) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const factor = Math.min(
    container.width / content.width,
    container.height / content.height,
  );
  if (devicePixelRatio !== undefined && devicePixelRatio > 0) {
    const dpr = devicePixelRatio;
    // Whole device pixels, never more than the container holds.
    const snap = (v: number, max: number) =>
      Math.min(Math.round(v * dpr), Math.floor(max * dpr)) / dpr;
    const w = snap(content.width * factor, container.width);
    const h = snap(content.height * factor, container.height);
    const offset = (free: number) => Math.floor((free * dpr) / 2) / dpr;
    return {
      x: offset(container.width - w),
      y: offset(container.height - h),
      width: w,
      height: h,
    };
  }
  // Hundredths of a pixel: no float noise in the CSS values.
  const round = (v: number) => Math.round(v * 100) / 100;
  const width = round(content.width * factor);
  const height = round(content.height * factor);
  return {
    x: round((container.width - width) / 2),
    y: round((container.height - height) / 2),
    width,
    height,
  };
}

/** What `StreamConfig` says about geometry. */
export interface StreamGeometry {
  /** Stream size in physical pixels. */
  width: number;
  height: number;
  /** Effective stream scale x1000; logical size = stream size / scale. */
  scaleMilli: number;
  /** Box the stream is stretched to before fitting (0 = use the stream size). */
  viewWidth: number;
  viewHeight: number;
}

/** The picture's aspect: the view box, falling back to the stream size. */
export function contentSize(geometry: StreamGeometry): Size {
  const useView = geometry.viewWidth > 0 && geometry.viewHeight > 0;
  return {
    width: useView ? geometry.viewWidth : geometry.width,
    height: useView ? geometry.viewHeight : geometry.height,
  };
}

/**
 * Maps a point inside the drawn picture to the remote's logical space:
 * (x, y) is relative to the picture box (not the container), `box` is the
 * picture's on-screen size. The picture is the stream stretched to the view
 * box, so the position is a fraction of the stream; the fraction times the
 * stream size is in physical pixels, divided by scale for logical ones.
 * Clamped to the picture, like gliff's own client.
 */
export function pointerToRemote(
  x: number,
  y: number,
  box: Size,
  geometry: StreamGeometry,
): { x: number; y: number } {
  if (box.width <= 0 || box.height <= 0 || geometry.width <= 0) {
    return { x: 0, y: 0 };
  }
  const scale = Math.max(geometry.scaleMilli / 1000, 0.01);
  const fx = Math.min(Math.max(x / box.width, 0), 1);
  const fy = Math.min(Math.max(y / box.height, 0), 1);
  return {
    x: (fx * geometry.width) / scale,
    y: (fy * geometry.height) / scale,
  };
}

/** Inverse of {@link pointerToRemote}: remote logical point -> picture box. */
export function remoteToPicture(
  x: number,
  y: number,
  box: Size,
  geometry: StreamGeometry,
): { x: number; y: number } {
  if (geometry.width <= 0 || geometry.height <= 0) return { x: 0, y: 0 };
  const scale = Math.max(geometry.scaleMilli / 1000, 0.01);
  return {
    x: ((x * scale) / geometry.width) * box.width,
    y: ((y * scale) / geometry.height) * box.height,
  };
}

/**
 * The size to ask the server for: the container in physical pixels, rounded
 * down to even numbers like gliff's client. Null below 64 px either way.
 */
export function resizeRequest(
  container: Size,
  devicePixelRatio: number,
): { width: number; height: number; scale: number } | null {
  const scale = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const width = Math.round(container.width * scale) & ~1;
  const height = Math.round(container.height * scale) & ~1;
  if (width < 64 || height < 64) return null;
  return { width, height, scale };
}

/**
 * gliff's gate for sending Resize: not when the server's view already
 * matches (or a request for this size is outstanding) at the same scale.
 */
export function needsResize(
  want: { width: number; height: number; scale: number },
  state: {
    view: Size;
    requested: Size | null;
    requestedScale: number | null;
  },
): boolean {
  const same = (s: Size | null) =>
    s !== null && s.width === want.width && s.height === want.height;
  return !(
    state.requestedScale === want.scale &&
    (same(state.view) || same(state.requested))
  );
}

// ---------------------------------------------------------------------------
// Wheel
// ---------------------------------------------------------------------------

/** One PointerAxis message body. */
export interface AxisEvent {
  axis: Axis;
  value: number;
  discrete?: number;
  stop: false;
}

/** Logical pixels per wheel line; gliff's client uses 15 per notch. */
export const PIXELS_PER_LINE = 15;
/** Pixel deltas of a mouse wheel notch in most browsers. */
const NOTCH_PIXELS = 100;

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  /** WheelEvent.deltaMode: 0 pixel, 1 line, 2 page. */
  deltaMode: number;
}

/** Carries sub-notch pixel deltas between wheel events. */
export interface WheelState {
  x: number;
  y: number;
}

/**
 * Wheel event -> PointerAxis bodies. Positive is down/right in both the
 * browser and gliff (GTK's convention). Line and page deltas are notches:
 * value = lines * 15 and discrete = +-lines. Pixel deltas (trackpads) are
 * sent as pixels with no discrete value, except that a mouse wheel's
 * 100-pixel notches also report discrete steps.
 */
export function wheelToAxis(
  input: WheelInput,
  state: WheelState,
  pageHeight: number,
): AxisEvent[] {
  const out: AxisEvent[] = [];
  const one = (axis: Axis, delta: number, key: "x" | "y") => {
    if (delta === 0 || !Number.isFinite(delta)) return;
    if (input.deltaMode === 1) {
      out.push({
        axis,
        value: delta * PIXELS_PER_LINE,
        discrete: Math.sign(delta) * Math.max(1, Math.round(Math.abs(delta))),
        stop: false,
      });
    } else if (input.deltaMode === 2) {
      const lines = delta * Math.max(1, pageHeight / PIXELS_PER_LINE);
      out.push({
        axis,
        value: lines * PIXELS_PER_LINE,
        discrete: Math.sign(delta),
        stop: false,
      });
    } else {
      state[key] += delta;
      const notches = Math.trunc(state[key] / NOTCH_PIXELS);
      state[key] -= notches * NOTCH_PIXELS;
      const event: AxisEvent = { axis, value: delta, stop: false };
      if (notches !== 0) event.discrete = notches;
      out.push(event);
    }
  };
  one(Axis.Vertical, input.deltaY, "y");
  one(Axis.Horizontal, input.deltaX, "x");
  return out;
}
