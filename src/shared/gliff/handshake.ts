/**
 * Client side of the gliff handshake as a pure state machine (no I/O, no
 * timers): `hello()` makes the Hello frame, `receive()` decodes one whole
 * server frame and says what to send back and what happened.
 *
 * Flow (upstream `crates/gliff-server/src/session.rs`): client Hello ->
 * server HelloAck, then server Ping (answered with Pong before anything
 * else), StreamConfig, then VideoFrame / CursorShape / CursorPos / clipboard
 * / Pong. A server `Error` can arrive at any time.
 *
 * No Termix, DOM or Node imports.
 */
import {
  decodeServerFrame,
  classifyGliffError,
  encodeClientFrame,
} from "./messages.js";
import {
  ChromaMode,
  Codec,
  PROTOCOL_VERSION,
  type ClientSessionEvent,
  type ClientSessionLike,
  type ClientSessionOptions,
  type CreateClientSession,
  type ServerMsg,
} from "./types.js";

type Out = { send: Uint8Array[]; events: ClientSessionEvent[] };

export const createClientSession: CreateClientSession = (
  options: ClientSessionOptions,
): ClientSessionLike => {
  let ready = false;
  // After a fatal protocol error or a server Error the session is over:
  // further frames are ignored.
  let closed = false;
  const chroma =
    options.chroma && options.chroma.length > 0
      ? [...options.chroma]
      : [ChromaMode.Single420];

  function hello(): Uint8Array {
    return encodeClientFrame({
      type: "Hello",
      version: PROTOCOL_VERSION,
      keymap: options.keymap ?? "",
      caps: {
        codecs: [Codec.H264],
        maxWidth: options.maxWidth,
        maxHeight: options.maxHeight,
        chroma,
        features: [...(options.features ?? [])],
      },
    });
  }

  function protocolError(message: string): Out {
    closed = true;
    return { send: [], events: [{ type: "protocolError", message }] };
  }

  function receive(frame: Uint8Array): Out {
    if (closed) return { send: [], events: [] };
    const result = decodeServerFrame(frame);
    if (result.kind === "unknown") return { send: [], events: [] };
    if (result.kind === "error") return protocolError(result.message);

    const { msg, payload } = result.frame;
    const out: Out = { send: [], events: [] };

    if (msg.type === "Error") {
      closed = true;
      out.events.push({
        type: "gliffError",
        code: msg.code,
        class: classifyGliffError(msg.code),
        message: msg.message,
      });
      return out;
    }

    if (!ready) {
      if (msg.type !== "HelloAck") {
        return protocolError(`expected HelloAck, got ${msg.type}`);
      }
      if (msg.version !== PROTOCOL_VERSION) {
        return protocolError(
          `server speaks protocol version ${msg.version}, this client speaks ${PROTOCOL_VERSION}`,
        );
      }
      ready = true;
      out.events.push({ type: "ready", helloAck: msg });
      return out;
    }

    return handleStreaming(msg, payload, out);
  }

  function handleStreaming(msg: ServerMsg, payload: Uint8Array, out: Out): Out {
    switch (msg.type) {
      case "HelloAck":
        return protocolError("unexpected second HelloAck");
      case "Ping":
        out.send.push(encodeClientFrame({ type: "Pong", t: msg.t }));
        return out;
      case "Pong":
        out.events.push({ type: "pong", pong: msg });
        return out;
      case "StreamConfig":
        if (msg.codec !== Codec.H264 || !chroma.includes(msg.chroma)) {
          return protocolError(
            "server chose a stream this client did not offer (codec " +
              `${msg.codec}, chroma ${msg.chroma})`,
          );
        }
        out.events.push({ type: "streamConfig", config: msg });
        return out;
      case "VideoFrame":
        out.events.push({
          type: "video",
          frame: msg,
          data: payload.subarray(0, msg.dataLen),
          aux: payload.subarray(msg.dataLen),
        });
        return out;
      case "CursorShape":
        out.events.push({ type: "cursorShape", shape: msg, argb: payload });
        return out;
      case "CursorPos":
        out.events.push({ type: "cursorPos", pos: msg });
        return out;
      default:
        // Clipboard messages, for later phases.
        out.events.push({ type: "message", frame: { msg, payload } });
        return out;
    }
  }

  return {
    hello,
    receive,
    get ready() {
      return ready;
    },
  };
};
