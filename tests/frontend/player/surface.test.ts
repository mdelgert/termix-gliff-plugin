import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Surface } from "../../../src/frontend/player/surface";
import { decodeCursorShape } from "../../../src/frontend/player/cursor";
import { picture } from "./fakes";

const draws: unknown[] = [];
const puts: unknown[] = [];

let container: HTMLElement;
let canvas: HTMLCanvasElement;
let overlay: HTMLCanvasElement;
let frames: Array<() => void>;
let wants: Array<{ width: number; height: number; scale: number }>;
let surface: Surface;

beforeEach(() => {
  vi.useFakeTimers();
  draws.length = 0;
  puts.length = 0;
  // jsdom has no 2D canvas.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    (() => ({
      drawImage: (p: unknown) => draws.push(p),
      putImageData: (d: unknown) => puts.push(d),
    })) as never,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
    "data:image/png;base64,AAAA",
  );
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    },
  );
  container = document.createElement("div");
  canvas = document.createElement("canvas");
  overlay = document.createElement("canvas");
  container.append(canvas, overlay);
  document.body.append(container);
  container.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: 1000,
      height: 800,
      right: 1000,
      bottom: 800,
    }) as DOMRect;
  frames = [];
  wants = [];
  surface = new Surface(
    { container, canvas, overlay },
    {
      onResize: (w) => wants.push(w),
      raf: (fn) => frames.push(fn),
    },
  );
});

afterEach(() => {
  surface.dispose();
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const geometry = {
  width: 1920,
  height: 1080,
  scaleMilli: 1000,
  viewWidth: 1920,
  viewHeight: 1080,
};

describe("surface", () => {
  it("sizes the canvas to the stream and letterboxes it in the container", () => {
    surface.setGeometry(geometry);
    expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
    expect(canvas.style.width).toBe("1000px");
    expect(canvas.style.height).toBe("562.5px");
    expect(canvas.style.left).toBe("0px");
    expect(canvas.style.top).toBe("118.75px");
    expect(canvas.tabIndex).toBe(0);
    expect(surface.inputElement).toBe(canvas);
  });

  it("letterboxes with the view box when the stream is reduced", () => {
    surface.setGeometry({
      ...geometry,
      width: 960,
      height: 540,
      viewWidth: 1000,
      viewHeight: 1600,
    });
    expect(canvas.style.width).toBe("500px");
    expect(canvas.style.height).toBe("800px");
    expect(canvas.style.left).toBe("250px");
  });

  it("draws the newest picture once per animation frame and closes every picture", () => {
    surface.setGeometry(geometry);
    const a = picture(1);
    const b = picture(2);
    surface.present(a);
    surface.present(b);
    expect(a.closed).toBe(true);
    expect(frames).toHaveLength(1);
    frames[0]();
    expect(draws).toEqual([b]);
    expect(b.closed).toBe(true);
    const c = picture(3);
    surface.present(c);
    expect(frames).toHaveLength(2);
  });

  it("asks for a resize after the container settles", () => {
    vi.spyOn(globalThis, "devicePixelRatio", "get").mockReturnValue(2);
    surface.setGeometry(geometry);
    vi.advanceTimersByTime(1);
    expect(wants).toEqual([{ width: 2000, height: 1600, scale: 2 }]);
  });

  it("uses the remote cursor image as the CSS cursor, hiding it on request", () => {
    surface.setGeometry(geometry);
    const shape = decodeCursorShape(
      { id: 5, width: 2, height: 2, hotX: 1, hotY: 1 },
      new Uint8Array(16).fill(200),
    )!;
    surface.setCursorShape(shape);
    surface.setCursorPos({ x: 10, y: 10, shapeId: 5, visible: true });
    expect(canvas.style.cursor).toContain("data:image/png;base64,AAAA");
    expect(canvas.style.cursor).toContain(" 1 1");
    surface.setCursorPos({ x: 10, y: 10, shapeId: 5, visible: false });
    expect(canvas.style.cursor).toBe("none");
  });

  it("applies a shape that arrives after the position that names it", () => {
    surface.setGeometry(geometry);
    surface.setCursorPos({ x: 0, y: 0, shapeId: 9, visible: true });
    expect(canvas.style.cursor).toBe("default");
    surface.setCursorShape(
      decodeCursorShape(
        { id: 9, width: 1, height: 1, hotX: 0, hotY: 0 },
        new Uint8Array(4).fill(255),
      )!,
    );
    expect(canvas.style.cursor).toContain("url(");
  });

  it("shows the overlay cursor only while the local pointer is elsewhere", () => {
    surface.setGeometry(geometry);
    surface.setCursorShape(
      decodeCursorShape(
        { id: 1, width: 4, height: 4, hotX: 1, hotY: 2 },
        new Uint8Array(64).fill(255),
      )!,
    );
    surface.setCursorPos({ x: 960, y: 540, shapeId: 1, visible: true });
    expect(overlay.style.display).toBe("block");
    // Centre of the picture box (0,118.75, 1000x562.5) minus the hotspot.
    expect(overlay.style.left).toBe("499px");
    expect(overlay.style.top).toBe("398px");
    canvas.dispatchEvent(new Event("pointerenter"));
    expect(overlay.style.display).toBe("none");
    canvas.dispatchEvent(new Event("pointerleave"));
    expect(overlay.style.display).toBe("block");
  });

  it("clears picture and cursor on reset()", () => {
    surface.setGeometry(geometry);
    const p = picture(1);
    surface.present(p);
    surface.reset();
    expect(p.closed).toBe(true);
    expect(canvas.width).toBe(0);
    expect(canvas.style.cursor).toBe("");
  });
});
