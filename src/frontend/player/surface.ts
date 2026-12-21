/**
 * The DOM side of the player: draws decoded pictures to the canvas (one
 * draw per animation frame, newest wins), letterboxes the picture in its
 * container, applies the remote cursor (CSS cursor, plus an overlay while
 * the local pointer is elsewhere) and reports container size changes.
 */

import { CursorCache, type CursorImage } from "./cursor.js";
import type { DecodedPicture } from "./decoder.js";
import { isDualPicture, type DualPicture } from "./dual420.js";
import {
  contentSize,
  fitBox,
  remoteToPicture,
  resizeRequest,
  type Box,
  type StreamGeometry,
} from "./geometry.js";

export interface SurfaceElements {
  /** Fills the available area; the picture is centred inside it. */
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  /** Draws the remote cursor while the local pointer is not over the picture. */
  overlay: HTMLCanvasElement;
}

export interface SurfaceOptions {
  onResize(want: { width: number; height: number; scale: number }): void;
  /** Wait this long after the last size change before onResize. */
  resizeDelayMs?: number;
  raf?: (fn: () => void) => number;
  caf?: (handle: number) => void;
  /** Draws Dual420 frames; made on the first one (dual-renderer.ts). */
  createDualRenderer?: () => DualRendererLike;
  /** Dual420 could not be drawn: the session should ask for 4:2:0. */
  onDualFailure?: () => void;
}

/** What the surface needs of dual-renderer.ts `DualRenderer`. */
export interface DualRendererLike {
  render(picture: DualPicture): Promise<CanvasImageSource>;
  dispose(): void;
}

/**
 * How the local pointer behaves over the picture. On a private headless
 * screen the video already carries the remote's pointer, so the local one
 * is hidden (upstream gliff does the same) unless `showLocalPointer`.
 */
export interface PointerMode {
  headless: boolean;
  showLocalPointer: boolean;
}

export class Surface {
  private geometry: StreamGeometry | null = null;
  private pending: DecodedPicture | null = null;
  private frameHandle: number | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private observer: ResizeObserver | null = null;
  private readonly cursors = new CursorCache();
  private shapeId = -1;
  private visible = true;
  private pointerInside = false;
  private overlayShape = -1;
  private box: Box = { x: 0, y: 0, width: 0, height: 0 };
  private cleanups: Array<() => void> = [];
  private pointerMode: PointerMode = {
    headless: false,
    showLocalPointer: false,
  };
  private dual: DualRendererLike | null = null;
  private dualFailed = false;
  private drawing = false;

  constructor(
    private readonly el: SurfaceElements,
    private readonly o: SurfaceOptions,
  ) {
    const { canvas, container } = el;
    canvas.style.position = "absolute";
    canvas.style.touchAction = "none";
    canvas.style.outline = "none";
    canvas.tabIndex = 0;
    const enter = () => {
      this.pointerInside = true;
      this.syncOverlay();
    };
    const leave = () => {
      this.pointerInside = false;
      this.syncOverlay();
    };
    canvas.addEventListener("pointerenter", enter);
    canvas.addEventListener("pointerleave", leave);
    this.cleanups.push(
      () => canvas.removeEventListener("pointerenter", enter),
      () => canvas.removeEventListener("pointerleave", leave),
    );
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => this.onContainerResize());
      this.observer.observe(container);
    }
    el.overlay.style.position = "absolute";
    el.overlay.style.pointerEvents = "none";
    el.overlay.style.display = "none";
  }

  /** The element that takes keyboard and pointer input. */
  get inputElement(): HTMLCanvasElement {
    return this.el.canvas;
  }

  /** A new StreamConfig: size the canvas and lay the picture out. */
  setGeometry(geometry: StreamGeometry): void {
    this.geometry = geometry;
    const { canvas } = this.el;
    if (canvas.width !== geometry.width) canvas.width = geometry.width;
    if (canvas.height !== geometry.height) canvas.height = geometry.height;
    this.layout();
    this.scheduleResize(0);
  }

  /** Queues a picture for the next animation frame; an older one is closed. */
  present(picture: DecodedPicture): void {
    this.pending?.close();
    this.pending = picture;
    if (this.frameHandle !== null) return;
    const raf = this.o.raf ?? ((fn) => requestAnimationFrame(fn));
    this.frameHandle = raf(() => this.draw());
  }

  setCursorShape(image: CursorImage): void {
    this.cursors.set(image);
    if (image.id === this.shapeId) {
      this.applyCursor();
      this.overlayShape = -1;
      this.syncOverlay();
    }
  }

  /** CursorPos: which shape, where, and whether it is shown. */
  setCursorPos(pos: {
    x: number;
    y: number;
    shapeId: number;
    visible: boolean;
  }): void {
    const changed =
      pos.shapeId !== this.shapeId || pos.visible !== this.visible;
    this.shapeId = pos.shapeId;
    this.visible = pos.visible;
    if (changed) this.applyCursor();
    this.syncOverlay(pos);
  }

  /** Headless screen or not, and whether the local pointer stays visible. */
  setPointerMode(mode: PointerMode): void {
    this.pointerMode = { ...mode };
    this.applyCursor();
  }

  /** Clears the picture and cursor (session ended). */
  reset(): void {
    this.pending?.close();
    this.pending = null;
    this.geometry = null;
    this.cursors.clear();
    this.shapeId = -1;
    this.overlayShape = -1;
    this.visible = true;
    this.el.canvas.style.cursor = "";
    this.el.overlay.style.display = "none";
    this.el.canvas.width = 0;
    this.el.canvas.height = 0;
  }

  dispose(): void {
    this.reset();
    const caf = this.o.caf ?? ((h) => cancelAnimationFrame(h));
    if (this.frameHandle !== null) caf(this.frameHandle);
    this.frameHandle = null;
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.observer?.disconnect();
    this.dual?.dispose();
    this.dual = null;
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
  }

  // -- internals ------------------------------------------------------------

  private lastPos: { x: number; y: number } | null = null;

  private draw(): void {
    this.frameHandle = null;
    if (this.drawing) return; // the running draw picks up `pending`
    const picture = this.pending;
    this.pending = null;
    if (!picture) return;
    if (isDualPicture(picture)) {
      void this.drawDual(picture);
      return;
    }
    try {
      this.el.canvas.getContext("2d")?.drawImage(picture as never, 0, 0);
    } finally {
      picture.close();
    }
  }

  /** Recombines a Dual420 frame off the 2D canvas, then draws it there. */
  private async drawDual(picture: DualPicture): Promise<void> {
    if (this.dualFailed) {
      // Already falling back: show the main (4:2:0) half meanwhile.
      this.drawPlain(picture.main);
      picture.close();
      return;
    }
    this.drawing = true;
    try {
      this.dual ??= this.makeDualRenderer();
      const source = await this.dual.render(picture);
      this.el.canvas.getContext("2d")?.drawImage(source as never, 0, 0);
    } catch {
      this.dualFailed = true;
      this.drawPlain(picture.main);
      this.o.onDualFailure?.();
    } finally {
      picture.close();
      this.drawing = false;
    }
    if (this.pending && this.frameHandle === null) {
      const raf = this.o.raf ?? ((fn) => requestAnimationFrame(fn));
      this.frameHandle = raf(() => this.draw());
    }
  }

  private drawPlain(picture: DecodedPicture): void {
    try {
      this.el.canvas.getContext("2d")?.drawImage(picture as never, 0, 0);
    } catch {
      // nothing to show
    }
  }

  private makeDualRenderer(): DualRendererLike {
    if (!this.o.createDualRenderer) throw new Error("no Dual420 renderer");
    return this.o.createDualRenderer();
  }

  /**
   * The area the picture may use: the container's inside (no border), so
   * the picture never overflows it and causes scrollbars.
   */
  private containerSize() {
    const c = this.el.container;
    if (c.clientWidth > 0 || c.clientHeight > 0) {
      return { width: c.clientWidth, height: c.clientHeight };
    }
    const rect = c.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  private layout(): void {
    const g = this.geometry;
    const { canvas } = this.el;
    if (!g) return;
    this.box = fitBox(
      contentSize(g),
      this.containerSize(),
      globalThis.devicePixelRatio || 1,
    );
    canvas.style.left = `${this.box.x}px`;
    canvas.style.top = `${this.box.y}px`;
    canvas.style.width = `${this.box.width}px`;
    canvas.style.height = `${this.box.height}px`;
    this.syncOverlay();
  }

  private onContainerResize(): void {
    this.layout();
    this.scheduleResize(this.o.resizeDelayMs ?? 200);
  }

  private scheduleResize(delay: number): void {
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      const want = resizeRequest(
        this.containerSize(),
        globalThis.devicePixelRatio || 1,
      );
      if (want) this.o.onResize(want);
    }, delay);
  }

  private applyCursor(): void {
    const style = this.el.canvas.style;
    const hideLocal =
      this.pointerMode.headless && !this.pointerMode.showLocalPointer;
    if (this.shapeId < 0) {
      // No remote shape yet. Mirroring: keep the local pointer. Headless:
      // the picture already shows the remote's pointer.
      style.cursor = hideLocal ? "none" : "";
      return;
    }
    if (!this.visible) {
      style.cursor = "none";
      return;
    }
    if (this.cursors.get(this.shapeId)?.empty) {
      // A shape with nothing to show (Hyprland sends one when it has no
      // cursor image to share): the default pointer, as upstream does,
      // except on a headless screen, which would then show two.
      style.cursor = hideLocal ? "none" : "default";
      return;
    }
    style.cursor = this.cursors.cssCursor(this.shapeId, (img) =>
      this.toDataUrl(img),
    );
  }

  private toDataUrl(image: CursorImage): string | null {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.putImageData(
      new ImageData(
        image.rgba as Uint8ClampedArray<ArrayBuffer>,
        image.width,
        image.height,
      ),
      0,
      0,
    );
    try {
      return canvas.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  private syncOverlay(pos?: { x: number; y: number }): void {
    if (pos) this.lastPos = { x: pos.x, y: pos.y };
    const overlay = this.el.overlay;
    const image = this.cursors.get(this.shapeId);
    const g = this.geometry;
    if (
      this.pointerInside ||
      !this.visible ||
      !image ||
      image.empty ||
      !g ||
      !this.lastPos
    ) {
      overlay.style.display = "none";
      return;
    }
    if (this.overlayShape !== image.id) {
      overlay.width = image.width;
      overlay.height = image.height;
      const ctx = overlay.getContext("2d");
      ctx?.putImageData(
        new ImageData(
          image.rgba as Uint8ClampedArray<ArrayBuffer>,
          image.width,
          image.height,
        ),
        0,
        0,
      );
      this.overlayShape = image.id;
    }
    const at = remoteToPicture(this.lastPos.x, this.lastPos.y, this.box, g);
    overlay.style.display = "block";
    overlay.style.left = `${this.box.x + at.x - image.hotX}px`;
    overlay.style.top = `${this.box.y + at.y - image.hotY}px`;
  }
}
