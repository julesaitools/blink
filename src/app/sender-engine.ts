// Drives the animated QR display on the sending device.
import { blockSizeFor, Sender, type Announcement } from "../core/transfer";
import { qrMatrix } from "../qr/encode";
import { layoutExtent, rasterizeModules, type GridLayout } from "../qr/layout";
import { planFor, type FramePlan, type Preset } from "./presets";

export class Transmitter {
  readonly plan: FramePlan;
  readonly sender: Sender;
  readonly layout: GridLayout;
  private raf = 0;
  private t0 = 0;
  private lastFrame = -1;
  private ctx: CanvasRenderingContext2D;
  private modCanvas: HTMLCanvasElement;
  private modCtx: CanvasRenderingContext2D;
  private img: ImageData;
  framesShown = 0;
  onFrame?: (frame: number) => void;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    envelope: Uint8Array,
    encrypted: boolean,
    preset: Preset,
    announcement?: Announcement,
  ) {
    this.plan = planFor(envelope.length, preset);
    const B = blockSizeFor(this.plan.capacity, envelope.length);
    this.sender = new Sender(envelope, B, encrypted, announcement);
    // All codes in a frame use the same version so the grid never jumps around.
    const size = 17 + 4 * this.plan.version;
    this.layout = { cols: this.plan.grid, rows: this.plan.grid, size, quiet: 4 };
    const ext = layoutExtent(this.layout);
    this.modCanvas = document.createElement("canvas");
    this.modCanvas.width = ext.w;
    this.modCanvas.height = ext.h;
    this.modCtx = this.modCanvas.getContext("2d")!;
    this.img = this.modCtx.createImageData(ext.w, ext.h);
    this.ctx = canvas.getContext("2d", { alpha: false })!;
  }

  /** Estimated seconds for a receiver that sees most frames. */
  get expectedSeconds(): number {
    const perFrame = this.plan.grid * this.plan.grid;
    return Math.max(1, (this.sender.K * 1.05) / perFrame / this.plan.fps);
  }

  start() {
    this.t0 = performance.now();
    const tick = (now: number) => {
      this.raf = requestAnimationFrame(tick);
      const f = Math.floor(((now - this.t0) / 1000) * this.plan.fps);
      if (f !== this.lastFrame) {
        this.lastFrame = f;
        this.draw(f);
      }
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    cancelAnimationFrame(this.raf);
  }

  /** Render frame f into the canvas (integer pixels per module for crisp edges). */
  draw(f: number) {
    const n = this.plan.grid * this.plan.grid;
    const codes = [];
    for (let i = 0; i < n; i++) {
      const pkt = this.sender.packet(f * n + i);
      codes.push(qrMatrix(pkt, this.plan.ecl, this.plan.version));
    }
    const bits = rasterizeModules(this.layout, codes);
    const d = this.img.data;
    for (let i = 0; i < bits.length; i++) {
      const v = bits[i] ? 0 : 255;
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
      d[i * 4 + 3] = 255;
    }
    this.modCtx.putImageData(this.img, 0, 0);
    const { width: W, height: H } = this.canvas;
    const ext = layoutExtent(this.layout);
    const scale = Math.max(1, Math.floor(Math.min(W / ext.w, H / ext.h)));
    const w = ext.w * scale;
    const h = ext.h * scale;
    this.ctx.fillStyle = "#fff";
    this.ctx.fillRect(0, 0, W, H);
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.drawImage(this.modCanvas, Math.floor((W - w) / 2), Math.floor((H - h) / 2), w, h);
    this.framesShown++;
    this.onFrame?.(f);
  }
}
