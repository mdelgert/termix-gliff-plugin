/**
 * Shared contracts for the gliff plugin: the gliff wire protocol (v1) as
 * TypeScript types, the WebSocket relay contract between the frontend frame
 * and the backend, session options, and the result of the gliff-server
 * check route.
 *
 * This file has no Termix, DOM or Node imports, so the backend, the frontend
 * frame and workers can all import it. It holds types and a few constants
 * only; the code that encodes, decodes and relays lives elsewhere:
 *
 * - `src/shared/gliff/frame.ts`, `cbor.ts`, `messages.ts`, `handshake.ts`
 *   (protocol worker): implement the functions typed at the end of this file.
 * - `src/backend/` (bridge worker): the `/plugin-ws/gliff/session` relay.
 * - `src/frontend/` (player worker): the WebCodecs player.
 *
 * Upstream: https://github.com/omacom/gliff at
 * 09b7686aaa3015b0e3f14d027a11111f3de74e59, `crates/gliff-proto/src/
 * {frame.rs,msg.rs,clipboard.rs}`. Field names here are camelCase versions
 * of upstream's snake_case names; the CBOR field *numbers* are the array
 * positions listed in each comment.
 *
 * Change policy: wave 2 workers treat this file as frozen. Additive changes
 * only (new optional fields, new union members), agreed with the lead.
 */

// ---------------------------------------------------------------------------
// Wire framing (crates/gliff-proto/src/frame.rs)
// ---------------------------------------------------------------------------

/**
 * Little-endian header: `u32 bodyLen | u32 payloadLen`, then `bodyLen` bytes
 * of CBOR message, then `payloadLen` bytes of raw payload. Never changes
 * across protocol versions.
 */
export const HEADER_LEN = 8;
/** Largest CBOR body either end sends or accepts (1 MiB). */
export const MAX_FRAME_BODY = 1 << 20;
/** Largest single payload one message may declare (64 MiB, a keyframe). */
export const MAX_PAYLOAD = 64 * 1024 * 1024;
/** Largest total payload of one frame: main + aux keyframe (128 MiB). */
export const MAX_FRAME_PAYLOAD = 2 * MAX_PAYLOAD;

/** A frame header as read off the wire. */
export interface FrameHeader {
  bodyLen: number;
  payloadLen: number;
}

/** One whole frame split into its parts (views into the original bytes). */
export interface RawFrame {
  /** CBOR-encoded message. */
  body: Uint8Array;
  /** Raw payload; empty when the message carries none. */
  payload: Uint8Array;
}

// ---------------------------------------------------------------------------
// Protocol constants (crates/gliff-proto/src/msg.rs)
// ---------------------------------------------------------------------------

export const PROTOCOL_VERSION = 1;

export const FEATURE_LOCK_STATE = "lock-state";
export const FEATURE_CLIENT_REPEAT = "client-repeat";

/** `ServerMsg.Error.code` values. 1–255 are fatal: never reconnect. */
export const ERROR_VERSION = 1;
export const ERROR_NO_CHROMA = 2;
export const ERROR_NO_CODEC = 3;
/** Setup failed (no Hyprland session, capture or encoder error); may retry. */
export const ERROR_SETUP = 256;
/** The remote user ended the session; do not reconnect on your own. */
export const ERROR_ENDED_BY_HOST = 257;

/** How a client should react to a gliff `Error` code. */
export type GliffErrorClass = "fatal" | "retry" | "ended-by-host" | "unknown";

// Enums are CBOR unsigned integers (`#[cbor(index_only)]`).
export const Codec = { RawBgra: 0, H264: 1, H265: 2, Av1: 3 } as const;
export type Codec = (typeof Codec)[keyof typeof Codec];

export const ChromaMode = { Native444: 0, Dual420: 1, Single420: 2 } as const;
export type ChromaMode = (typeof ChromaMode)[keyof typeof ChromaMode];

export const VideoPipeline = { Gpu: 0, Cpu: 1 } as const;
export type VideoPipeline = (typeof VideoPipeline)[keyof typeof VideoPipeline];

export const Axis = { Vertical: 0, Horizontal: 1 } as const;
export type Axis = (typeof Axis)[keyof typeof Axis];

/** Variant numbers of `ClientMsg` (the first element of its CBOR array). */
export const ClientMsgType = {
  Hello: 0,
  Resize: 1,
  Key: 2,
  PointerMotion: 3,
  PointerButton: 4,
  PointerAxis: 5,
  FrameAck: 6,
  RequestKeyframe: 7,
  ClipboardOffer: 8,
  ClipboardRequest: 9,
  ClipboardData: 10,
  Ping: 11,
  Bye: 12,
  ClipboardAck: 13,
  ClipboardAbort: 14,
  Keymap: 15,
  Pong: 16,
  Locks: 17,
} as const;

/** Variant numbers of `ServerMsg`. */
export const ServerMsgType = {
  HelloAck: 0,
  StreamConfig: 1,
  VideoFrame: 2,
  CursorShape: 3,
  CursorPos: 4,
  ClipboardOffer: 5,
  ClipboardRequest: 6,
  ClipboardData: 7,
  Pong: 8,
  Error: 9,
  ClipboardAck: 10,
  ClipboardAbort: 11,
  Ping: 12,
} as const;

// ---------------------------------------------------------------------------
// Message payload types
//
// Integers: u16/u32/i32 are plain numbers. u64 fields (frameId, ptsUs, t,
// decodedAtMs, offset, received, size) are numbers too; a decoder rejects a
// u64 above Number.MAX_SAFE_INTEGER rather than losing precision. f32/f64
// are numbers. `undefined` means an absent optional field (CBOR null or a
// missing trailing element), matching upstream's Option<T>.
// ---------------------------------------------------------------------------

/** CBOR fields: [0 x, 1 y, 2 width, 3 height]. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * CBOR fields: [0 codecs, 1 maxWidth, 2 maxHeight, 3 chroma, 4 features].
 * Decoders drop unknown codec/chroma values in these lists, like upstream.
 */
export interface ClientCaps {
  codecs: Codec[];
  maxWidth: number;
  maxHeight: number;
  /** Preferred first. Phase 2/3 sends `[ChromaMode.Single420]`. */
  chroma: ChromaMode[];
  features: string[];
}

/** CBOR fields: [0 name, 1 width, 2 height, 3 scaleMilli]. */
export interface OutputInfo {
  name: string;
  width: number;
  height: number;
  scaleMilli: number;
}

/** CBOR fields: [0 headless, 1 output]. */
export interface SessionInfo {
  headless: boolean;
  output: string;
}

/** CBOR fields: [0 path, 1 size, 2 dir]. */
export interface ClipboardFile {
  path: string;
  size: number;
  dir: boolean;
}

/** Upstream enum `ClipboardItem`: `[0, [mime]]` or `[1, [fileIndex]]`. */
export type ClipboardItem =
  { kind: "mime"; mime: string } | { kind: "file"; index: number };

/** Client → server. Field order in each comment is the CBOR order. */
export type ClientMsg =
  /** [0 version, 1 keymap ("" = server default), 2 caps] */
  | { type: "Hello"; version: number; keymap: string; caps: ClientCaps }
  /** [0 width, 1 height, 2 scale (f32)] */
  | { type: "Resize"; width: number; height: number; scale: number }
  /** [0 keycode (evdev = XKB - 8), 1 pressed] */
  | { type: "Key"; keycode: number; pressed: boolean }
  /** [0 x, 1 y] in the remote's logical space (stream px / (scaleMilli/1000)) */
  | { type: "PointerMotion"; x: number; y: number }
  /** [0 button (evdev BTN_*), 1 pressed] */
  | { type: "PointerButton"; button: number; pressed: boolean }
  /** [0 axis, 1 value, 2 discrete?, 3 stop] */
  | {
      type: "PointerAxis";
      axis: Axis;
      value: number;
      discrete?: number;
      stop: boolean;
    }
  /** [0 frameId, 1 decodedAtMs] */
  | { type: "FrameAck"; frameId: number; decodedAtMs: number }
  | { type: "RequestKeyframe" }
  /** [0 serial, 1 mimeTypes, 2 files, 3 seenServer?] */
  | {
      type: "ClipboardOffer";
      serial: number;
      mimeTypes: string[];
      files: ClipboardFile[];
      seenServer?: number;
    }
  /** [0 id, 1 serial, 2 item] */
  | {
      type: "ClipboardRequest";
      id: number;
      serial: number;
      item: ClipboardItem;
    }
  /** [0 id, 1 offset, 2 dataLen, 3 done]; `dataLen` payload bytes follow. */
  | {
      type: "ClipboardData";
      id: number;
      offset: number;
      dataLen: number;
      done: boolean;
    }
  /** [0 t] */
  | { type: "Ping"; t: number }
  | { type: "Bye" }
  /** [0 id, 1 received] */
  | { type: "ClipboardAck"; id: number; received: number }
  /** [0 id] */
  | { type: "ClipboardAbort"; id: number }
  /** [0 keymap] */
  | { type: "Keymap"; keymap: string }
  /** [0 t]: answers ServerMsg Ping, before anything else. */
  | { type: "Pong"; t: number }
  /** [0 caps, 1 num]; only to servers listing FEATURE_LOCK_STATE. */
  | { type: "Locks"; caps: boolean; num: boolean };

/** Server → client. */
export type ServerMsg =
  /** [0 version, 1 session, 2 outputs, 3 features] */
  | {
      type: "HelloAck";
      version: number;
      session: SessionInfo;
      outputs: OutputInfo[];
      features: string[];
    }
  /**
   * [0 codec, 1 chroma, 2 pipeline?, 3 width, 4 height, 5 scaleMilli,
   *  6 extradata (bytes), 7 auxExtradata? (bytes), 8 viewWidth,
   *  9 viewHeight, 10 fpsCap]. `extradata` is empty in practice: SPS/PPS
   * ride in-band (Annex B) on every keyframe.
   */
  | {
      type: "StreamConfig";
      codec: Codec;
      chroma: ChromaMode;
      pipeline?: VideoPipeline;
      width: number;
      height: number;
      scaleMilli: number;
      extradata: Uint8Array;
      auxExtradata?: Uint8Array;
      viewWidth: number;
      viewHeight: number;
      fpsCap: number;
    }
  /**
   * [0 frameId, 1 ptsUs, 2 keyframe, 3 damage, 4 dataLen, 5 auxLen].
   * Payload = `dataLen` bytes of main stream then `auxLen` bytes of aux
   * stream (`auxLen > 0` only for Dual420).
   */
  | {
      type: "VideoFrame";
      frameId: number;
      ptsUs: number;
      keyframe: boolean;
      damage: Rect[];
      dataLen: number;
      auxLen: number;
    }
  /** [0 id, 1 width, 2 height, 3 hotX, 4 hotY, 5 argbLen]; ARGB payload. */
  | {
      type: "CursorShape";
      id: number;
      width: number;
      height: number;
      hotX: number;
      hotY: number;
      argbLen: number;
    }
  /** [0 x, 1 y, 2 shapeId, 3 visible] */
  | {
      type: "CursorPos";
      x: number;
      y: number;
      shapeId: number;
      visible: boolean;
    }
  | {
      type: "ClipboardOffer";
      serial: number;
      mimeTypes: string[];
      files: ClipboardFile[];
      seenServer?: number;
    }
  | {
      type: "ClipboardRequest";
      id: number;
      serial: number;
      item: ClipboardItem;
    }
  | {
      type: "ClipboardData";
      id: number;
      offset: number;
      dataLen: number;
      done: boolean;
    }
  /** [0 t, 1 serverNowMs] */
  | { type: "Pong"; t: number; serverNowMs: number }
  /** [0 code, 1 message, 2 version?] */
  | { type: "Error"; code: number; message: string; version?: number }
  | { type: "ClipboardAck"; id: number; received: number }
  | { type: "ClipboardAbort"; id: number }
  /** [0 t]; sent right after HelloAck. */
  | { type: "Ping"; t: number };

/** A server message with the payload bytes that followed it. */
export interface DecodedServerFrame {
  msg: ServerMsg;
  /** Raw payload (video data + aux, cursor ARGB, clipboard chunk). */
  payload: Uint8Array;
}

/**
 * What decoding one server frame can give: a message, a skipped unknown
 * variant (compatibility rule: unknown messages are skipped), or an error
 * for a known message that failed to decode.
 */
export type ServerFrameResult =
  | { kind: "msg"; frame: DecodedServerFrame }
  | { kind: "unknown"; variant: number }
  | { kind: "error"; message: string };

// ---------------------------------------------------------------------------
// Session options (allow-listed gliff-server flags)
// ---------------------------------------------------------------------------

/**
 * Options the browser may ask for. The backend turns each into a
 * gliff-server flag through `shellQuote()`; nothing else from the browser
 * ever reaches the remote command line. Unknown keys are refused (400-style
 * `bad_request`), not ignored.
 */
export interface GliffSessionOptions {
  /** `--output <name>`; must match OUTPUT_NAME_PATTERN. Conflicts with headless. */
  output?: string;
  /** `--headless`. */
  headless?: boolean;
  /** `--low-bandwidth`. */
  lowBandwidth?: boolean;
  /** `--video gpu|cpu`. */
  video?: "gpu" | "cpu";
  /** `--capture auto|dmabuf|shm`. */
  capture?: "auto" | "dmabuf" | "shm";
  /** `--bitrate <bps>`; integer within BITRATE_MIN..BITRATE_MAX. */
  bitrate?: number;
}

/** `auto` or a Hyprland output name like `DP-1`, `eDP-1`, `HDMI-A-1`. */
export const OUTPUT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const BITRATE_MIN = 100_000;
export const BITRATE_MAX = 200_000_000;
/** The binary the backend runs. Fixed; never taken from the browser. */
export const GLIFF_SERVER_BIN = "gliff-server";

// ---------------------------------------------------------------------------
// WebSocket relay contract: frontend frame <-> backend
// ---------------------------------------------------------------------------

/**
 * Socket path, relative to the plugin: the frontend opens
 * `app.wsUrl(SESSION_WS_PATH)`, the backend registers
 * `ctx.ws.route(SESSION_WS_PATH, ...)`. Full path `/plugin-ws/gliff/session`.
 */
export const SESSION_WS_PATH = "/session";

/** Relay contract version, carried in RelayOpen.v. */
export const RELAY_VERSION = 1;

/**
 * Message rules:
 *
 * - **Text** WebSocket messages are JSON control messages
 *   (`RelayClientControl` / `RelayServerControl`).
 * - **Binary** WebSocket messages are gliff frames, exactly **one whole
 *   frame per message** (header + body + payload), in both directions.
 *   The backend splits the exec channel's stdout on frame boundaries and
 *   enforces MAX_FRAME_BODY / MAX_PAYLOAD and the stricter
 *   RELAY_MAX_FRAME_BYTES (whole frame) before buffering. It checks each frame from the browser the same way (header
 *   lengths must equal the message length) before writing it to stdin.
 * - Order: the client sends `open` first. The backend answers `status`
 *   messages, then `status: "relaying"`; only after that do binary frames
 *   flow. Binary frames before `relaying` are a `bad_request`.
 * - The backend does not read or change gliff messages; the frontend does
 *   the whole handshake (Hello, Pong, ...). It relays bytes with
 *   backpressure (pauses stdout while `socket.bufferedAmount` is above
 *   RELAY_HIGH_WATER, resumes below RELAY_LOW_WATER) and drops nothing.
 * - Ending: the backend sends one `end` or `error` control message, then
 *   closes the socket with the matching RelayCloseCode. The frontend should
 *   send gliff `Bye` (binary) and then `{ type: "close" }` to end cleanly.
 */
/**
 * Largest whole frame (header + body + payload) the relay buffers, in either
 * direction. Stricter than MAX_FRAME_PAYLOAD (128 MiB) because each frame is
 * held whole to send it as one WebSocket message, inside a plugin process
 * capped at 256 MiB. A 4K H.264 keyframe is a few MiB; anything above this is
 * `bad_frame`. Raise only together with `sandbox.memoryMb`.
 */
export const RELAY_MAX_FRAME_BYTES = 32 * 1024 * 1024;
export const RELAY_HIGH_WATER = 8 * 1024 * 1024;
export const RELAY_LOW_WATER = 2 * 1024 * 1024;
/** Most stderr bytes the backend keeps and reports. */
export const RELAY_STDERR_CAP = 16 * 1024;
/** Most concurrent sessions per user; more is `too_many_sessions`. */
export const RELAY_MAX_SESSIONS_PER_USER = 4;

/** First message from the client. */
export interface RelayOpen {
  type: "open";
  v: typeof RELAY_VERSION;
  hostId: number;
  options?: GliffSessionOptions;
}

/** Client asks the backend to end the session (after sending gliff Bye). */
export interface RelayClose {
  type: "close";
}

export type RelayClientControl = RelayOpen | RelayClose;

/** Backend progress, in order. */
export type RelayPhase =
  /** Access checked; ctx.ssh.connect in progress. */
  | "connecting"
  /** SSH ready; exec channel to gliff-server --stdio opening. */
  | "starting"
  /** Channel open: binary frames flow both ways from now on. */
  | "relaying";

export interface RelayStatus {
  type: "status";
  phase: RelayPhase;
}

/** Error codes the backend reports. */
export type RelayErrorCode =
  /** Malformed control message, unknown option, bad option value, frame before relaying. */
  | "bad_request"
  /** No gliff.use permission. */
  | "forbidden"
  /** Host missing or the user lacks connect access (never says which). */
  | "host_not_found"
  /** conn.isDataUnlocked() went false (login locked/ended). */
  | "data_locked"
  /** Core refused an untrusted host key; show `message` as given. */
  | "host_key_unverified"
  /** Core refused a changed host key; show `message` as given. */
  | "host_key_changed"
  /** Any other SSH connect/auth failure; `message` from core. */
  | "ssh_failed"
  /** gliff-server not found on the host (exit 127 before any frame). */
  | "server_missing"
  /** gliff-server exited or the channel closed unexpectedly. */
  | "server_exited"
  /** A frame (either direction) broke the size limits or framing. */
  | "bad_frame"
  /** Per-user session cap reached. */
  | "too_many_sessions"
  /** Unexpected backend failure. */
  | "internal";

export interface RelayError {
  type: "error";
  code: RelayErrorCode;
  /** Human-readable detail (core's own text for host key errors). */
  message: string;
  /** gliff-server stderr tail, capped at RELAY_STDERR_CAP. */
  stderr?: string;
}

/** Clean end: the client asked, or gliff-server exited after a normal session. */
export interface RelayEnd {
  type: "end";
  reason: "client_closed" | "server_exited";
  /** gliff-server exit code when known. */
  exitCode?: number | null;
  stderr?: string;
}

export type RelayServerControl = RelayStatus | RelayError | RelayEnd;

/**
 * WebSocket close codes the backend uses. 4403/4404 are refusals (the
 * authz table counts them as such); 1008 is also what core sends when the
 * login that opened the socket ends.
 */
export const RelayCloseCode = {
  Normal: 1000,
  PolicyViolation: 1008,
  BadRequest: 4400,
  Forbidden: 4403,
  HostNotFound: 4404,
  HostKey: 4409,
  TooManySessions: 4429,
  Internal: 4500,
  SshFailed: 4502,
  ServerGone: 4503,
} as const;
export type RelayCloseCode =
  (typeof RelayCloseCode)[keyof typeof RelayCloseCode];

/** Which close code goes with each error code. */
export const RELAY_ERROR_CLOSE: Record<RelayErrorCode, RelayCloseCode> = {
  bad_request: RelayCloseCode.BadRequest,
  forbidden: RelayCloseCode.Forbidden,
  host_not_found: RelayCloseCode.HostNotFound,
  data_locked: RelayCloseCode.PolicyViolation,
  host_key_unverified: RelayCloseCode.HostKey,
  host_key_changed: RelayCloseCode.HostKey,
  ssh_failed: RelayCloseCode.SshFailed,
  server_missing: RelayCloseCode.ServerGone,
  server_exited: RelayCloseCode.ServerGone,
  bad_frame: RelayCloseCode.BadRequest,
  too_many_sessions: RelayCloseCode.TooManySessions,
  internal: RelayCloseCode.Internal,
};

// ---------------------------------------------------------------------------
// Frontend session state (for the player UI)
// ---------------------------------------------------------------------------

/** What the session view shows. Driven by relay control messages + handshake. */
export type SessionPhase =
  | "idle"
  | "connecting"
  | "starting"
  | "handshaking"
  | "streaming"
  | "reconnecting"
  | "ended"
  | "error";

export interface SessionState {
  phase: SessionPhase;
  /** Set when phase is "error": a relay code or a gliff Error class. */
  error?:
    | { source: "relay"; code: RelayErrorCode; message: string }
    | { source: "gliff"; code: number; class: GliffErrorClass; message: string }
    | { source: "decoder"; message: string };
  stream?: {
    width: number;
    height: number;
    scaleMilli: number;
    chroma: ChromaMode;
    pipeline?: VideoPipeline;
  };
}

// ---------------------------------------------------------------------------
// GET /plugin-api/gliff/hosts/:hostId/server
// ---------------------------------------------------------------------------

/** 200 answer of the gliff-server check route. */
export interface ServerCheckResult {
  installed: boolean;
  /** Absolute path from `command -v gliff-server`, when installed. */
  path?: string;
  /** First line of `gliff-server --version`, e.g. "gliff-server 0.5.1". */
  version?: string;
}

/** Error codes in a non-200 answer `{ error, message }` of that route. */
export type ServerCheckErrorCode =
  | "bad_request" // 400: hostId not a positive integer
  | "host_not_found" // 404: no such host or no connect access
  | "host_key_unverified" // 409: core message in `message`
  | "host_key_changed" // 409
  | "timeout" // 504
  | "ssh_failed"; // 502

export interface ServerCheckError {
  error: ServerCheckErrorCode;
  message: string;
}

// ---------------------------------------------------------------------------
// Function contracts the protocol worker implements (src/shared/gliff/*)
//
// The bridge and player workers code against these signatures; the names
// and modules below are part of the contract.
// ---------------------------------------------------------------------------

/** `frame.ts` export `readFrameHeader`: null until 8 bytes are available. */
export type ReadFrameHeader = (
  bytes: Uint8Array,
  offset?: number,
) => FrameHeader | null;

/** Thrown (or reported) when a header breaks the size limits. */
export interface FrameLimitError extends Error {
  name: "FrameLimitError";
}

/**
 * `frame.ts` export `class FrameReader` implementing this: feed arbitrary
 * chunks, get whole frames back (each as one contiguous Uint8Array holding
 * header + body + payload, ready to send as one WebSocket message). Throws
 * FrameLimitError on an oversized header, before buffering the frame.
 */
export interface FrameReaderLike {
  push(chunk: Uint8Array): Uint8Array[];
  /** Bytes held for an incomplete frame. */
  readonly pending: number;
}

/** `frame.ts` export `splitFrame`: whole-frame bytes into body + payload. */
export type SplitFrame = (frame: Uint8Array) => RawFrame;

/** `messages.ts` export `encodeClientFrame`: one whole frame, header included. */
export type EncodeClientFrame = (
  msg: ClientMsg,
  payload?: Uint8Array,
) => Uint8Array;

/** `messages.ts` export `decodeServerFrame`: one whole frame from the relay. */
export type DecodeServerFrame = (frame: Uint8Array) => ServerFrameResult;

/** `messages.ts` export `classifyGliffError`. */
export type ClassifyGliffError = (code: number) => GliffErrorClass;

/** Options for the client side of the handshake. */
export interface ClientSessionOptions {
  /** Largest stream the client takes, in physical pixels. */
  maxWidth: number;
  maxHeight: number;
  /** XKB keymap text; "" (default) uses the server's keymap. */
  keymap?: string;
  /** Default `[]`. Do not advertise FEATURE_CLIENT_REPEAT until key repeat is done. */
  features?: string[];
  /**
   * Chroma modes to advertise, best first (1.2.0). Default
   * `[ChromaMode.Single420]`. A client that can recombine 4:4:4 sends
   * `[Dual420, Single420]`, like upstream's, so the server may still drop
   * the aux stream under load. A StreamConfig outside this list is refused.
   */
  chroma?: ChromaMode[];
}

type ServerOf<T extends ServerMsg["type"]> = Extract<ServerMsg, { type: T }>;

/** What the client session reports after each received frame. */
export type ClientSessionEvent =
  | { type: "ready"; helloAck: ServerOf<"HelloAck"> }
  | { type: "streamConfig"; config: ServerOf<"StreamConfig"> }
  /** `data` = main stream (Annex B H.264), `aux` = aux stream (empty unless Dual420). */
  | {
      type: "video";
      frame: ServerOf<"VideoFrame">;
      data: Uint8Array;
      aux: Uint8Array;
    }
  | { type: "cursorShape"; shape: ServerOf<"CursorShape">; argb: Uint8Array }
  | { type: "cursorPos"; pos: ServerOf<"CursorPos"> }
  | { type: "pong"; pong: ServerOf<"Pong"> }
  /** A gliff Error message; `class` says whether to reconnect. */
  | {
      type: "gliffError";
      code: number;
      class: GliffErrorClass;
      message: string;
    }
  /** Any other known message (clipboard), for later phases. */
  | { type: "message"; frame: DecodedServerFrame }
  /** Undecodable known message or a message out of order; end the session. */
  | { type: "protocolError"; message: string };

/**
 * `handshake.ts` export `createClientSession: CreateClientSession`. Pure
 * state machine, no I/O: the caller sends what it returns as binary
 * WebSocket messages.
 *
 * - `hello()` returns the Hello frame: version PROTOCOL_VERSION, keymap,
 *   caps `{ codecs: [H264], maxWidth, maxHeight, chroma: [Single420],
 *   features }`.
 * - `receive(frame)` decodes one whole server frame. Before HelloAck only
 *   HelloAck or Error are valid. A server Ping is answered with a Pong in
 *   `send` (before anything else the caller sends). Unknown variants are
 *   skipped silently.
 */
export interface ClientSessionLike {
  hello(): Uint8Array;
  receive(frame: Uint8Array): {
    send: Uint8Array[];
    events: ClientSessionEvent[];
  };
  /** True once HelloAck arrived. */
  readonly ready: boolean;
}

export type CreateClientSession = (
  options: ClientSessionOptions,
) => ClientSessionLike;
