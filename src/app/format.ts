export function formatBytes(n: number): string {
  if (n < 1000) return `${n} bytes`;
  if (n < 1000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} KB`;
  return `${(n / 1000_000).toFixed(n < 10_000_000 ? 1 : 0)} MB`;
}
export function formatRate(bps: number): string {
  if (bps < 1000) return `${Math.round(bps)} B/s`;
  return `${(bps / 1000).toFixed(bps < 10_000 ? 1 : 0)} KB/s`;
}
export function formatDuration(s: number): string {
  if (!isFinite(s)) return "—";
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m} min ${r} s` : `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
export function aboutDuration(s: number): string {
  if (s < 5) return "a few seconds";
  if (s < 50) return `about ${Math.round(s / 5) * 5} seconds`;
  if (s < 90) return "about a minute";
  return `about ${Math.round(s / 60)} minutes`;
}
