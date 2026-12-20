/**
 * Annex B H.264 helpers. gliff sends SPS/PPS in-band on every keyframe and an
 * empty `extradata`, so the WebCodecs codec string comes from the first SPS.
 * No DOM imports.
 */

export interface Nal {
  /** nal_unit_type (low 5 bits of the first byte). */
  type: number;
  /** Offset of the NAL header byte. */
  start: number;
  /** Offset one past the last byte (trailing zero bytes trimmed). */
  end: number;
}

export const NAL_IDR = 5;
export const NAL_SPS = 7;
export const NAL_PPS = 8;

/** Splits an Annex B buffer (3- or 4-byte start codes) into NAL units. */
export function splitNals(data: Uint8Array): Nal[] {
  const starts: number[] = [];
  const n = data.length;
  for (let i = 0; i + 2 < n;) {
    if (data[i + 2] > 1) {
      i += 3;
    } else if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      starts.push(i + 3);
      i += 3;
    } else {
      i += 1;
    }
  }
  const nals: Nal[] = [];
  for (let k = 0; k < starts.length; k++) {
    const start = starts[k];
    let end = k + 1 < starts.length ? starts[k + 1] - 3 : n;
    while (end > start && data[end - 1] === 0) end--;
    if (end > start) nals.push({ type: data[start] & 0x1f, start, end });
  }
  return nals;
}

/** The first SPS NAL's bytes (header included), or null. */
export function findSps(data: Uint8Array): Uint8Array | null {
  const sps = splitNals(data).find((nal) => nal.type === NAL_SPS);
  return sps ? data.subarray(sps.start, sps.end) : null;
}

/** True when the buffer holds an IDR slice. */
export function hasIdr(data: Uint8Array): boolean {
  return splitNals(data).some((nal) => nal.type === NAL_IDR);
}

const hex = (value: number): string => value.toString(16).padStart(2, "0");

/**
 * `avc1.PPCCLL` from an SPS NAL (header byte, profile_idc, constraint flags,
 * level_idc), or null when it is too short or not an SPS.
 */
export function avcCodecString(sps: Uint8Array): string | null {
  if (sps.length < 4 || (sps[0] & 0x1f) !== NAL_SPS) return null;
  return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`;
}

/** The codec string of the first SPS in an Annex B buffer, or null. */
export function codecFromAnnexB(data: Uint8Array): string | null {
  const sps = findSps(data);
  return sps ? avcCodecString(sps) : null;
}
