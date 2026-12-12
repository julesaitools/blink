// QR matrix generation (byte mode) using the `qrcode` package's core encoder.
import QRCode from "qrcode";

export type Ecl = "L" | "M" | "Q" | "H";

export interface QrMatrix {
  size: number; // modules per side
  modules: Uint8Array; // size*size, 1 = dark
  version: number;
}

/** Encode raw bytes as a QR code of exactly `version` (or the smallest that fits). */
export function qrMatrix(bytes: Uint8Array, ecl: Ecl, version?: number, maskPattern?: number): QrMatrix {
  const q = QRCode.create([{ data: bytes, mode: "byte" }] as unknown as QRCode.QRCodeSegment[], {
    errorCorrectionLevel: ecl,
    version,
    maskPattern: maskPattern as QRCode.QRCodeMaskPattern | undefined,
  });
  const size = q.modules.size;
  return { size, modules: Uint8Array.from(q.modules.data as unknown as ArrayLike<number>), version: q.version };
}

// Byte-mode capacity (bytes) per version 1..40 for each ECC level (ISO/IEC 18004 table 7).
const CAP: Record<Ecl, number[]> = {
  L: [17, 32, 53, 78, 106, 134, 154, 192, 230, 271, 321, 367, 425, 458, 520, 586, 644, 718, 792, 858, 929, 1003, 1091, 1171, 1273, 1367, 1465, 1528, 1628, 1732, 1840, 1952, 2068, 2188, 2303, 2431, 2563, 2699, 2809, 2953],
  M: [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666, 711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370, 1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213, 2331],
  Q: [11, 20, 32, 46, 60, 74, 86, 108, 130, 151, 177, 203, 241, 258, 292, 322, 364, 394, 442, 482, 509, 565, 611, 661, 715, 751, 805, 868, 908, 982, 1030, 1112, 1168, 1228, 1283, 1351, 1423, 1499, 1579, 1663],
  H: [7, 14, 24, 34, 44, 58, 64, 84, 98, 119, 137, 155, 177, 194, 220, 250, 280, 310, 338, 382, 403, 439, 461, 511, 535, 593, 625, 658, 698, 742, 790, 842, 898, 958, 983, 1051, 1093, 1139, 1219, 1273],
};

export function byteCapacity(version: number, ecl: Ecl): number {
  return CAP[ecl][version - 1];
}
export function modulesFor(version: number): number {
  return 17 + 4 * version;
}
/** Smallest version whose byte capacity holds n bytes (or 0 if none). */
export function versionFor(n: number, ecl: Ecl): number {
  const v = CAP[ecl].findIndex((c) => c >= n);
  return v < 0 ? 0 : v + 1;
}
