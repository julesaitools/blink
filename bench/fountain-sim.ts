// Fountain-code reception overhead: distinct symbols needed / K (1.000 = optimal).
// Scenarios cover clean reception, random loss, joining late, and coded-only streams.
// Ablation: the same streams decoded with peeling (belief propagation) only.
import { FountainEncoder, FountainDecoder } from "../src/core/fountain";
import { Rng } from "../src/core/prng";

const B = 64; // block size does not affect overhead; small keeps the benchmark fast
function run(K: number, loss: number, startSeed: number, trial: number, gauss: boolean) {
  const payload = new Uint8Array(K * B);
  const r = new Rng(trial * 7919 + K);
  for (let i = 0; i < payload.length; i++) payload[i] = r.nextU32() & 255;
  const enc = new FountainEncoder(payload, B);
  const dec = new FountainDecoder(K, B);
  if (!gauss) dec.gaussLimit = -1;
  const buf = new Uint8Array(B);
  let seed = startSeed;
  const t0 = performance.now();
  while (!dec.done) {
    const s = seed++;
    if (r.next() < loss) continue;
    enc.writeSymbol(s, buf);
    dec.add(s, buf);
    if (dec.received > K * 4 + 50) return { over: NaN, ms: 0 };
  }
  if (!dec.result(payload.length).every((v, i) => v === payload[i])) throw new Error("MISMATCH");
  return { over: dec.received / K, ms: performance.now() - t0 };
}

function table(title: string, Ks: number[], gauss: boolean) {
  console.log(`\n== ${title} ==`);
  console.log("K\tscenario\t\tmean\tp95\tmax\tms/run");
  for (const K of Ks) {
    for (const [name, loss, start] of [
      ["from start, 0% loss", 0, 0],
      ["from start, 20% loss", 0.2, 0],
      ["join late, 30% loss", 0.3, 100_000],
    ] as const) {
      const trials = K >= 4000 ? 4 : K >= 1000 ? 12 : 40;
      const res = [];
      for (let t = 0; t < trials; t++) res.push(run(K, loss, start ? start + t * 9973 : 0, t, gauss));
      const o = res.map((x) => x.over).sort((a, b) => a - b);
      const mean = o.reduce((a, b) => a + b, 0) / o.length;
      const ms = res.reduce((a, b) => a + b.ms, 0) / res.length;
      const f = (x: number) => (isNaN(x) ? "  fail" : x.toFixed(3));
      console.log(`${K}\t${name.padEnd(20)}\t${f(mean)}\t${f(o[Math.floor(o.length * 0.95)])}\t${f(o[o.length - 1])}\t${ms.toFixed(1)}`);
    }
  }
}

table("production decoder: peeling + Gaussian elimination fallback", [1, 5, 20, 100, 256, 1000, 4500, 8400], true);
table("ablation: peeling only (LT range)", [1000, 4500], false);
