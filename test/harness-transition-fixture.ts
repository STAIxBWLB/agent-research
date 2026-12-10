import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { parseProbeFixture, type ProbeFixtureProjectionV1 } from "../src/harness/receipts.ts";
import { readTextBounded } from "../src/study.ts";
import { fakeHttp, fakeRunner, tempDir } from "./helpers.ts";

const source = (name: string) => parseProbeFixture(JSON.parse(readTextBounded(join(import.meta.dir, "fixtures", "harness-rounds", `${name}.json`), 65_536)));
function definition() {const b = source("baseline"), c = source("candidate"); return {v: 1, id: "round-one", task: {id: b.taskId, inputSha256: b.taskInputHash}, baseline: {guidanceSha256: b.baselineHash}, candidates: [{id: c.arm, guidanceSha256: c.guidanceHash}], hypothesis: {deficiency: "Synthetic omission", predictedChange: "Synthetic check"}, experience: [], authoring: "uncontrolled-authoring"};}
async function fixture(autonomy = "gates", candidateState?: ProbeFixtureProjectionV1["state"]) {
  const home = tempDir(), dir = join(home, "study"), transport = fakeRunner([]), http = fakeHttp([]).http, ctx = {actor: {kind: "person" as const, id: "synthetic-owner"}, http, runner: transport.runner};
  ops.init(dir, {question: "Synthetic harness transitions", mode: "experiment", autonomy}, ctx); await ops.harnessSet(dir, definition(), ctx);
  if (autonomy !== "auto") await ops.gateDecide(dir, "harness:round-one", "approve", undefined, ctx);
  await ops.harnessImport(dir, "round-one", source("baseline"), ctx); await ops.harnessImport(dir, "round-one", {...source("candidate"), ...(candidateState ? {state: candidateState} : {})}, ctx);
  return {dir, home, ctx, transport, env: {HOME: home, AGENTHUB_HOME: join(home, "family")}};
}
const view = (dir: string) => ops.harnessShow(dir, "round-one").rounds[0]!;

const ref = (dir: string, arm: string) => {const p = view(dir).probes.find(p => p.projection.arm === arm)!; return {probe: p.projection.id, projectionSha256: p.projectionSha256, outputManifestHash: p.projection.outputManifestHash!};};
const contrast = (dir: string, id = "contrast-one") => ({v: 1, id, fingerprint: view(dir).transitions.fingerprint, arm: "candidate", outcome: "improved", basis: "actor-claim", observations: "Synthetic behavior changed", uncertainty: "No native producer proof", explanations: ["Synthetic task differences may explain it"], evidence: [ref(dir, "baseline"), ref(dir, "candidate")]});
function composition(dir: string, successorSha256: string | null = "9".repeat(64)) {const c = view(dir).transitions.contrasts[0]!; return {v: 1, id: "composition-one", fingerprint: view(dir).transitions.fingerprint, sections: [{section: "Synthetic checks", decision: "revise", contrasts: [{id: c.form.id, sha256: c.sha256}], reason: "Synthetic contrast-backed edit"}], successorSha256};}
const decision = (dir: string) => ({v: 1, id: "decision-one", fingerprint: view(dir).transitions.fingerprint, outcome: "baseline-kept", reason: "No independent real correctness evidence"});

export { source, definition, fixture, view, ref, contrast, composition, decision };
