/**
 * Typed gliff v1 messages (upstream `crates/gliff-proto/src/msg.rs` and
 * `clipboard.rs` at 09b7686) on top of the minimal CBOR codec.
 *
 * Wire shape: a message is `[variant, [field 0, field 1, ...]]` and a nested
 * struct is an array of its fields. An absent optional field is CBOR null or
 * a missing trailing element. Decoding follows upstream's compatibility
 * rules: an unknown message variant is skipped, extra trailing fields are
 * ignored, an unknown value of an enum inside a known message fails that
 * message (except optional enum fields, which become absent, and the codec /
 * chroma lists of `Hello`, which drop unknown entries).
 *
 * No Termix, DOM or Node imports.
 */
import { CborDecoder, CborEncoder, CborError } from "./cbor.js";
import { buildFrame, splitFrame } from "./frame.js";
import {
  Axis,
  ChromaMode,
  ClientMsgType,
  Codec,
  ERROR_ENDED_BY_HOST,
  ERROR_SETUP,
  ServerMsgType,
  VideoPipeline,
  type ClassifyGliffError,
  type ClientCaps,
  type ClientMsg,
  type ClipboardFile,
  type ClipboardItem,
  type DecodedServerFrame,
  type GliffErrorClass,
  type OutputInfo,
  type Rect,
  type ServerFrameResult,
  type ServerMsg,
  type SessionInfo,
} from "./types.js";

const U16 = 0xffff;
const U32 = 0xffffffff;

// ---------------------------------------------------------------------------
// Error classes
// ---------------------------------------------------------------------------

/** How to react to a gliff `Error` code: 1–255 fatal, 256 retry, 257 host ended. */
export const classifyGliffError: ClassifyGliffError = (
  code: number,
): GliffErrorClass => {
  if (code >= 1 && code <= 255) return "fatal";
  if (code === ERROR_SETUP) return "retry";
  if (code === ERROR_ENDED_BY_HOST) return "ended-by-host";
  return "unknown";
};

// ---------------------------------------------------------------------------
// Decoding helpers
// ---------------------------------------------------------------------------

/** Reads the fields of a CBOR array one by one, tolerating missing/extra ones. */
class Fields {
  private readonly length: number;
  private read = 0;
  private ended = false;

  constructor(private readonly d: CborDecoder) {
    this.length = d.array();
  }

  private more(): boolean {
    if (this.ended) return false;
    if (this.d.arrayEnd(this.length, this.read)) {
      this.ended = true;
      return false;
    }
    return true;
  }

  /** A required field: its absence fails the message. */
  req<T>(name: string, fn: (d: CborDecoder) => T): T {
    if (!this.more()) throw new CborError(`missing field ${name}`);
    const v = fn(this.d);
    this.read++;
    return v;
  }

  /** An optional field: absent when missing or null. */
  opt<T>(fn: (d: CborDecoder) => T): T | undefined {
    if (!this.more()) return undefined;
    this.read++;
    if (this.d.optionalNull()) return undefined;
    return fn(this.d);
  }

  /** An optional enum field: an unknown value reads as absent. */
  optEnum<T extends number>(values: readonly T[]): T | undefined {
    if (!this.more()) return undefined;
    this.read++;
    if (this.d.optionalNull()) return undefined;
    if (this.d.peekMajor() !== 0) {
      this.d.skip();
      return undefined;
    }
    const n = this.d.uint();
    return (values as readonly number[]).includes(n) ? (n as T) : undefined;
  }

  /** Skip fields a newer peer added. */
  end(): void {
    while (this.more()) {
      this.d.skip();
      this.read++;
    }
  }
}

const u16 = (d: CborDecoder) => d.uint(U16);
const u32 = (d: CborDecoder) => d.uint(U32);
const u64 = (d: CborDecoder) => d.uint();
const i32 = (d: CborDecoder) => d.int();
const bool = (d: CborDecoder) => d.bool();
const text = (d: CborDecoder) => d.text();

function list<T>(d: CborDecoder, item: (d: CborDecoder) => T): T[] {
  const len = d.array();
  const out: T[] = [];
  let read = 0;
  while (!d.arrayEnd(len, read)) {
    out.push(item(d));
    read++;
  }
  return out;
}

/** A list of an enum that drops entries this build does not know (like upstream's `known`). */
function knownList<T extends number>(
  d: CborDecoder,
  values: readonly T[],
): T[] {
  const len = d.array();
  const out: T[] = [];
  let read = 0;
  while (!d.arrayEnd(len, read)) {
    if (d.peekMajor() === 0) {
      const n = d.uint();
      if ((values as readonly number[]).includes(n)) out.push(n as T);
    } else {
      d.skip();
    }
    read++;
  }
  return out;
}

function enumValue<T extends number>(
  d: CborDecoder,
  name: string,
  values: readonly T[],
): T {
  const n = d.uint();
  if (!(values as readonly number[]).includes(n)) {
    throw new CborError(`unknown ${name} ${n}`);
  }
  return n as T;
}

const CODECS = Object.values(Codec);
const CHROMAS = Object.values(ChromaMode);
const PIPELINES = Object.values(VideoPipeline);
const AXES = Object.values(Axis);

function decodeRect(d: CborDecoder): Rect {
  const f = new Fields(d);
  const rect = {
    x: f.req("x", i32),
    y: f.req("y", i32),
    width: f.req("width", i32),
    height: f.req("height", i32),
  };
  f.end();
  return rect;
}

function decodeClipboardFile(d: CborDecoder): ClipboardFile {
  const f = new Fields(d);
  const file = {
    path: f.req("path", text),
    size: f.req("size", u64),
    dir: f.req("dir", bool),
  };
  f.end();
  return file;
}

function decodeClipboardItem(d: CborDecoder): ClipboardItem {
  const outer = new Fields(d);
  const variant = outer.req("variant", u32);
  const inner = outer.req("item", (dd) => {
    const f = new Fields(dd);
    const value =
      variant === 0
        ? ({ kind: "mime", mime: f.req("mime", text) } as const)
        : variant === 1
          ? ({ kind: "file", index: f.req("index", u32) } as const)
          : null;
    if (!value) throw new CborError(`unknown ClipboardItem ${variant}`);
    f.end();
    return value;
  });
  outer.end();
  return inner;
}

function decodeOutputInfo(d: CborDecoder): OutputInfo {
  const f = new Fields(d);
  const out = {
    name: f.req("name", text),
    width: f.req("width", u32),
    height: f.req("height", u32),
    scaleMilli: f.req("scaleMilli", u32),
  };
  f.end();
  return out;
}

function decodeSessionInfo(d: CborDecoder): SessionInfo {
  const f = new Fields(d);
  const out = {
    headless: f.req("headless", bool),
    output: f.req("output", text),
  };
  f.end();
  return out;
}

function decodeCaps(d: CborDecoder): ClientCaps {
  const f = new Fields(d);
  const caps = {
    codecs: f.req("codecs", (dd) => knownList(dd, CODECS)),
    maxWidth: f.req("maxWidth", u32),
    maxHeight: f.req("maxHeight", u32),
    chroma: f.req("chroma", (dd) => knownList(dd, CHROMAS)),
    features: f.req("features", (dd) => list(dd, text)),
  };
  f.end();
  return caps;
}

/** The shared clipboard fields; the caller has the variant's Fields open. */
function decodeOffer(f: Fields) {
  const serial = f.req("serial", u32);
  const mimeTypes = f.req("mimeTypes", (d) => list(d, text));
  const files = f.req("files", (d) => list(d, decodeClipboardFile));
  const seenServer = f.opt(u32);
  return seenServer === undefined
    ? { serial, mimeTypes, files }
    : { serial, mimeTypes, files, seenServer };
}

/**
 * Open a message: `[variant, [fields]]`. Returns the variant number and a
 * function that decodes the fields with a callback, or null for a variant
 * not in `known`.
 */
function openMessage(d: CborDecoder): {
  variant: number;
  fields: () => Fields;
  finish: () => void;
} {
  const len = d.array();
  let read = 0;
  if (d.arrayEnd(len, read)) throw new CborError("empty message");
  const variant = d.uint(U32);
  read++;
  return {
    variant,
    fields: () => {
      if (d.arrayEnd(len, read)) throw new CborError("message has no fields");
      read++;
      return new Fields(d);
    },
    finish: () => {
      while (!d.arrayEnd(len, read)) {
        d.skip();
        read++;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Server messages
// ---------------------------------------------------------------------------

const SERVER_VARIANTS: ReadonlySet<number> = new Set(
  Object.values(ServerMsgType),
);
const CLIENT_VARIANTS: ReadonlySet<number> = new Set(
  Object.values(ClientMsgType),
);

/** Result of decoding a CBOR body alone. */
export type MsgBodyResult<M> =
  { kind: "msg"; msg: M } | { kind: "unknown"; variant: number };

/** Decode a server message body (CBOR, no header). Throws CborError. */
export function decodeServerBody(body: Uint8Array): MsgBodyResult<ServerMsg> {
  const d = new CborDecoder(body);
  const m = openMessage(d);
  if (!SERVER_VARIANTS.has(m.variant)) {
    return { kind: "unknown", variant: m.variant };
  }
  const f = m.fields();
  let msg: ServerMsg;
  switch (m.variant) {
    case ServerMsgType.HelloAck:
      msg = {
        type: "HelloAck",
        version: f.req("version", u16),
        session: f.req("session", decodeSessionInfo),
        outputs: f.req("outputs", (dd) => list(dd, decodeOutputInfo)),
        features: f.req("features", (dd) => list(dd, text)),
      };
      break;
    case ServerMsgType.StreamConfig: {
      const codec = f.req("codec", (dd) => enumValue(dd, "Codec", CODECS));
      const chroma = f.req("chroma", (dd) =>
        enumValue(dd, "ChromaMode", CHROMAS),
      );
      const pipeline = f.optEnum(PIPELINES);
      const width = f.req("width", u32);
      const height = f.req("height", u32);
      const scaleMilli = f.req("scaleMilli", u32);
      const extradata = f.req("extradata", (dd) => dd.bytes());
      const auxExtradata = f.opt((dd) => dd.bytes());
      const viewWidth = f.req("viewWidth", u32);
      const viewHeight = f.req("viewHeight", u32);
      const fpsCap = f.req("fpsCap", u32);
      msg = {
        type: "StreamConfig",
        codec,
        chroma,
        ...(pipeline !== undefined && { pipeline }),
        width,
        height,
        scaleMilli,
        extradata,
        ...(auxExtradata !== undefined && { auxExtradata }),
        viewWidth,
        viewHeight,
        fpsCap,
      };
      break;
    }
    case ServerMsgType.VideoFrame:
      msg = {
        type: "VideoFrame",
        frameId: f.req("frameId", u64),
        ptsUs: f.req("ptsUs", u64),
        keyframe: f.req("keyframe", bool),
        damage: f.req("damage", (dd) => list(dd, decodeRect)),
        dataLen: f.req("dataLen", u32),
        auxLen: f.req("auxLen", u32),
      };
      break;
    case ServerMsgType.CursorShape:
      msg = {
        type: "CursorShape",
        id: f.req("id", u32),
        width: f.req("width", u32),
        height: f.req("height", u32),
        hotX: f.req("hotX", i32),
        hotY: f.req("hotY", i32),
        argbLen: f.req("argbLen", u32),
      };
      break;
    case ServerMsgType.CursorPos:
      msg = {
        type: "CursorPos",
        x: f.req("x", (dd) => dd.float()),
        y: f.req("y", (dd) => dd.float()),
        shapeId: f.req("shapeId", u32),
        visible: f.req("visible", bool),
      };
      break;
    case ServerMsgType.ClipboardOffer:
      msg = { type: "ClipboardOffer", ...decodeOffer(f) };
      break;
    case ServerMsgType.ClipboardRequest:
      msg = {
        type: "ClipboardRequest",
        id: f.req("id", u32),
        serial: f.req("serial", u32),
        item: f.req("item", decodeClipboardItem),
      };
      break;
    case ServerMsgType.ClipboardData:
      msg = {
        type: "ClipboardData",
        id: f.req("id", u32),
        offset: f.req("offset", u64),
        dataLen: f.req("dataLen", u32),
        done: f.req("done", bool),
      };
      break;
    case ServerMsgType.Pong:
      msg = {
        type: "Pong",
        t: f.req("t", u64),
        serverNowMs: f.req("serverNowMs", u64),
      };
      break;
    case ServerMsgType.Error: {
      const code = f.req("code", u16);
      const message = f.req("message", text);
      const version = f.opt(u16);
      msg =
        version === undefined
          ? { type: "Error", code, message }
          : { type: "Error", code, message, version };
      break;
    }
    case ServerMsgType.ClipboardAck:
      msg = {
        type: "ClipboardAck",
        id: f.req("id", u32),
        received: f.req("received", u64),
      };
      break;
    case ServerMsgType.ClipboardAbort:
      msg = { type: "ClipboardAbort", id: f.req("id", u32) };
      break;
    case ServerMsgType.Ping:
      msg = { type: "Ping", t: f.req("t", u64) };
      break;
    default:
      return { kind: "unknown", variant: m.variant };
  }
  f.end();
  m.finish();
  return { kind: "msg", msg };
}

/** Payload bytes a decoded server message declares, or null for "none". */
function declaredPayload(msg: ServerMsg): number | null {
  switch (msg.type) {
    case "VideoFrame":
      return msg.dataLen + msg.auxLen;
    case "CursorShape":
      return msg.argbLen;
    case "ClipboardData":
      return msg.dataLen;
    default:
      return null;
  }
}

/**
 * Decode one whole frame from the relay (header + body + payload). A known
 * message that fails to decode, or whose payload length differs from the
 * length it declares, is an `error`; an unknown variant is `unknown`.
 */
export function decodeServerFrame(frame: Uint8Array): ServerFrameResult {
  try {
    const { body, payload } = splitFrame(frame);
    const result = decodeServerBody(body);
    if (result.kind === "unknown") return result;
    const want = declaredPayload(result.msg);
    if (want !== null && want !== payload.length) {
      return {
        kind: "error",
        message: `${result.msg.type} declares ${want} payload bytes, frame has ${payload.length}`,
      };
    }
    const decoded: DecodedServerFrame = { msg: result.msg, payload };
    return { kind: "msg", frame: decoded };
  } catch (err) {
    return { kind: "error", message: errorMessage(err) };
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Client messages
// ---------------------------------------------------------------------------

function encodeCaps(e: CborEncoder, caps: ClientCaps): void {
  e.array(5);
  e.array(caps.codecs.length);
  for (const c of caps.codecs) e.uint(c);
  e.uint(caps.maxWidth);
  e.uint(caps.maxHeight);
  e.array(caps.chroma.length);
  for (const c of caps.chroma) e.uint(c);
  e.array(caps.features.length);
  for (const s of caps.features) e.text(s);
}

function encodeClipboardItem(e: CborEncoder, item: ClipboardItem): void {
  e.array(2);
  if (item.kind === "mime") {
    e.uint(0).array(1).text(item.mime);
  } else {
    e.uint(1).array(1).uint(item.index);
  }
}

function encodeOffer(
  e: CborEncoder,
  msg: Extract<ClientMsg, { type: "ClipboardOffer" }>,
): void {
  e.array(4).uint(msg.serial);
  e.array(msg.mimeTypes.length);
  for (const m of msg.mimeTypes) e.text(m);
  e.array(msg.files.length);
  for (const file of msg.files) {
    e.array(3).text(file.path).uint(file.size).bool(file.dir);
  }
  if (msg.seenServer === undefined) e.null();
  else e.uint(msg.seenServer);
}

/** Encode a client message body (CBOR, no header). Throws CborError on bad values. */
export function encodeClientBody(msg: ClientMsg): Uint8Array {
  const e = new CborEncoder();
  const head = (variant: number, fields: number) => {
    e.array(2).uint(variant).array(fields);
  };
  switch (msg.type) {
    case "Hello":
      head(ClientMsgType.Hello, 3);
      e.uint(msg.version).text(msg.keymap);
      encodeCaps(e, msg.caps);
      break;
    case "Resize":
      head(ClientMsgType.Resize, 3);
      e.uint(msg.width).uint(msg.height).f32(msg.scale);
      break;
    case "Key":
      head(ClientMsgType.Key, 2);
      e.uint(msg.keycode).bool(msg.pressed);
      break;
    case "PointerMotion":
      head(ClientMsgType.PointerMotion, 2);
      e.f64(msg.x).f64(msg.y);
      break;
    case "PointerButton":
      head(ClientMsgType.PointerButton, 2);
      e.uint(msg.button).bool(msg.pressed);
      break;
    case "PointerAxis":
      head(ClientMsgType.PointerAxis, 4);
      e.uint(msg.axis).f64(msg.value);
      if (msg.discrete === undefined) e.null();
      else e.int(msg.discrete);
      e.bool(msg.stop);
      break;
    case "FrameAck":
      head(ClientMsgType.FrameAck, 2);
      e.uint(msg.frameId).uint(msg.decodedAtMs);
      break;
    case "RequestKeyframe":
      head(ClientMsgType.RequestKeyframe, 0);
      break;
    case "ClipboardOffer":
      e.array(2).uint(ClientMsgType.ClipboardOffer);
      encodeOffer(e, msg); // writes its own 4-field array header
      break;
    case "ClipboardRequest":
      head(ClientMsgType.ClipboardRequest, 3);
      e.uint(msg.id).uint(msg.serial);
      encodeClipboardItem(e, msg.item);
      break;
    case "ClipboardData":
      head(ClientMsgType.ClipboardData, 4);
      e.uint(msg.id).uint(msg.offset).uint(msg.dataLen).bool(msg.done);
      break;
    case "Ping":
      head(ClientMsgType.Ping, 1);
      e.uint(msg.t);
      break;
    case "Bye":
      head(ClientMsgType.Bye, 0);
      break;
    case "ClipboardAck":
      head(ClientMsgType.ClipboardAck, 2);
      e.uint(msg.id).uint(msg.received);
      break;
    case "ClipboardAbort":
      head(ClientMsgType.ClipboardAbort, 1);
      e.uint(msg.id);
      break;
    case "Keymap":
      head(ClientMsgType.Keymap, 1);
      e.text(msg.keymap);
      break;
    case "Pong":
      head(ClientMsgType.Pong, 1);
      e.uint(msg.t);
      break;
    case "Locks":
      head(ClientMsgType.Locks, 2);
      e.bool(msg.caps).bool(msg.num);
      break;
  }
  return e.finish();
}

/**
 * Encode one whole client frame (header + CBOR body + payload). `payload`
 * is for `ClipboardData`; its length must equal `dataLen`.
 */
export function encodeClientFrame(
  msg: ClientMsg,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  if (msg.type === "ClipboardData" && msg.dataLen !== payload.length) {
    throw new CborError(
      `ClipboardData declares ${msg.dataLen} payload bytes, got ${payload.length}`,
    );
  }
  if (msg.type !== "ClipboardData" && payload.length > 0) {
    throw new CborError(`${msg.type} carries no payload`);
  }
  return buildFrame(encodeClientBody(msg), payload);
}

/** Decode a client message body. Used by tests and by anything validating the browser's frames. */
export function decodeClientBody(body: Uint8Array): MsgBodyResult<ClientMsg> {
  const d = new CborDecoder(body);
  const m = openMessage(d);
  if (!CLIENT_VARIANTS.has(m.variant)) {
    return { kind: "unknown", variant: m.variant };
  }
  const f = m.fields();
  let msg: ClientMsg;
  switch (m.variant) {
    case ClientMsgType.Hello:
      msg = {
        type: "Hello",
        version: f.req("version", u16),
        keymap: f.req("keymap", text),
        caps: f.req("caps", decodeCaps),
      };
      break;
    case ClientMsgType.Resize:
      msg = {
        type: "Resize",
        width: f.req("width", u32),
        height: f.req("height", u32),
        scale: f.req("scale", (dd) => dd.float()),
      };
      break;
    case ClientMsgType.Key:
      msg = {
        type: "Key",
        keycode: f.req("keycode", u32),
        pressed: f.req("pressed", bool),
      };
      break;
    case ClientMsgType.PointerMotion:
      msg = {
        type: "PointerMotion",
        x: f.req("x", (dd) => dd.float()),
        y: f.req("y", (dd) => dd.float()),
      };
      break;
    case ClientMsgType.PointerButton:
      msg = {
        type: "PointerButton",
        button: f.req("button", u32),
        pressed: f.req("pressed", bool),
      };
      break;
    case ClientMsgType.PointerAxis: {
      const axis = f.req("axis", (dd) => enumValue(dd, "Axis", AXES));
      const value = f.req("value", (dd) => dd.float());
      const discrete = f.opt(i32);
      const stop = f.req("stop", bool);
      msg = {
        type: "PointerAxis",
        axis,
        value,
        ...(discrete !== undefined && { discrete }),
        stop,
      };
      break;
    }
    case ClientMsgType.FrameAck:
      msg = {
        type: "FrameAck",
        frameId: f.req("frameId", u64),
        decodedAtMs: f.req("decodedAtMs", u64),
      };
      break;
    case ClientMsgType.RequestKeyframe:
      msg = { type: "RequestKeyframe" };
      break;
    case ClientMsgType.ClipboardOffer:
      msg = { type: "ClipboardOffer", ...decodeOffer(f) };
      break;
    case ClientMsgType.ClipboardRequest:
      msg = {
        type: "ClipboardRequest",
        id: f.req("id", u32),
        serial: f.req("serial", u32),
        item: f.req("item", decodeClipboardItem),
      };
      break;
    case ClientMsgType.ClipboardData:
      msg = {
        type: "ClipboardData",
        id: f.req("id", u32),
        offset: f.req("offset", u64),
        dataLen: f.req("dataLen", u32),
        done: f.req("done", bool),
      };
      break;
    case ClientMsgType.Ping:
      msg = { type: "Ping", t: f.req("t", u64) };
      break;
    case ClientMsgType.Bye:
      msg = { type: "Bye" };
      break;
    case ClientMsgType.ClipboardAck:
      msg = {
        type: "ClipboardAck",
        id: f.req("id", u32),
        received: f.req("received", u64),
      };
      break;
    case ClientMsgType.ClipboardAbort:
      msg = { type: "ClipboardAbort", id: f.req("id", u32) };
      break;
    case ClientMsgType.Keymap:
      msg = { type: "Keymap", keymap: f.req("keymap", text) };
      break;
    case ClientMsgType.Pong:
      msg = { type: "Pong", t: f.req("t", u64) };
      break;
    case ClientMsgType.Locks:
      msg = {
        type: "Locks",
        caps: f.req("caps", bool),
        num: f.req("num", bool),
      };
      break;
    default:
      return { kind: "unknown", variant: m.variant };
  }
  f.end();
  m.finish();
  return { kind: "msg", msg };
}

/** Decode one whole client frame. */
export function decodeClientFrame(
  frame: Uint8Array,
):
  | { kind: "msg"; msg: ClientMsg; payload: Uint8Array }
  | { kind: "unknown"; variant: number }
  | { kind: "error"; message: string } {
  try {
    const { body, payload } = splitFrame(frame);
    const result = decodeClientBody(body);
    if (result.kind === "unknown") return result;
    if (
      result.msg.type === "ClipboardData" &&
      result.msg.dataLen !== payload.length
    ) {
      return {
        kind: "error",
        message: "ClipboardData payload length mismatch",
      };
    }
    return { kind: "msg", msg: result.msg, payload };
  } catch (err) {
    return { kind: "error", message: errorMessage(err) };
  }
}

// ---------------------------------------------------------------------------
// Server message encoding (for tests and a future loopback server)
// ---------------------------------------------------------------------------

/**
 * Encode a server message the way upstream writes it. The relay never sends
 * these; tests and fixtures use them to build server frames.
 */
export function encodeServerFrame(
  msg: ServerMsg,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const e = new CborEncoder();
  const head = (variant: number, fields: number) => {
    e.array(2).uint(variant).array(fields);
  };
  const strings = (items: string[]) => {
    e.array(items.length);
    for (const s of items) e.text(s);
  };
  switch (msg.type) {
    case "HelloAck":
      head(ServerMsgType.HelloAck, 4);
      e.uint(msg.version);
      e.array(2).bool(msg.session.headless).text(msg.session.output);
      e.array(msg.outputs.length);
      for (const o of msg.outputs) {
        e.array(4).text(o.name).uint(o.width).uint(o.height).uint(o.scaleMilli);
      }
      strings(msg.features);
      break;
    case "StreamConfig":
      head(ServerMsgType.StreamConfig, 11);
      e.uint(msg.codec).uint(msg.chroma);
      if (msg.pipeline === undefined) e.null();
      else e.uint(msg.pipeline);
      e.uint(msg.width).uint(msg.height).uint(msg.scaleMilli);
      e.bytes(msg.extradata);
      if (msg.auxExtradata === undefined) e.null();
      else e.bytes(msg.auxExtradata);
      e.uint(msg.viewWidth).uint(msg.viewHeight).uint(msg.fpsCap);
      break;
    case "VideoFrame":
      head(ServerMsgType.VideoFrame, 6);
      e.uint(msg.frameId).uint(msg.ptsUs).bool(msg.keyframe);
      e.array(msg.damage.length);
      for (const r of msg.damage) {
        e.array(4).int(r.x).int(r.y).int(r.width).int(r.height);
      }
      e.uint(msg.dataLen).uint(msg.auxLen);
      break;
    case "CursorShape":
      head(ServerMsgType.CursorShape, 6);
      e.uint(msg.id).uint(msg.width).uint(msg.height);
      e.int(msg.hotX).int(msg.hotY).uint(msg.argbLen);
      break;
    case "CursorPos":
      head(ServerMsgType.CursorPos, 4);
      e.f64(msg.x).f64(msg.y).uint(msg.shapeId).bool(msg.visible);
      break;
    case "ClipboardOffer":
      e.array(2).uint(ServerMsgType.ClipboardOffer);
      encodeOffer(e, { type: "ClipboardOffer", ...msg });
      break;
    case "ClipboardRequest":
      head(ServerMsgType.ClipboardRequest, 3);
      e.uint(msg.id).uint(msg.serial);
      encodeClipboardItem(e, msg.item);
      break;
    case "ClipboardData":
      head(ServerMsgType.ClipboardData, 4);
      e.uint(msg.id).uint(msg.offset).uint(msg.dataLen).bool(msg.done);
      break;
    case "Pong":
      head(ServerMsgType.Pong, 2);
      e.uint(msg.t).uint(msg.serverNowMs);
      break;
    case "Error":
      head(ServerMsgType.Error, 3);
      e.uint(msg.code).text(msg.message);
      if (msg.version === undefined) e.null();
      else e.uint(msg.version);
      break;
    case "ClipboardAck":
      head(ServerMsgType.ClipboardAck, 2);
      e.uint(msg.id).uint(msg.received);
      break;
    case "ClipboardAbort":
      head(ServerMsgType.ClipboardAbort, 1);
      e.uint(msg.id);
      break;
    case "Ping":
      head(ServerMsgType.Ping, 1);
      e.uint(msg.t);
      break;
  }
  return buildFrame(e.finish(), payload);
}
