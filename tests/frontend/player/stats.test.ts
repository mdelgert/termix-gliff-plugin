import { describe, expect, it } from "vitest";
import { ChromaMode, VideoPipeline } from "../../../src/shared/gliff/types";
import { StatsMeter } from "../../../src/frontend/player/stats";

describe("stats meter", () => {
  const info = {
    pipeline: VideoPipeline.Gpu,
    chroma: ChromaMode.Single420,
    width: 1920,
    height: 1080,
  };

  it("reports fps, Mbit/s and RTT once a second has passed", () => {
    const meter = new StatsMeter(0);
    for (let i = 0; i < 60; i++) meter.frame(25_000);
    meter.rtt(12.4);
    meter.drop();
    expect(meter.tick(500, info)).toBeNull();
    const snap = meter.tick(2000, info)!;
    expect(snap.fps).toBe(30);
    expect(snap.mbit).toBeCloseTo((60 * 25_000 * 8) / 1e6 / 2);
    expect(snap.rttMs).toBeCloseTo(12.4);
    expect(snap.dropped).toBe(1);
    expect(snap.pipeline).toBe(VideoPipeline.Gpu);
    // The window restarts.
    expect(meter.tick(3000, info)!.fps).toBe(0);
  });

  it("has no RTT before the first Pong", () => {
    expect(new StatsMeter(0).tick(1000, info)!.rttMs).toBeNull();
  });
});
