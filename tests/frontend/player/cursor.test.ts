import { describe, expect, it, vi } from "vitest";
import {
  CursorCache,
  decodeCursorShape,
  MAX_CSS_CURSOR,
} from "../../../src/frontend/player/cursor";

const shape = { id: 1, width: 2, height: 1, hotX: 1, hotY: 0 };

describe("cursor shapes", () => {
  it("converts the BGRA payload to RGBA", () => {
    const image = decodeCursorShape(
      shape,
      new Uint8Array([10, 20, 30, 255, 1, 2, 3, 128]),
    );
    expect(Array.from(image!.rgba)).toEqual([30, 20, 10, 255, 3, 2, 1, 128]);
    expect(image!.empty).toBe(false);
    expect(image!.hotX).toBe(1);
  });

  it("flags a fully transparent shape", () => {
    expect(decodeCursorShape(shape, new Uint8Array(8))!.empty).toBe(true);
  });

  it("rejects bad sizes, like upstream", () => {
    expect(decodeCursorShape(shape, new Uint8Array(7))).toBeNull();
    expect(
      decodeCursorShape({ ...shape, width: 0 }, new Uint8Array(0)),
    ).toBeNull();
    expect(
      decodeCursorShape(
        { ...shape, width: 1025, height: 1 },
        new Uint8Array(1025 * 4),
      ),
    ).toBeNull();
  });

  it("clamps the hotspot into the image", () => {
    const image = decodeCursorShape(
      { ...shape, hotX: 9, hotY: -3 },
      new Uint8Array(8),
    );
    expect([image!.hotX, image!.hotY]).toEqual([1, 0]);
  });
});

describe("cursor cache", () => {
  const make = (id: number, w = 2, h = 1, alpha = 255) =>
    decodeCursorShape(
      { id, width: w, height: h, hotX: 0, hotY: 0 },
      new Uint8Array(w * h * 4).fill(alpha),
    )!;

  it("builds the CSS cursor once per shape", () => {
    const cache = new CursorCache();
    cache.set(make(1));
    const toUrl = vi.fn(() => "data:image/png;base64,AA");
    const css = cache.cssCursor(1, toUrl);
    expect(css).toBe('url("data:image/png;base64,AA") 0 0, default');
    cache.cssCursor(1, toUrl);
    expect(toUrl).toHaveBeenCalledTimes(1);
  });

  it("hides empty shapes and falls back for big or unknown ones", () => {
    const cache = new CursorCache();
    cache.set(make(1, 2, 1, 0));
    cache.set(make(2, MAX_CSS_CURSOR + 1, 1));
    expect(cache.cssCursor(1, () => "x")).toBe("none");
    expect(cache.cssCursor(2, () => "x")).toBe("default");
    expect(cache.cssCursor(9, () => "x")).toBe("default");
    cache.set(make(3));
    expect(cache.cssCursor(3, () => null)).toBe("default");
  });

  it("replaces a resent shape and evicts the oldest past the limit", () => {
    const cache = new CursorCache(2);
    cache.set(make(1));
    cache.cssCursor(1, () => "a");
    cache.set(make(1));
    expect(cache.cssCursor(1, () => "b")).toContain("b");
    cache.set(make(2));
    cache.set(make(3));
    expect(cache.get(1)).toBeUndefined();
    expect(cache.get(3)).toBeDefined();
  });
});
