// Sender / receiver state machines on top of the fountain code and packet format.
// Pure logic: no DOM, no camera, no QR. Used by the app, the tests and the benchmarks.

import { FountainDecoder, FountainEncoder } from "./fountain";
import { decodePacket, encodePacket, PACKET_OVERHEAD, PacketType } from "./packet";

export interface Announcement {
  name: string;
  type: string;
  kind: "text" | "file";
}

const META_EVERY = 32;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function blockSizeFor(capacityBytes: number, payloadLength: number): number {
  const max = Math.floor((capacityBytes - PACKET_OVERHEAD) / 4) * 4;
  if (max < 4) throw new Error("capacity too small");
  return Math.min(max, Math.ceil(payloadLength / 4) * 4);
}

export class Sender {
  readonly transferId: number;
  readonly encoder: FountainEncoder;
  private readonly metaBody: Uint8Array | null;
  private readonly body: Uint8Array;

  constructor(
    readonly envelope: Uint8Array,
    readonly blockSize: number,
    readonly encrypted: boolean,
    announcement?: Announcement,
    transferId?: number,
  ) {
    this.transferId = transferId ?? crypto.getRandomValues(new Uint32Array(1))[0];
    this.encoder = new FountainEncoder(envelope, blockSize);
    this.body = new Uint8Array(blockSize);
    let meta: Uint8Array | null = null;
    if (announcement && !encrypted && this.encoder.K > 4) {
      const json = enc.encode(JSON.stringify({ n: announcement.name, t: announcement.type, k: announcement.kind }));
      if (json.length <= blockSize) {
        meta = new Uint8Array(blockSize);
        meta.set(json);
      }
    }
    this.metaBody = meta;
  }

  get K(): number {
    return this.encoder.K;
  }

  /** Packet number n of the endless stream. Packet 0 is meta (if any), then every META_EVERY-th. */
  packet(n: number): Uint8Array {
    const base = { encrypted: this.encrypted, transferId: this.transferId, payloadLength: this.envelope.length };
    if (this.metaBody) {
      if (n % META_EVERY === 0) return encodePacket({ ...base, type: PacketType.Meta, seed: 0 }, this.metaBody);
      n -= Math.floor(n / META_EVERY) + 1;
    }
    this.encoder.writeSymbol(n, this.body);
    return encodePacket({ ...base, type: PacketType.Data, seed: n }, this.body);
  }
}

export interface ReceiverStatus {
  transferId: number;
  encrypted: boolean;
  payloadLength: number;
  K: number;
  blockSize: number;
  collected: number; // innovative symbols, <= K
  decodedBlocks: number;
  receivedSymbols: number; // distinct data symbols accepted
  duplicates: number;
  invalid: number; // QR codes that were not valid blink packets
  done: boolean;
  announcement?: Announcement;
}

export type IngestResult = "invalid" | "meta" | "duplicate" | "redundant" | "useful" | "foreign" | "switched";

export class Receiver {
  private decoder: FountainDecoder | null = null;
  private cur: { id: number; encrypted: boolean; len: number; B: number } | null = null;
  private lastCurrentAt = 0;
  private candidate: { id: number; count: number } | null = null;
  duplicates = 0;
  invalid = 0;
  announcement?: Announcement;
  private envelope: Uint8Array | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Feed the raw bytes of one scanned QR code. */
  ingest(raw: Uint8Array): IngestResult {
    const p = decodePacket(raw);
    if (!p) {
      this.invalid++;
      return "invalid";
    }
    let switched = false;
    if (!this.cur || p.transferId !== this.cur.id) {
      // A different transmission. Adopt it if we have nothing yet, or if the old one has
      // gone quiet and the new one is consistently visible (the sender started over).
      if (this.cur) {
        if (this.decoder?.done) return "foreign";
        const c = this.candidate?.id === p.transferId ? this.candidate : (this.candidate = { id: p.transferId, count: 0 });
        c.count++;
        if (!(c.count >= 4 && this.now() - this.lastCurrentAt > 1500)) return "foreign";
      }
      if (p.type !== PacketType.Data) {
        if (!this.cur) this.readMeta(p.body);
        return "meta";
      }
      switched = this.cur !== null;
      this.adopt(p.transferId, p.encrypted, p.payloadLength, p.body.length);
      this.candidate = null;
    }
    this.lastCurrentAt = this.now();
    if (p.type === PacketType.Meta) {
      this.readMeta(p.body);
      return "meta";
    }
    const cur = this.cur!;
    if (p.body.length !== cur.B || p.payloadLength !== cur.len || p.encrypted !== cur.encrypted) {
      this.invalid++;
      return "invalid";
    }
    const r = this.decoder!.add(p.seed, p.body);
    if (r === "duplicate") this.duplicates++;
    if (this.decoder!.done && !this.envelope) this.envelope = this.decoder!.result(cur.len);
    return switched ? "switched" : r;
  }

  private adopt(id: number, encrypted: boolean, len: number, B: number) {
    const K = Math.max(1, Math.ceil(len / B));
    const keepMeta = this.announcement && this.cur === null;
    this.cur = { id, encrypted, len, B };
    this.decoder = new FountainDecoder(K, B);
    this.envelope = null;
    this.duplicates = 0;
    if (!keepMeta) this.announcement = undefined;
  }

  private readMeta(body: Uint8Array) {
    try {
      let end = body.indexOf(0);
      if (end < 0) end = body.length;
      const j = JSON.parse(dec.decode(body.subarray(0, end)));
      if (typeof j.n === "string" && typeof j.t === "string") this.announcement = { name: j.n, type: j.t, kind: j.k === "text" ? "text" : "file" };
    } catch {
      /* ignore malformed meta */
    }
  }

  get started(): boolean {
    return this.decoder !== null;
  }
  get done(): boolean {
    return this.envelope !== null;
  }
  /** The reconstructed envelope, once done. */
  result(): Uint8Array | null {
    return this.envelope;
  }
  /** Per-block decode state (1 = recovered), for visualisation. */
  get knownMap(): Uint8Array | null {
    return this.decoder?.known ?? null;
  }

  status(): ReceiverStatus | null {
    if (!this.decoder || !this.cur) return null;
    const d = this.decoder;
    return {
      transferId: this.cur.id,
      encrypted: this.cur.encrypted,
      payloadLength: this.cur.len,
      K: d.K,
      blockSize: this.cur.B,
      collected: d.collected,
      decodedBlocks: d.knownCount,
      receivedSymbols: d.received,
      duplicates: this.duplicates,
      invalid: this.invalid,
      done: this.done,
      announcement: this.announcement,
    };
  }
}
