import { sha256 } from "../study.ts";

export interface PairedStats {
  pairedSeeds: number;
  meanDelta: number | null;
  ci95: [number, number] | null;
  pValue: number | null;
  method: "exact-sign-flip" | "monte-carlo-sign-flip" | null;
  seed: number;
  reason?: "insufficient-seeds" | "delta-overflow";
}

export function validateBootstrapSeed(seed: unknown): number {
  if (typeof seed !== "number" || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new Error("bootstrap seed: expected a uint32; supply an integer from 0 through 4294967295");
  }
  return seed;
}

function random32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Express each binary64 delta as an integer multiple of the smallest subnormal. */
function exactDeltas(deltas: readonly number[]): bigint[] {
  const word = new DataView(new ArrayBuffer(8));
  return deltas.map(delta => {
    word.setFloat64(0, delta);
    const bits = word.getBigUint64(0), exponent = Number((bits >> 52n) & 0x7ffn);
    const fraction = bits & 0xfffffffffffffn;
    const magnitude = exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
    return bits >> 63n ? -magnitude : magnitude;
  });
}

function signSums(values: readonly bigint[]): bigint[] {
  let sums = [0n];
  for (const value of values) sums = sums.flatMap(sum => [sum - value, sum + value]);
  return sums;
}

function firstIndex(sorted: readonly bigint[], matches: (value: bigint) => boolean): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (matches(sorted[mid]!)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Count both tails exactly, including ties, with two sorted-half searches per left sum. */
function exactPValue(deltas: readonly number[]): number {
  const values = exactDeltas(deltas), middle = Math.floor(values.length / 2);
  const total = values.reduce((sum, value) => sum + value, 0n), observed = total < 0n ? -total : total;
  if (observed === 0n) return 1;
  const left = signSums(values.slice(0, middle));
  const right = signSums(values.slice(middle)).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  let tails = 0;
  for (const sum of left) {
    tails += firstIndex(right, value => value > -observed - sum);
    tails += right.length - firstIndex(right, value => value >= observed - sum);
  }
  return tails / (left.length * right.length);
}

/** Percentile bootstrap over paired deltas, with a two-sided sign-flip test in the same units. */
export function pairedStats(deltas: readonly number[], seed: number, resamples = 2000): PairedStats {
  seed = validateBootstrapSeed(seed);
  if (!Number.isSafeInteger(resamples) || resamples < 1 || resamples > 100_000) {
    throw new Error("paired stats resamples: expected an integer from 1 through 100000");
  }
  const n = deltas.length;
  const base = { pairedSeeds: n, seed, meanDelta: null, ci95: null, pValue: null, method: null };
  if (deltas.some(delta => !Number.isFinite(delta))) return { ...base, reason: n < 3 ? "insufficient-seeds" : "delta-overflow" };
  const max = deltas.reduce((value, delta) => Math.max(value, Math.abs(delta)), 0);
  // Leave headroom for rounding at the upper edge of a finite sum.
  const scale = max > Number.MAX_VALUE / (n + 1) ? max : 1;
  const values = scale === 1 ? deltas : deltas.map(delta => delta / scale);
  const total = values.reduce((sum, value) => sum + value, 0);
  const meanDelta = n ? total / n * scale : null;
  if (n < 3) return { ...base, meanDelta, reason: "insufficient-seeds" };

  const random = random32(seed), bootstrap: number[] = [];
  for (let trial = 0; trial < resamples; trial++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += values[Math.floor(random() * n)]!;
    bootstrap.push(sum / n * scale);
  }
  bootstrap.sort((a, b) => a - b);
  const ci95: [number, number] = [bootstrap[Math.ceil(0.025 * resamples) - 1]!, bootstrap[Math.ceil(0.975 * resamples) - 1]!];
  if (n <= 20) return { pairedSeeds: n, meanDelta, ci95, pValue: exactPValue(deltas), method: "exact-sign-flip", seed };

  let tails = 0;
  for (let trial = 0; trial < resamples; trial++) {
    let sum = 0;
    for (const value of values) sum += random() < 0.5 ? -value : value;
    if (Math.abs(sum) >= Math.abs(total)) tails++;
  }
  return { pairedSeeds: n, meanDelta, ci95, pValue: (tails + 1) / (resamples + 1), method: "monte-carlo-sign-flip", seed };
}

export type PairedComparisonStats = Omit<PairedStats, "meanDelta">;
export function pairedComparisonStats(
  pairs: readonly { value: number; referenceValue: number }[], direction: "min" | "max", ruleDigest: string, bootstrapSeed?: number,
): PairedComparisonStats {
  const seed = bootstrapSeed ?? Number.parseInt(sha256(`ares paired stats:${ruleDigest}`).slice(0, 8), 16);
  const deltas = pairs.map(pair => direction === "max" ? pair.value - pair.referenceValue : pair.referenceValue - pair.value);
  const { meanDelta: _meanDelta, ...stats } = pairedStats(deltas, seed);
  return stats;
}
