// Simulated optical channel benchmark: which frame layout carries the most data?
// Renders real QR codes carrying random packets, passes them through the camera model and
// decodes with the same zxing-cpp WASM build the app uses. Reports per-code decode success,
// decode time per camera frame, and the implied goodput.
import { captureFrame, defaultCamera, type CameraParams } from "../src/sim/camera";
import { byteCapacity, modulesFor, qrMatrix } from "../src/qr/encode";
import { layoutExtent, rasterizeModules, type GridLayout } from "../src/qr/layout";
import { decodeRgba } from "../src/qr/zxing-node";
import { Rng } from "../src/core/prng";

const conditions: Record<string, Partial<CameraParams>> = {
  steady: { fill: 0.85, blurSigma: 0.7, noise: 4, rotationDeg: 2, tiltX: 0.03, tiltY: 0.02 },
  handheld: { fill: 0.75, blurSigma: 1.1, noise: 7, rotationDeg: 6, tiltX: 0.07, tiltY: 0.05 },
  hard: { fill: 0.6, blurSigma: 1.4, noise: 10, rotationDeg: 10, tiltX: 0.1, tiltY: 0.08, black: 50, white: 190 },
};

const layouts: [string, number, number, number][] = [
  // name, cols=rows, version, ecl(L)
  ["1x V15", 1, 15, 0], ["1x V25", 1, 25, 0], ["1x V30", 1, 30, 0], ["1x V40", 1, 40, 0],
  ["2x2 V8", 2, 8, 0], ["2x2 V12", 2, 12, 0], ["2x2 V16", 2, 16, 0], ["2x2 V20", 2, 20, 0],
  ["3x3 V6", 3, 6, 0], ["3x3 V10", 3, 10, 0], ["2x2 V25", 2, 25, 0], ["3x3 V14", 3, 14, 0], ["4x4 V8", 4, 8, 0],
];

const args = new Map(process.argv.slice(2).map((a) => a.split("=") as [string, string]));
const camW = Number(args.get("w") ?? 1280);
const camH = Number(args.get("h") ?? 720);
const trials = Number(args.get("trials") ?? 6);
const tryHarder = args.get("hard") !== "0";
const only = args.get("cond");

console.log(`camera ${camW}x${camH}, ${trials} frames per cell, tryHarder=${tryHarder}`);
console.log("layout     cond      bytes/frame  codes ok   decode ms  bytes ok/frame");
for (const [name, n, v] of layouts) {
  const cap = byteCapacity(v, "L");
  const l: GridLayout = { cols: n, rows: n, size: modulesFor(v), quiet: 4 };
  const ext = layoutExtent(l);
  for (const [cname, c] of Object.entries(conditions)) {
    if (only && only !== cname) continue;
    let ok = 0, total = 0, ms = 0;
    for (let t = 0; t < trials; t++) {
      const r = new Rng(t * 31 + v);
      const payloads: Uint8Array[] = [];
      const codes = [];
      for (let i = 0; i < n * n; i++) {
        const p = new Uint8Array(cap).map(() => r.nextU32() & 255);
        payloads.push(p);
        codes.push(qrMatrix(p, "L", v));
      }
      const bits = rasterizeModules(l, codes);
      const params = { ...defaultCamera, ...c, width: camW, height: camH, seed: t + 1, rotationDeg: (c.rotationDeg ?? 0) * (t % 2 ? 1 : -1) };
      const img = captureFrame(bits, null, ext, params);
      const t0 = performance.now();
      const res = await decodeRgba(img, camW, camH, { formats: ["QRCode"], tryHarder, tryInvert: false, tryRotate: false, maxNumberOfSymbols: n * n });
      ms += performance.now() - t0;
      total += n * n;
      for (const x of res) if (x.isValid && payloads.some((p) => p.length === x.bytes.length && p.every((b, i) => b === x.bytes[i]))) ok++;
    }
    const rate = ok / total;
    console.log(`${name.padEnd(10)} ${cname.padEnd(9)} ${String(cap * n * n).padStart(8)}    ${(rate * 100).toFixed(0).padStart(4)}%    ${(ms / trials).toFixed(1).padStart(7)}    ${Math.round(rate * cap * n * n).toString().padStart(8)}`);
  }
}
