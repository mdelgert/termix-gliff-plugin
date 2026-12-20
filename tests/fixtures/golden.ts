/**
 * Golden wire bytes, derived by hand from upstream's minicbor layout
 * (omacom/gliff 09b7686: `[variant, [fields...]]`, structs as field arrays,
 * `None` as null, enums as unsigned integers). They are written out here
 * independently of the encoder, so a bug in `cbor.ts` / `messages.ts` cannot
 * hide by agreeing with itself. Every string is a whole frame in hex:
 * `u32le bodyLen | u32le payloadLen | CBOR body | payload`.
 */

export const hex = (s: string): Uint8Array =>
  Uint8Array.from(s.replace(/\s+/g, "").match(/../g) ?? [], (b) =>
    parseInt(b, 16),
  );

export const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** Client frames. Body annotations: variant, then fields. */
export const CLIENT_GOLDEN = {
  // [0, [1, "", [[H264], 1920, 1080, [Single420], []]]]
  hello: "11000000 00000000 82 00 83 01 60 85 81 01 19 0780 19 0438 81 02 80",
  // [16, [5]]
  pong: "04000000 00000000 82 10 81 05",
  // [2, [30, true]]
  keyDown: "06000000 00000000 82 02 82 18 1e f5",
  // [12, []]
  bye: "03000000 00000000 82 0c 80",
  // [7, []]
  requestKeyframe: "03000000 00000000 82 07 80",
  // [1, [1280, 720, 1.0f32]]
  resize: "0e000000 00000000 82 01 83 19 0500 19 02d0 fa 3f800000",
  // [3, [1.5f64, 2.0f64]]
  pointerMotion:
    "15000000 00000000 82 03 82 fb 3ff8000000000000 fb 4000000000000000",
  // [5, [Vertical, 1.5, Some(-1), false]]
  pointerAxis: "0f000000 00000000 82 05 84 00 fb 3ff8000000000000 20 f4",
  // [17, [false, true]]
  locks: "05000000 00000000 82 11 82 f4 f5",
  // [10, [7, 4, 3, true]] + payload "abc"
  clipboardData: "07000000 03000000 82 0a 84 07 04 03 f5 616263",
} as const;

/** Server frames. */
export const SERVER_GOLDEN = {
  // [0, [1, [false, "DP-1"], [["DP-1", 1920, 1080, 1000]], ["lock-state"]]]
  helloAck:
    "27000000 00000000 82 00 84 01 82 f4 64 44502d31 81 84 64 44502d31 19 0780 19 0438 19 03e8 81 6a 6c6f636b2d7374617465",
  // [1, [H264, Single420, Some(Gpu), 1920, 1080, 1000, h'', None, 1920, 1080, 60]]
  streamConfig:
    "19000000 00000000 82 01 8b 01 02 00 19 0780 19 0438 19 03e8 40 f6 19 0780 19 0438 18 3c",
  // [2, [1, 1000, true, [[0, 0, 10, 10]], 3, 0]] + payload 01 02 03
  videoFrame:
    "10000000 03000000 82 02 86 01 19 03e8 f5 81 84 00 00 0a 0a 03 00 010203",
  // [3, [7, 2, 2, 1, -1, 16]] + 16 payload bytes
  cursorShape:
    "09000000 10000000 82 03 86 07 02 02 01 20 10 00112233 44556677 8899aabb ccddeeff",
  // [4, [1.5, 2.0, 7, true]]
  cursorPos:
    "17000000 00000000 82 04 84 fb 3ff8000000000000 fb 4000000000000000 07 f5",
  // [8, [5, 99]]
  pong: "06000000 00000000 82 08 82 05 18 63",
  // [9, [1, "bad", Some(1)]]
  errorVersion: "09000000 00000000 82 09 83 01 63 626164 01",
  // [9, [256, "no hyprland", None]]
  errorSetup:
    "13000000 00000000 82 09 83 19 0100 6b 6e6f2068797072 6c616e64 f6",
  // [12, [7]]
  ping: "04000000 00000000 82 0c 81 07",
  // [6, [3, 4, Mime("text/plain")]]
  clipboardRequest:
    "13000000 00000000 82 06 83 03 04 82 00 81 6a 746578742f706c61696e",
} as const;
