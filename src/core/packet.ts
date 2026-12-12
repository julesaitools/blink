// Wire format of one QR code ("packet"). All integers big-endian.
//
//   0      u8   magic 0xB1 (high nibble 0xB = blink, low nibble = format version 1)
//   1      u8   flags: bit0 = payload encrypted, bits 4-5 = packet type (0 data, 1 meta)
//   2..5   u32  transfer id (random per transmission)
//   6..9   u32  payload length in bytes (determines K together with the block size)
//   10..13 u32  symbol seed (data) / 0 (meta)
//   14..   B    symbol bytes (block size B = packet length - 18; multiple of 4)
//   end-4  u32  CRC-32 over all preceding bytes
//
// The CRC rejects anything that is not one of our packets or was mis-scanned
// (QR has its own Reed-Solomon code, the CRC is a second, independent check).

import { crc32 } from "./crc32";

export const MAGIC = 0xb1;
export const HEADER_BYTES = 14;
export const PACKET_OVERHEAD = HEADER_BYTES + 4;

export const enum PacketType {
  Data = 0,
  Meta = 1,
}

export interface Packet {
  type: PacketType;
  encrypted: boolean;
  transferId: number;
  payloadLength: number;
  seed: number;
  body: Uint8Array; // B bytes (view)
}

export function encodePacket(p: Omit<Packet, "body">, body: Uint8Array, out?: Uint8Array): Uint8Array {
  const len = PACKET_OVERHEAD + body.length;
  const buf = out && out.length === len ? out : new Uint8Array(len);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  buf[0] = MAGIC;
  buf[1] = (p.encrypted ? 1 : 0) | ((p.type & 3) << 4);
  dv.setUint32(2, p.transferId >>> 0);
  dv.setUint32(6, p.payloadLength >>> 0);
  dv.setUint32(10, p.seed >>> 0);
  buf.set(body, HEADER_BYTES);
  dv.setUint32(len - 4, crc32(buf, 0, len - 4));
  return buf;
}

/** Parse and validate a packet. Returns null for anything that is not a valid packet. */
export function decodePacket(buf: Uint8Array): Packet | null {
  if (buf.length < PACKET_OVERHEAD + 4 || buf[0] !== MAGIC) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(buf.length - 4) !== crc32(buf, 0, buf.length - 4)) return null;
  const type = (buf[1] >> 4) & 3;
  if (type > 1) return null;
  const B = buf.length - PACKET_OVERHEAD;
  if (type === PacketType.Data && B % 4 !== 0) return null;
  const payloadLength = dv.getUint32(6);
  if (payloadLength === 0 || payloadLength > 64 * 1024 * 1024) return null;
  return {
    type,
    encrypted: (buf[1] & 1) === 1,
    transferId: dv.getUint32(2),
    payloadLength,
    seed: dv.getUint32(10),
    body: buf.subarray(HEADER_BYTES, buf.length - 4),
  };
}
