// Node-only helper to load the zxing-cpp WASM reader from node_modules (tests/benchmarks).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { prepareZXingModule, readBarcodes, type ReaderOptions } from "zxing-wasm/reader";

let ready: Promise<unknown> | null = null;
export function initZxingNode() {
  if (!ready) {
    const req = createRequire(import.meta.url);
    const wasmPath = req.resolve("zxing-wasm/reader/zxing_reader.wasm");
    const wasmBinary = readFileSync(wasmPath);
    ready = prepareZXingModule({ overrides: { wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength) }, fireImmediately: true });
  }
  return ready;
}

export async function decodeRgba(data: Uint8ClampedArray, width: number, height: number, opts: ReaderOptions) {
  await initZxingNode();
  return readBarcodes({ data, width, height, colorSpace: "srgb" } as ImageData, opts);
}
