// rng.ts — one RNG signature, two personalities. The grammar engine doesn't
// care which one it's holding, and that's the whole trick behind temperature 0.

/** Uniform integer in [0, maxExclusive). */
export type Rng = (maxExclusive: number) => number;

/** The default: crypto randomness, different every call. */
export const cryptoRng: Rng = (maxExclusive) => {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % maxExclusive;
};

/** FNV-1a, for turning a request into a stable 32-bit seed. */
export function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 — same seed, same sequence, every isolate, every time. */
export function seededRng(seed: number): Rng {
  let s = seed >>> 0;
  return (maxExclusive: number) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * maxExclusive);
  };
}
