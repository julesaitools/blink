import { describe, expect, it } from "vitest";
import { openEnvelope, sealEnvelope, WrongCodeError } from "../src/core/envelope";
import { Rng } from "../src/core/prng";
import { blockSizeFor, Receiver, Sender } from "../src/core/transfer";

function randomBytes(n: number, seed = 1): Uint8Array {
  const r = new Rng(seed);
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = r.nextU32() & 255;
  return b;
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

interface Channel {
  loss?: number; // probability a packet is lost
  corrupt?: number; // probability a packet has a flipped byte
  dup?: number; // probability a packet is seen twice
  startAt?: number; // join the stream at this packet index
  gap?: [number, number]; // packets [a, b) unseen (camera pointed away)
}

function stream(sender: Sender, rx: Receiver, ch: Channel, seed = 5, limit = 1e7) {
  const r = new Rng(seed);
  let n = ch.startAt ?? 0;
  let sent = 0;
  while (!rx.done) {
    const i = n++;
    sent++;
    if (sent > limit) throw new Error("did not finish");
    if (ch.gap && i >= ch.gap[0] && i < ch.gap[1]) continue;
    if (r.next() < (ch.loss ?? 0)) continue;
    let pkt = sender.packet(i);
    if (r.next() < (ch.corrupt ?? 0)) {
      pkt = pkt.slice();
      pkt[r.below(pkt.length)] ^= 1 + r.below(255);
    }
    rx.ingest(pkt);
    if (r.next() < (ch.dup ?? 0)) rx.ingest(pkt);
  }
  return sent;
}

async function roundTrip(data: Uint8Array, kind: "text" | "file", ch: Channel, capacity = 1200, code?: string) {
  const item = { name: kind === "text" ? "Message" : "file.bin", type: kind === "text" ? "text/plain" : "application/octet-stream", kind, data };
  const env = await sealEnvelope(item, code, code ? 100_000 : undefined);
  const B = blockSizeFor(capacity, env.length);
  const sender = new Sender(env, B, !!code, item);
  const rx = new Receiver();
  const sent = stream(sender, rx, ch);
  const out = await openEnvelope(rx.result()!, code);
  expect(same(out.data, data)).toBe(true);
  expect(out.manifest.name).toBe(item.name);
  return { sent, K: sender.K, status: rx.status()! };
}

describe("end-to-end protocol (no optics)", () => {
  it("short text message", async () => {
    const msg = new TextEncoder().encode("Hello from blink! 👋 Ünïcödé works too.");
    const { sent } = await roundTrip(msg, "text", { loss: 0.5 });
    expect(sent).toBeLessThan(20);
  });

  it("100 KB image-like file, 30% loss, corruption and duplicates", async () => {
    const r = await roundTrip(randomBytes(100 * 1024, 2), "file", { loss: 0.3, corrupt: 0.1, dup: 0.2 });
    expect(r.status.done).toBe(true);
  });

  it("1 MB file joining halfway", async () => {
    const r = await roundTrip(randomBytes(1024 * 1024, 3), "file", { loss: 0.1, startAt: 450 });
    expect(r.status.receivedSymbols / r.K).toBeLessThan(1.15);
  });

  it("5 MB binary with an interruption and 40% loss", async () => {
    const r = await roundTrip(randomBytes(5 * 1024 * 1024, 4), "file", { loss: 0.4, gap: [1000, 3000] }, 2200);
    expect(r.status.receivedSymbols / r.K).toBeLessThan(1.15);
  }, 120_000);

  it("compressible text is compressed and identical", async () => {
    const text = new TextEncoder().encode("lorem ipsum dolor sit amet ".repeat(4000));
    const env = await sealEnvelope({ name: "a.txt", type: "text/plain", kind: "file", data: text });
    expect(env.length).toBeLessThan(text.length / 10);
    await roundTrip(text, "file", { loss: 0.2 });
  });

  it("encrypted transfer round-trips and hides the manifest", async () => {
    const data = randomBytes(30_000, 7);
    await roundTrip(data, "file", { loss: 0.2 }, 800, "ABCD-EFGH-JKMN");
    const env = await sealEnvelope({ name: "secret-plan.pdf", type: "application/pdf", kind: "file", data }, "ABCD-EFGH-JKMN", 100_000);
    expect(new TextDecoder("latin1").decode(env).includes("secret-plan")).toBe(false);
  });

  it("wrong code and tampering are detected", async () => {
    const data = new TextEncoder().encode("top secret");
    const env = await sealEnvelope({ name: "m", type: "text/plain", kind: "text", data }, "ABCD-EFGH-JKMN", 100_000);
    await expect(openEnvelope(env, "ABCD-EFGH-JKMP")).rejects.toBeInstanceOf(WrongCodeError);
    await expect(openEnvelope(env)).rejects.toBeInstanceOf(WrongCodeError);
    const t = env.slice();
    t[t.length - 20] ^= 1;
    await expect(openEnvelope(t, "ABCD-EFGH-JKMN")).rejects.toBeInstanceOf(WrongCodeError);
    expect(new TextDecoder().decode((await openEnvelope(env, "abcd efgh jkmn")).data)).toBe("top secret");
  });

  it("ignores another transmission until the current one goes quiet, then switches", async () => {
    let now = 0;
    const rx = new Receiver(() => now);
    const a = new Sender(await sealEnvelope({ name: "a", type: "x", kind: "file", data: randomBytes(20000, 1) }), 400, false);
    const b = new Sender(await sealEnvelope({ name: "b", type: "x", kind: "file", data: randomBytes(20000, 2) }), 400, false);
    for (let i = 0; i < 10; i++) rx.ingest(a.packet(i));
    expect(rx.ingest(b.packet(0))).toBe("foreign");
    now += 5000;
    const results = [1, 2, 3, 4].map((i) => rx.ingest(b.packet(i)));
    expect(results).toContain("switched");
    expect(rx.status()!.transferId).toBe(b.transferId);
    let i = 5;
    while (!rx.done) rx.ingest(b.packet(i++));
    expect((await openEnvelope(rx.result()!)).manifest.name).toBe("b");
  });

  it("announces the file name early for plain transfers", async () => {
    const env = await sealEnvelope({ name: "photo.jpg", type: "image/jpeg", kind: "file", data: randomBytes(50000, 9) });
    const s = new Sender(env, 1000, false, { name: "photo.jpg", type: "image/jpeg", kind: "file" });
    const rx = new Receiver();
    for (let i = 0; i < 40; i++) rx.ingest(s.packet(i));
    expect(rx.status()!.announcement?.name).toBe("photo.jpg");
  });
});
