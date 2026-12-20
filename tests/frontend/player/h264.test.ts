import { describe, expect, it } from "vitest";
import {
  avcCodecString,
  codecFromAnnexB,
  findSps,
  hasIdr,
  splitNals,
} from "../../../src/frontend/player/h264";
import { DELTA, KEYFRAME } from "./fakes";

describe("Annex B", () => {
  it("splits NAL units on 3- and 4-byte start codes", () => {
    const nals = splitNals(KEYFRAME);
    expect(nals.map((n) => n.type)).toEqual([7, 8, 5]);
    // The 4-byte code's leading zero is not part of any NAL.
    expect(nals[0].start).toBe(4);
    expect(KEYFRAME[nals[0].end - 1]).toBe(0x01);
    expect(nals[1].end - nals[1].start).toBe(4);
  });

  it("finds the SPS and builds avc1.PPCCLL", () => {
    const sps = findSps(KEYFRAME);
    expect(sps?.[0]).toBe(0x67);
    expect(codecFromAnnexB(KEYFRAME)).toBe("avc1.42c01f");
    expect(avcCodecString(new Uint8Array([0x67, 0x64, 0x00, 0x28, 0xac]))).toBe(
      "avc1.640028",
    );
  });

  it("refuses a non-SPS or a short NAL", () => {
    expect(avcCodecString(new Uint8Array([0x68, 1, 2, 3]))).toBeNull();
    expect(avcCodecString(new Uint8Array([0x67, 1, 2]))).toBeNull();
    expect(codecFromAnnexB(DELTA)).toBeNull();
    expect(codecFromAnnexB(new Uint8Array())).toBeNull();
  });

  it("detects IDR slices", () => {
    expect(hasIdr(KEYFRAME)).toBe(true);
    expect(hasIdr(DELTA)).toBe(false);
  });

  it("ignores garbage with no start code", () => {
    expect(splitNals(new Uint8Array([1, 2, 3, 4, 5]))).toEqual([]);
  });
});
