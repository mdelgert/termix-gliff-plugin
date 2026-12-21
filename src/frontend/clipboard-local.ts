/**
 * The browser side of the clipboard: reading what the user chose to send.
 * In a Termix plugin frame `navigator.clipboard` has `readText`, `read`
 * (pictures and plain text only) and `writeText`; writing a picture to the
 * local clipboard is not available there, so a received picture is offered
 * as a download instead.
 */
import {
  IMAGE_MIMES,
  MAX_LOCAL_IMAGE,
  type ClipboardImage,
} from "./player/clipboard.js";

interface ClipboardItemLike {
  readonly types: readonly string[];
  getType(type: string): Promise<Blob>;
}

export interface ClipboardLike {
  readText?(): Promise<string>;
  read?(): Promise<readonly ClipboardItemLike[]>;
}

export type LocalClipboard =
  | { kind: "items"; text?: string; image?: ClipboardImage }
  | { kind: "empty" }
  | { kind: "tooLarge" }
  | { kind: "denied" };

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Reads the local clipboard once, after a click: a picture (PNG first) and
 * text when `read` is there, text alone otherwise.
 */
export async function readLocalClipboard(
  clipboard: ClipboardLike | undefined,
): Promise<LocalClipboard> {
  if (!clipboard) return { kind: "denied" };
  if (typeof clipboard.read === "function") {
    try {
      const items = await clipboard.read();
      let text: string | undefined;
      let image: ClipboardImage | undefined;
      let tooLarge = false;
      for (const item of items) {
        const mime = IMAGE_MIMES.find((m) => item.types.includes(m));
        if (!image && mime) {
          const blob = await item.getType(mime);
          if (blob.size > MAX_LOCAL_IMAGE) tooLarge = true;
          else image = { mime, bytes: await blobBytes(blob) };
        }
        if (text === undefined && item.types.includes("text/plain")) {
          text = await (await item.getType("text/plain")).text();
        }
      }
      if (text === "") text = undefined;
      if (image || text !== undefined) return { kind: "items", text, image };
      return tooLarge ? { kind: "tooLarge" } : { kind: "empty" };
    } catch {
      // Fall through to readText: some browsers refuse read() but not it.
    }
  }
  if (typeof clipboard.readText !== "function") return { kind: "denied" };
  try {
    const text = await clipboard.readText();
    return text ? { kind: "items", text } : { kind: "empty" };
  } catch {
    return { kind: "denied" };
  }
}

/** File extension for a received picture's MIME type. */
export function imageExtension(mime: string): string {
  const ext = mime.split("/")[1]?.split(/[;+]/)[0] ?? "png";
  return ext === "jpeg" ? "jpg" : ext;
}
