// Camera capture + a pool of QR decoding workers. Feeds decoded bytes to a callback.
import type { DecodeRequest, DecodeResponse } from "../workers/decode.worker";

export interface ScannerStats {
  framesDecoded: number;
  codesFound: number;
  lastCodeAt: number;
  lastUnreadableAt: number;
  avgDecodeMs: number;
}

export class Scanner {
  private stream: MediaStream | null = null;
  private workers: { w: Worker; busy: boolean }[] = [];
  private canvas = document.createElement("canvas");
  private ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
  private running = false;
  private nextId = 0;
  /** Region of the video frame (in video pixels) to decode; defaults to the centre square. */
  crop?: (vw: number, vh: number) => { sx: number; sy: number; side: number };
  stats: ScannerStats = { framesDecoded: 0, codesFound: 0, lastCodeAt: 0, lastUnreadableAt: 0, avgDecodeMs: 0 };

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly onCodes: (codes: Uint8Array[]) => void,
  ) {
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL("../workers/decode.worker.ts", import.meta.url), { type: "module" });
      const slot = { w, busy: false };
      w.onmessage = (e: MessageEvent<DecodeResponse | "ready">) => {
        if (e.data === "ready") return;
        slot.busy = false;
        this.handle(e.data);
      };
      w.postMessage("warmup");
      this.workers.push(slot);
    }
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 60 },
      },
    });
    const track = this.stream.getVideoTracks()[0];
    // Best effort: continuous focus where supported (ignored elsewhere).
    track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.workers.forEach((s) => s.w.terminate());
    this.workers = [];
  }

  private loop() {
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    const next = () => {
      if (!this.running) return;
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(onFrame);
      else requestAnimationFrame(onFrame);
    };
    const onFrame = () => {
      this.capture();
      next();
    };
    next();
  }

  /** Grab the centre square of the current video frame and hand it to an idle worker. */
  private capture() {
    const slot = this.workers.find((s) => !s.busy);
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!slot || !vw || !vh) return;
    const c = this.crop?.(vw, vh);
    const side = Math.round(c?.side ?? Math.min(vw, vh));
    const sx = Math.round(c?.sx ?? (vw - side) / 2);
    const sy = Math.round(c?.sy ?? (vh - side) / 2);
    if (this.canvas.width !== side) {
      this.canvas.width = side;
      this.canvas.height = side;
    }
    this.ctx.drawImage(this.video, sx, sy, side, side, 0, 0, side, side);
    const img = this.ctx.getImageData(0, 0, side, side);
    slot.busy = true;
    const buf = img.data.buffer as ArrayBuffer;
    const req: DecodeRequest = { id: this.nextId++, buf, width: side, height: side };
    slot.w.postMessage(req, [buf]);
  }

  private handle(r: DecodeResponse) {
    const s = this.stats;
    s.framesDecoded++;
    s.avgDecodeMs = s.avgDecodeMs ? s.avgDecodeMs * 0.9 + r.ms * 0.1 : r.ms;
    if (r.unreadable > 0) s.lastUnreadableAt = performance.now();
    if (r.codes.length) {
      s.codesFound += r.codes.length;
      s.lastCodeAt = performance.now();
      this.onCodes(r.codes);
    }
  }
}
