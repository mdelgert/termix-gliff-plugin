/**
 * One gliff session from the browser's side: the relay WebSocket, the
 * protocol handshake, the decoder pipeline, input encoding, clipboard,
 * stats and reconnect. No React and no DOM globals beyond what is injected,
 * so it runs under test with a fake socket and a fake decoder.
 */

import {
  Axis,
  ChromaMode,
  Codec,
  FEATURE_LOCK_STATE,
  RELAY_VERSION,
  type ClientMsg,
  type ClientSessionLike,
  type GliffSessionOptions,
  type RelayClientControl,
  type RelayServerControl,
  type ServerMsg,
  type SessionState,
  type VideoPipeline,
} from "../../shared/gliff/types.js";
import type { ProtocolApi } from "../protocol.js";
import {
  MAX_RECONNECT_ATTEMPTS,
  errorRetryable,
  reconnectDelay,
} from "./backoff.js";
import {
  ClipboardBridge,
  type ClipboardImage,
  type ClipboardKind,
  type OutFrame,
} from "./clipboard.js";
import { NO_WEBCODECS } from "./errors.js";
import { decodeCursorShape, type CursorImage } from "./cursor.js";
import {
  H264Pipeline,
  type DecodedPicture,
  type WebCodecsApi,
} from "./decoder.js";
import { needsResize, type StreamGeometry } from "./geometry.js";
import { DualPairer } from "./dual420.js";
import type { InputSink } from "./input.js";
import { StatsMeter, type StatsSnapshot } from "./stats.js";

/** The slice of a WebSocket the session uses. */
export interface SocketLike {
  binaryType: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface SessionConfig {
  hostId: number;
  options?: GliffSessionOptions;
  /** Largest stream the client takes, in physical pixels. */
  maxWidth: number;
  maxHeight: number;
  /**
   * Advertise Dual420 (4:4:4) as well as Single420: only when the page can
   * recombine it (dual-renderer.ts `dualRenderingSupported`).
   */
  dual420?: boolean;
  /** XKB keymap text for Hello ("" keeps the remote's keymap). */
  keymap?: string;
}

export interface SessionEvents {
  state(state: SessionState): void;
  stats(stats: StatsSnapshot): void;
  /** A decoded picture; the receiver must `close()` it. */
  picture(picture: DecodedPicture): void;
  streamConfig(geometry: StreamGeometry): void;
  cursorShape(image: CursorImage): void;
  cursorPos(pos: {
    x: number;
    y: number;
    shapeId: number;
    visible: boolean;
  }): void;
  remoteClipboardOffer(available: boolean): void;
  remoteClipboardText(text: string): void;
  /** The remote offers (or stopped offering) a picture. */
  remoteClipboardImageOffer?(available: boolean): void;
  /** A requested remote picture arrived. */
  remoteClipboardImage?(image: ClipboardImage): void;
  /** Reconnect scheduled (attempt, delay) or finished (null). */
  reconnecting(info: { attempt: number; delayMs: number } | null): void;
}

export interface SessionDeps {
  protocol: ProtocolApi;
  /** Opens the relay socket (`app.wsUrl` + `new WebSocket`), or null. */
  openSocket(): Promise<SocketLike | null>;
  webcodecs: WebCodecsApi | null;
  now?(): number;
  setTimeout?(fn: () => void, ms: number): unknown;
  clearTimeout?(handle: unknown): void;
  setInterval?(fn: () => void, ms: number): unknown;
  clearInterval?(handle: unknown): void;
  random?(): number;
}

const PING_EVERY_TICKS = 2;

export class GliffSession implements InputSink {
  private state: SessionState = { phase: "idle" };
  private socket: SocketLike | null = null;
  private client: ClientSessionLike | null = null;
  private pipeline: H264Pipeline | null = null;
  /** The aux stream's decoder while the stream is Dual420. */
  private auxPipeline: H264Pipeline | null = null;
  private pairer: DualPairer | null = null;
  /** Cleared for good once Dual420 failed here: later runs ask for 4:2:0. */
  private dualAllowed: boolean;
  private features: string[] = [];
  private geometry: StreamGeometry | null = null;
  private chroma: ChromaMode | undefined;
  private pipelineKind: VideoPipeline | undefined;
  private relaying = false;
  private pendingError: SessionState["error"];
  private ended = false;
  private userStopped = false;
  private generation = 0;
  private attempt = 0;
  private retryTimer: unknown = null;
  private statsTimer: unknown = null;
  private ticks = 0;
  private meter: StatsMeter;
  private wanted: { width: number; height: number; scale: number } | null =
    null;
  private resizeRequested: { width: number; height: number } | null = null;
  private resizeScale: number | null = null;
  readonly clipboard: ClipboardBridge;

  constructor(
    private readonly config: SessionConfig,
    private readonly deps: SessionDeps,
    private readonly events: SessionEvents,
  ) {
    this.meter = new StatsMeter(this.now());
    this.dualAllowed = config.dual420 === true;
    this.clipboard = new ClipboardBridge({
      onRemoteOffer: (available) => events.remoteClipboardOffer(available),
      onRemoteText: (text) => events.remoteClipboardText(text),
      onRemoteImageOffer: (available) =>
        events.remoteClipboardImageOffer?.(available),
      onRemoteImage: (image) => events.remoteClipboardImage?.(image),
    });
  }

  get current(): SessionState {
    return this.state;
  }

  get streamGeometry(): StreamGeometry | null {
    return this.geometry;
  }

  get wantsLocks(): boolean {
    return this.features.includes(FEATURE_LOCK_STATE);
  }

  /** Whether this session still asks for Dual420. */
  get dual420Allowed(): boolean {
    return this.dualAllowed;
  }

  /**
   * Dual420 could not be shown here (the renderer failed): ask for 4:2:0
   * from now on and reconnect at once. Nothing else about the session
   * changes.
   */
  fallBackToSingle420(): void {
    if (!this.dualAllowed) return;
    this.dualAllowed = false;
    if (this.userStopped || !this.socket) return;
    const socket = this.socket;
    if (this.relaying) {
      this.sendFrame({ type: "Bye" });
      this.sendControl({ type: "close" });
    }
    this.teardown(socket, 1000);
    void this.start();
  }

  /** True while binary frames can be sent. */
  get connected(): boolean {
    return this.relaying && this.client?.ready === true;
  }

  // -- lifecycle ------------------------------------------------------------

  /** Starts the session (and a fresh attempt count). */
  connect(): void {
    this.userStopped = false;
    this.attempt = 0;
    void this.start();
  }

  /** Ends the session on purpose: no reconnect. */
  disconnect(): void {
    this.userStopped = true;
    this.clearRetry();
    this.generation += 1;
    const socket = this.socket;
    if (socket && this.relaying) {
      this.sendFrame({ type: "Bye" });
      this.sendControl({ type: "close" });
    }
    this.teardown(socket, 1000);
    this.events.reconnecting(null);
    this.setState({ phase: "ended" });
  }

  private async start(): Promise<void> {
    this.clearRetry();
    const generation = ++this.generation;
    this.resetRun();
    if (!this.deps.webcodecs) {
      this.fail({ source: "decoder", message: NO_WEBCODECS }, false);
      return;
    }
    this.setState({ phase: "connecting" });
    let socket: SocketLike | null;
    try {
      socket = await this.deps.openSocket();
    } catch {
      socket = null;
    }
    if (generation !== this.generation) {
      socket?.close(1000);
      return;
    }
    if (!socket) {
      this.fail(
        { source: "relay", code: "internal", message: "No socket available." },
        false,
      );
      return;
    }
    this.socket = socket;
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      if (generation !== this.generation) return;
      const open: RelayClientControl = {
        type: "open",
        v: RELAY_VERSION,
        hostId: this.config.hostId,
        ...(this.config.options ? { options: this.config.options } : {}),
      };
      this.sendControl(open);
    };
    socket.onmessage = (event) => {
      if (generation === this.generation) this.onMessage(event.data);
    };
    socket.onerror = () => {};
    socket.onclose = () => {
      if (generation === this.generation) this.onClose();
    };
  }

  private resetRun(): void {
    this.relaying = false;
    this.client = null;
    this.pipeline?.close();
    this.pipeline = null;
    this.closeAux();
    this.features = [];
    this.geometry = null;
    this.chroma = undefined;
    this.pipelineKind = undefined;
    this.pendingError = undefined;
    this.ended = false;
    this.resizeRequested = null;
    this.resizeScale = null;
    this.meter = new StatsMeter(this.now());
    this.stopTimer();
    this.clipboard.reset();
  }

  /** Detaches and closes a socket without reporting it as a drop. */
  private teardown(socket: SocketLike | null, code?: number): void {
    this.stopTimer();
    this.pipeline?.close();
    this.pipeline = null;
    this.closeAux();
    this.relaying = false;
    this.client = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try {
        socket.close(code);
      } catch {
        // already closed
      }
    }
    if (this.socket === socket) this.socket = null;
  }

  // -- socket events --------------------------------------------------------

  private onMessage(data: unknown): void {
    if (typeof data === "string") {
      this.onControl(data);
      return;
    }
    const bytes = toBytes(data);
    if (!bytes) return;
    this.onFrame(bytes);
  }

  private onControl(text: string): void {
    let control: RelayServerControl;
    try {
      control = JSON.parse(text) as RelayServerControl;
    } catch {
      return;
    }
    switch (control?.type) {
      case "status":
        if (control.phase === "connecting") {
          this.setState({ phase: "connecting" });
        } else if (control.phase === "starting") {
          this.setState({ phase: "starting" });
        } else if (control.phase === "relaying") {
          this.beginHandshake();
        }
        break;
      case "error":
        this.pendingError = {
          source: "relay",
          code: control.code,
          message: control.message,
        };
        break;
      case "end":
        this.ended = true;
        break;
    }
  }

  private beginHandshake(): void {
    this.relaying = true;
    this.client = this.deps.protocol.createClientSession({
      maxWidth: this.config.maxWidth,
      maxHeight: this.config.maxHeight,
      keymap: this.config.keymap ?? "",
      features: [],
      chroma: this.dualAllowed
        ? [ChromaMode.Dual420, ChromaMode.Single420]
        : [ChromaMode.Single420],
    });
    this.setState({ phase: "handshaking" });
    this.sendBinary(this.client.hello());
  }

  private onClose(): void {
    const socket = this.socket;
    this.teardown(socket);
    if (this.userStopped) return;
    const error = this.pendingError;
    if (error) {
      this.fail(error, errorRetryable(error));
      return;
    }
    if (this.ended) {
      this.setState({ phase: "ended" });
      return;
    }
    // The socket dropped with no word from the relay: try again.
    this.scheduleRetry();
  }

  private fail(
    error: NonNullable<SessionState["error"]>,
    retry: boolean,
  ): void {
    this.setState({ phase: "error", error });
    if (retry) this.scheduleRetry(error);
  }

  private scheduleRetry(error?: SessionState["error"]): void {
    if (this.attempt >= MAX_RECONNECT_ATTEMPTS) {
      this.setState(
        error
          ? { phase: "error", error }
          : {
              phase: "error",
              error: {
                source: "relay",
                code: "server_exited",
                message: "The connection was lost.",
              },
            },
      );
      this.events.reconnecting(null);
      return;
    }
    this.attempt += 1;
    const delayMs = reconnectDelay(this.attempt, this.deps.random);
    this.events.reconnecting({ attempt: this.attempt, delayMs });
    this.setState({ phase: "reconnecting", ...(error ? { error } : {}) });
    const timer = this.deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.retryTimer = timer(() => {
      this.retryTimer = null;
      void this.start();
    }, delayMs);
  }

  private clearRetry(): void {
    if (this.retryTimer === null) return;
    const clear = this.deps.clearTimeout ?? ((h) => clearTimeout(h as number));
    clear(this.retryTimer);
    this.retryTimer = null;
  }

  // -- gliff frames ---------------------------------------------------------

  private onFrame(frame: Uint8Array): void {
    const client = this.client;
    if (!client) return;
    let out: ReturnType<ClientSessionLike["receive"]>;
    try {
      out = client.receive(frame);
    } catch (error) {
      this.protocolFailure(
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    for (const bytes of out.send) this.sendBinary(bytes);
    for (const event of out.events) {
      if (!this.client) return;
      switch (event.type) {
        case "ready":
          this.features = event.helloAck.features;
          break;
        case "streamConfig":
          this.onStreamConfig(event.config);
          break;
        case "video":
          this.onVideo(event.frame, event.data, event.aux);
          break;
        case "cursorShape": {
          const image = decodeCursorShape(event.shape, event.argb);
          if (image) this.events.cursorShape(image);
          break;
        }
        case "cursorPos":
          this.events.cursorPos(event.pos);
          break;
        case "pong":
          this.meter.rtt(this.now() - event.pong.t);
          break;
        case "gliffError":
          this.pendingError = {
            source: "gliff",
            code: event.code,
            class: event.class,
            message: event.message,
          };
          this.finishWithError();
          return;
        case "message":
          this.sendOut(
            this.clipboard.handle(
              event.frame.msg as ServerMsg,
              event.frame.payload,
            ),
          );
          break;
        case "protocolError":
          this.protocolFailure(event.message);
          return;
      }
    }
  }

  /** A gliff Error arrived: close our side; reconnect only if the class says so. */
  private finishWithError(): void {
    const error = this.pendingError;
    const socket = this.socket;
    this.teardown(socket, 1000);
    this.pendingError = undefined;
    if (error) this.fail(error, !this.userStopped && errorRetryable(error));
  }

  private protocolFailure(message: string): void {
    this.pendingError = { source: "relay", code: "bad_frame", message };
    if (this.relaying) {
      this.sendFrame({ type: "Bye" });
      this.sendControl({ type: "close" });
    }
    this.finishWithError();
  }

  private onStreamConfig(config: Extract<ServerMsg, { type: "StreamConfig" }>) {
    const dual = config.chroma === ChromaMode.Dual420 && this.dualAllowed;
    if (
      config.codec !== Codec.H264 ||
      (config.chroma !== ChromaMode.Single420 && !dual)
    ) {
      this.decoderFailure(`codec ${config.codec} chroma ${config.chroma}`);
      return;
    }
    const webcodecs = this.deps.webcodecs;
    if (!webcodecs) return;
    this.geometry = {
      width: config.width,
      height: config.height,
      scaleMilli: config.scaleMilli,
      viewWidth: config.viewWidth,
      viewHeight: config.viewHeight,
    };
    this.chroma = config.chroma;
    this.pipelineKind = config.pipeline;
    if (!this.pipeline) {
      this.pipeline = new H264Pipeline(
        webcodecs,
        {
          onPicture: (picture) =>
            this.pairer
              ? this.pairer.addMain(picture)
              : this.onPicture(picture),
          onAck: (frameId) =>
            this.sendFrame({
              type: "FrameAck",
              frameId,
              decodedAtMs: Math.round(this.now()),
            }),
          onNeedKeyframe: () => this.sendFrame({ type: "RequestKeyframe" }),
          onFatal: (message) => this.decoderFailure(message),
        },
        () => this.now(),
      );
    } else {
      this.pipeline.reset();
    }
    this.closeAux();
    if (dual) this.openAux(webcodecs);
    this.events.streamConfig(this.geometry);
    this.maybeResize();
    this.startTimer();
  }

  private onVideo(
    frame: Extract<ServerMsg, { type: "VideoFrame" }>,
    data: Uint8Array,
    aux: Uint8Array = new Uint8Array(0),
  ): void {
    this.meter.frame(data.length);
    if (!this.pipeline) {
      // No StreamConfig yet: nothing to decode with, but keep the server paced.
      this.sendFrame({
        type: "FrameAck",
        frameId: frame.frameId,
        decodedAtMs: Math.round(this.now()),
      });
      return;
    }
    if (this.auxPipeline && this.pairer) {
      if (aux.length > 0) {
        this.auxPipeline.decode({
          frameId: frame.frameId,
          keyframe: frame.keyframe,
          data: aux,
        });
      } else {
        this.pairer.auxMissing(frame.frameId);
      }
    }
    this.pipeline.decode({
      frameId: frame.frameId,
      keyframe: frame.keyframe,
      data,
    });
  }

  /** Dual420: a second decoder for the aux stream and a pairer. */
  private openAux(webcodecs: WebCodecsApi): void {
    const pairer = new DualPairer((picture) => this.onPicture(picture));
    this.pairer = pairer;
    this.auxPipeline = new H264Pipeline(
      webcodecs,
      {
        onPicture: (picture) => pairer.addAux(picture),
        // The main stream acks each frame; an aux "ack" only says the aux
        // half is settled. One that settles with no picture (dropped) lets
        // the main picture show alone. Output acks come right before the
        // picture, so wait a microtask before calling it missing.
        onAck: (frameId) => queueMicrotask(() => pairer.auxSettled(frameId)),
        onNeedKeyframe: () => this.sendFrame({ type: "RequestKeyframe" }),
        onFatal: () => this.fallBackToSingle420(),
      },
      () => this.now(),
    );
  }

  private closeAux(): void {
    this.auxPipeline?.close();
    this.auxPipeline = null;
    this.pairer?.close();
    this.pairer = null;
  }

  private onPicture(picture: DecodedPicture): void {
    if (this.state.phase !== "streaming") {
      this.attempt = 0;
      this.events.reconnecting(null);
      const g = this.geometry;
      this.setState({
        phase: "streaming",
        ...(g
          ? {
              stream: {
                width: g.width,
                height: g.height,
                scaleMilli: g.scaleMilli,
                chroma: this.chroma ?? ChromaMode.Single420,
                pipeline: this.pipelineKind,
              },
            }
          : {}),
      });
    }
    this.events.picture(picture);
  }

  private decoderFailure(message: string): void {
    if (this.relaying) {
      this.sendFrame({ type: "Bye" });
      this.sendControl({ type: "close" });
    }
    const socket = this.socket;
    this.teardown(socket, 1000);
    this.fail({ source: "decoder", message }, false);
  }

  // -- timers and stats -----------------------------------------------------

  private startTimer(): void {
    if (this.statsTimer !== null) return;
    this.ticks = 0;
    const every = this.deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    this.statsTimer = every(() => this.tick(), 1000);
  }

  private stopTimer(): void {
    if (this.statsTimer === null) return;
    const clear =
      this.deps.clearInterval ?? ((h) => clearInterval(h as number));
    clear(this.statsTimer);
    this.statsTimer = null;
  }

  private tick(): void {
    this.ticks += 1;
    if (this.connected && this.ticks % PING_EVERY_TICKS === 0) {
      this.sendFrame({ type: "Ping", t: Math.round(this.now()) });
    }
    const g = this.geometry;
    const snapshot = this.meter.tick(this.now(), {
      pipeline: this.pipelineKind,
      chroma: this.chroma,
      width: g?.width ?? 0,
      height: g?.height ?? 0,
    });
    if (snapshot) this.events.stats(snapshot);
  }

  // -- sending --------------------------------------------------------------

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private setState(next: SessionState): void {
    this.state = next;
    this.events.state(next);
  }

  private sendControl(control: RelayClientControl): void {
    try {
      this.socket?.send(JSON.stringify(control));
    } catch {
      // the close event follows
    }
  }

  private sendBinary(bytes: Uint8Array): void {
    try {
      this.socket?.send(bytes);
    } catch {
      // the close event follows
    }
  }

  private sendFrame(msg: ClientMsg, payload?: Uint8Array): void {
    if (!this.relaying || !this.socket) return;
    this.sendBinary(this.deps.protocol.encodeClientFrame(msg, payload));
  }

  private sendOut(frames: OutFrame[]): void {
    for (const f of frames) this.sendFrame(f.msg, f.payload);
  }

  /** Sends when the handshake finished (input before that is dropped). */
  private sendInput(msg: ClientMsg): void {
    if (this.connected) this.sendFrame(msg);
  }

  // -- input sink -----------------------------------------------------------

  key(keycode: number, pressed: boolean): void {
    this.sendInput({ type: "Key", keycode, pressed });
  }

  motion(x: number, y: number): void {
    this.sendInput({ type: "PointerMotion", x, y });
  }

  button(button: number, pressed: boolean): void {
    this.sendInput({ type: "PointerButton", button, pressed });
  }

  axis(
    axis: Axis,
    value: number,
    discrete: number | undefined,
    stop: boolean,
  ): void {
    this.sendInput({
      type: "PointerAxis",
      axis,
      value,
      ...(discrete !== undefined ? { discrete } : {}),
      stop,
    });
  }

  locks(caps: boolean, num: boolean): void {
    if (this.wantsLocks) this.sendInput({ type: "Locks", caps, num });
  }

  /** The area the picture may use changed (CSS px and device pixel ratio). */
  requestResize(
    want: { width: number; height: number; scale: number } | null,
  ): void {
    this.wanted = want;
    this.maybeResize();
  }

  private maybeResize(): void {
    const want = this.wanted;
    const g = this.geometry;
    if (!want || !g || !this.connected) return;
    const view = {
      width: g.viewWidth || g.width,
      height: g.viewHeight || g.height,
    };
    if (
      !needsResize(want, {
        view,
        requested: this.resizeRequested,
        requestedScale: this.resizeScale,
      })
    ) {
      return;
    }
    this.resizeRequested = { width: want.width, height: want.height };
    this.resizeScale = want.scale;
    this.sendFrame({
      type: "Resize",
      width: want.width,
      height: want.height,
      scale: want.scale,
    });
  }

  // -- clipboard (user actions only) ---------------------------------------

  setClipboardEnabled(enabled: boolean): void {
    this.clipboard.enabled = enabled;
    if (!enabled) this.clipboard.reset();
  }

  offerClipboard(text: string): void {
    if (this.connected) this.sendOut(this.clipboard.offerText(text));
  }

  /** Offers what the user chose to share: text, a picture, or both. */
  offerClipboardItems(local: { text?: string; image?: ClipboardImage }): void {
    if (this.connected) this.sendOut(this.clipboard.offer(local));
  }

  requestClipboard(kind: ClipboardKind = "text"): void {
    if (this.connected) this.sendOut(this.clipboard.requestRemote(kind));
  }
}

function toBytes(data: unknown): Uint8Array | null {
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  // `instanceof ArrayBuffer` fails for buffers from another realm.
  if (Object.prototype.toString.call(data) === "[object ArrayBuffer]") {
    return new Uint8Array(data as ArrayBuffer);
  }
  return null;
}
