import {
  HEADER_LEN,
  MAX_FRAME_BODY,
  MAX_FRAME_PAYLOAD,
  RELAY_MAX_FRAME_BYTES,
} from "../shared/gliff/types.js";

/**
 * Header-only gliff frame splitting for the relay. The backend never decodes
 * gliff messages: it reads the 8-byte little-endian header
 * (`u32 bodyLen | u32 payloadLen`), checks the limits, and cuts the byte
 * stream on frame boundaries so each WebSocket message holds one whole frame.
 *
 * Kept separate from the protocol worker's `src/shared/gliff/frame.ts` on
 * purpose, so the relay depends only on the frozen constants in types.ts.
 */

/** A header that breaks the limits, or a frame that does not match its header. */
export class FrameSizeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameSizeError";
  }
}

/** Whole-frame size from a header, or a FrameSizeError when it breaks a limit. */
export function frameLength(bodyLen: number, payloadLen: number): number {
  if (bodyLen > MAX_FRAME_BODY) {
    throw new FrameSizeError(
      `frame body of ${bodyLen} bytes is over the ${MAX_FRAME_BODY} byte limit`,
    );
  }
  if (payloadLen > MAX_FRAME_PAYLOAD) {
    throw new FrameSizeError(
      `frame payload of ${payloadLen} bytes is over the ${MAX_FRAME_PAYLOAD} byte limit`,
    );
  }
  const total = HEADER_LEN + bodyLen + payloadLen;
  if (total > RELAY_MAX_FRAME_BYTES) {
    throw new FrameSizeError(
      `frame of ${total} bytes is over the relay's ${RELAY_MAX_FRAME_BYTES} byte limit`,
    );
  }
  return total;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

/**
 * Checks one frame from the browser: its header must be within the limits
 * and say exactly as many bytes as the message holds. Throws FrameSizeError.
 */
export function checkWholeFrame(frame: Uint8Array): void {
  if (frame.byteLength < HEADER_LEN) {
    throw new FrameSizeError(
      `frame of ${frame.byteLength} bytes is shorter than its header`,
    );
  }
  const total = frameLength(readU32LE(frame, 0), readU32LE(frame, 4));
  if (total !== frame.byteLength) {
    throw new FrameSizeError(
      `frame header says ${total} bytes but the message holds ${frame.byteLength}`,
    );
  }
}

/**
 * Feed it stdout chunks of any size; it hands back whole frames, each one
 * contiguous Buffer (header + body + payload). Checks each header before
 * buffering the rest of its frame, so an oversized frame is refused without
 * holding it.
 */
export class FrameSplitter {
  private chunks: Buffer[] = [];
  private held = 0;
  /** Whole-frame length of the frame being collected, once its header is in. */
  private need = 0;

  /** Bytes held for an incomplete frame. */
  get pending(): number {
    return this.held;
  }

  push(chunk: Uint8Array): Buffer[] {
    if (chunk.byteLength === 0) return [];
    this.chunks.push(
      Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
    );
    this.held += chunk.byteLength;
    const out: Buffer[] = [];
    for (;;) {
      if (this.need === 0) {
        if (this.held < HEADER_LEN) break;
        const head = this.peek(HEADER_LEN);
        this.need = frameLength(readU32LE(head, 0), readU32LE(head, 4));
      }
      if (this.held < this.need) break;
      out.push(this.take(this.need));
      this.need = 0;
    }
    return out;
  }

  /** The first `n` bytes held, without removing them. */
  private peek(n: number): Buffer {
    const first = this.chunks[0]!;
    if (first.byteLength >= n) return first.subarray(0, n);
    return Buffer.concat(this.chunks, this.held).subarray(0, n);
  }

  /** Removes and returns the first `n` bytes held as one Buffer. */
  private take(n: number): Buffer {
    const first = this.chunks[0]!;
    let frame: Buffer;
    if (first.byteLength === n) {
      frame = first;
      this.chunks.shift();
    } else if (first.byteLength > n) {
      // Copy, so the frame does not pin the rest of a large chunk.
      frame = Buffer.from(first.subarray(0, n));
      this.chunks[0] = first.subarray(n);
    } else {
      const all = Buffer.concat(this.chunks, this.held);
      frame = Buffer.from(all.subarray(0, n));
      this.chunks = all.byteLength > n ? [all.subarray(n)] : [];
    }
    this.held -= n;
    return frame;
  }
}

/**
 * gliff `ClientMsg::Bye` as one whole frame: header `bodyLen 3, payloadLen
 * 0`, then CBOR `[12, []]` (`82 0c 80`), the same shape upstream's
 * `minicbor` gives a unit variant (msg.rs tests encode RequestKeyframe as
 * `820780`). The relay sends it when the browser goes away without one.
 */
export const BYE_FRAME: Uint8Array = Uint8Array.of(
  3,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0x82,
  0x0c,
  0x80,
);

/** Whether a whole frame from the browser is exactly the Bye frame. */
export function isByeFrame(frame: Uint8Array): boolean {
  if (frame.byteLength !== BYE_FRAME.byteLength) return false;
  for (let i = 0; i < frame.byteLength; i += 1) {
    if (frame[i] !== BYE_FRAME[i]) return false;
  }
  return true;
}
