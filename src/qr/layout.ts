// Geometry of one displayed frame: a grid of QR codes sharing quiet zones.
export interface GridLayout {
  cols: number;
  rows: number;
  size: number; // modules per code side
  quiet: number; // quiet-zone modules around and between codes
}

export function layoutExtent(l: GridLayout): { w: number; h: number } {
  return { w: l.cols * l.size + (l.cols + 1) * l.quiet, h: l.rows * l.size + (l.rows + 1) * l.quiet };
}

/** Top-left module coordinate of code i (row-major). */
export function codeOrigin(l: GridLayout, i: number): { x: number; y: number } {
  const c = i % l.cols;
  const r = Math.floor(i / l.cols);
  return { x: l.quiet + c * (l.size + l.quiet), y: l.quiet + r * (l.size + l.quiet) };
}

/** Rasterize a frame into a module-resolution bitmap (1 = dark). */
export function rasterizeModules(l: GridLayout, codes: { size: number; modules: Uint8Array }[]): Uint8Array {
  const { w, h } = layoutExtent(l);
  const out = new Uint8Array(w * h);
  codes.forEach((q, i) => {
    const o = codeOrigin(l, i);
    // Smaller codes (e.g. a short message) are centered in their cell.
    const off = Math.floor((l.size - q.size) / 2);
    for (let y = 0; y < q.size; y++)
      for (let x = 0; x < q.size; x++) if (q.modules[y * q.size + x]) out[(o.y + off + y) * w + o.x + off + x] = 1;
  });
  return out;
}
