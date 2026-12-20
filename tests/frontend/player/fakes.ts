import type {
  DecodedPicture,
  DecoderInit,
  DecoderLike,
  WebCodecsApi,
} from "../../../src/frontend/player/decoder";
import type { SocketLike } from "../../../src/frontend/player/session";

export class FakeSocket implements SocketLike {
  binaryType = "blob";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  sent: Array<string | Uint8Array> = [];
  closed: number | null | undefined = undefined;

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }
  close(code?: number): void {
    this.closed = code ?? null;
  }
  /** JSON control messages sent so far. */
  get controls(): Array<Record<string, unknown>> {
    return this.sent
      .filter((s): s is string => typeof s === "string")
      .map((s) => JSON.parse(s));
  }
  open(): void {
    this.onopen?.({});
  }
  control(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  binary(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes.buffer.slice(0) });
  }
  drop(): void {
    this.onclose?.({ code: 1006 });
  }
}

export interface FakeDecoder extends Omit<DecoderLike, "state"> {
  state: string;
  chunks: Array<{ type: string; timestamp: number; data: Uint8Array }>;
  configured: Array<Record<string, unknown>>;
  init: DecoderInit;
  queue: number;
  closedByUs: boolean;
}

export function fakeWebCodecs(
  options: { supported?: boolean; decodeThrows?: () => boolean } = {},
): WebCodecsApi & { decoders: FakeDecoder[] } {
  const decoders: FakeDecoder[] = [];
  return {
    decoders,
    isConfigSupported: async () => ({ supported: options.supported ?? true }),
    createChunk: (init) => init,
    createDecoder: (init) => {
      const decoder: FakeDecoder = {
        init,
        chunks: [],
        configured: [],
        queue: 0,
        closedByUs: false,
        state: "unconfigured",
        get decodeQueueSize() {
          return decoder.queue;
        },
        configure(config) {
          decoder.configured.push(config);
          decoder.state = "configured";
        },
        decode(chunk) {
          if (options.decodeThrows?.()) throw new Error("decode failed");
          decoder.chunks.push(
            chunk as { type: string; timestamp: number; data: Uint8Array },
          );
        },
        close() {
          decoder.state = "closed";
          decoder.closedByUs = true;
        },
      };
      decoders.push(decoder);
      return decoder;
    },
  };
}

export function picture(timestamp: number): DecodedPicture & {
  closed: boolean;
} {
  const p = {
    timestamp,
    displayWidth: 16,
    displayHeight: 16,
    closed: false,
    close() {
      p.closed = true;
    },
  };
  return p;
}

/** An Annex B access unit: SPS (Constrained Baseline 3.1) + PPS + IDR. */
export const KEYFRAME = new Uint8Array([
  0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0xda, 0x01, 0, 0, 1, 0x68, 0xce, 0x3c,
  0x80, 0, 0, 1, 0x65, 0x88, 0x84,
]);
/** A non-IDR slice. */
export const DELTA = new Uint8Array([0, 0, 1, 0x41, 0x9a, 0x02]);
