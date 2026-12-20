/**
 * Minimal CBOR (RFC 8949) codec, just enough for the gliff messages. Upstream
 * uses minicbor; this reads what it writes and what a newer peer may add.
 *
 * Encoder: definite-length arrays, unsigned ints, bool, null, text, byte
 * strings, f32 and f64, written the way minicbor's derive does (a struct is
 * an array of its fields, an enum is `[variant, [fields]]`).
 *
 * Decoder: also takes negative ints, indefinite arrays/strings, half floats,
 * maps and tags (so unknown values can be skipped), with depth and size
 * limits. No Termix, DOM or Node imports.
 */

export class CborError extends Error {
  override name = "CborError";
}

/** Most nesting levels a decoder follows. */
export const MAX_DEPTH = 16;
/** Most items one array or map may declare. */
export const MAX_ITEMS = 1 << 16;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

// ---------------------------------------------------------------------------
// Encoder
// ---------------------------------------------------------------------------

export class CborEncoder {
  private buf = new Uint8Array(256);
  private len = 0;

  private reserve(n: number): void {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  private head(major: number, value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new CborError(`cannot encode ${value} as an unsigned integer`);
    }
    const m = major << 5;
    this.reserve(9);
    if (value < 24) {
      this.buf[this.len++] = m | value;
    } else if (value < 0x100) {
      this.buf[this.len++] = m | 24;
      this.buf[this.len++] = value;
    } else if (value < 0x10000) {
      this.buf[this.len++] = m | 25;
      this.buf[this.len++] = value >>> 8;
      this.buf[this.len++] = value & 0xff;
    } else if (value < 0x100000000) {
      this.buf[this.len++] = m | 26;
      new DataView(this.buf.buffer).setUint32(this.len, value);
      this.len += 4;
    } else {
      this.buf[this.len++] = m | 27;
      new DataView(this.buf.buffer).setBigUint64(this.len, BigInt(value));
      this.len += 8;
    }
  }

  /** Unsigned integer (u16/u32/u64 up to MAX_SAFE_INTEGER). */
  uint(value: number): this {
    this.head(0, value);
    return this;
  }

  /** Signed integer (i32 fields such as Rect and cursor hotspots). */
  int(value: number): this {
    if (!Number.isSafeInteger(value)) {
      throw new CborError(`cannot encode ${value} as an integer`);
    }
    if (value >= 0) this.head(0, value);
    else this.head(1, -1 - value);
    return this;
  }

  bool(value: boolean): this {
    this.reserve(1);
    this.buf[this.len++] = value ? 0xf5 : 0xf4;
    return this;
  }

  null(): this {
    this.reserve(1);
    this.buf[this.len++] = 0xf6;
    return this;
  }

  text(value: string): this {
    const bytes = textEncoder.encode(value);
    this.head(3, bytes.length);
    this.reserve(bytes.length);
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
    return this;
  }

  bytes(value: Uint8Array): this {
    this.head(2, value.length);
    this.reserve(value.length);
    this.buf.set(value, this.len);
    this.len += value.length;
    return this;
  }

  /** Array header; the caller then writes exactly `length` items. */
  array(length: number): this {
    this.head(4, length);
    return this;
  }

  /** f32, as upstream writes `f32` fields. */
  f32(value: number): this {
    this.reserve(5);
    this.buf[this.len++] = 0xfa;
    new DataView(this.buf.buffer).setFloat32(this.len, value);
    this.len += 4;
    return this;
  }

  /** f64, as upstream writes `f64` fields. */
  f64(value: number): this {
    this.reserve(9);
    this.buf[this.len++] = 0xfb;
    new DataView(this.buf.buffer).setFloat64(this.len, value);
    this.len += 8;
    return this;
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

// ---------------------------------------------------------------------------
// Decoder
// ---------------------------------------------------------------------------

type Major = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export class CborDecoder {
  private pos = 0;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.length);
  }

  get position(): number {
    return this.pos;
  }

  set position(pos: number) {
    this.pos = pos;
  }

  get done(): boolean {
    return this.pos >= this.data.length;
  }

  private need(n: number): void {
    if (this.data.length - this.pos < n) {
      throw new CborError("unexpected end of CBOR data");
    }
  }

  private byte(): number {
    this.need(1);
    return this.data[this.pos++]!;
  }

  /** The next item's major type, without consuming it. */
  peekMajor(): Major {
    this.need(1);
    return (this.data[this.pos]! >> 5) as Major;
  }

  /** True (and consumed) if the next item is null. */
  optionalNull(): boolean {
    this.need(1);
    if (this.data[this.pos] === 0xf6) {
      this.pos++;
      return true;
    }
    return false;
  }

  /**
   * Read head: returns `{ major, value }`; for indefinite-length items
   * `value` is -1. Values above MAX_SAFE_INTEGER are rejected.
   */
  private readHead(): { major: Major; value: number; info: number } {
    const initial = this.byte();
    const major = (initial >> 5) as Major;
    const info = initial & 0x1f;
    let value: number;
    if (info < 24) {
      value = info;
    } else if (info === 24) {
      this.need(1);
      value = this.data[this.pos++]!;
    } else if (info === 25) {
      this.need(2);
      value = this.view.getUint16(this.pos);
      this.pos += 2;
    } else if (info === 26) {
      this.need(4);
      value = this.view.getUint32(this.pos);
      this.pos += 4;
    } else if (info === 27) {
      this.need(8);
      const big = this.view.getBigUint64(this.pos);
      this.pos += 8;
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
        // Major 7 here is a float, read through float(), never as a head value.
        if (major === 7) return { major, value: 0, info };
        throw new CborError("integer above Number.MAX_SAFE_INTEGER");
      }
      value = Number(big);
    } else if (info === 31) {
      // Indefinite length: only byte/text strings, arrays and maps have it.
      if (major < 2 || major > 5) {
        throw new CborError(`invalid CBOR additional info ${info}`);
      }
      value = -1;
    } else {
      throw new CborError(`invalid CBOR additional info ${info}`);
    }
    return { major, value, info };
  }

  /** Unsigned integer, at most `max` (default MAX_SAFE_INTEGER). */
  uint(max = Number.MAX_SAFE_INTEGER): number {
    const { major, value } = this.readHead();
    if (major !== 0) throw new CborError("expected an unsigned integer");
    if (value > max) throw new CborError(`integer ${value} above ${max}`);
    return value;
  }

  /** Signed integer within `[min, max]` (default i32). */
  int(min = -0x80000000, max = 0x7fffffff): number {
    const { major, value } = this.readHead();
    let n: number;
    if (major === 0) n = value;
    else if (major === 1) n = -1 - value;
    else throw new CborError("expected an integer");
    if (n < min || n > max) throw new CborError(`integer ${n} out of range`);
    return n;
  }

  bool(): boolean {
    const b = this.byte();
    if (b === 0xf5) return true;
    if (b === 0xf4) return false;
    throw new CborError("expected a boolean");
  }

  /** Float of any width (half, single, double). */
  float(): number {
    const initial = this.byte();
    if (initial === 0xf9) {
      this.need(2);
      const h = this.view.getUint16(this.pos);
      this.pos += 2;
      return halfToNumber(h);
    }
    if (initial === 0xfa) {
      this.need(4);
      const v = this.view.getFloat32(this.pos);
      this.pos += 4;
      return v;
    }
    if (initial === 0xfb) {
      this.need(8);
      const v = this.view.getFloat64(this.pos);
      this.pos += 8;
      return v;
    }
    throw new CborError("expected a float");
  }

  /** Text string, definite or indefinite length. */
  text(maxBytes = MAX_FRAME_TEXT): string {
    return textDecoder.decode(this.stringBytes(3, maxBytes));
  }

  /** Byte string, definite or indefinite length. Returns a view. */
  bytes(maxBytes = MAX_FRAME_TEXT): Uint8Array {
    return this.stringBytes(2, maxBytes);
  }

  private stringBytes(major: 2 | 3, maxBytes: number): Uint8Array {
    const head = this.readHead();
    if (head.major !== major) {
      throw new CborError(`expected a ${major === 3 ? "text" : "byte"} string`);
    }
    if (head.value >= 0) return this.take(head.value, maxBytes);
    // Indefinite: definite chunks of the same major type until a break.
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      this.need(1);
      if (this.data[this.pos] === 0xff) {
        this.pos++;
        break;
      }
      const chunk = this.readHead();
      if (chunk.major !== major || chunk.value < 0) {
        throw new CborError("bad chunk in an indefinite string");
      }
      const piece = this.take(chunk.value, maxBytes);
      total += piece.length;
      if (total > maxBytes) throw new CborError("string too long");
      parts.push(piece);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  private take(n: number, maxBytes: number): Uint8Array {
    if (n > maxBytes) throw new CborError("string too long");
    this.need(n);
    const out = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /**
   * Array header. Returns the length, or -1 for an indefinite array (then
   * the caller must use {@link arrayEnd} to find the end).
   */
  array(): number {
    const { major, value } = this.readHead();
    if (major !== 4) throw new CborError("expected an array");
    if (value > MAX_ITEMS) throw new CborError("array too long");
    return value;
  }

  /**
   * For an array opened with {@link array}: true when its items are used up.
   * Pass the declared length, the number of items read so far.
   */
  arrayEnd(length: number, read: number): boolean {
    if (length >= 0) return read >= length;
    this.need(1);
    if (this.data[this.pos] === 0xff) {
      this.pos++;
      return true;
    }
    return false;
  }

  /** Skip one item of any type, including nested ones. */
  skip(depth = 0): void {
    if (depth > MAX_DEPTH) throw new CborError("CBOR nested too deeply");
    const initial = this.data[this.pos];
    if (initial === undefined)
      throw new CborError("unexpected end of CBOR data");
    const major = (initial >> 5) as Major;
    if (major === 7) {
      // Simple values and floats: the head consumes their content.
      this.float0();
      return;
    }
    const { value } = this.readHead();
    switch (major) {
      case 0:
      case 1:
        return;
      case 2:
      case 3:
        if (value >= 0) {
          this.need(value);
          this.pos += value;
        } else {
          this.skipIndefinite(depth);
        }
        return;
      case 4:
      case 5: {
        const per = major === 5 ? 2 : 1;
        if (value > MAX_ITEMS) throw new CborError("CBOR container too long");
        if (value >= 0) {
          for (let i = 0; i < value * per; i++) this.skip(depth + 1);
        } else {
          for (;;) {
            this.need(1);
            if (this.data[this.pos] === 0xff) {
              this.pos++;
              return;
            }
            for (let i = 0; i < per; i++) this.skip(depth + 1);
          }
        }
        return;
      }
      case 6:
        this.skip(depth + 1);
        return;
    }
  }

  private skipIndefinite(depth: number): void {
    for (;;) {
      this.need(1);
      if (this.data[this.pos] === 0xff) {
        this.pos++;
        return;
      }
      this.skip(depth + 1);
    }
  }

  /** Consume a major-7 item (simple value or float). */
  private float0(): void {
    const info = this.data[this.pos]! & 0x1f;
    this.pos++;
    const extra =
      info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
    if (info > 27)
      throw new CborError("unexpected CBOR break or reserved value");
    this.need(extra);
    this.pos += extra;
  }
}

/** Longest text/byte string a decoder takes by default (the frame body cap). */
const MAX_FRAME_TEXT = 1 << 20;

function halfToNumber(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * frac * 2 ** -24;
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}
