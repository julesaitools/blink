// Rateless erasure ("fountain") code used for the optical channel.
//
// The payload is split into K source blocks of B bytes. Every packet carries one
// encoded symbol, identified by a 32-bit seed:
//
//   * seeds 0..K-1 are systematic: the symbol is simply source block `seed`.
//     A receiver that sees a clean first pass needs no extra packets at all.
//   * seeds >= K are LT symbols: the XOR of `d` distinct source blocks, where the
//     degree d and the block indices are derived deterministically from the seed.
//     Small payloads (K <= DENSE_LIMIT) use dense random combinations instead.
//
// Because every symbol is self-describing, the receiver can start listening at any
// moment, miss any packets, see duplicates in any order, and still reconstruct the
// payload from *any* sufficiently large set of distinct symbols.
//
// Decoding: incremental belief-propagation ("peeling"), plus a Gaussian-elimination
// fallback over GF(2) on the residual system when peeling stalls. The fallback brings
// the reception overhead close to the information-theoretic minimum.

import { Rng, mix32 } from "./prng";

export const DENSE_LIMIT = 256;
export const SOLITON = { c: 0.03, delta: 0.5 };


const cdfCache = new Map<string, Float64Array>();

/** Cumulative robust-soliton distribution for K blocks (index d-1 => P(degree <= d)). */
export function robustSolitonCdf(K: number): Float64Array {
  const key = `${K}:${SOLITON.c}:${SOLITON.delta}`;
  let cdf = cdfCache.get(key);
  if (cdf) return cdf;
  const R = SOLITON.c * Math.log(K / SOLITON.delta) * Math.sqrt(K);
  const spike = Math.max(1, Math.min(K, Math.round(K / R)));
  const p = new Float64Array(K + 1);
  p[1] = 1 / K;
  for (let d = 2; d <= K; d++) p[d] = 1 / (d * (d - 1));
  for (let d = 1; d < spike; d++) p[d] += R / (d * K);
  p[spike] += (R * Math.log(R / SOLITON.delta)) / K;
  let z = 0;
  for (let d = 1; d <= K; d++) z += Math.max(0, p[d]);
  cdf = new Float64Array(K);
  let acc = 0;
  for (let d = 1; d <= K; d++) {
    acc += Math.max(0, p[d]) / z;
    cdf[d - 1] = acc;
  }
  cdf[K - 1] = 1;
  if (cdfCache.size > 16) cdfCache.clear();
  cdfCache.set(key, cdf);
  return cdf;
}

/** The source-block indices combined in the symbol with this seed. */
export function symbolIndices(K: number, seed: number): number[] {
  if (K <= DENSE_LIMIT && seed < K) return [seed]; // systematic only for small K
  const rng = new Rng(mix32(seed) ^ Math.imul(K, 0x27d4eb2d));
  if (K <= DENSE_LIMIT) {
    const out: number[] = [];
    for (let i = 0; i < K; i++) if (rng.nextU32() & 0x80000000) out.push(i);
    if (out.length === 0) out.push(rng.below(K));
    return out;
  }
  const cdf = robustSolitonCdf(K);
  const u = rng.next();
  let lo = 0;
  let hi = K - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < u) lo = mid + 1;
    else hi = mid;
  }
  const d = lo + 1;
  if (d * 4 > K) {
    // Partial Fisher-Yates for large degrees.
    const arr = new Int32Array(K);
    for (let i = 0; i < K; i++) arr[i] = i;
    for (let i = 0; i < d; i++) {
      const j = i + rng.below(K - i);
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return Array.from(arr.subarray(0, d));
  }
  const out: number[] = [];
  const seen = new Set<number>();
  while (out.length < d) {
    const v = rng.below(K);
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/** dst[dOff..dOff+len) ^= src[sOff..sOff+len). Uses 32-bit words when aligned. */
export function xorInto(dst: Uint8Array, dOff: number, src: Uint8Array, sOff: number, len: number): void {
  const da = dst.byteOffset + dOff;
  const sa = src.byteOffset + sOff;
  if ((da & 3) === 0 && (sa & 3) === 0 && (len & 3) === 0) {
    const d32 = new Uint32Array(dst.buffer, da, len >> 2);
    const s32 = new Uint32Array(src.buffer, sa, len >> 2);
    for (let i = 0; i < d32.length; i++) d32[i] ^= s32[i];
  } else {
    for (let i = 0; i < len; i++) dst[dOff + i] ^= src[sOff + i];
  }
}

export class FountainEncoder {
  readonly K: number;
  /** Source blocks, zero padded to K*B. */
  private readonly src: Uint8Array;
  constructor(payload: Uint8Array, readonly B: number) {
    if (B <= 0 || B % 4 !== 0) throw new Error("block size must be a positive multiple of 4");
    this.K = Math.max(1, Math.ceil(payload.length / B));
    this.src = new Uint8Array(this.K * B);
    this.src.set(payload);
  }
  /** Write the symbol for `seed` into out[off..off+B). */
  writeSymbol(seed: number, out: Uint8Array, off = 0): void {
    const { B } = this;
    const idx = symbolIndices(this.K, seed);
    out.set(this.src.subarray(idx[0] * B, idx[0] * B + B), off);
    for (let i = 1; i < idx.length; i++) xorInto(out, off, this.src, idx[i] * B, B);
  }
}

interface Equation {
  idx: number[]; // unresolved block indices
  data: Uint8Array; // B bytes
  alive: boolean;
}

export type AddResult = "duplicate" | "redundant" | "useful";

export class FountainDecoder {
  readonly K: number;
  readonly blocks: Uint8Array;
  readonly known: Uint8Array;
  knownCount = 0;
  received = 0; // distinct symbols accepted
  private readonly seen = new Set<number>();
  private eqs: Equation[] = [];
  private pendingCount = 0;
  private blockEqs: Equation[][];
  private lastGaussAt = -1;
  gaussianSolves = 0;
  /** Cap on residual unknowns for the elimination fallback (bounds CPU per attempt). */
  gaussLimit = 6000;

  constructor(K: number, readonly B: number) {
    if (B % 4 !== 0) throw new Error("block size must be a multiple of 4");
    this.K = K;
    this.blocks = new Uint8Array(K * B);
    this.known = new Uint8Array(K);
    this.blockEqs = Array.from({ length: K }, () => []);
  }

  get done(): boolean {
    return this.knownCount === this.K;
  }
  /** Number of pending (not yet resolved, innovative-looking) equations. */
  get pending(): number {
    return this.pendingCount;
  }
  /** Innovative information gathered so far, in blocks (<= K). */
  get collected(): number {
    return Math.min(this.K, this.knownCount + this.pendingCount);
  }

  add(seed: number, data: Uint8Array): AddResult {
    if (this.done) return "redundant";
    if (this.seen.has(seed)) return "duplicate";
    this.seen.add(seed);
    this.received++;
    const { B } = this;
    const all = symbolIndices(this.K, seed);
    const idx: number[] = [];
    let buf: Uint8Array | null = null;
    for (const i of all) if (!this.known[i]) idx.push(i);
    if (idx.length === 0) return "redundant";
    buf = new Uint8Array(B);
    buf.set(data.subarray(0, B));
    for (const i of all) if (this.known[i]) xorInto(buf, 0, this.blocks, i * B, B);
    if (idx.length === 1) {
      this.resolve(idx[0], buf);
    } else {
      const eq: Equation = { idx, data: buf, alive: true };
      this.eqs.push(eq);
      this.pendingCount++;
      for (const i of idx) this.blockEqs[i].push(eq);
    }
    if (!this.done) this.maybeGaussian();
    if (this.eqs.length > 4 * this.pendingCount + 64) this.eqs = this.eqs.filter((e) => e.alive);
    return "useful";
  }

  /** Mark block i known with the given contents and propagate (peeling). */
  private resolve(first: number, firstData: Uint8Array): void {
    const { B } = this;
    const queue: number[] = [];
    const setKnown = (i: number, d: Uint8Array) => {
      if (this.known[i]) return;
      this.blocks.set(d, i * B);
      this.known[i] = 1;
      this.knownCount++;
      queue.push(i);
    };
    setKnown(first, firstData);
    while (queue.length) {
      const b = queue.pop()!;
      const list = this.blockEqs[b];
      this.blockEqs[b] = [];
      for (const eq of list) {
        if (!eq.alive) continue;
        const pos = eq.idx.indexOf(b);
        if (pos < 0) continue;
        eq.idx[pos] = eq.idx[eq.idx.length - 1];
        eq.idx.pop();
        xorInto(eq.data, 0, this.blocks, b * B, B);
        if (eq.idx.length <= 1) {
          eq.alive = false;
          this.pendingCount--;
          if (eq.idx.length === 1) setKnown(eq.idx[0], eq.data);
        }
      }
    }
  }

  private maybeGaussian(): void {
    const u = this.K - this.knownCount;
    const m = this.pendingCount;
    if (m < u || u > this.gaussLimit) return;
    const step = Math.max(1, Math.ceil(u / 64));
    if (this.lastGaussAt >= 0 && this.received - this.lastGaussAt < step) return;
    this.lastGaussAt = this.received;
    this.solveGaussian();
  }

  /** Try to solve all remaining unknowns by Gaussian elimination over GF(2). */
  solveGaussian(): boolean {
    const { B, K } = this;
    const unknown: number[] = [];
    const col = new Int32Array(K).fill(-1);
    for (let i = 0; i < K; i++)
      if (!this.known[i]) {
        col[i] = unknown.length;
        unknown.push(i);
      }
    const u = unknown.length;
    if (u === 0) return true;
    // Every unknown must appear in at least one equation.
    for (const i of unknown) if (!this.blockEqs[i].some((e) => e.alive)) return false;
    const rows = this.eqs.filter((e) => e.alive);
    const m = rows.length;
    if (m < u) return false;
    const W = (u + 31) >>> 5;
    const bits = new Uint32Array(m * W);
    rows.forEach((eq, r) => {
      for (const i of eq.idx) {
        const c = col[i];
        bits[r * W + (c >>> 5)] |= 1 << (c & 31);
      }
    });
    // Phase 1: rank check on coefficients only (cheap), remembering pivot rows.
    const order = new Int32Array(m);
    for (let r = 0; r < m; r++) order[r] = r;
    const work = bits.slice();
    const pivotRowForCol = new Int32Array(u).fill(-1);
    let rank = 0;
    for (let c = 0; c < u; c++) {
      const w = c >>> 5;
      const mask = 1 << (c & 31);
      let p = -1;
      for (let k = rank; k < m; k++) {
        if (work[order[k] * W + w] & mask) {
          p = k;
          break;
        }
      }
      if (p < 0) return false; // rank deficient: wait for more symbols
      const tmp = order[rank];
      order[rank] = order[p];
      order[p] = tmp;
      const pr = order[rank];
      pivotRowForCol[c] = pr;
      for (let k = rank + 1; k < m; k++) {
        const r = order[k];
        if (work[r * W + w] & mask) {
          const ro = r * W;
          const po = pr * W;
          for (let x = w; x < W; x++) work[ro + x] ^= work[po + x];
        }
      }
      rank++;
    }
    // Phase 2: full Gauss-Jordan on the u selected rows, carrying payloads.
    const sel = Array.from(pivotRowForCol);
    const sb = new Uint32Array(u * W);
    const data: Uint8Array[] = [];
    sel.forEach((r, k) => {
      sb.set(bits.subarray(r * W, r * W + W), k * W);
      data.push(rows[r].data);
    });
    const ord = new Int32Array(u);
    for (let k = 0; k < u; k++) ord[k] = k;
    for (let c = 0; c < u; c++) {
      const w = c >>> 5;
      const mask = 1 << (c & 31);
      let p = -1;
      for (let k = c; k < u; k++)
        if (sb[ord[k] * W + w] & mask) {
          p = k;
          break;
        }
      if (p < 0) return false; // should not happen after phase 1
      const t = ord[c];
      ord[c] = ord[p];
      ord[p] = t;
      const pr = ord[c];
      for (let k = 0; k < u; k++) {
        if (k === c) continue;
        const r = ord[k];
        if (sb[r * W + w] & mask) {
          for (let x = 0; x < W; x++) sb[r * W + x] ^= sb[pr * W + x];
          xorInto(data[r], 0, data[pr], 0, B);
        }
      }
    }
    for (let c = 0; c < u; c++) {
      const i = unknown[c];
      this.blocks.set(data[ord[c]], i * B);
      this.known[i] = 1;
    }
    this.knownCount = K;
    for (const e of rows) e.alive = false;
    this.pendingCount = 0;
    this.eqs = [];
    this.blockEqs = Array.from({ length: K }, () => []);
    this.gaussianSolves++;
    return true;
  }

  /** Reconstructed payload truncated to `length` bytes. */
  result(length: number): Uint8Array {
    if (!this.done) throw new Error("not done");
    return this.blocks.slice(0, length);
  }
}
