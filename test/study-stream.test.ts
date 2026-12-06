import { expect, spyOn, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { card, init, scope, studyStream } from "../src/commands.ts";
import { ATTEMPT_BYTES, runAttempt, cancelAttempt } from "../src/exp/attempts.ts";
import { saveCandidates, verifySubject, type Candidate } from "../src/lit/candidates.ts";
import { passageHash } from "../src/lit/cards.ts";
import { documentBinding } from "../src/lit/documents.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { addSurveyEvidence } from "../src/paper/survey-evidence.ts";
import { setPaperPlan } from "../src/paper/plan.ts";
import { STUDY_BYTES, appendEvent, openStudy, readBytesBounded, sha256, withLock, writeAtomic } from "../src/study.ts";
import type { StreamRow, StreamTrailer } from "../src/study-stream.ts";
import * as studyStore from "../src/study.ts";
import { actor, request, setup } from "./attempt-fixtures.ts";
import { deferred, fakeHttp, tempDir } from "./helpers.ts";

const schema = "agent-research.study-stream/v1";
const at = "2030-01-01T00:00:00Z";
const streamArgs = (dir: string) => ["study", "stream", dir, "--format", "jsonl", "--read-only"];
async function cliRows(args: string[]) {
  const result = await run(args);
  expect(result.code).toBe(0);
  return result.text.split("\n").map(line => JSON.parse(line) as StreamRow | StreamTrailer);
}
function trailer(rows: (StreamRow | StreamTrailer)[]) {
  const last = rows.at(-1);
  if (last?.type !== "trailer") throw new Error("test expected a trailer");
  expect(last.exported).toBe(rows.length - 1);
  return last;
}
function snapshot(dir: string): unknown {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map(entry => {
    const path = join(dir, entry.name), stat = statSync(path, { bigint: true });
    const content = entry.isDirectory() ? snapshot(path) : sha256(readBytesBounded(path, 1024 * 1024));
    return [entry.name, stat.size, stat.mtimeNs, content];
  });
}

test("stream snapshots are read-only while an attempt dispatch is in progress", async () => {
  const { dir, fake } = await setup();
  const entered = deferred(), resume = deferred();
  fake.resolveHook(async () => { entered.resolve(); await resume.promise; });
  const pending = runAttempt(dir, request, fake.ctx);
  await entered.promise;
  try {
    const before = snapshot(dir), beforeMtime = statSync(dir, { bigint: true }).mtimeNs;
    const rows = await cliRows(streamArgs(dir));
    expect(rows.map(row => row.type)).toEqual(["study", "trailer"]);
    expect(trailer(rows).incomplete).toBe(false);
    expect(snapshot(dir)).toEqual(before);
    expect(statSync(dir, { bigint: true }).mtimeNs).toBe(beforeMtime);
    await withLock(dir, async () => {
      const locked = snapshot(dir);
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "../bin/ares.js"), ...streamArgs(dir)], { stdout: "pipe", stderr: "pipe" });
      const stdout = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      const rows = stdout.trimEnd().split("\n").map(line => JSON.parse(line) as StreamRow | StreamTrailer);
      expect(trailer(rows).incomplete).toBe(false);
      expect(snapshot(dir)).toEqual(locked);
    });
  } finally { resume.resolve(); }
  const attempt = await pending;
  expect(attempt.status).toBe("running");
  await withLock(dir, () => setPaperPlan(dir, { sections: [{ id: "results", heading: "Results", cites: [],
    points: [{ id: "result", claim: "Synthetic claim", requires: [], evidence: [`attempt:${attempt.id}`] }] }] }, actor));
  const { rows, trailer: first } = await studyStream(dir);
  expect(rows.find(row => row.type === "attempt")).toMatchObject({ attemptId: attempt.id, run: attempt.run, state: "running", outcome: null, endedAt: null });
  expect(rows.find(row => row.type === "claim")).toMatchObject({ claimId: "result", status: "evidenced" });
  expect(rows.find(row => row.type === "edge")).toMatchObject({ from: "result", kind: "claim-attempt", to: `attempt:${attempt.id}` });
  await cancelAttempt(dir, attempt.id, "Synthetic private reason", fake.ctx);
  const current = await studyStream(dir, { cursor: first.nextCursor! });
  expect(current.trailer.exported).toBe(current.rows.length);
  expect(current.rows.find(row => row.type === "attempt")).toMatchObject({ type: "attempt", attemptId: attempt.id, state: "cancelled", outcome: "cancel-reason" });
  expect(JSON.stringify(current)).not.toContain("Synthetic private reason");
});

test("a foreign attempt refusal identifies the run and gives a recovery step", async () => {
  const { dir, fake } = await setup();
  const attempt = await runAttempt(dir, request, fake.ctx);
  writeAtomic(join(dir, "runs", attempt.run, "attempts", `${attempt.id}.json`), JSON.stringify({ ...attempt, studyId: "foreign-study" }), ATTEMPT_BYTES);
  await expect(studyStream(dir)).rejects.toThrow(`attempt ${attempt.id} in run ${attempt.run} belongs to a different study; archive or remove that attempt record and retry`);
});

test("stable claim ids, reference parity and snapshot replacement through CLI and MCP", async () => {
  const dir = tempDir(), http = fakeHttp([]).http;
  init(dir, { question: "Private question", autonomy: "auto" }, { actor });
  writeAtomic(join(dir, "study.toml"), "[stream]\nprivate = true\n", STUDY_BYTES);
  await scope(dir, { question: "Private question" }, { actor, http });
  const candidate: Candidate = { id: "doi:10.1/fixture", doi: "10.1/fixture", title: "Synthetic reference", authors: [],
    year: 2030, sources: ["fixture"], addedAt: at, status: "included", citekey: "fixture2030",
    verify: { syntax: "ok", exists: "yes", match: "yes", checkedAt: at } };
  candidate.verify!.subject = verifySubject(candidate);
  const key = candidate.citekey!;
  saveCandidates(dir, [candidate, { ...candidate, id: "excluded", status: "excluded", citekey: "excluded2030" }]);
  const quote = "Synthetic passage for the plan";
  await card(dir, candidate.id, { summary: "Synthetic summary", passages: [{ id: "sample", locator: "p. 1", quote, sha256: passageHash(quote) }] }, { actor, http });
  const evidence = "ev:synthetic", cardRef = `card:${candidate.id}`;
  const point = { id: "keep", claim: "Original claim text", requires: [key, evidence], evidence: [cardRef], evidencePassages: [{ citekey: key, passageId: "sample" }] };
  const removed = { id: "remove", claim: "Another claim", requires: [key] };
  await withLock(dir, () => {
    addSurveyEvidence(dir, { key: evidence, type: "document", grade: "literature", sha256: sha256("synthetic"), restricted: false }, actor);
    setPaperPlan(dir, { sections: [{ id: "one", heading: "One", cites: [key, evidence], points: [point, removed] }] }, actor);
  });
  const listing = JSON.parse((await run(["lit", "list", dir, "--json"])).text);
  const plan = JSON.parse((await run(["paper", "plan", "show", dir, "--json"])).text).plan;
  const rows = await cliRows(streamArgs(dir)), cursor = trailer(rows).nextCursor!;
  expect(rows.filter(row => row.type === "claim").map(row => row.claimId)).toEqual(plan.sections[0].points.map((p: { id: string }) => p.id));
  expect(rows.filter(row => row.type === "reference").map(row => row.key)).toEqual(listing.candidates.filter((c: { status: string; verified: boolean }) => c.status === "included" && c.verified).map((c: { citekey: string }) => c.citekey));
  expect(rows[0]).toMatchObject({ type: "study", studyId: openStudy(dir).study.id, mode: "survey" });
  expect(rows).toContainEqual({ type: "claim", claimId: point.id, claimSha256: sha256(point.claim), status: "evidenced", schema, private: true });
  const links = rows.filter(row => row.type === "edge" && row.from === point.id);
  expect(links.filter(row => row.type === "edge" && row.kind === "claim-reference").map(row => row.type === "edge" && row.to))
    .toEqual(plan.sections[0].points[0].requires.map((key: string) => `ref:${key}`));
  expect(links.find(row => row.type === "edge" && row.kind === "claim-evidence")).toMatchObject({ to: plan.sections[0].points[0].evidence[0] });
  expect(JSON.stringify(rows)).not.toContain(quote);
  expect(rows.slice(0, -1).every(row => row.schema === schema && "private" in row && row.private)).toBe(true);
  expect(JSON.stringify(rows)).not.toContain(point.claim);
  const mcp = createAresMcp({}, http);
  expect(mcp.tools.find(tool => tool.name === "ares_study_stream")?.annotations?.readOnlyHint).toBe(true);
  expect(await mcp.handlers.ares_study_stream!({ study: dir })).toEqual({ rows: rows.slice(0, -1), trailer: trailer(rows) });
  expect(trailer(await cliRows([...streamArgs(dir), "--cursor", cursor]))).toMatchObject({ exported: 0, unchanged: true, nextCursor: cursor });

  await withLock(dir, () => setPaperPlan(dir, { sections: [{ id: "two", heading: "Two", cites: [key, evidence],
    points: [{ ...point, claim: "Revised claim text" }] }] }, actor));
  const current = await cliRows([...streamArgs(dir), "--cursor", cursor]);
  expect(trailer(current).incomplete).toBe(false);
  expect(current.filter(row => row.type === "claim")).toEqual([
    { type: "claim", schema, private: true, claimId: point.id, claimSha256: sha256("Revised claim text"), status: "evidenced" },
  ]);
  expect(current.some(row => row.type === "edge" && row.from === removed.id)).toBe(false);
  expect(trailer(current).nextCursor).not.toBe(cursor);
  await card(dir, candidate.id, { summary: "Synthetic replacement card" }, { actor, http }, "Remove the synthetic passage");
  expect((await studyStream(dir)).rows.find(row => row.type === "claim")).toMatchObject({ claimId: point.id, status: "unresolved" });
});

test("changing ledgers retry three times and interruptions cannot advance a cursor", async () => {
  const dir = tempDir();
  init(dir, { question: "Synthetic question" }, { actor });
  const initial = await studyStream(dir), cursor = initial.trailer.nextCursor!;
  const ledger = studyStore.readLedgerBytes(dir);
  expect(cursor).toBe(`v1:1:${sha256(ledger)}`);
  const controller = new AbortController();
  const pending = studyStream(dir, { cursor, signal: controller.signal });
  controller.abort();
  expect((await pending).trailer).toEqual({ type: "trailer", schema, exported: 1, nextCursor: null, incomplete: true });

  let reads = 0;
  const ledgerRead = spyOn(studyStore, "readLedgerBytes").mockImplementation(() =>
    Buffer.concat([ledger, Buffer.from(" ".repeat(++reads))]));
  try {
    const { rows, trailer } = await studyStream(dir, { cursor });
    expect(reads).toBe(6);
    expect(rows).toEqual(initial.rows);
    expect(trailer).toMatchObject({ nextCursor: null, incomplete: true, exported: rows.length });
  } finally { ledgerRead.mockRestore(); }
  await expect(studyStream(dir, { cursor: "bad" })).rejects.toThrow("malformed --cursor");
});

test("public is the default, private omits the question, and screening hides unsafe values", async () => {
  const dir = tempDir(), settings = join(dir, "study.toml");
  init(dir, { question: "Synthetic private question" }, { actor });
  const { study } = openStudy(dir);
  expect((await studyStream(dir)).rows[0]).toEqual({ type: "study", schema, private: false, studyId: study.id, mode: "survey", question: study.question });
  writeAtomic(settings, "[stream]\nprivate = true\n", STUDY_BYTES);
  expect((await studyStream(dir)).rows[0]).toEqual({ type: "study", schema, private: true, studyId: study.id, mode: "survey" });
  writeAtomic(settings, "[stream]\nprivate = false\n", STUDY_BYTES);
  expect((await studyStream(dir)).rows[0]).toMatchObject({ private: false, question: study.question });
  const url = "https://example.test/private";
  writeAtomic(join(dir, "study.json"), JSON.stringify({ ...study, question: url }), STUDY_BYTES);
  try { await studyStream(dir); throw new Error("test expected stream refusal"); }
  catch (error) {
    expect(String(error)).toContain("study.question contains a url");
    expect(String(error)).not.toContain(url);
  }
  writeAtomic(settings, '[stream]\nprivate = "false"\n', STUDY_BYTES);
  await expect(studyStream(dir)).rejects.toThrow(/stream.private must be true or false; fix .*stream key private/);
  writeAtomic(settings, "[stream]\nunknown = true\n", STUDY_BYTES);
  await expect(studyStream(dir)).rejects.toThrow(/accepts only the private setting; fix .*stream key private/);
});

test("document references need their current binding and explicit approval", async () => {
  const dir = tempDir();
  init(dir, { question: "Synthetic document?" }, { actor });
  const document = { url: "https://example.test/fixture.pdf", title: "Fixture", publisher: "Synthetic publisher",
    type: "misc" as const, year: 2030, version: "1", accessedAt: at,
    pin: { sha256: sha256("fixture"), mediaType: "application/pdf" as const }, check: { state: "current" as const, at } };
  const gate = `document:${sha256(document.url)}`;
  saveCandidates(dir, [{ id: gate, title: document.title, authors: [], sources: ["fixture"], addedAt: at,
    status: "included", citekey: "document2030", document }]);
  const before = await studyStream(dir);
  expect(before.rows.find(row => row.type === "reference")).toEqual({ type: "reference", schema, private: false, key: "document2030", verified: false });
  const approval = await withLock(dir, () => appendEvent(dir, actor, "gate.approve", { gate, binding: documentBinding(document) }));
  const after = await studyStream(dir, { cursor: before.trailer.nextCursor! });
  expect(after.rows.find(row => row.type === "reference")).toMatchObject({ type: "reference", key: "document2030", verified: true, grade: "document", verifiedAt: approval.at });
  expect(after.trailer.exported).toBe(after.rows.length);
  expect(JSON.stringify(after)).not.toContain(document.url);
});
