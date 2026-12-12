// Human-friendly secret codes: 12 symbols from Crockford's base32 alphabet
// (no I, L, O, U) = 60 bits of entropy, shown as XXXX-XXXX-XXXX.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 12;

export function generateSecretCode(rand: (n: number) => Uint8Array = defaultRandom): string {
  // Rejection-free: 256 is a multiple of 32, so (byte & 31) is uniform.
  const bytes = rand(CODE_LENGTH);
  let s = "";
  for (let i = 0; i < CODE_LENGTH; i++) s += ALPHABET[bytes[i] & 31];
  return formatSecretCode(s);
}

function defaultRandom(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Canonical form: uppercase, ambiguous letters mapped, separators removed. */
export function normalizeSecretCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[O]/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/[^0-9A-Z]/g, "");
}

export function isCompleteSecretCode(input: string): boolean {
  const n = normalizeSecretCode(input);
  return n.length === CODE_LENGTH && [...n].every((c) => ALPHABET.includes(c));
}

export function formatSecretCode(input: string): string {
  const n = normalizeSecretCode(input).slice(0, CODE_LENGTH);
  return n.replace(/(.{4})(?=.)/g, "$1-");
}
