import { beforeEach, describe, expect, it } from "vitest";
import {
  CLIPBOARD_CHUNK,
  CLIPBOARD_WINDOW,
  ClipboardBridge,
  MAX_LOCAL_IMAGE,
  MAX_REMOTE_IMAGE,
  MAX_REMOTE_TEXT,
  TEXT_MIME,
  type ClipboardImage,
} from "../../../src/frontend/player/clipboard";
import type { ServerMsg } from "../../../src/shared/gliff/types";

let offers: boolean[];
let texts: string[];
let imageOffers: boolean[];
let images: ClipboardImage[];
let bridge: ClipboardBridge;

beforeEach(() => {
  offers = [];
  texts = [];
  imageOffers = [];
  images = [];
  bridge = new ClipboardBridge({
    onRemoteOffer: (a) => offers.push(a),
    onRemoteText: (t) => texts.push(t),
    onRemoteImageOffer: (a) => imageOffers.push(a),
    onRemoteImage: (i) => images.push(i),
  });
});

const none = new Uint8Array();

describe("clipboard bridge", () => {
  it("is off by default: nothing offered, every request aborted", () => {
    expect(bridge.offerText("secret")).toEqual([]);
    expect(
      bridge.handle(
        {
          type: "ClipboardRequest",
          id: 4,
          serial: 1,
          item: { kind: "mime", mime: TEXT_MIME },
        },
        none,
      ),
    ).toEqual([{ msg: { type: "ClipboardAbort", id: 4 } }]);
    expect(
      bridge.handle(
        {
          type: "ClipboardOffer",
          serial: 1,
          mimeTypes: ["text/plain"],
          files: [],
        },
        none,
      ),
    ).toEqual([]);
    expect(bridge.requestRemote()).toEqual([]);
    expect(bridge.remoteAvailable).toBe(false);
  });

  it("offers text only on request and serves it to a matching request", () => {
    bridge.enabled = true;
    const [offer] = bridge.offerText("héllo");
    expect(offer.msg).toEqual({
      type: "ClipboardOffer",
      serial: 1,
      mimeTypes: [TEXT_MIME],
      files: [],
      seenServer: 0,
    });
    const sent = bridge.handle(
      {
        type: "ClipboardRequest",
        id: 9,
        serial: 1,
        item: { kind: "mime", mime: "text/plain" },
      },
      none,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].msg).toMatchObject({
      type: "ClipboardData",
      id: 9,
      offset: 0,
      done: true,
    });
    expect(new TextDecoder().decode(sent[0].payload)).toBe("héllo");
  });

  it("refuses a request for a replaced offer, a file or another type", () => {
    bridge.enabled = true;
    bridge.offerText("a");
    bridge.offerText("b"); // serial 2
    const abort = (
      item: { kind: "mime"; mime: string } | { kind: "file"; index: number },
      serial: number,
    ) => bridge.handle({ type: "ClipboardRequest", id: 1, serial, item }, none);
    expect(abort({ kind: "mime", mime: TEXT_MIME }, 1)).toEqual([
      { msg: { type: "ClipboardAbort", id: 1 } },
    ]);
    expect(abort({ kind: "file", index: 0 }, 2)[0].msg.type).toBe(
      "ClipboardAbort",
    );
    expect(abort({ kind: "mime", mime: "image/png" }, 2)[0].msg.type).toBe(
      "ClipboardAbort",
    );
  });

  it("chunks a large text with a window of acks", () => {
    bridge.enabled = true;
    const big = "x".repeat(CLIPBOARD_CHUNK * 6 + 5);
    bridge.offerText(big);
    const first = bridge.handle(
      {
        type: "ClipboardRequest",
        id: 1,
        serial: 1,
        item: { kind: "mime", mime: TEXT_MIME },
      },
      none,
    );
    expect(first).toHaveLength(CLIPBOARD_WINDOW);
    expect(
      first.every((f) => f.msg.type === "ClipboardData" && !f.msg.done),
    ).toBe(true);
    const next = bridge.handle(
      { type: "ClipboardAck", id: 1, received: CLIPBOARD_CHUNK * 2 },
      none,
    );
    expect(next).toHaveLength(2);
    const last = bridge.handle(
      { type: "ClipboardAck", id: 1, received: CLIPBOARD_CHUNK * 6 },
      none,
    );
    expect(last).toHaveLength(1);
    expect(last[0].msg).toMatchObject({ done: true, dataLen: 5 });
  });

  it("requests and assembles the server's text, acking each chunk", () => {
    bridge.enabled = true;
    bridge.handle(
      {
        type: "ClipboardOffer",
        serial: 7,
        mimeTypes: ["image/png", "UTF8_STRING"],
        files: [],
      },
      none,
    );
    expect(offers).toEqual([true]);
    const [req] = bridge.requestRemote();
    expect(req.msg).toEqual({
      type: "ClipboardRequest",
      id: 1,
      serial: 7,
      item: { kind: "mime", mime: "UTF8_STRING" },
    });
    const enc = new TextEncoder();
    const a = enc.encode("remo");
    const b = enc.encode("te ✓");
    const data = (offset: number, p: Uint8Array, done: boolean): ServerMsg => ({
      type: "ClipboardData",
      id: 1,
      offset,
      dataLen: p.length,
      done,
    });
    expect(bridge.handle(data(0, a, false), a)[0].msg).toEqual({
      type: "ClipboardAck",
      id: 1,
      received: 4,
    });
    expect(texts).toEqual([]);
    bridge.handle(data(4, b, true), b);
    expect(texts).toEqual(["remote ✓"]);
    // The transfer is finished; a late chunk is aborted.
    expect(bridge.handle(data(0, a, false), a)[0].msg.type).toBe(
      "ClipboardAbort",
    );
  });

  it("aborts out-of-order, mislabelled and oversized data", () => {
    bridge.enabled = true;
    bridge.handle(
      {
        type: "ClipboardOffer",
        serial: 1,
        mimeTypes: ["text/plain"],
        files: [],
      },
      none,
    );
    bridge.requestRemote();
    const p = new Uint8Array(3);
    expect(
      bridge.handle(
        { type: "ClipboardData", id: 1, offset: 5, dataLen: 3, done: false },
        p,
      )[0].msg.type,
    ).toBe("ClipboardAbort");
    bridge.requestRemote();
    expect(
      bridge.handle(
        { type: "ClipboardData", id: 2, offset: 0, dataLen: 9, done: false },
        p,
      )[0].msg.type,
    ).toBe("ClipboardAbort");
    bridge.requestRemote();
    expect(MAX_REMOTE_TEXT).toBeLessThan(32 * 1024 * 1024);
    expect(
      bridge.handle(
        {
          type: "ClipboardData",
          id: 3,
          offset: 0,
          dataLen: MAX_REMOTE_TEXT + 1,
          done: false,
        },
        { length: MAX_REMOTE_TEXT + 1 } as unknown as Uint8Array,
      )[0].msg.type,
    ).toBe("ClipboardAbort");
    expect(texts).toEqual([]);
  });

  it("clears the remote offer on an empty offer and on reset", () => {
    bridge.enabled = true;
    bridge.handle(
      {
        type: "ClipboardOffer",
        serial: 1,
        mimeTypes: ["text/plain"],
        files: [],
      },
      none,
    );
    expect(bridge.remoteAvailable).toBe(true);
    bridge.handle(
      { type: "ClipboardOffer", serial: 2, mimeTypes: [], files: [] },
      none,
    );
    expect(bridge.remoteAvailable).toBe(false);
    bridge.handle(
      {
        type: "ClipboardOffer",
        serial: 3,
        mimeTypes: ["text/plain"],
        files: [],
      },
      none,
    );
    bridge.reset();
    expect(bridge.remoteAvailable).toBe(false);
    expect(offers.at(-1)).toBe(false);
  });

  it("tells the server which of its offers it has seen", () => {
    bridge.enabled = true;
    bridge.handle(
      { type: "ClipboardOffer", serial: 12, mimeTypes: [], files: [] },
      none,
    );
    expect(bridge.offerText("x")[0].msg).toMatchObject({ seenServer: 12 });
  });

  it("offers a picture with text and serves each by type", () => {
    bridge.enabled = true;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const [offer] = bridge.offer({
      text: "caption",
      image: { mime: "image/png", bytes: png },
    });
    expect(offer.msg).toMatchObject({
      type: "ClipboardOffer",
      serial: 1,
      mimeTypes: [TEXT_MIME, "image/png"],
    });
    const request = (id: number, mime: string) =>
      bridge.handle(
        {
          type: "ClipboardRequest",
          id,
          serial: 1,
          item: { kind: "mime", mime },
        },
        none,
      );
    const image = request(1, "image/png");
    expect(image[0].msg).toMatchObject({ type: "ClipboardData", done: true });
    expect([...image[0].payload!]).toEqual([...png]);
    expect(new TextDecoder().decode(request(2, TEXT_MIME)[0].payload)).toBe(
      "caption",
    );
    expect(request(3, "image/jpeg")[0].msg.type).toBe("ClipboardAbort");
  });

  it("offers a picture alone, and never an odd, empty or huge one", () => {
    bridge.enabled = true;
    const [alone] = bridge.offer({
      image: { mime: "image/jpeg", bytes: new Uint8Array([1]) },
    });
    expect(alone.msg).toMatchObject({ mimeTypes: ["image/jpeg"] });
    for (const image of [
      { mime: "image/svg+xml", bytes: new Uint8Array([1]) },
      { mime: "image/png", bytes: new Uint8Array() },
      {
        mime: "image/png",
        bytes: { length: MAX_LOCAL_IMAGE + 1 } as unknown as Uint8Array,
      },
    ]) {
      expect(bridge.offer({ image })).toEqual([]);
    }
    bridge.enabled = false;
    expect(
      bridge.offer({
        image: { mime: "image/png", bytes: new Uint8Array([1]) },
      }),
    ).toEqual([]);
  });

  it("requests and assembles the server's picture", () => {
    bridge.enabled = true;
    bridge.handle(
      {
        type: "ClipboardOffer",
        serial: 4,
        mimeTypes: ["image/bmp", "image/png"],
        files: [],
      },
      none,
    );
    expect(offers).toEqual([false]);
    expect(imageOffers).toEqual([true]);
    expect(bridge.remoteImageAvailable).toBe(true);
    expect(bridge.requestRemote("text")).toEqual([]);
    const [req] = bridge.requestRemote("image");
    expect(req.msg).toEqual({
      type: "ClipboardRequest",
      id: 1,
      serial: 4,
      item: { kind: "mime", mime: "image/png" },
    });
    const a = new Uint8Array([1, 2]);
    const b = new Uint8Array([3]);
    bridge.handle(
      { type: "ClipboardData", id: 1, offset: 0, dataLen: 2, done: false },
      a,
    );
    bridge.handle(
      { type: "ClipboardData", id: 1, offset: 2, dataLen: 1, done: true },
      b,
    );
    expect(images).toHaveLength(1);
    expect(images[0].mime).toBe("image/png");
    expect([...images[0].bytes]).toEqual([1, 2, 3]);
    expect(texts).toEqual([]);
  });

  it("allows a bigger picture than text, within its own limit", () => {
    bridge.enabled = true;
    bridge.handle(
      {
        type: "ClipboardOffer",
        serial: 1,
        mimeTypes: ["image/png"],
        files: [],
      },
      none,
    );
    expect(MAX_REMOTE_IMAGE).toBeGreaterThan(MAX_REMOTE_TEXT);
    bridge.requestRemote("image");
    const big = MAX_REMOTE_TEXT + 10;
    expect(
      bridge.handle(
        { type: "ClipboardData", id: 1, offset: 0, dataLen: big, done: false },
        { length: big, slice: () => new Uint8Array() } as unknown as Uint8Array,
      )[0].msg.type,
    ).toBe("ClipboardAck");
    bridge.requestRemote("image");
    const huge = MAX_REMOTE_IMAGE + 1;
    expect(
      bridge.handle(
        { type: "ClipboardData", id: 2, offset: 0, dataLen: huge, done: false },
        { length: huge } as unknown as Uint8Array,
      )[0].msg.type,
    ).toBe("ClipboardAbort");
  });

  it("forgets the remote picture on reset and while off", () => {
    bridge.handle(
      {
        type: "ClipboardOffer",
        serial: 1,
        mimeTypes: ["image/png"],
        files: [],
      },
      none,
    );
    expect(bridge.remoteImageAvailable).toBe(false);
    bridge.enabled = true;
    bridge.handle(
      {
        type: "ClipboardOffer",
        serial: 2,
        mimeTypes: ["image/png"],
        files: [],
      },
      none,
    );
    expect(bridge.remoteImageAvailable).toBe(true);
    bridge.reset();
    expect(bridge.remoteImageAvailable).toBe(false);
    expect(imageOffers.at(-1)).toBe(false);
  });
});
