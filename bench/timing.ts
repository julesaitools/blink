// Temporal model of display refresh vs. rolling-shutter camera.
// For each camera frame, every row is read out at a slightly different time; if the display
// switches to the next QR frame (plus LCD response time) during a code's readout, that code
// is unreadable in this capture. Codes that are clean decode with probability pStatic (from the
// image-level channel benchmark). Counts distinct packets recovered per second.
import { Rng } from "../src/core/prng";

interface Cfg { displayFps: number; cameraFps: number; grid: number; readoutMs: number; lcdMs: number; pStatic: number; maxDecodeFps: number; fill: number }

function simulate(c: Cfg, seconds = 60, seed = 1) {
  const r = new Rng(seed);
  const seen = new Set<string>();
  const phase = r.next() / c.cameraFps;
  const camFrames = Math.floor(seconds * c.cameraFps);
  const decodeEvery = Math.max(1, c.cameraFps / c.maxDecodeFps);
  let nextDecode = 0;
  // Code rows occupy [top, bottom] of the camera frame (fractions); grid centred, height = fill.
  const rowsOf = (row: number) => {
    const top = (1 - c.fill) / 2 + (row / c.grid) * c.fill;
    return [top, top + c.fill / c.grid] as const;
  };
  for (let k = 0; k < camFrames; k++) {
    if (k < nextDecode) continue; // decoder busy, frame dropped
    nextDecode = k + decodeEvery;
    const t0 = phase + k / (c.cameraFps * 1.0013) + (r.next() - 0.5) * 0.003; // clock drift + jitter
    for (let row = 0; row < c.grid; row++) {
      const [a, b] = rowsOf(row);
      const ta = t0 + a * c.readoutMs / 1000;
      const tb = t0 + b * c.readoutMs / 1000;
      const fa = Math.floor(ta * c.displayFps);
      const fb = Math.floor((tb + c.lcdMs / 1000) * c.displayFps);
      // Also the start must be past the previous transition's LCD settling time.
      const settled = ta - fa / c.displayFps >= c.lcdMs / 1000;
      if (fa !== fb || !settled) continue;
      for (let col = 0; col < c.grid; col++) if (r.next() < c.pStatic) seen.add(`${fa}:${row}:${col}`);
    }
  }
  return seen.size / seconds; // packets per second
}

const base = { readoutMs: 25, lcdMs: 8, pStatic: 0.95, fill: 0.8 };
console.log("Distinct packets/s (and x bytes/code => goodput). readout 25 ms, LCD 8 ms, p_static 0.95, fill 0.8");
for (const cameraFps of [30, 60]) {
  for (const maxDecodeFps of [15, 30, 60]) {
    if (maxDecodeFps > cameraFps) continue;
    console.log(`\ncamera ${cameraFps} fps, decoder keeps up with ${maxDecodeFps} frames/s`);
    console.log("display fps:   " + [6, 8, 10, 12, 15, 20, 24, 30].map((f) => String(f).padStart(6)).join(""));
    for (const grid of [1, 2, 3]) {
      const row = [6, 8, 10, 12, 15, 20, 24, 30].map((f) => {
        let s = 0;
        for (let seed = 1; seed <= 5; seed++) s += simulate({ ...base, displayFps: f, cameraFps, grid, maxDecodeFps }, 60, seed);
        return (s / 5 / (grid * grid)).toFixed(1).padStart(6);
      });
      console.log(`${grid}x${grid} (frames/s) ` + row.join(""));
    }
  }
}
