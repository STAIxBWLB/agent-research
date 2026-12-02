import { expect, test } from "bun:test";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { loadCandidates, saveCandidates, verifySubject, type Candidate } from "../src/lit/candidates.ts";
import { readLedger, sha256 } from "../src/study.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const first = "doi:10.1234/synthetic-one", second = "doi:10.1234/synthetic-two";
const question = { question: "Synthetic question", subquestions: ["Synthetic SQ one", "Synthetic SQ two"] };
async function study() {
  const dir = tempDir(), http = fakeHttp([]).http, ctx = { actor: { kind: "person" as const }, http };
  ops.init(dir, { question: question.question, autonomy: "auto" }, ctx);
  await ops.scope(dir, question, ctx);
  const candidate = (id: string): Candidate => ({ id, doi: id.slice(4), title: id, authors: [], year: 2025, sources: ["fixture"], addedAt: "2026-01-01", status: "new" });
  const a = candidate(first);
  a.verify = { syntax: "ok", exists: "yes", match: "yes", checkedAt: "2026-01-01", subject: verifySubject(a) };
  saveCandidates(dir, [a, candidate(second)]);
  return { dir, ctx, http };
}

test("screen tags overlap while grouped totals and screen precheck remain distinct", async () => {
  const { dir, ctx, http } = await study(), server = createAresMcp({}, http);
  await run(["lit", "screen", dir, first, "--include", "--sq", "SQ1,SQ2", "--json"], {}, { http });
  await server.handlers.ares_lit_screen!({ study: dir, ids: [second], decision: "include" });
  await ops.card(dir, first, { summary: "Synthetic card." }, ctx);
  expect(readLedger(dir).find(event => event.type === "lit.screen")?.data.sq).toEqual(question.subquestions.map((text, i) => ({ id: `SQ${i + 1}`, sha256: sha256(text) })));
  const grouped = JSON.parse((await run(["lit", "flow", dir, "--by", "sq", "--json"], {}, { http })).text);
  const plain = ops.litFlowView(dir);
  expect(grouped.totals).toEqual({ included: plain.included, verified: plain.verified, cards: plain.cards });
  expect(grouped.rows).toMatchObject([{ id: "SQ1", included: 1, verified: 1, cards: 1 }, { id: "SQ2", included: 1, verified: 1, cards: 1 }]);
  expect(grouped.untagged).toEqual({ included: 1, verified: 0, cards: 0 });
  expect(await server.handlers.ares_lit_flow!({ study: dir, by: "sq" })).toEqual(grouped);
  const ledger = readLedger(dir);
  const gates = await server.handlers.ares_gate!({ study: dir, action: "list" });
  const cli = await run(["gate", "list", dir, "--json"], {}, { http });
  expect(JSON.parse(cli.text)).toEqual(gates);
  expect(ops.gateList(dir).find(row => row.gate === "screen")?.precheck).toEqual({ unverified: [second], missingCards: [second], unverifiedCount: 1, missingCardsCount: 1 });
  expect(readLedger(dir)).toEqual(ledger);
  await ops.gateDecide(dir, "screen", "approve", undefined, ctx);
  expect(ops.gateList(dir).find(row => row.gate === "screen")?.state).toBe("approved");
});

test("invalid tags write nothing and re-screening preserves, replaces and clears tags", async () => {
  const { dir, ctx, http } = await study();
  const before = readLedger(dir), initial = loadCandidates(dir);
  for (const sq of ["SQ3", "SQ1,SQ1", "SQ1,"])
    await expect(run(["lit", "screen", dir, first, "--include", "--sq", sq], {}, { http })).rejects.toThrow("lit screen:");
  await expect(ops.screen(dir, [first], "exclude", undefined, ctx, undefined, undefined, ["SQ1"])).rejects.toThrow("requires --include");
  expect(readLedger(dir)).toEqual(before);
  expect(loadCandidates(dir)).toEqual(initial);
  await ops.screen(dir, [first], "include", undefined, ctx, undefined, undefined, ["SQ1"]);
  await ops.screen(dir, [first], "include", undefined, ctx);
  expect(loadCandidates(dir)[0]?.sq?.map(tag => tag.id)).toEqual(["SQ1"]);
  await ops.screen(dir, [first], "include", undefined, ctx, undefined, undefined, ["SQ2"]);
  expect(loadCandidates(dir)[0]?.sq?.map(tag => tag.id)).toEqual(["SQ2"]);
  await ops.scope(dir, { ...question, subquestions: [...question.subquestions].reverse() }, ctx);
  const grouped = JSON.parse((await run(["lit", "flow", dir, "--by", "sq", "--json"], {}, { http })).text);
  expect(grouped.untagged.included).toBe(1);
  expect(ops.list(dir, {}).candidates[0]).toMatchObject({ sq: [], staleSq: [{ id: "SQ2", stale: true }] });
  await ops.screen(dir, [first], "exclude", undefined, ctx);
  expect(loadCandidates(dir)[0]?.sq).toBeUndefined();
  expect(readLedger(dir).at(-1)?.data.sq).toEqual([]);
});
