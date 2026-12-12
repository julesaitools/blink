import { FountainEncoder, FountainDecoder } from "../src/core/fountain";
import { Rng } from "../src/core/prng";
function run(K: number, B: number, loss: number, start: number, trial: number, gl: number) {
  const payload = new Uint8Array(K * B);
  const r = new Rng(trial * 7919 + K);
  for (let i = 0; i < payload.length; i++) payload[i] = r.nextU32() & 255;
  const enc = new FountainEncoder(payload, B);
  const dec = new FountainDecoder(K, B);
  dec.gaussLimit = gl;
  const buf = new Uint8Array(B);
  let seed = start, worst = 0;
  const t0 = performance.now();
  while (!dec.done) {
    const s = seed++;
    if (r.next() < loss) continue;
    enc.writeSymbol(s, buf);
    const a = performance.now();
    dec.add(s, buf);
    worst = Math.max(worst, performance.now() - a);
  }
  if (!dec.result(payload.length).every((v, i) => v === payload[i])) throw new Error("MISMATCH");
  return [dec.received / K, performance.now() - t0, worst];
}
const cfgs: [number, number, number][] = [[40, 64, 2000], [100, 64, 2000], [256, 64, 2000], [300, 64, 2000], [600, 64, 2000], [1000, 1000, 2000], [4500, 1000, 2000], [4500, 1000, 5000]];
for (const [K, B, gl] of cfgs) {
  const n = K >= 4000 ? 3 : 30; const ovs: number[] = []; let ms = 0, worst = 0;
  for (let t = 0; t < n; t++) { const [ov, m, w] = run(K, B, 0.3, t * 1000003, t, gl); ovs.push(ov); ms += m; worst = Math.max(worst, w); }
  ovs.sort((a, b) => a - b);
  console.log(`K=${K} B=${B} gl=${gl}: mean ${(ovs.reduce((a, b) => a + b) / n).toFixed(3)} p90 ${ovs[Math.floor(n * 0.9)].toFixed(3)} max ${ovs[n - 1].toFixed(3)} total ${(ms / n).toFixed(0)}ms worstAdd ${worst.toFixed(0)}ms`);
}
