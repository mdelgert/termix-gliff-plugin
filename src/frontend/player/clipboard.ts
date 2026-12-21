/**
 * Clipboard bridge for text and pictures (gliff clipboard rules,
 * clipboard.rs). Nothing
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

/** Largest picture taken from the remote. */
export const MAX_REMOTE_IMAGE = 16 * 1024 * 1024;
/** Largest picture offered to the remote. */
export const MAX_LOCAL_IMAGE = 16 * 1024 * 1024;
/** Picture flavours, best first. PNG is what browsers read and write. */
export const IMAGE_MIMES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
];

export type ClipboardKind = "text" | "image";

/** A picture from a clipboard: its MIME type and bytes. */
export interface ClipboardImage {
  mime: string;
  bytes: Uint8Array;
}

export interface OutFrame {
  msg: ClientMsg;
  payload?: Uint8Array;
}

export interface ClipboardEvents {
  /** The server offered (or cleared) a text selection. */
  onRemoteOffer(available: boolean): void;
  /** A requested remote text arrived whole. */
  onRemoteText(text: string): void;
  /** The server offered (or stopped offering) a picture. */
  onRemoteImageOffer?(available: boolean): void;
  /** A requested remote picture arrived whole. */
  onRemoteImage?(image: ClipboardImage): void;
}

interface Outgoing {
  bytes: Uint8Array;
  sent: number;
  acked: number;
  done: boolean;
}

interface Incoming {
  kind: ClipboardKind;
  mime: string;
  chunks: Uint8Array[];
  received: number;
}

export class ClipboardBridge {
  enabled = false;
  private serial = 0;
  private localText: string | null = null;
  private localImage: ClipboardImage | null = null;
  private seenServer = 0;
  private remote: { serial: number; mime: string } | null = null;
  private remoteImage: { serial: number; mime: string } | null = null;
  private nextId = 1;
  private readonly outgoing = new Map<number, Outgoing>();
  private readonly incoming = new Map<number, Incoming>();

  constructor(private readonly events: ClipboardEvents) {}

  /** Whether the server currently offers text. */
  get remoteAvailable(): boolean {
    return this.remote !== null;
  }

  /** Whether the server currently offers a picture. */
  get remoteImageAvailable(): boolean {
    return this.remoteImage !== null;
  }

  /** The user chose to share their clipboard text: offer it. */
  offerText(text: string): OutFrame[] {
    return this.offer({ text });
  }

  /** The user chose to share a picture (and maybe text): offer them. */
  offer(local: { text?: string; image?: ClipboardImage }): OutFrame[] {
    if (!this.enabled) return [];
    const image =
      local.image &&
      IMAGE_MIMES.includes(local.image.mime) &&
      local.image.bytes.length > 0 &&
      local.image.bytes.length <= MAX_LOCAL_IMAGE
        ? local.image
        : null;
    const text = local.text ?? null;
    if (text === null && image === null) return [];
    this.serial += 1;
    this.localText = text;
    this.localImage = image;
    return [
      {
        msg: {
          type: "ClipboardOffer",
          serial: this.serial,
          mimeTypes: [
            ...(text !== null ? [TEXT_MIME] : []),
            ...(image ? [image.mime] : []),
          ],
          files: [],
          seenServer: this.seenServer,
        },
      },
    ];
  }

  /** The user asked for the server's text (or picture): request it. */
  requestRemote(kind: ClipboardKind = "text"): OutFrame[] {
    const offer = kind === "text" ? this.remote : this.remoteImage;
    if (!this.enabled || !offer) return [];
    const id = this.nextId++;
    this.incoming.set(id, { kind, mime: offer.mime, chunks: [], received: 0 });
    return [
      {
        msg: {
          type: "ClipboardRequest",
          id,
          serial: offer.serial,
          item: { kind: "mime", mime: offer.mime },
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
    this.localImage = null;
    this.seenServer = 0;
    this.remote = null;
    this.remoteImage = null;
    this.outgoing.clear();
    this.incoming.clear();
    this.events.onRemoteOffer(false);
    this.events.onRemoteImageOffer?.(false);
  }

  private onOffer(msg: Extract<ServerMsg, { type: "ClipboardOffer" }>) {
    this.seenServer = msg.serial;
    const mime = TEXT_MIMES.find((m) => msg.mimeTypes.includes(m));
    this.remote = mime && this.enabled ? { serial: msg.serial, mime } : null;
    const imageMime = IMAGE_MIMES.find((m) => msg.mimeTypes.includes(m));
    this.remoteImage =
      imageMime && this.enabled
        ? { serial: msg.serial, mime: imageMime }
        : null;
    this.events.onRemoteOffer(this.remote !== null);
    this.events.onRemoteImageOffer?.(this.remoteImage !== null);
    return [];
  }

  private onRequest(msg: Extract<ServerMsg, { type: "ClipboardRequest" }>) {
    const abort: OutFrame = { msg: { type: "ClipboardAbort", id: msg.id } };
    if (
      !this.enabled ||
      msg.serial !== this.serial ||
      msg.item.kind !== "mime"
    ) {
      return [abort];
    }
    let bytes: Uint8Array | null = null;
    if (TEXT_MIMES.includes(msg.item.mime) && this.localText !== null) {
      bytes = new TextEncoder().encode(this.localText);
    } else if (this.localImage && msg.item.mime === this.localImage.mime) {
      bytes = this.localImage.bytes;
    }
    if (bytes === null) return [abort];
    this.outgoing.set(msg.id, {
      bytes,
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
      transfer.received + payload.length >
        (transfer.kind === "text" ? MAX_REMOTE_TEXT : MAX_REMOTE_IMAGE)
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
      if (transfer.kind === "text") {
        this.events.onRemoteText(new TextDecoder().decode(all));
      } else {
        this.events.onRemoteImage?.({ mime: transfer.mime, bytes: all });
      }
    }
    return out;
  }
}
