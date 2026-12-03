import { expect, test } from "bun:test";
import { pairedStats } from "../src/stats/paired.ts";

function brutePValue(deltas: number[]): number {
  const observed = Math.abs(deltas.reduce((sum, delta) => sum + delta, 0));
  let tails = 0;
  for (let mask = 0; mask < 2 ** deltas.length; mask++) {
    const trial = deltas.reduce((sum, delta, index) => sum + ((mask & (1 << index)) ? delta : -delta), 0);
    if (Math.abs(trial) >= observed) tails++;
  }
  return tails / 2 ** deltas.length;
}

test("paired bootstrap and sign-flip reports match cross-platform byte goldens", () => {
  expect(JSON.stringify(pairedStats([1, 2, 4, 8], 42))).toBe(
    '{"pairedSeeds":4,"meanDelta":3.75,"ci95":[1.5,6.5],"pValue":0.125,"method":"exact-sign-flip","seed":42}',
  );
  const values = Array.from({ length: 21 }, (_, i) => i - 6);
  expect(JSON.stringify(pairedStats(values, 42))).toBe(
    '{"pairedSeeds":21,"meanDelta":4,"ci95":[1.2857142857142858,6.619047619047619],"pValue":0.01199400299850075,"method":"monte-carlo-sign-flip","seed":42}',
  );
  expect(pairedStats(values, 43).ci95).not.toEqual(pairedStats(values, 42).ci95);
});

test("exact sign-flip agrees with enumeration and counts ties in both tails", () => {
  for (let n = 3; n <= 12; n++) {
    const values = Array.from({ length: n }, (_, i) => (i % 7) - 2);
    expect(pairedStats(values, 0).pValue).toBe(brutePValue(values));
  }
  expect(pairedStats([0, 0, 0], 1)).toMatchObject({ pValue: 1, ci95: [0, 0] });
  expect(pairedStats([2, 1, 0], 1).pValue).toBe(0.5);
  expect(pairedStats(Array<number>(20).fill(1), 1).pValue).toBe(2 ** -19);
  expect(pairedStats([1e16, 3, -1e16], 1).pValue).toBe(1);
});

test("fewer than three seeds report an unavailable interval and p-value", () => {
  for (const values of [[], [3], [3, -1]]) {
    expect(pairedStats(values, 0xffffffff)).toMatchObject({
      pairedSeeds: values.length, ci95: null, pValue: null, method: null, reason: "insufficient-seeds", seed: 0xffffffff,
    });
  }
  expect(() => pairedStats([1, 2, 3], 0x100000000)).toThrow("uint32");
  expect(() => pairedStats([1, 2, 3], 0, 0)).toThrow("resamples");
});

test("finite deltas near the overflow boundary produce finite means and intervals", () => {
  const edge = Number.MAX_VALUE / 3;
  expect(pairedStats([edge, edge, edge], 1)).toMatchObject({ meanDelta: edge, ci95: [edge, edge], pValue: 0.25 });
});
