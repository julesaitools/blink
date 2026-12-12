// Transmission presets. Chosen from the simulated channel + timing benchmarks
// (bench/channel.ts, bench/timing.ts): a 2x2 grid of QR codes survives rolling-shutter
// transitions much better than one large code, and ~10-15 frames/s is the sweet spot
// for 30 fps phone cameras.
import { byteCapacity, versionFor, type Ecl } from "../qr/encode";
import { PACKET_OVERHEAD } from "../core/packet";

export type SpeedId = "steady" | "normal" | "fast" | "max" | "max2";

export interface Preset {
  id: SpeedId;
  label: string;
  grid: number; // codes per side
  version: number;
  ecl: Ecl;
  fps: number;
}

export const PRESETS: Record<"steady" | "normal" | "fast", Preset> = {
  steady: { id: "steady", label: "Steady", grid: 2, version: 12, ecl: "L", fps: 10 },
  normal: { id: "normal", label: "Normal", grid: 2, version: 16, ecl: "L", fps: 12 },
  fast: { id: "fast", label: "Fast", grid: 2, version: 20, ecl: "L", fps: 15 },
};

/** Experimental denser presets, only offered with `?lab` in the URL. Not validated on devices. */
export const LAB_PRESETS: Record<string, Preset> = {
  max: { id: "max", label: "3×3", grid: 3, version: 14, ecl: "L", fps: 20 },
  max2: { id: "max2", label: "2×2 V25", grid: 2, version: 25, ecl: "L", fps: 15 },
};
export const labMode = typeof location !== "undefined" && new URLSearchParams(location.search).has("lab");
export function presetsOffered(): Preset[] {
  return [...Object.values(PRESETS), ...(labMode ? Object.values(LAB_PRESETS) : [])];
}
export function presetById(id: string): Preset {
  return PRESETS[id as keyof typeof PRESETS] ?? LAB_PRESETS[id] ?? PRESETS.normal;
}

export interface FramePlan {
  grid: number;
  version: number;
  ecl: Ecl;
  fps: number;
  capacity: number; // bytes per code
  /** Raw optical data rate (bytes of fountain payload per second, before overhead). */
  rawRate: number;
}

/** Small payloads (short messages) use a single, easy-to-scan code. */
export function planFor(envelopeLength: number, preset: Preset): FramePlan {
  const single = versionFor(envelopeLength + PACKET_OVERHEAD + 3, "M");
  if (single > 0 && single <= 10) {
    const capacity = byteCapacity(single, "M");
    return { grid: 1, version: single, ecl: "M", fps: 6, capacity, rawRate: Math.min(envelopeLength, capacity - PACKET_OVERHEAD) * 6 };
  }
  const capacity = byteCapacity(preset.version, preset.ecl);
  const B = Math.floor((capacity - PACKET_OVERHEAD) / 4) * 4;
  return { grid: preset.grid, version: preset.version, ecl: preset.ecl, fps: preset.fps, capacity, rawRate: B * preset.grid * preset.grid * preset.fps };
}
