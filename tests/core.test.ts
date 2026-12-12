import { describe, expect, it } from "vitest";
import { crc32 } from "../src/core/crc32";
import { FountainDecoder, FountainEncoder, symbolIndices } from "../src/core/fountain";
import { decodePacket, encodePacket, PacketType } from "../src/core/packet";
import { Rng } from "../src/core/prng";
import { formatSecretCode, generateSecretCode, isCompleteSecretCode, normalizeSecretCode } from "../src/core/secretcode";

function randomBytes(n: number, seed = 1): Uint8Array {
  const r = new Rng(seed);
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = r.nextU32() & 255;
  return b;
}

describe("crc32", () => {
  it("matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});

describe("packet", () => {
  const body = randomBytes(64);
  const pkt = encodePacket({ type: PacketType.Data, encrypted: true, transferId: 0xdeadbeef, payloadLength: 12345, seed: 77 }, body);
  it("round-trips", () => {
    const p = decodePacket(pkt)!;
    expect(p).not.toBeNull();
    expect(p.transferId).toBe(0xdeadbeef);
    expect(p.payloadLength).toBe(12345);
    expect(p.seed).toBe(77);
    expect(p.encrypted).toBe(true);
    expect(Array.from(p.body)).toEqual(Array.from(body));
  });
  it("rejects every single-bit corruption", () => {
    for (let i = 0; i < pkt.length; i++)
      for (let bit = 0; bit < 8; bit++) {
        const c = pkt.slice();
        c[i] ^= 1 << bit;
        expect(decodePacket(c)).toBeNull();
      }
  });
  it("rejects foreign QR content", () => {
    expect(decodePacket(new TextEncoder().encode("https://example.com/some/link"))).toBeNull();
    expect(decodePacket(new Uint8Array(3))).toBeNull();
  });
});

describe("fountain code", () => {
  it("indices are deterministic and in range", () => {
    for (const K of [1, 7, 256, 257, 1000, 5000])
      for (let s = 0; s < 200; s++) {
        const a = symbolIndices(K, s);
        expect(a).toEqual(symbolIndices(K, s));
        expect(new Set(a).size).toBe(a.length);
        for (const i of a) expect(i >= 0 && i < K).toBe(true);
      }
  });

  const cases: [string, number, number, number][] = [
    // name, payload bytes, block size, loss
    ["single block", 50, 52, 0.5],
    ["dense range", 3000, 100, 0.3],
    ["LT range", 200_000, 400, 0.3],
  ];
  for (const [name, size, B, loss] of cases) {
    it(`recovers exactly (${name}) with ${loss * 100}% loss, duplicates, reordering and late join`, () => {
      const payload = randomBytes(size, size);
      const enc = new FountainEncoder(payload, B);
      const dec = new FountainDecoder(enc.K, B);
      const r = new Rng(99);
      const buf = new Uint8Array(B);
      // Join at a random point, receive a shuffled window with duplicates.
      let seed = 1000 + r.below(5000);
      while (!dec.done) {
        const window: number[] = [];
        for (let i = 0; i < 32; i++) {
          const s = seed++;
          if (r.next() >= loss) window.push(s);
          if (r.next() < 0.2) window.push(s); // duplicate
        }
        for (let i = window.length - 1; i > 0; i--) {
          const j = r.below(i + 1);
          [window[i], window[j]] = [window[j], window[i]];
        }
        for (const s of window) {
          enc.writeSymbol(s, buf);
          dec.add(s, buf);
          if (dec.done) break;
        }
        expect(dec.received).toBeLessThan(enc.K * 2 + 40);
      }
      expect(Array.from(dec.result(size))).toEqual(Array.from(payload));
    });
  }
});

describe("secret code", () => {
  it("has 12 symbols and normalizes ambiguous input", () => {
    const c = generateSecretCode();
    expect(c).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(isCompleteSecretCode(c)).toBe(true);
    expect(normalizeSecretCode("abcd-oil1 xyz9")).toBe("ABCD0111XYZ9");
    expect(formatSecretCode("abcdefgh")).toBe("ABCD-EFGH");
    expect(isCompleteSecretCode("ABCD-EFGH-JKU0")).toBe(false);
  });
});
