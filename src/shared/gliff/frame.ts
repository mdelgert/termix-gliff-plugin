/**
 * Wire framing (upstream `crates/gliff-proto/src/frame.rs`): an 8-byte
 * little-endian header `u32 bodyLen | u32 payloadLen`, then the CBOR body,
 * then the raw payload. No Termix, DOM or Node imports.
 */
import {
  HEADER_LEN,
  MAX_FRAME_BODY,
  MAX_FRAME_PAYLOAD,
  type FrameHeader,
  type FrameLimitError,
  type FrameReaderLike,
  type RawFrame,
} from "./types.js";

/** Error for a frame that breaks the size limits or is malformed. */
export class GliffFrameLimitError extends Error implements FrameLimitError {
  override name = "FrameLimitError" as const;
}

function limitError(message: string): FrameLimitError {
  return new GliffFrameLimitError(message);
}

/**
 * Read a header at `offset`. Returns null until 8 bytes are available.
 * Does not check limits: use {@link checkHeader} (FrameReader does).
 */
export function readFrameHeader(
  bytes: Uint8Array,
  offset = 0,
): FrameHeader | null {
  if (offset < 0 || bytes.length - offset < HEADER_LEN) return null;
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset + offset,
    HEADER_LEN,
  );
  return {
    bodyLen: view.getUint32(0, true),
    payloadLen: view.getUint32(4, true),
  };
}

/** Throws FrameLimitError unless the header is within the upstream limits. */
export function checkHeader(header: FrameHeader): void {
  if (header.bodyLen > MAX_FRAME_BODY) {
    throw limitError(
      `frame body of ${header.bodyLen} bytes exceeds ${MAX_FRAME_BODY}`,
    );
  }
  if (header.payloadLen > MAX_FRAME_PAYLOAD) {
    throw limitError(
      `frame payload of ${header.payloadLen} bytes exceeds ${MAX_FRAME_PAYLOAD}`,
    );
  }
}

/** Write a header into `out` at `offset`. */
export function writeFrameHeader(
  out: Uint8Array,
  header: FrameHeader,
  offset = 0,
): void {
  const view = new DataView(out.buffer, out.byteOffset + offset, HEADER_LEN);
  view.setUint32(0, header.bodyLen, true);
  view.setUint32(4, header.payloadLen, true);
}

/** Build one whole frame from a CBOR body and a payload. Checks the limits. */
export function buildFrame(
  body: Uint8Array,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const header = { bodyLen: body.length, payloadLen: payload.length };
  checkHeader(header);
  const out = new Uint8Array(HEADER_LEN + body.length + payload.length);
  writeFrameHeader(out, header);
  out.set(body, HEADER_LEN);
  out.set(payload, HEADER_LEN + body.length);
  return out;
}

/**
 * Split one whole frame (header + body + payload) into body and payload
 * views. The header lengths must equal the frame length exactly.
 */
export function splitFrame(frame: Uint8Array): RawFrame {
  const header = readFrameHeader(frame);
  if (!header) throw limitError("frame shorter than its 8-byte header");
  checkHeader(header);
  if (HEADER_LEN + header.bodyLen + header.payloadLen !== frame.length) {
    throw limitError("frame length does not match its header");
  }
  const bodyEnd = HEADER_LEN + header.bodyLen;
  return {
    body: frame.subarray(HEADER_LEN, bodyEnd),
    payload: frame.subarray(bodyEnd),
  };
}

/**
 * Incremental reader: feed arbitrary chunks, get whole frames back, each one
 * contiguous (header + body + payload). Throws FrameLimitError on an
 * oversized header before buffering the frame; after a throw the reader is
 * unusable (the stream is out of sync) and keeps throwing.
 */
export class FrameReader implements FrameReaderLike {
  private chunks: Uint8Array[] = [];
  private held = 0;
  /** Parsed header of the frame being assembled. */
  private header: FrameHeader | null = null;
  private failed: Error | null = null;

  /** Bytes held for an incomplete frame. */
  get pending(): number {
    return this.held;
  }

  push(chunk: Uint8Array): Uint8Array[] {
    if (this.failed) throw this.failed;
    if (chunk.length > 0) {
      this.chunks.push(chunk);
      this.held += chunk.length;
    }
    const frames: Uint8Array[] = [];
    try {
      for (;;) {
        if (!this.header) {
          if (this.held < HEADER_LEN) break;
          const header = readFrameHeader(this.take(HEADER_LEN, false))!;
          checkHeader(header);
          this.header = header;
        }
        const total = HEADER_LEN + this.header.bodyLen + this.header.payloadLen;
        if (this.held < total) break;
        frames.push(this.take(total, true));
        this.header = null;
      }
    } catch (err) {
      this.failed = err as Error;
      this.chunks = [];
      this.held = 0;
      throw err;
    }
    return frames;
  }

  /** The first `n` bytes as one contiguous array; `consume` drops them. */
  private take(n: number, consume: boolean): Uint8Array {
    const first = this.chunks[0]!;
    if (first.length >= n) {
      const out = first.subarray(0, n);
      if (consume) {
        if (first.length === n) this.chunks.shift();
        else this.chunks[0] = first.subarray(n);
        this.held -= n;
      }
      // A view into the caller's chunk is fine to hand out only when the
      // chunk holds exactly this frame's start; copy so frames never alias
      // bytes the caller may reuse.
      return consume ? out.slice() : out;
    }
    const out = new Uint8Array(n);
    let filled = 0;
    let used = 0;
    while (filled < n) {
      const c = this.chunks[used]!;
      const take = Math.min(c.length, n - filled);
      out.set(c.subarray(0, take), filled);
      filled += take;
      if (take === c.length) used++;
      else if (consume) this.chunks[used] = c.subarray(take);
    }
    if (consume) {
      this.chunks.splice(0, used);
      this.held -= n;
    } else if (used > 0) {
      // Coalesce the header bytes so repeated peeks stay cheap.
      this.chunks = [this.joinAll()];
    }
    return out;
  }

  private joinAll(): Uint8Array {
    const out = new Uint8Array(this.held);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}
