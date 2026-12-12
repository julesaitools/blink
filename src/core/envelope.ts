// The "envelope" is the byte string that the fountain code transports.
//
//   0     u8   envelope version (1)
//   1     u8   flags: bit0 = encrypted
//   plain:      inner
//   encrypted:  salt[16] | iterations u32 | iv[12] | AES-256-GCM(inner) (incl. 16-byte tag)
//               AAD = the envelope header up to and including the iv
//   inner = manifestLength u16 | manifest (UTF-8 JSON) | content (optionally deflated)
//
// The manifest (file name, type, size, SHA-256 of the original bytes) lives inside the
// encrypted part, so an observer of an encrypted transfer learns only its approximate size.
// Key derivation: PBKDF2-HMAC-SHA-256 (600 000 iterations, OWASP 2023 guidance) from a
// randomly generated 60-bit secret code. Everything uses the platform's WebCrypto.

import { deflateSync, inflateSync } from "fflate";
import { concat, equalBytes, own, toHex } from "./bytes";
import { normalizeSecretCode } from "./secretcode";

export const PBKDF2_ITERATIONS = 600_000;
const MIN_ITER = 100_000;
const MAX_ITER = 10_000_000;

export interface Manifest {
  name: string;
  type: string; // MIME type
  kind: "text" | "file";
  size: number;
  sha256: string;
  z?: 1; // content is deflate-compressed
}

export interface Item {
  name: string;
  type: string;
  kind: "text" | "file";
  data: Uint8Array;
}

export class WrongCodeError extends Error {
  constructor() {
    super("The secret code does not match.");
  }
}
export class IntegrityError extends Error {}

const enc = new TextEncoder();
const dec = new TextDecoder();

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", own(data)));
}

function maybeCompress(data: Uint8Array): Uint8Array | null {
  if (data.length < 64) return null;
  // Cheap probe on a sample so already-compressed files (JPEG, PDF streams, zip) skip work.
  if (data.length > 256 * 1024) {
    const probe = data.subarray(0, 64 * 1024);
    if (deflateSync(probe, { level: 1 }).length > probe.length * 0.9) return null;
  }
  const z = deflateSync(data, { level: 6 });
  return z.length < data.length * 0.95 ? z : null;
}

async function deriveKey(code: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", own(enc.encode(normalizeSecretCode(code))), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: own(salt), iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealEnvelope(item: Item, secretCode?: string, iterations = PBKDF2_ITERATIONS): Promise<Uint8Array> {
  const z = maybeCompress(item.data);
  const manifest: Manifest = {
    name: item.name.slice(0, 200),
    type: item.type || "application/octet-stream",
    kind: item.kind,
    size: item.data.length,
    sha256: toHex(await sha256(item.data)),
    ...(z ? { z: 1 as const } : {}),
  };
  const m = enc.encode(JSON.stringify(manifest));
  const mlen = new Uint8Array([m.length >> 8, m.length & 255]);
  const inner = concat(mlen, m, z ?? item.data);
  if (!secretCode) return concat(new Uint8Array([1, 0]), inner);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const it = new Uint8Array(4);
  new DataView(it.buffer).setUint32(0, iterations);
  const header = concat(new Uint8Array([1, 1]), salt, it, iv);
  const key = await deriveKey(secretCode, salt, iterations);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: own(iv), additionalData: own(header) }, key, own(inner)));
  return concat(header, ct);
}

export function envelopeIsEncrypted(env: Uint8Array): boolean {
  return env.length > 2 && (env[1] & 1) === 1;
}

export async function openEnvelope(env: Uint8Array, secretCode?: string): Promise<{ manifest: Manifest; data: Uint8Array }> {
  if (env.length < 4 || env[0] !== 1) throw new IntegrityError("Unsupported transfer format.");
  let inner: Uint8Array;
  if (envelopeIsEncrypted(env)) {
    if (!secretCode) throw new WrongCodeError();
    if (env.length < 2 + 16 + 4 + 12 + 16) throw new IntegrityError("Truncated transfer.");
    const salt = env.subarray(2, 18);
    const iterations = new DataView(env.buffer, env.byteOffset + 18, 4).getUint32(0);
    if (iterations < MIN_ITER || iterations > MAX_ITER) throw new IntegrityError("Unsupported key parameters.");
    const iv = env.subarray(22, 34);
    const header = env.subarray(0, 34);
    const key = await deriveKey(secretCode, salt, iterations);
    try {
      inner = new Uint8Array(
        await crypto.subtle.decrypt({ name: "AES-GCM", iv: own(iv), additionalData: own(header) }, key, own(env.subarray(34))),
      );
    } catch {
      throw new WrongCodeError();
    }
  } else {
    inner = env.subarray(2);
  }
  const mlen = (inner[0] << 8) | inner[1];
  const manifest = JSON.parse(dec.decode(inner.subarray(2, 2 + mlen))) as Manifest;
  let data = inner.subarray(2 + mlen);
  if (manifest.z) data = inflateSync(data);
  if (data.length !== manifest.size) throw new IntegrityError("Size mismatch.");
  const digest = await sha256(data);
  if (toHex(digest) !== manifest.sha256) throw new IntegrityError("Checksum mismatch.");
  return { manifest, data: data.slice() };
}

export { equalBytes };
