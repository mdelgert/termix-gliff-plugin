import { describe, expect, it } from "vitest";
import {
  imageExtension,
  readLocalClipboard,
  type ClipboardLike,
} from "../../src/frontend/clipboard-local";
import { MAX_LOCAL_IMAGE } from "../../src/frontend/player/clipboard";

function item(parts: Record<string, Blob>) {
  return {
    types: Object.keys(parts),
    getType: async (type: string) => parts[type]!,
  };
}

/** A Blob that reports `size` without holding that many bytes. */
function bigBlob(size: number): Blob {
  const blob = new Blob([new Uint8Array(4)], { type: "image/png" });
  Object.defineProperty(blob, "size", { value: size });
  return blob;
}

describe("readLocalClipboard", () => {
  it("reads a picture and text from read()", async () => {
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {
      type: "image/png",
    });
    const result = await readLocalClipboard({
      read: async () => [
        item({ "image/png": png }),
        item({ "text/plain": new Blob(["hi"]) }),
      ],
    });
    expect(result).toMatchObject({
      kind: "items",
      text: "hi",
      image: { mime: "image/png" },
    });
    if (result.kind !== "items") throw new Error("no items");
    expect([...result.image!.bytes]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("takes the first image type it knows", async () => {
    const result = await readLocalClipboard({
      read: async () => [
        item({
          "image/svg+xml": new Blob(["<svg/>"]),
          "image/jpeg": new Blob([new Uint8Array([1])]),
        }),
      ],
    });
    expect(result).toMatchObject({
      kind: "items",
      image: { mime: "image/jpeg" },
    });
  });

  it("refuses a picture over the limit", async () => {
    expect(
      await readLocalClipboard({
        read: async () => [item({ "image/png": bigBlob(MAX_LOCAL_IMAGE + 1) })],
      }),
    ).toEqual({ kind: "tooLarge" });
    // Text alongside still goes.
    expect(
      await readLocalClipboard({
        read: async () => [
          item({
            "image/png": bigBlob(MAX_LOCAL_IMAGE + 1),
            "text/plain": new Blob(["t"]),
          }),
        ],
      }),
    ).toMatchObject({ kind: "items", text: "t", image: undefined });
  });

  it("reports an empty clipboard", async () => {
    expect(await readLocalClipboard({ read: async () => [] })).toEqual({
      kind: "empty",
    });
    expect(
      await readLocalClipboard({
        read: async () => [item({ "text/plain": new Blob([""]) })],
      }),
    ).toEqual({ kind: "empty" });
    expect(await readLocalClipboard({ readText: async () => "" })).toEqual({
      kind: "empty",
    });
  });

  it("falls back to readText when read() is refused or missing", async () => {
    const clipboard: ClipboardLike = {
      read: async () => {
        throw new Error("NotAllowedError");
      },
      readText: async () => "plain",
    };
    expect(await readLocalClipboard(clipboard)).toEqual({
      kind: "items",
      text: "plain",
    });
    expect(await readLocalClipboard({ readText: async () => "x" })).toEqual({
      kind: "items",
      text: "x",
    });
  });

  it("reports a refused or missing clipboard", async () => {
    expect(await readLocalClipboard(undefined)).toEqual({ kind: "denied" });
    expect(await readLocalClipboard({})).toEqual({ kind: "denied" });
    expect(
      await readLocalClipboard({
        readText: async () => {
          throw new Error("NotAllowedError");
        },
      }),
    ).toEqual({ kind: "denied" });
  });
});

describe("imageExtension", () => {
  it("names a download after the picture's type", () => {
    expect(imageExtension("image/png")).toBe("png");
    expect(imageExtension("image/jpeg")).toBe("jpg");
    expect(imageExtension("image/webp")).toBe("webp");
    expect(imageExtension("image/svg+xml")).toBe("svg");
  });
});
