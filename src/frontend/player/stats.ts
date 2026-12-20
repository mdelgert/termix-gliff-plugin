/** Rolling stats for the overlay: fps and bitrate per second, RTT. No DOM imports. */

import type { ChromaMode, VideoPipeline } from "../../shared/gliff/types.js";

export interface StatsSnapshot {
  fps: number;
  /** Megabits per second received. */
  mbit: number;
  /** Round trip in ms from Ping/Pong, or null before the first Pong. */
  rttMs: number | null;
  pipeline?: VideoPipeline;
  chroma?: ChromaMode;
  width: number;
  height: number;
  /** Frames dropped waiting for a keyframe since the last snapshot. */
  dropped: number;
}

export class StatsMeter {
  private frames = 0;
  private bytes = 0;
  private dropped = 0;
  private startedAt: number;
  private rttMs: number | null = null;
  private last: StatsSnapshot;

  constructor(now: number) {
    this.startedAt = now;
    this.last = {
      fps: 0,
      mbit: 0,
      rttMs: null,
      width: 0,
      height: 0,
      dropped: 0,
    };
  }

  /** Counts one frame that reached the decoder, with its compressed size. */
  frame(bytes: number): void {
    this.frames += 1;
    this.bytes += bytes;
  }

  drop(): void {
    this.dropped += 1;
  }

  rtt(ms: number): void {
    this.rttMs = Math.max(0, ms);
  }

  /**
   * Closes the current window and returns the snapshot, or null when less
   * than `minMs` has passed. `info` carries the stream facts.
   */
  tick(
    now: number,
    info: Pick<StatsSnapshot, "pipeline" | "chroma" | "width" | "height">,
    minMs = 1000,
  ): StatsSnapshot | null {
    const elapsed = now - this.startedAt;
    if (elapsed < minMs) return null;
    const secs = elapsed / 1000;
    this.last = {
      fps: this.frames / secs,
      mbit: (this.bytes * 8) / 1_000_000 / secs,
      rttMs: this.rttMs,
      dropped: this.dropped,
      ...info,
    };
    this.frames = 0;
    this.bytes = 0;
    this.dropped = 0;
    this.startedAt = now;
    return this.last;
  }

  get snapshot(): StatsSnapshot {
    return this.last;
  }
}
