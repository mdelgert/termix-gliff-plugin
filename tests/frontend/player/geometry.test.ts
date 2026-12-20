import { describe, expect, it } from "vitest";
import { Axis } from "../../../src/shared/gliff/types";
import {
  contentSize,
  fitBox,
  needsResize,
  pointerToRemote,
  remoteToPicture,
  resizeRequest,
  wheelToAxis,
  type StreamGeometry,
} from "../../../src/frontend/player/geometry";

const g: StreamGeometry = {
  width: 3840,
  height: 2160,
  scaleMilli: 2000,
  viewWidth: 3840,
  viewHeight: 2160,
};

describe("fitBox", () => {
  it("pillarboxes a wide picture in a tall container", () => {
    expect(
      fitBox({ width: 1600, height: 900 }, { width: 800, height: 800 }),
    ).toEqual({
      x: 0,
      y: 175,
      width: 800,
      height: 450,
    });
  });
  it("letterboxes a tall picture in a wide container", () => {
    const box = fitBox(
      { width: 1000, height: 2000 },
      { width: 1000, height: 500 },
    );
    expect(box.width).toBe(250);
    expect(box.height).toBe(500);
    expect(box.x).toBe(375);
    expect(box.y).toBe(0);
  });
  it("gives an empty box for empty sizes", () => {
    expect(fitBox({ width: 0, height: 5 }, { width: 5, height: 5 }).width).toBe(
      0,
    );
    expect(
      fitBox({ width: 5, height: 5 }, { width: 0, height: 5 }).height,
    ).toBe(0);
  });
  it("uses the view box for aspect, else the stream", () => {
    expect(contentSize({ ...g, viewWidth: 1920, viewHeight: 1080 })).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(contentSize({ ...g, viewWidth: 0, viewHeight: 0 })).toEqual({
      width: 3840,
      height: 2160,
    });
  });
});

describe("pointer mapping", () => {
  const box = { width: 960, height: 540 };
  it("divides stream pixels by scale (logical space)", () => {
    expect(pointerToRemote(480, 270, box, g)).toEqual({ x: 960, y: 540 });
    expect(pointerToRemote(0, 0, box, g)).toEqual({ x: 0, y: 0 });
    expect(pointerToRemote(960, 540, box, g)).toEqual({ x: 1920, y: 1080 });
  });
  it("clamps to the picture", () => {
    expect(pointerToRemote(-50, 9999, box, g)).toEqual({ x: 0, y: 1080 });
  });
  it("maps a reduced-resolution stream by fraction of the stream", () => {
    // Stream 1920x1080 at effective scale 1.0 stretched to a 3840x2160 view.
    const reduced: StreamGeometry = {
      width: 1920,
      height: 1080,
      scaleMilli: 1000,
      viewWidth: 3840,
      viewHeight: 2160,
    };
    expect(pointerToRemote(480, 270, box, reduced)).toEqual({ x: 960, y: 540 });
  });
  it("is the inverse of remoteToPicture", () => {
    const p = pointerToRemote(123, 321, box, g);
    const back = remoteToPicture(p.x, p.y, box, g);
    expect(back.x).toBeCloseTo(123);
    expect(back.y).toBeCloseTo(321);
  });
  it("answers 0,0 with no geometry", () => {
    expect(pointerToRemote(5, 5, { width: 0, height: 0 }, g)).toEqual({
      x: 0,
      y: 0,
    });
  });
});

describe("resize", () => {
  it("asks for the container in even physical pixels", () => {
    expect(resizeRequest({ width: 801, height: 600 }, 2)).toEqual({
      width: 1602,
      height: 1200,
      scale: 2,
    });
    expect(resizeRequest({ width: 700.4, height: 400 }, 1.5)).toEqual({
      width: 1050,
      height: 600,
      scale: 1.5,
    });
  });
  it("skips tiny sizes", () => {
    expect(resizeRequest({ width: 40, height: 600 }, 1)).toBeNull();
  });
  it("sends Resize only when the view and last request differ", () => {
    const want = { width: 1000, height: 600, scale: 1 };
    const view = { width: 800, height: 600 };
    expect(
      needsResize(want, { view, requested: null, requestedScale: null }),
    ).toBe(true);
    expect(
      needsResize(want, {
        view,
        requested: { width: 1000, height: 600 },
        requestedScale: 1,
      }),
    ).toBe(false);
    expect(
      needsResize(want, {
        view: { width: 1000, height: 600 },
        requested: null,
        requestedScale: 1,
      }),
    ).toBe(false);
    // A scale change always asks again.
    expect(
      needsResize(
        { ...want, scale: 2 },
        {
          view: { width: 1000, height: 600 },
          requested: null,
          requestedScale: 1,
        },
      ),
    ).toBe(true);
  });
});

describe("wheel", () => {
  it("sends lines as value*15 with a discrete step", () => {
    const out = wheelToAxis(
      { deltaX: 0, deltaY: 3, deltaMode: 1 },
      { x: 0, y: 0 },
      600,
    );
    expect(out).toEqual([
      { axis: Axis.Vertical, value: 45, discrete: 3, stop: false },
    ]);
    const left = wheelToAxis(
      { deltaX: -1, deltaY: 0, deltaMode: 1 },
      { x: 0, y: 0 },
      600,
    );
    expect(left).toEqual([
      { axis: Axis.Horizontal, value: -15, discrete: -1, stop: false },
    ]);
  });
  it("sends pixels as is and accumulates notches for the discrete step", () => {
    const state = { x: 0, y: 0 };
    const a = wheelToAxis({ deltaX: 0, deltaY: 40, deltaMode: 0 }, state, 600);
    expect(a).toEqual([{ axis: Axis.Vertical, value: 40, stop: false }]);
    const b = wheelToAxis({ deltaX: 0, deltaY: 70, deltaMode: 0 }, state, 600);
    expect(b).toEqual([
      { axis: Axis.Vertical, value: 70, discrete: 1, stop: false },
    ]);
    expect(state.y).toBe(10);
  });
  it("turns pages into one discrete step", () => {
    const out = wheelToAxis(
      { deltaX: 0, deltaY: -1, deltaMode: 2 },
      { x: 0, y: 0 },
      600,
    );
    expect(out[0].discrete).toBe(-1);
    expect(out[0].value).toBe(-600);
  });
  it("emits nothing for zero or non-finite deltas", () => {
    expect(
      wheelToAxis({ deltaX: 0, deltaY: 0, deltaMode: 0 }, { x: 0, y: 0 }, 1),
    ).toEqual([]);
    expect(
      wheelToAxis(
        { deltaX: NaN, deltaY: Infinity, deltaMode: 0 },
        { x: 0, y: 0 },
        1,
      ),
    ).toEqual([]);
  });
});
