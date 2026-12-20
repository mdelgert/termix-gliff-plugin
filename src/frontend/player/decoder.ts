/**
 * WebCodecs H.264 pipeline: lazy configure from the first keyframe's SPS,
 * `optimizeForLatency`, drop-until-keyframe after any loss, an ack for every
 * frame the server sent (so its pacing never stalls), `RequestKeyframe` when
 * a picture is lost. The WebCodecs objects are injected so tests can fake
 * them; the real ones come from `globalThis`.
 */

import { codecFromAnnexB } from "./h264.js";

/** The slice of a WebCodecs `VideoFrame` the pipeline hands on. */
export interface DecodedPicture {
  readonly timestamp: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
  close(): void;
}

export interface DecoderLike {
  readonly decodeQueueSize: number;
  readonly state: string;
  configure(config: Record<string, unknown>): void;
  decode(chunk: unknown): void;
  close(): void;
}

export interface DecoderInit {
  output: (picture: DecodedPicture) => void;
  error: (error: Error) => void;
}

export interface WebCodecsApi {
  createDecoder(init: DecoderInit): DecoderLike;
  isConfigSupported(
    config: Record<string, unknown>,
  ): Promise<{ supported?: boolean }>;
  createChunk(init: {
    type: "key" | "delta";
    timestamp: number;
    data: Uint8Array;
  }): unknown;
}

/** WebCodecs from the page, or null when the browser has none. */
export function browserWebCodecs(
  scope: Record<string, unknown> = globalThis as Record<string, unknown>,
): WebCodecsApi | null {
  const Decoder = scope.VideoDecoder as
    | ((new (init: DecoderInit) => DecoderLike) & {
        isConfigSupported(
          config: Record<string, unknown>,
        ): Promise<{ supported?: boolean }>;
      })
    | undefined;
  const Chunk = scope.EncodedVideoChunk as
    | (new (init: {
        type: "key" | "delta";
        timestamp: number;
        data: Uint8Array;
      }) => unknown)
    | undefined;
  if (typeof Decoder !== "function" || typeof Chunk !== "function") {
    return null;
  }
  return {
    createDecoder: (init) => new Decoder(init),
    isConfigSupported: (config) => Decoder.isConfigSupported(config),
    createChunk: (init) => new Chunk(init),
  };
}

export interface FrameInput {
  frameId: number;
  keyframe: boolean;
  data: Uint8Array;
}

export interface PipelineHandlers {
  /** A decoded picture; the receiver must `close()` it. */
  onPicture(picture: DecodedPicture): void;
  /** Send a FrameAck for this frame. */
  onAck(frameId: number): void;
  /** Send RequestKeyframe. */
  onNeedKeyframe(): void;
  /** The stream cannot be decoded here; the session should stop. */
  onFatal(message: string): void;
}

/** Frames waiting in the decoder before newer ones are dropped. */
export const MAX_DECODE_QUEUE = 8;
/** Frames held while `isConfigSupported` runs. */
const MAX_HELD = 120;
/** Minimum gap between RequestKeyframe messages while waiting for one. */
export const KEYFRAME_RETRY_MS = 1000;

export class H264Pipeline {
  private decoder: DecoderLike | null = null;
  private codec: string | null = null;
  private waitingForKey = true;
  private configuring = false;
  private held: FrameInput[] = [];
  private readonly inFlight = new Set<number>();
  private lastKeyRequest = -Infinity;
  private closed = false;
  private epoch = 0;

  constructor(
    private readonly api: WebCodecsApi,
    private readonly handlers: PipelineHandlers,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** A new StreamConfig: throw the decoder away and wait for a keyframe. */
  reset(): void {
    this.epoch += 1;
    this.closeDecoder();
    this.codec = null;
    this.held = [];
    this.configuring = false;
    this.waitingForKey = true;
    this.lastKeyRequest = -Infinity;
  }

  close(): void {
    this.closed = true;
    this.reset();
  }

  /** Feeds one frame from the server. */
  decode(frame: FrameInput): void {
    if (this.closed) return;
    if (this.configuring) {
      if (this.held.length >= MAX_HELD) {
        this.held = [];
        this.drop(frame.frameId);
        this.waitingForKey = true;
        this.requestKeyframe();
        return;
      }
      this.held.push(frame);
      return;
    }
    if (this.waitingForKey && !frame.keyframe) {
      this.drop(frame.frameId);
      this.requestKeyframe();
      return;
    }
    if (frame.keyframe) {
      const codec = codecFromAnnexB(frame.data);
      if (codec === null) {
        // A keyframe with no SPS cannot start a stream.
        this.drop(frame.frameId);
        this.waitingForKey = true;
        this.requestKeyframe();
        return;
      }
      if (
        !this.decoder ||
        this.decoder.state === "closed" ||
        codec !== this.codec
      ) {
        this.held = [frame];
        void this.configure(codec);
        return;
      }
      this.waitingForKey = false;
    }
    this.submit(frame);
  }

  private async configure(codec: string): Promise<void> {
    this.configuring = true;
    const epoch = this.epoch;
    const config = {
      codec,
      optimizeForLatency: true,
      hardwareAcceleration: "no-preference",
    };
    let supported = false;
    try {
      supported = (await this.api.isConfigSupported(config)).supported === true;
    } catch {
      supported = false;
    }
    if (this.closed || epoch !== this.epoch) return;
    this.configuring = false;
    if (!supported) {
      const held = this.held;
      this.held = [];
      for (const f of held) this.handlers.onAck(f.frameId);
      this.handlers.onFatal(codec);
      return;
    }
    this.closeDecoder();
    this.codec = codec;
    try {
      const decoder = this.api.createDecoder({
        output: (picture) => this.output(picture),
        error: (error) => this.failed(error),
      });
      decoder.configure(config);
      this.decoder = decoder;
    } catch (error) {
      const held = this.held;
      this.held = [];
      for (const f of held) this.handlers.onAck(f.frameId);
      this.handlers.onFatal(
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    this.waitingForKey = false;
    const held = this.held;
    this.held = [];
    for (const f of held) {
      if (this.waitingForKey && !f.keyframe) this.drop(f.frameId);
      else this.submit(f);
    }
  }

  private submit(frame: FrameInput): void {
    const decoder = this.decoder;
    if (!decoder) {
      this.drop(frame.frameId);
      return;
    }
    if (decoder.decodeQueueSize > MAX_DECODE_QUEUE && !frame.keyframe) {
      // The decoder cannot keep up: skip to the next keyframe.
      this.drop(frame.frameId);
      this.waitingForKey = true;
      this.requestKeyframe();
      return;
    }
    try {
      // The frame id is the chunk timestamp: output order is decode order
      // (no B-frames), and the id maps the picture back to its ack.
      decoder.decode(
        this.api.createChunk({
          type: frame.keyframe ? "key" : "delta",
          timestamp: frame.frameId,
          data: frame.data,
        }),
      );
      this.inFlight.add(frame.frameId);
    } catch {
      this.drop(frame.frameId);
      this.recover();
    }
  }

  private output(picture: DecodedPicture): void {
    if (this.closed) {
      picture.close();
      return;
    }
    this.inFlight.delete(picture.timestamp);
    this.handlers.onAck(picture.timestamp);
    this.handlers.onPicture(picture);
  }

  private failed(_error: Error): void {
    if (this.closed) return;
    this.recover();
  }

  /** Decoder error: ack what was in it, rebuild on the next keyframe. */
  private recover(): void {
    this.closeDecoder();
    this.codec = null;
    this.waitingForKey = true;
    this.requestKeyframe();
  }

  private closeDecoder(): void {
    const decoder = this.decoder;
    this.decoder = null;
    for (const id of this.inFlight) this.handlers.onAck(id);
    this.inFlight.clear();
    if (decoder && decoder.state !== "closed") {
      try {
        decoder.close();
      } catch {
        // already closed
      }
    }
  }

  private drop(frameId: number): void {
    this.handlers.onAck(frameId);
  }

  private requestKeyframe(): void {
    const at = this.now();
    if (at - this.lastKeyRequest < KEYFRAME_RETRY_MS) return;
    this.lastKeyRequest = at;
    this.handlers.onNeedKeyframe();
  }
}
