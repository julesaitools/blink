// A crude but useful model of "phone camera looking at a screen" for offline experiments.
// It is NOT a substitute for physical tests; it captures geometry (scale, perspective,
// rotation), optics (defocus/motion blur), sensor noise, limited screen contrast, and the
// display/camera refresh mismatch (a frame transition passing through the exposure).

import { Rng } from "../core/prng";

export interface CameraParams {
  width: number; // camera frame size in pixels
  height: number;
  fill: number; // fraction of the frame height covered by the displayed frame
  rotationDeg: number;
  tiltX: number; // perspective strength (fraction, e.g. 0.08)
  tiltY: number;
  blurSigma: number; // gaussian blur in camera pixels
  noise: number; // gaussian sensor noise sigma (0..255)
  black: number; // luminance of dark modules
  white: number; // luminance of light modules
  /** Rolling-shutter transition: rows above `transitionRow` show frame A, below show frame B,
   * blended over `transitionBand` rows. Undefined = clean frame A. */
  transitionRow?: number;
  transitionBand?: number;
  seed: number;
}

export const defaultCamera: CameraParams = {
  width: 1280,
  height: 720,
  fill: 0.8,
  rotationDeg: 3,
  tiltX: 0.05,
  tiltY: 0.04,
  blurSigma: 0.9,
  noise: 6,
  black: 35,
  white: 215,
  seed: 1,
};

type H = number[]; // 3x3 homography, row-major

function solveHomography(src: [number, number][], dst: [number, number][]): H {
  // Solve for h (8 unknowns) mapping src -> dst.
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const h = b.map((v, i) => v / A[i][i]);
  return [...h, 1];
}

/** Render module bitmaps (frame A and optionally frame B, same extent) as a camera would see them. */
export function captureFrame(
  a: Uint8Array,
  b: Uint8Array | null,
  extent: { w: number; h: number },
  p: CameraParams,
): Uint8ClampedArray {
  const { width: W, height: Hh } = p;
  const rng = new Rng(p.seed);
  // Place the displayed frame (extent.w x extent.h modules) in the camera image.
  const scale = (p.fill * Hh) / extent.h;
  const cw = extent.w * scale;
  const ch = extent.h * scale;
  const cx = W / 2;
  const cy = Hh / 2;
  const rot = (p.rotationDeg * Math.PI) / 180;
  const tx = p.tiltX;
  const ty = p.tiltY;
  const corners: [number, number][] = (
    [
      [(-cw / 2) * (1 - ty), (-ch / 2) * (1 - tx)],
      [(cw / 2) * (1 - ty), (-ch / 2) * (1 + tx)],
      [(cw / 2) * (1 + ty), (ch / 2) * (1 + tx)],
      [(-cw / 2) * (1 + ty), (ch / 2) * (1 - tx)],
    ] as [number, number][]
  ).map(([x, y]) => [cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)]);
  // Inverse mapping camera -> module coordinates.
  const Hm = solveHomography(corners, [
    [0, 0],
    [extent.w, 0],
    [extent.w, extent.h],
    [0, extent.h],
  ]);
  const img = new Float32Array(W * Hh);
  const ss = [0.25, 0.75];
  const band = Math.max(1, p.transitionBand ?? 1);
  for (let y = 0; y < Hh; y++) {
    let mix = 0;
    if (b && p.transitionRow !== undefined) mix = Math.min(1, Math.max(0, (y - p.transitionRow) / band + 0.5));
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (const sy of ss)
        for (const sx of ss) {
          const px = x + sx;
          const py = y + sy;
          const d = Hm[6] * px + Hm[7] * py + 1;
          const mx = Math.floor((Hm[0] * px + Hm[1] * py + Hm[2]) / d);
          const my = Math.floor((Hm[3] * px + Hm[4] * py + Hm[5]) / d);
          let dark = 0;
          if (mx >= 0 && my >= 0 && mx < extent.w && my < extent.h) {
            const i = my * extent.w + mx;
            dark = mix === 0 ? a[i] : mix === 1 ? b![i] : a[i] * (1 - mix) + b![i] * mix;
          }
          acc += dark;
        }
      img[y * W + x] = p.white - (p.white - p.black) * (acc / 4);
    }
  }
  const blurred = p.blurSigma > 0 ? gaussianBlur(img, W, Hh, p.blurSigma) : img;
  const out = new Uint8ClampedArray(W * Hh * 4);
  for (let i = 0; i < W * Hh; i++) {
    // Box-Muller noise
    const n = p.noise > 0 ? p.noise * Math.sqrt(-2 * Math.log(rng.next() + 1e-12)) * Math.cos(2 * Math.PI * rng.next()) : 0;
    const v = blurred[i] + n;
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}

function gaussianBlur(src: Float32Array, W: number, H: number, sigma: number): Float32Array {
  const r = Math.ceil(sigma * 3);
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) a += src[y * W + Math.min(W - 1, Math.max(0, x + i))] * k[i + r];
      tmp[y * W + x] = a;
    }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) a += tmp[Math.min(H - 1, Math.max(0, y + i)) * W + x] * k[i + r];
      out[y * W + x] = a;
    }
  return out;
}
