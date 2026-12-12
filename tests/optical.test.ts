// Full optical pipeline without a browser: packets -> real QR codes -> simulated camera
// capture (perspective, blur, noise, rolling-shutter transitions) -> zxing-cpp WASM -> receiver.
import { describe, expect, it } from "vitest";
import { openEnvelope, sealEnvelope } from "../src/core/envelope";
import { Rng } from "../src/core/prng";
import { blockSizeFor, Receiver, Sender } from "../src/core/transfer";
import { qrMatrix } from "../src/qr/encode";
import { layoutExtent, rasterizeModules, type GridLayout } from "../src/qr/layout";
import { captureFrame, defaultCamera } from "../src/sim/camera";
import { decodeRgba } from "../src/qr/zxing-node";
import { PRESETS, planFor } from "../src/app/presets";

describe("simulated optical channel", () => {
  it("transfers a 40 KB file through rendered QR grids and a camera model, byte-identical", async () => {
    const r = new Rng(42);
    const data = new Uint8Array(40_000).map(() => r.nextU32() & 255);
    const env = await sealEnvelope({ name: "x.bin", type: "application/octet-stream", kind: "file", data });
    const plan = planFor(env.length, PRESETS.normal);
    const sender = new Sender(env, blockSizeFor(plan.capacity, env.length), false);
    const layout: GridLayout = { cols: plan.grid, rows: plan.grid, size: 17 + 4 * plan.version, quiet: 4 };
    const ext = layoutExtent(layout);
    const frame = (f: number) =>
      rasterizeModules(layout, Array.from({ length: plan.grid ** 2 }, (_, i) => qrMatrix(sender.packet(f * plan.grid ** 2 + i), plan.ecl, plan.version)));
    const rx = new Receiver();
    let f = 37; // join mid-stream
    let captures = 0;
    while (!rx.done && captures < 200) {
      const a = frame(f);
      // One in three captures straddles a display transition (rolling shutter).
      const transition = captures % 3 === 2;
      const b = transition ? frame(f + 1) : null;
      const img = captureFrame(a, b, ext, {
        ...defaultCamera,
        fill: 0.8,
        blurSigma: 1.0,
        noise: 7,
        rotationDeg: (r.next() - 0.5) * 12,
        seed: captures + 1,
        transitionRow: transition ? r.below(720) : undefined,
        transitionBand: 40,
      });
      const res = await decodeRgba(img, 1280, 720, { formats: ["QRCode"], tryHarder: true, tryInvert: false, tryRotate: false, maxNumberOfSymbols: 16 });
      for (const c of res) if (c.isValid) rx.ingest(c.bytes);
      captures++;
      f += 1;
    }
    expect(rx.done).toBe(true);
    const out = await openEnvelope(rx.result()!);
    expect(out.data.length).toBe(data.length);
    expect(out.data.every((v, i) => v === data[i])).toBe(true);
  }, 120_000);
});
