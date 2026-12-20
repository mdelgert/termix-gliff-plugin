/**
 * Remote cursor shapes. The payload is B8G8R8A8 (non-premultiplied), despite
 * the message name: gliff's client hands it to GDK as `B8g8r8a8`. Shapes
 * larger than 1024 px or with a payload of the wrong size are ignored, as
 * upstream does. The DOM-touching part (ImageData, data URLs) is injected so
 * this file stays testable.
 */

export const MAX_CURSOR = 1024;
/** Browsers ignore CSS cursor images above 128x128. */
export const MAX_CSS_CURSOR = 128;

export interface CursorImage {
  id: number;
  width: number;
  height: number;
  hotX: number;
  hotY: number;
  /** RGBA bytes, ready for ImageData. */
  rgba: Uint8ClampedArray;
  /** True when every pixel is transparent (a hidden cursor). */
  empty: boolean;
}

/** Validates a CursorShape and converts its BGRA payload to RGBA. */
export function decodeCursorShape(
  shape: {
    id: number;
    width: number;
    height: number;
    hotX: number;
    hotY: number;
  },
  bgra: Uint8Array,
): CursorImage | null {
  const { width, height } = shape;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_CURSOR ||
    height > MAX_CURSOR ||
    bgra.length !== width * height * 4
  ) {
    return null;
  }
  const rgba = new Uint8ClampedArray(bgra.length);
  let empty = true;
  for (let i = 0; i < bgra.length; i += 4) {
    rgba[i] = bgra[i + 2];
    rgba[i + 1] = bgra[i + 1];
    rgba[i + 2] = bgra[i];
    rgba[i + 3] = bgra[i + 3];
    if (bgra[i + 3] !== 0) empty = false;
  }
  return {
    id: shape.id,
    width,
    height,
    hotX: Math.min(Math.max(shape.hotX, 0), width - 1),
    hotY: Math.min(Math.max(shape.hotY, 0), height - 1),
    rgba,
    empty,
  };
}

/** Cursor shapes by id; the server resends a shape when it changes. */
export class CursorCache {
  private readonly shapes = new Map<number, CursorImage>();
  private readonly css = new Map<number, string>();

  constructor(private readonly limit = 64) {}

  set(image: CursorImage): void {
    this.shapes.delete(image.id);
    this.css.delete(image.id);
    this.shapes.set(image.id, image);
    while (this.shapes.size > this.limit) {
      const oldest = this.shapes.keys().next().value as number;
      this.shapes.delete(oldest);
      this.css.delete(oldest);
    }
  }

  get(id: number): CursorImage | undefined {
    return this.shapes.get(id);
  }

  /**
   * The CSS `cursor` value for a shape, built once through `toDataUrl`
   * (which renders the RGBA image to a `data:` URL). Falls back to `auto`
   * for hidden or oversized shapes and `none` when the server hides it.
   */
  cssCursor(
    id: number,
    toDataUrl: (image: CursorImage) => string | null,
  ): string {
    const image = this.shapes.get(id);
    if (!image) return "default";
    if (image.empty) return "none";
    if (image.width > MAX_CSS_CURSOR || image.height > MAX_CSS_CURSOR) {
      return "default";
    }
    let value = this.css.get(id);
    if (value === undefined) {
      const url = toDataUrl(image);
      value = url
        ? `url("${url}") ${image.hotX} ${image.hotY}, default`
        : "default";
      this.css.set(id, value);
    }
    return value;
  }

  clear(): void {
    this.shapes.clear();
    this.css.clear();
  }
}
