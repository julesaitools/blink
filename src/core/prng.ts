// Small deterministic PRNG shared by encoder and decoder. Both sides must derive
// exactly the same pseudo-random choices from a packet's seed, so this must never
// depend on platform randomness. (Not used for anything security related.)

/** Mix a 32-bit value (murmur3 finalizer). */
export function mix32(x: number): number {
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/** mulberry32: fast, good-enough statistical quality for degree/index selection. */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = mix32(seed ^ 0x9e3779b9) | 0;
  }
  nextU32(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }
  /** Float in [0, 1). */
  next(): number {
    return this.nextU32() / 4294967296;
  }
  /** Integer in [0, n). */
  below(n: number): number {
    return Math.floor(this.next() * n);
  }
}
