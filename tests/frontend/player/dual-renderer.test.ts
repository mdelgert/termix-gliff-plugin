import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DualRenderer,
  SHADER_SOURCE,
  dualRenderingSupported,
} from "../../../src/frontend/player/dual-renderer";
import { dualPicture } from "../../../src/frontend/player/dual420";

/** A WebGL2 stand-in that records calls; constants are their own names. */
function fakeGl(options: { error?: number } = {}) {
  const calls: Array<[string, unknown[]]> = [];
  const gl = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === "NO_ERROR") return 0;
        if (prop === "getError") return () => options.error ?? 0;
        if (/^[A-Z0-9_]+$/.test(prop)) return prop;
        if (prop === "getExtension") return () => null;
        return (...args: unknown[]) => {
          calls.push([prop, args]);
          if (prop.startsWith("get") && prop.endsWith("Parameter")) return true;
          if (prop === "getAttribLocation") return 0;
          return { name: prop };
        };
      },
    },
  );
  return { gl, calls };
}

function fakeDoc(gl: unknown): Document {
  return {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => gl,
    }),
  } as unknown as Document;
}

/** A VideoFrame-like NV12 picture with padded rows (stride 8 for width 4). */
function nv12Frame(width: number, height: number, format = "NV12") {
  const stride = 8;
  const size = stride * height + stride * (height / 2);
  return {
    timestamp: 1,
    displayWidth: width,
    displayHeight: height,
    format,
    allocationSize: () => size,
    copyTo: async (dest: Uint8Array) => {
      dest.fill(7);
      return [
        { offset: 0, stride },
        { offset: stride * height, stride },
      ];
    },
    close: () => {},
  };
}

afterEach(() => vi.restoreAllMocks());

describe("dualRenderingSupported", () => {
  const VideoFrame = Object.assign(function () {}, {
    prototype: { copyTo() {} },
  });

  it("needs VideoFrame.copyTo and a WebGL2 context", () => {
    expect(dualRenderingSupported({})).toBe(false);
    expect(
      dualRenderingSupported({
        VideoFrame: function () {},
        document: fakeDoc({}),
      }),
    ).toBe(false);
    expect(
      dualRenderingSupported({ VideoFrame, document: fakeDoc(null) }),
    ).toBe(false);
    expect(
      dualRenderingSupported({
        VideoFrame,
        document: fakeDoc({ getExtension: () => null }),
      }),
    ).toBe(true);
    expect(
      dualRenderingSupported({
        VideoFrame,
        document: {
          createElement: () => {
            throw new Error("no canvas");
          },
        },
      }),
    ).toBe(false);
  });
});

describe("DualRenderer", () => {
  it("refuses to start without WebGL2", () => {
    expect(() => new DualRenderer(fakeDoc(null))).toThrow(/WebGL2/);
  });

  it("uploads both pictures' planes with their strides and draws once", async () => {
    const { gl, calls } = fakeGl();
    const renderer = new DualRenderer(fakeDoc(gl));
    const out = await renderer.render(
      dualPicture(nv12Frame(4, 2) as never, nv12Frame(4, 2) as never),
    );
    expect([out.width, out.height]).toEqual([4, 2]);
    const uploads = calls.filter(([n]) => n === "texImage2D");
    // Y and UV for main, then for aux.
    expect(uploads.map(([, a]) => [a[2], a[3], a[4]])).toEqual([
      ["R8", 4, 2],
      ["RG8", 2, 1],
      ["R8", 4, 2],
      ["RG8", 2, 1],
    ]);
    const rowLengths = calls
      .filter(([n, a]) => n === "pixelStorei" && a[0] === "UNPACK_ROW_LENGTH")
      .map(([, a]) => a[1]);
    expect(rowLengths).toEqual([8, 4, 0, 8, 4, 0]);
    expect(calls.filter(([n]) => n === "drawArrays")).toHaveLength(1);
    expect(calls).toContainEqual([
      "uniform1i",
      [{ name: "getUniformLocation" }, 1],
    ]);
    renderer.dispose();
  });

  it("refuses frames it cannot recombine", async () => {
    const { gl } = fakeGl();
    const renderer = new DualRenderer(fakeDoc(gl));
    await expect(
      renderer.render(
        dualPicture(nv12Frame(4, 2) as never, nv12Frame(4, 4) as never),
      ),
    ).rejects.toThrow(/do not match/);
    await expect(
      renderer.render(
        dualPicture(nv12Frame(4, 2, "RGBA") as never, nv12Frame(4, 2) as never),
      ),
    ).rejects.toThrow(/NV12/);
    await expect(
      renderer.render(
        dualPicture(
          { timestamp: 1, displayWidth: 4, displayHeight: 2, close() {} },
          nv12Frame(4, 2) as never,
        ),
      ),
    ).rejects.toThrow(/copyTo/);
  });

  it("reports a WebGL error", async () => {
    const { gl } = fakeGl({ error: 1282 });
    const renderer = new DualRenderer(fakeDoc(gl));
    await expect(
      renderer.render(
        dualPicture(nv12Frame(4, 2) as never, nv12Frame(4, 2) as never),
      ),
    ).rejects.toThrow(/1282/);
  });

  it("converts with BT.709 limited-range coefficients", () => {
    for (const k of [
      "219.0",
      "224.0",
      "1.5748",
      "0.1873",
      "0.4681",
      "1.8556",
    ]) {
      expect(SHADER_SOURCE.fragment).toContain(k);
    }
    expect(SHADER_SOURCE.fragment).toContain("texelFetch");
  });
});
