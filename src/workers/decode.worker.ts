/// <reference lib="webworker" />
// Decodes QR codes in camera frames with zxing-cpp (WebAssembly). The .wasm file is
// bundled with the app and precached by the service worker, so this works offline.
import { prepareZXingModule, readBarcodes, type ReaderOptions } from "zxing-wasm/reader";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

prepareZXingModule({
  overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) },
});

const opts: ReaderOptions = {
  formats: ["QRCode"],
  tryHarder: true,
  tryInvert: false,
  tryRotate: false,
  maxNumberOfSymbols: 16,
  returnErrors: true, // lets the UI tell "codes seen but unreadable" apart from "no codes"
};

export interface DecodeRequest {
  id: number;
  buf: ArrayBuffer;
  width: number;
  height: number;
}
export interface DecodeResponse {
  id: number;
  buf: ArrayBuffer; // returned for reuse
  codes: Uint8Array[];
  found: number; // QR symbols detected (valid or not)
  unreadable: number; // detected but failed to decode
  ms: number;
}

self.onmessage = async (e: MessageEvent<DecodeRequest | "warmup">) => {
  if (e.data === "warmup") {
    await readBarcodes({ data: new Uint8ClampedArray(4 * 16), width: 4, height: 4 } as ImageData, opts).catch(() => []);
    (self as unknown as Worker).postMessage("ready");
    return;
  }
  const { id, buf, width, height } = e.data;
  const t0 = performance.now();
  let codes: Uint8Array[] = [];
  let found = 0;
  let unreadable = 0;
  try {
    const res = await readBarcodes({ data: new Uint8ClampedArray(buf), width, height } as ImageData, opts);
    found = res.length;
    codes = res.filter((r) => r.isValid).map((r) => r.bytes.slice());
    unreadable = found - codes.length;
  } catch {
    /* ignore frame */
  }
  const out: DecodeResponse = { id, buf, codes, found, unreadable, ms: performance.now() - t0 };
  (self as unknown as Worker).postMessage(out, [buf, ...codes.map((c) => c.buffer as ArrayBuffer)]);
};
