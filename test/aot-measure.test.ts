import { expect, test } from "bun:test";
import { mask } from "../scripts/aot-measure.ts";

test("AOT equivalence preserves playbook polling limits", () => {
  const fx = { root: "/synthetic/fixture", studyId: "fixture-id" };
  expect(mask("1 s to 30 s", fx, "jit")).not.toBe(mask("1 s to 90 s", fx, "aot"));
});
