/**
 * Text-only clipboard bridge (gliff clipboard rules, clipboard.rs). Nothing
 * is pushed: a local copy is *offered* only when the user clicks, and the
 * server's offer is only *requested* when the user clicks. Off until
 * `enabled` is set; while off every request from the server is aborted so a
 * remote program cannot read the local clipboard without a local action.
 *
 * Pure state machine: it returns the frames to send; the session sends them.
 * No DOM imports.
 */

import type { ClientMsg, ServerMsg } from "../../shared/gliff/types.js";

/** Largest `dataLen` of one ClipboardData (upstream CHUNK). */
export const CLIPBOARD_CHUNK = 256 * 1024;
/** Chunks in flight before an Ack (upstream WINDOW). */
export const CLIPBOARD_WINDOW = 4;
/** Largest text taken from the remote (smaller than upstream's 32 MiB). */
export const MAX_REMOTE_TEXT = 4 * 1024 * 1024;

export const TEXT_MIME = "text/plain;charset=utf-8";
/** Text flavours, best first (upstream TEXT_MIMES). */
export const TEXT_MIMES: readonly string[] = [
  "text/plain;charset=utf-8",
  "text/plain",
  "UTF8_STRING",
  "STRING",
  "TEXT",
];

export interface OutFrame {
  msg: ClientMsg;
  payload?: Uint8Array;
}

export interface ClipboardEvents {
  /** The server offered (or cleared) a text selection. */
  onRemoteOffer(available: boolean): void;
  /** A requested remote text arrived whole. */
  onRemoteText(text: string): void;
}

interface Outgoing {
  bytes: Uint8Array;
  sent: number;
  acked: number;
  done: boolean;
}

interface Incoming {
  chunks: Uint8Array[];
  received: number;
}

export class ClipboardBridge {
  enabled = false;
  private serial = 0;
  private localText: string | null = null;
  private seenServer = 0;
  private remote: { serial: number; mime: string } | null = null;
  private nextId = 1;
  private readonly outgoing = new Map<number, Outgoing>();
  private readonly incoming = new Map<number, Incoming>();

  constructor(private readonly events: ClipboardEvents) {}

  /** Whether the server currently offers text. */
  get remoteAvailable(): boolean {
    return this.remote !== null;
  }

  /** The user chose to share their clipboard text: offer it. */
  offerText(text: string): OutFrame[] {
    if (!this.enabled) return [];
    this.serial += 1;
    this.localText = text;
    return [
      {
        msg: {
          type: "ClipboardOffer",
          serial: this.serial,
          mimeTypes: [TEXT_MIME],
          files: [],
          seenServer: this.seenServer,
        },
      },
    ];
  }

  /** The user asked for the server's text: request it. */
  requestRemote(): OutFrame[] {
    if (!this.enabled || !this.remote) return [];
    const id = this.nextId++;
    this.incoming.set(id, { chunks: [], received: 0 });
    return [
      {
        msg: {
          type: "ClipboardRequest",
          id,
          serial: this.remote.serial,
          item: { kind: "mime", mime: this.remote.mime },
        },
      },
    ];
  }

  /** Handles one clipboard message from the server. */
  handle(msg: ServerMsg, payload: Uint8Array): OutFrame[] {
    switch (msg.type) {
      case "ClipboardOffer":
        return this.onOffer(msg);
      case "ClipboardRequest":
        return this.onRequest(msg);
      case "ClipboardData":
        return this.onData(msg, payload);
      case "ClipboardAck":
        return this.onAck(msg);
      case "ClipboardAbort":
        this.outgoing.delete(msg.id);
        this.incoming.delete(msg.id);
        return [];
      default:
        return [];
    }
  }

  /** Forgets everything (session ended or reconnected). */
  reset(): void {
    this.serial = 0;
    this.localText = null;
    this.seenServer = 0;
    this.remote = null;
    this.outgoing.clear();
    this.incoming.clear();
    this.events.onRemoteOffer(false);
  }

  private onOffer(msg: Extract<ServerMsg, { type: "ClipboardOffer" }>) {
    this.seenServer = msg.serial;
    const mime = TEXT_MIMES.find((m) => msg.mimeTypes.includes(m));
    this.remote = mime && this.enabled ? { serial: msg.serial, mime } : null;
    this.events.onRemoteOffer(this.remote !== null);
    return [];
  }

  private onRequest(msg: Extract<ServerMsg, { type: "ClipboardRequest" }>) {
    const abort: OutFrame = { msg: { type: "ClipboardAbort", id: msg.id } };
    if (
      !this.enabled ||
      this.localText === null ||
      msg.serial !== this.serial ||
      msg.item.kind !== "mime" ||
      !TEXT_MIMES.includes(msg.item.mime)
    ) {
      return [abort];
    }
    this.outgoing.set(msg.id, {
      bytes: new TextEncoder().encode(this.localText),
      sent: 0,
      acked: 0,
      done: false,
    });
    return this.pump(msg.id);
  }

  private onAck(msg: Extract<ServerMsg, { type: "ClipboardAck" }>) {
    const transfer = this.outgoing.get(msg.id);
    if (!transfer) return [];
    transfer.acked = Math.max(transfer.acked, msg.received);
    if (transfer.done && transfer.acked >= transfer.bytes.length) {
      this.outgoing.delete(msg.id);
      return [];
    }
    return this.pump(msg.id);
  }

  private pump(id: number): OutFrame[] {
    const transfer = this.outgoing.get(id);
    if (!transfer || transfer.done) return [];
    const out: OutFrame[] = [];
    const window = CLIPBOARD_WINDOW * CLIPBOARD_CHUNK;
    while (!transfer.done && transfer.sent - transfer.acked < window) {
      const end = Math.min(
        transfer.bytes.length,
        transfer.sent + CLIPBOARD_CHUNK,
      );
      const chunk = transfer.bytes.subarray(transfer.sent, end);
      const done = end >= transfer.bytes.length;
      out.push({
        msg: {
          type: "ClipboardData",
          id,
          offset: transfer.sent,
          dataLen: chunk.length,
          done,
        },
        payload: chunk,
      });
      transfer.sent = end;
      transfer.done = done;
    }
    return out;
  }

  private onData(
    msg: Extract<ServerMsg, { type: "ClipboardData" }>,
    payload: Uint8Array,
  ): OutFrame[] {
    const transfer = this.incoming.get(msg.id);
    const abort: OutFrame[] = [{ msg: { type: "ClipboardAbort", id: msg.id } }];
    if (!transfer) return abort;
    if (
      msg.offset !== transfer.received ||
      payload.length !== msg.dataLen ||
      transfer.received + payload.length > MAX_REMOTE_TEXT
    ) {
      this.incoming.delete(msg.id);
      return abort;
    }
    transfer.chunks.push(payload.slice());
    transfer.received += payload.length;
    const out: OutFrame[] = [
      {
        msg: {
          type: "ClipboardAck",
          id: msg.id,
          received: transfer.received,
        },
      },
    ];
    if (msg.done) {
      this.incoming.delete(msg.id);
      const all = new Uint8Array(transfer.received);
      let at = 0;
      for (const chunk of transfer.chunks) {
        all.set(chunk, at);
        at += chunk.length;
      }
      this.events.onRemoteText(new TextDecoder().decode(all));
    }
    return out;
  }
}
