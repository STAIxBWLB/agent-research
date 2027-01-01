import { sessionEnv, sessionHome } from "./session.ts";
import { AREV_INPUT_BYTES, convertArevReview, parseArevReceipt } from "./paper/arev-receipt.ts";
import { attemptAttestationStatus, attemptEligible } from "./exp/attempts.ts";
import { runnerBinding, setRunners } from "./exp/runner-attestation.ts";
import type { PaperDocument } from "./paper/document.ts";
import { colorFor, fillMessage, outputAscii, renderError, streamWidth } from "./cli-output.ts";
import {proposeLesson, decideLesson, checkLesson, listLessonCandidates} from "./harness/lesson-candidates.ts";
import type {SkillCheckOptions} from "./memory/skill-check.ts";
import {setHarnessStream, readHarnessStream, selectExperience, freezeExperience, checkExperience} from "./harness/experience.ts";
import {harnessRoundBinding, readHarnessRounds, type HarnessRound, setHarnessRound, showHarness, importHarnessFixture, recordHarnessTransition} from "./harness/rounds.ts";
import { readProvenance, compareLineage, attemptReuseView, type ProvenanceOptions, type ProvenancePage, type LineageComparison } from "./provenance.ts";
import { validateAutonomyMode, validatePhase, PHASES, ACCEPT_ARTIFACTS, resolveAutonomy, type AcceptArtifact, type Autonomy } from "./autonomy.ts";
import { copilotBinding, requireCopilotAccept } from "./copilot.ts";
import { addStudy, removeStudy, readRegistry } from "./console/registry.ts";
import { readWatchSnapshot, setWatch, runWatch, showWatch, recordWatchFailure, watchFailureClass, watchPerRun, type WatchSnapshot } from "./lit/watch.ts";
import { runSetup, type SetupMode } from "./setup.ts";
import { proposeSkill, decideSkill, listSkills, checkSkill } from "./memory/skills.ts";
import { rankLessons, type LessonRankOptions } from "./memory/lessons.ts";
import { createAmemClient } from "./memory/amem.ts";
import { previewArchive, exportArchive, type ArchivePreview, type ArchiveResult } from "./memory/archive.ts";
import { readRubric, setRubric } from "./rubric.ts";
import { recordJudge } from "./judge.ts";
import { addReview, resolveReview, reviewChecklist, reviewReadiness, reviewBinding, requireReviewReady } from "./paper/review.ts";
import { buildPaper } from "./paper/build.ts";
import { recordPaperRender, showPaperRender } from "./paper/render.ts";
import { checkRenderer, runRenderStep, setRenderer, showRenderer } from "./paper/renderer.ts";
import { checkPaper } from "./paper/check.ts";
import { setPaperPlan, showPaperPlan } from "./paper/plan.ts";
import { addAblation, showAblate, closeAblate } from "./exp/ablate.ts";
import { setFinalSeeds, finalGateBinding, requireFinalInputs, closeFinal, readClosedFinal, showPosthoc } from "./exp/final.ts";
import { addIdea, decideIdea, setCategories } from "./exp/ideas.ts";
import { ideaReport as foldIdeaReport } from "./exp/idea-report.ts";
import { showInvestigation, closeInvestigation, readClosedInvestigation } from "./exp/investigate.ts";
import { isInvestigationRun } from "./exp/reuse-runtime.ts";
import { calibrateSelection, type CalibrationOptions } from "./exp/calibrate.ts";
import { readSelection, setSelection } from "./exp/selection.ts";
import { createHubClient } from "./plan/hub.ts";
import { runPlan, type ControllerRuntime, type Observation, type StepNode } from "./plan/controller.ts";
import { resolveSnapshot } from "./exp/snapshot.ts";
import { GpuAdmissionDeferred, spawnRunner } from "./exp/executor.ts";
import { foldPlan, readPlanState, planGateBinding, prepareControl, type ControlRequest, type ControlResult } from "./plan/state.ts";
import { setPlan } from "./plan/definition.ts";
export { manifest } from "./manifest.ts";
import { streamStudy } from "./study-stream.ts";
import { exportBundle } from "./study-export.ts";
import { existsSync, utimesSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Http } from "./http.ts";
import { readScope, scopeSubquestions, scopeHash, selectedSources, setScope, taggedSubquestions } from "./scope.ts";
import { boundedText, commit, decideGate, gateState, GATES, initStudy, openStudy, readBytesBounded, readLedger, readTextBounded, requireGate, isHarnessGate, isDocumentGate, sha256, withLock, readPlanOwner, StudyLockBusyError, OptionValueError, type Actor, type Binder, type GateName, type Study, STUDY_BYTES } from "./study.ts";
import { arxivIdFromDoi, candidatesFile, includedHash, isVerified, loadCandidates, mergeCandidates, mergeExactCandidate, normalizeIsbn, normDoi, normArxiv, sameWork, verifySubject, type Candidate } from "./lit/candidates.ts";
import { litQueries, nextSearchId, validateIntent } from "./lit/queries.ts";
import { flowMarkdown, litFlow, litFlowBySq } from "./lit/flow.ts";
import { addDatasetItems, freezeDataset, listDatasets, showDataset } from "./dataset.ts";
import { DEFAULT_SEARCH_LIMIT, KCI_KEY_HELP, lookupIsbn, searchSource, SOURCES, type SearchSource, type SourceName } from "./lit/sources.ts";
import { ARXIV_NEW, ARXIV_OLD, DOI, lookupIdentifier, REGISTRY_HOST, verifyCandidates } from "./lit/verify.ts";
import { assignCitekeys, citationLabel, corporateAuthor, renderBib } from "./lit/bibtex.ts";
import { DocumentFetchError } from "./lit/document-fetch.ts";
import { addSurveyEvidence, isSurveyEvidenceKey, loadSurveyEvidence, requireSurveyEvidence } from "./paper/survey-evidence.ts";
import { documentBinding, documentDecisions, documentDeclaration, referenceEligibility } from "./lit/documents.ts";
import { checkCitations, citationOccurrences } from "./lit/cite.ts";
export { cardReport } from "./lit/card-report.ts";
import { cardPath, cardWriteFiles, countCards, readCard, validateCard } from "./lit/cards.ts";
import { createVaultClient, exportCards, exportDeadline, exportRefs, importCards, listCards, previewCardExport, previewRefExport } from "./memory/vault-cards.ts";
import { designBinding, protocolHash, readDesign, readProtocol, setProtocol } from "./exp/protocol.ts";
import { requireExperiment } from "./study.ts";
import { checkExecutor, checkExecutorReport, setExecutor, readExecutor, hashExecutorInput, type InputManifest } from "./exp/executor.ts";
import { cancelAttempt, listAttempts, listAttemptSummaries, reconcileAttempts, runAttempt, showAttempt, type AttemptContext, type AttemptListOptions, type AttemptOptions } from "./exp/attempts.ts";
import { readAttemptLogs, type LogOptions } from "./exp/logs.ts";
import { retainedOperation, type RetainedRef, type RetentionResult } from "./exp/retention.ts";
import { assertStudyReadLock, onlyKeys, plain, prepareCommit, type PendingEvent } from "./study.ts";

export type ExperimentRuntime = Omit<AttemptContext, "actor">;
export interface Ctx extends ExperimentRuntime { actor: Actor; http: Http; signal?: AbortSignal }
const MAX_IDS = 200, DRAFT_BYTES = 2 * 1024 * 1024, BIB_BYTES = 16 * 1024 * 1024;

export function binder(dir: string, rounds?: readonly HarnessRound[]): Binder {
  let harness = rounds === undefined ? undefined : new Map(rounds.map(round => [round.id, harnessRoundBinding(round)]));
  const harnessHash = (id: string) => {
    harness ??= new Map(readHarnessRounds(dir).map(round => [round.id, harnessRoundBinding(round)]));
    return harness.get(id);
  };
  let documents: Map<string, string | undefined> | undefined;
  const documentHash = (id: string) => {
    documents ??= new Map(loadCandidates(dir).filter(c => c.document).map(c => [c.id, documentBinding(c.document)]));
    return documents.get(id);
  };
  return gate => isDocumentGate(gate) ? documentHash(gate) : isHarnessGate(gate) ? harnessHash(gate.slice(8)) : gate.startsWith("accept:") ? copilotBinding(dir, gate.slice(7) as AcceptArtifact) : gate === "review" ? reviewBinding(dir) : gate === "final" ? finalGateBinding(dir) : gate.startsWith("plan:") ? planGateBinding(readPlanState(dir, readLedger(dir)), gate) : gate === "scope" ? scopeHash(dir) : gate === "design" ? designBinding(dir) : gate === "runners" ? runnerBinding(dir) : includedHash(loadCandidates(dir));
}
function gateName(value: string): GateName {
  if (value !== "runners" && !GATES.includes(value as GateName) && !ACCEPT_ARTIFACTS.some(artifact => value === `accept:${artifact}`) && !value.startsWith("plan:") && !isHarnessGate(value) && !isDocumentGate(value)) throw new Error("unknown gate: unsupported name; run ares gate list <dir> and choose a listed gate before approval or rejection");
  return value as GateName;
}
function ids(values: string[]): string[] {
  if (!values.length) throw new Error("at least one candidate id required");
  if (values.length > MAX_IDS) throw new Error(`at most ${MAX_IDS} ids per call`);
  return [...new Set(values.map(v => boundedText(v, "id", 300)))];
}
function find(list: Candidate[], id: string): Candidate {
  const c = list.find(x => x.id === id);
  if (!c) throw new Error(`unknown candidate: ${id}`);
  return c;
}

export function init(dir: string, options: { question: string; mode?: string; autonomy?: string }, ctx: Pick<Ctx, "actor">) {
  const study = initStudy(dir, options, ctx.actor);
  return { created: resolve(dir), study };
}

export function autonomyShow(dirArg: string) {
  const { study } = openStudy(dirArg), policy = study.autonomy;
  const effective = Object.fromEntries(PHASES.map(phase => [phase, typeof policy === "string" ? policy : policy.phases[phase] ?? policy.default]));
  return { autonomy: policy, effective };
}
export async function autonomySet(dirArg: string, rawMode: string, rawPhase: string | undefined, ctx: Pick<Ctx, "actor">) {
  const mode = validateAutonomyMode(rawMode), phase = rawPhase === undefined ? undefined : validatePhase(rawPhase);
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => {
    const { study } = openStudy(dir), from = study.autonomy;
    const to: Autonomy = phase !== undefined ? { default: typeof from === "string" ? from : from.default, phases: { ...(typeof from === "string" ? {} : from.phases), [phase]: mode } }
      : typeof from === "string" ? mode : { default: mode, phases: { ...from.phases } };
    const v = study.v === 2 || typeof to !== "string" || to === "copilot" || to === "step" ? 2 : 1;
    commit(dir, [[join(dir, "study.json"), JSON.stringify({ ...study, v, autonomy: to }, null, 2) + "\n", STUDY_BYTES]], [{ actor: ctx.actor, type: "autonomy.set", data: { from, to, phase: phase ?? null } }]);
    return autonomyShow(dir);
  });
}

export async function protocol(dirArg: string, raw: unknown, ctx: Ctx) {
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => {
    const value = setProtocol(dir, raw, ctx.actor);
    return { protocol: value, protocolHash: protocolHash(value), gate: gateState("design", readLedger(dir), binder(dir)) };
  });
}
export async function executorSet(dirArg: string, raw: unknown, ctx: Ctx) {
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => setExecutor(dir, raw, ctx.actor));
}
/** Read only configured executor-host inputs; no paths or bodies are recorded in the study. */
export async function executorInputsHash(dirArg: string, path: string, ctx: Ctx): Promise<InputManifest> {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  const executor = readExecutor(dir);
  if (!executor) throw new Error("executor: not configured; run ares executor set <dir> --kind local|ssh [--host ALIAS] --workdir PATH");
  return hashExecutorInput(executor, path, ctx.runner);
}
export const executorCheckReport = (dir: string, ctx: Ctx, run?: "final") => checkExecutorReport(dir, ctx.runner, run);
export const executorCheck = (dir: string, ctx: Ctx, run?: "final") => checkExecutor(dir, ctx.runner, run);

function retentionRefs(raw: unknown): RetainedRef[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 500) throw new Error("retention refs: select 1..500 explicit retained references");
  const seen = new Set<string>();
  return raw.map(value => {
    if (!plain(value)) throw new Error("retention refs: each reference must be an object");
    onlyKeys(value, ["attemptId", "stage", "sha256"], "retention reference");
    if (typeof value.attemptId !== "string" || !/^[a-f0-9]{16}$/.test(value.attemptId) || typeof value.stage !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/.test(value.stage) || ["constructor", "prototype", "__proto__"].includes(value.stage) || typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256)) throw new Error("retention reference: invalid attempt, stage or manifest digest; use identities from retention inspect");
    const key = `${value.attemptId}/${value.stage}`;
    if (seen.has(key)) throw new Error("retention refs: duplicate source; select each attempt/stage once");
    seen.add(key);
    return { attemptId: value.attemptId, stage: value.stage, sha256: value.sha256 };
  });
}
function retentionExecutor(dirArg: string) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  const executor = readExecutor(dir);
  if (!executor) throw new Error("executor: not configured; configure an executor before retention inspect or prune");
  return { dir, study, executor };
}
/** Read-only study operation; the executor serializes inventory with producer/consumer/prune state. */
export async function retentionInspect(dirArg: string, ctx: Pick<Ctx, "runner">, options: { offset?: number; limit?: number } = {}): Promise<RetentionResult> {
  if (!plain(options)) throw new Error("retention inspect: options object required");
  onlyKeys(options, ["offset", "limit"], "retention inspect");
  if (options.offset !== undefined && (!Number.isSafeInteger(options.offset) || options.offset < 0 || options.offset > 16_000_000) || options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 500)) throw new Error("retention inspect: use offset 0..16000000 and limit 1..500");
  const { study, executor } = retentionExecutor(dirArg);
  return retainedOperation(executor, { op: "inspect", studyId: study.id, ...options }, ctx.runner ?? spawnRunner);
}
/** Preview has no local receipt. Confirmation checks current policy and records only a validated disposal. */
export async function retentionPrune(dirArg: string, options: { refs: RetainedRef[]; fingerprint?: string }, ctx: Ctx): Promise<RetentionResult> {
  if (!plain(options)) throw new Error("retention prune: options object required");
  onlyKeys(options, ["refs", "fingerprint"], "retention prune");
  const refs = retentionRefs(options.refs), fingerprint = options.fingerprint;
  if (fingerprint !== undefined && (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint))) throw new Error("retention prune: invalid fingerprint; preview the exact references before confirming");
  const initial = retentionExecutor(dirArg);
  const request = { op: "prune" as const, studyId: initial.study.id, refs, ...(fingerprint === undefined ? {} : { fingerprint }) };
  const checked = async (executor: typeof initial.executor) => {
    const result = await retainedOperation(executor, request, ctx.runner ?? spawnRunner);
    if (typeof result.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(result.fingerprint) || result.pruned !== (fingerprint === undefined ? 0 : refs.length) || (fingerprint !== undefined && result.fingerprint !== fingerprint)) throw new Error("retention prune: invalid executor receipt; inspect authoritative tombstones before retrying");
    return { op: "prune" as const, fingerprint: result.fingerprint, pruned: result.pruned };
  };
  if (fingerprint === undefined) return checked(initial.executor);
  return withLock(initial.dir, async lock => {
    const { dir, study, executor } = retentionExecutor(initial.dir);
    requireCopilotAccept(dir, "hypotheses");
    const binding = designBinding(dir), approval = requireGate(dir, study, "design", binder(dir));
    const event: PendingEvent = { actor: ctx.actor, type: "retention.pruned", data: { fingerprint, refsSha256: sha256(JSON.stringify(refs)), count: refs.length, refs: refs.map(ref => [ref.attemptId, ref.stage, ref.sha256]) } };
    prepareCommit(dir, [], [...approval, event]);
    assertStudyReadLock(dir, lock);
    const result = await checked(executor);
    // Executor tombstones are authoritative across a crash before this local audit receipt.
    assertStudyReadLock(dir, lock);
    if (designBinding(dir) !== binding) throw new Error("retention prune: design changed during disposal; inspect authoritative tombstones before retrying");
    commit(dir, [], [...approval, event]);
    return result;
  });
}

export const harnessStreamSet = (dir: string, raw: unknown, ctx: Ctx) => withLock(dir, () => setHarnessStream(dir, raw, ctx.actor));
export const harnessStreamShow = (dir: string) => readHarnessStream(dir);
export const experienceSelect = (dir: string, raw: unknown, ctx: Pick<Ctx, "runner" | "now">, env: NodeJS.ProcessEnv = sessionEnv()) => selectExperience(dir, raw, {...ctx, env});
export const experienceFreeze = (dir: string, raw: unknown, ctx: Ctx, env: NodeJS.ProcessEnv = sessionEnv()) => withLock(dir, lock => freezeExperience(dir, raw, ctx.actor, {...ctx, env, lock}));
export const experienceCheck = (dir: string, round: string, identity: {model: string; runtime: string; toolsetSha256?: string}, ctx: Pick<Ctx, "runner" | "now">, env: NodeJS.ProcessEnv = sessionEnv()) => checkExperience(dir, round, identity, {...ctx, env});
export const harnessSet = (dir: string, raw: unknown, ctx: Ctx) => withLock(dir, () => setHarnessRound(dir, raw, ctx.actor));
export const harnessContrast = (dir: string, round: string, raw: unknown, ctx: Ctx) => withLock(dir, () => recordHarnessTransition(dir, round, "contrast", raw, ctx.actor));
export const harnessCompose = (dir: string, round: string, raw: unknown, ctx: Ctx) => withLock(dir, () => recordHarnessTransition(dir, round, "composition", raw, ctx.actor));
export const harnessClose = (dir: string, round: string, raw: unknown, confirm: string | undefined, ctx: Ctx) => withLock(dir, () => recordHarnessTransition(dir, round, "closure", raw, ctx.actor, confirm));
export const harnessAdopt = (dir: string, round: string, raw: unknown, confirm: string | undefined, ctx: Ctx) => withLock(dir, () => recordHarnessTransition(dir, round, "adoption", raw, ctx.actor, confirm));
export const harnessShow = (dir: string, round?: string) => showHarness(dir, round);
export const harnessImport = (dir: string, round: string, raw: unknown, ctx: Ctx) => withLock(dir, () => importHarnessFixture(dir, round, raw, ctx.actor));
export async function attemptRun(dir: string, options: AttemptOptions, ctx: Ctx) {
  if (options.reuse !== undefined && options.reuse !== "off" && options.reuse !== "eligible") throw new Error("attempt reuse: off or eligible required; select --reuse off|eligible (MCP reuse) and retry");
  if (options.forceFresh !== undefined && typeof options.forceFresh !== "boolean") throw new Error("attempt forceFresh: boolean required; set forceFresh to true/false or use --force-fresh, then retry");
  const protocol = options.reuse === "eligible" ? readProtocol(dir) : undefined;
  const selection = protocol ? readSelection(dir, protocol) : undefined;
  const warnings = options.reuse === "eligible" && !isInvestigationRun(options.run ?? "main", selection)
    ? [{ code: "outside-investigation", cause: "not an investigation run", nextStep: "declare the selection run, or drop --reuse" }] : undefined;
  let result;
  try { result = await runAttempt(dir, options, ctx); }
  catch (error) { if (error instanceof GpuAdmissionDeferred) result = error.result; else throw error; }
  return warnings ? { ...result, warnings } : result;
}
export async function runnersSet(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => {
    setRunners(dir, raw, ctx.actor);
    return gateState("runners", readLedger(dir), binder(dir));
  });
}
export const attemptList = (dir: string, options: AttemptListOptions = {}) => listAttemptSummaries(dir, options);
export const attemptShow = (dir: string, id: string) => {
  const record = showAttempt(dir, id);
  const attempt = record.hubAttempt || record.executor.requireAttestation
    ? { ...record, attestationKeyStatus: attemptAttestationStatus(dir, record), eligible: attemptEligible(record) } : record;
  if (attempt.v !== 3) return attempt;
  const reuseView = attemptReuseView(attempt, readLedger(dir));
  return reuseView === undefined ? attempt : {...attempt, reuseView};
};
export const attemptCancel = (dir: string, id: string, reason: string | undefined, ctx: Ctx) => cancelAttempt(dir, id, reason, ctx);
export const attemptReconcile = (dir: string, ctx: Ctx) => reconcileAttempts(dir, ctx);
export const attemptLogs = (dir: string, id: string, options: LogOptions, ctx: Ctx) => readAttemptLogs(dir, id, options, ctx.runner);

export function status(dirArg: string) {
  const { dir, study } = openStudy(dirArg), events = readLedger(dir), list = loadCandidates(dir), bind = binder(dir);
  const eligible = referenceEligibility(events);
  const bibPath = join(dir, "refs", "references.bib");
  const count = (s: Candidate["status"]) => list.filter(c => c.status === s).length;
  const included = list.filter(c => c.status === "included");
  return {
    study: dir, question: study.question, mode: study.mode, autonomy: study.autonomy,
    scope: { set: scopeHash(dir) !== undefined },
    gates: GATES.filter(g => (g !== "design" && g !== "final") || study.mode === "experiment").map(g => gateState(g, events, bind)),
    literature: {
      candidates: list.length, new: count("new"), included: included.length, excluded: count("excluded"),
      verified: included.filter(isVerified).length, unverified: included.filter(c => !eligible(c)).length,
      ...(included.some(c => c.document) ? { documentVerified: included.filter(c => c.document && eligible(c)).length } : {}),
      cards: countCards(dir),
    },
    bib: existsSync(bibPath) ? { path: bibPath, sha256: sha256(readBytesBounded(bibPath, BIB_BYTES)) } : null,
    events: events.length,
  };
}

export const studyStream = streamStudy;
export const studyExport = (dir: string, options: { bundle: string; list?: boolean }) => exportBundle(dir, options);

export async function scope(dirArg: string, raw: unknown, ctx: Ctx) {
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => {
    const result = setScope(dir, raw, ctx.actor);
    const configuredS2 = result.scope.defaultSources?.includes("s2") || Object.values(result.scope.subquestionSources ?? {}).some(sources => sources.includes("s2"));
    const warnings = configuredS2 && !ctx.http.env.S2_API_KEY?.trim() ? [{ code: "missing-source-key", source: "s2", cause: "Semantic Scholar uses a shared unauthenticated rate limit", nextStep: "set S2_API_KEY or choose different scope sources" }] : [];
    return { ...result, gate: gateState("scope", readLedger(dir), binder(dir)), ...(warnings.length ? { warnings } : {}) };
  });
}

function screenPrecheck(dir: string, candidates: Candidate[], eligible: (candidate: Candidate) => boolean) {
  const included = candidates.filter(candidate => candidate.status === "included");
  const unverified = included.filter(candidate => !eligible(candidate)).map(candidate => candidate.id);
  const missingCards = included.filter(candidate => {
    try { return !readCard(dir, candidate.id); }
    catch { return true; }
  }).map(candidate => candidate.id);
  return { unverified: unverified.slice(0, 100), missingCards: missingCards.slice(0, 100),
    unverifiedCount: unverified.length, missingCardsCount: missingCards.length };
}

export function gateList(dirArg: string) {
  const { dir, study } = openStudy(dirArg), events = readLedger(dir);
  const harness = study.mode === "experiment" ? readHarnessRounds(dir, events) : [], bind = binder(dir, harness);
  const plan = foldPlan(events);
  const accepts = ACCEPT_ARTIFACTS.filter(artifact => resolveAutonomy(study.autonomy, `accept:${artifact}`) === "copilot").map(artifact => `accept:${artifact}` as GateName);
  const gates: GateName[] = [...accepts, ...(study.mode === "experiment" && bind("runners") ? ["runners" as const] : []), ...GATES.filter(g => (g !== "design" && g !== "final") || study.mode === "experiment"), ...(plan?.nodes.filter(n => n.kind === "gate").map(n => `plan:${n.id}` as GateName) ?? []), ...harness.map(round => `harness:${round.id}` as GateName)];
  const candidates = loadCandidates(dir), decisions = documentDecisions(events);
  const eligible = referenceEligibility(events, decisions);
  for (const c of candidates) if (c.document && isDocumentGate(c.id)) gates.push(c.id);
  return gates.map(g => {
    const decision = decisions.get(g);
    return { ...gateState(g, isDocumentGate(g) ? (decision ? [decision] : []) : events, bind),
      ...(g === "screen" ? { precheck: screenPrecheck(dir, candidates, eligible) } : {}) };
  });
}

export async function gateDecide(dirArg: string, gate: string, decision: "approve" | "reject", reason: string | undefined, ctx: Ctx, guard?: () => void, requireAttestedFamily = false) {
  if (requireAttestedFamily && (gate !== "review" || decision !== "approve")) throw new Error("attested-family check only applies to review approval; use ares gate approve <dir> review --require-attested-family");
  const { dir, study } = openStudy(dirArg), name = gateName(gate), why = reason === undefined ? undefined : boundedText(reason, "--reason", 500);
  if (name === "design" || name === "final" || name === "runners" || isHarnessGate(name)) requireExperiment(study);
  return withLock(dir, () => {
    guard?.();
    if (name === "final") requireFinalInputs(dir);
    if (name === "review" && decision === "approve") requireReviewReady(dir, requireAttestedFamily);
    if (name.startsWith("plan:") && !readPlanState(dir, readLedger(dir)).definition.nodes.some(n => n.id === name.slice(5) && n.kind === "gate")) throw new Error(`gate ${name}: no gate node ${name.slice(5)} in the plan; run ares gate list and select an existing gate`);
    return decideGate(dir, name, decision, ctx.actor, binder(dir), why);
  });
}

function checkSearchOptions(options: { source?: string; limit?: number; yearFrom?: number; intent?: string }) {
  const intent = options.intent === undefined ? undefined : validateIntent(options.intent);
  const source = options.source;
  if (source !== undefined && source !== "all" && source !== "kci" && !SOURCES.includes(source as SourceName)) throw new OptionValueError("--source: openalex, s2, arxiv, kci or all");
  const limit = options.limit ?? DEFAULT_SEARCH_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new OptionValueError("--limit: 1..50");
  if (options.yearFrom !== undefined && (!Number.isSafeInteger(options.yearFrom) || options.yearFrom < 1000 || options.yearFrom > 2100)) throw new OptionValueError("--year-from: year 1000..2100");
  return { intent, source, limit };
}
export async function search(dirArg: string, query: string, options: { source?: string; limit?: number; yearFrom?: number; intent?: string }, ctx: Ctx) {
  checkSearchOptions(options); // before the study is read, so a bad option is always a usage error
  const { dir } = openStudy(dirArg); return withLock(dir, () => searchLocked(dir, query, options, ctx));
}
async function searchLocked(dirArg: string, query: string, options: { source?: string; limit?: number; yearFrom?: number; intent?: string }, ctx: Ctx, retryRateLimits = true) {
  const { dir, study } = openStudy(dirArg), q = boundedText(query, "query", 500);
  const { intent, source, limit } = checkSearchOptions(options);
  if (source === "kci" && !ctx.http.env.KCI_API_KEY?.trim()) throw new Error(`--source kci: ${KCI_KEY_HELP}`);
  const sc = readScope(dir);
  if (!sc) throw new Error("gate scope: no scope yet (run ares scope)");
  const yearFrom = options.yearFrom ?? sc.yearFrom;
  if (yearFrom !== undefined && sc.yearTo !== undefined && yearFrom > sc.yearTo) throw new Error(`--year-from: after the scope's yearTo ${sc.yearTo}`);
  const approval = requireGate(dir, study, "scope", binder(dir));
  const names = selectedSources(sc, q, source as SearchSource | "all" | undefined);
  const retry = retryRateLimits ? { now: ctx.now ?? Date.now, sleep: ctx.sleep ?? (async (ms: number) => { await new Promise(resolve => setTimeout(resolve, ms)); }) } : undefined;
  const results = [];
  for (const name of names) results.push(await searchSource(ctx.http, name, q, { limit, ...(retry ? { retry } : {}), ...(yearFrom !== undefined ? { yearFrom } : {}), ...(sc.yearTo !== undefined ? { yearTo: sc.yearTo } : {}) }));
  const list = loadCandidates(dir), counts = mergeCandidates(list, results.flatMap(r => r.records), sc.maxCandidates, undefined, nextSearchId(readLedger(dir)));
  const sources = results.map(r => ({ source: r.source, ok: r.ok, state: r.ok ? "ran" as const : "skipped" as const, attempts: r.attempts ?? 1, returned: r.records.length,
    ...(r.error ? { error: r.error } : {}), ...(r.warning ? { warning: r.warning } : {}) }));
  const warnings = sources.flatMap(row => row.warning ? [{ code: row.warning, source: row.source, cause: row.error ?? row.source,
    nextStep: `retry later with ares lit search <dir> <query> --source ${row.source}` }] : []);
  // A search where every source failed is recorded but is not a success, so it approves nothing.
  const answered = sources.some(r => r.ok);
  // Intent and year-from are added only when given, so a search without them keeps the earlier event shape.
  commit(dir, [candidatesFile(dir, list)], [...(answered ? approval : []), { actor: ctx.actor, type: "lit.search", data: { query: q, ...(intent ? { intent } : {}), ...(options.yearFrom !== undefined ? { yearFrom: options.yearFrom } : {}), sources, ...counts } }]);
  return { query: q, ...(intent ? { intent } : {}), sources, ...counts, candidates: list.length, ...(warnings.length ? { warnings } : {}) };

}

export async function litAdd(dirArg: string, options: { doi?: string; arxiv?: string; isbn?: string }, ctx: Ctx) {
  const fields = Object.entries(options);
  const entry = fields[0];
  if (fields.length !== 1 || !entry || !["doi", "arxiv", "isbn"].includes(entry[0]))
    throw new Error("lit add: expected one identifier; pass exactly one of --doi, --arxiv or --isbn");
  const [requestedKind, raw] = entry as ["doi" | "arxiv" | "isbn", string];
  const input = boundedText(raw, `lit add --${requestedKind}`, 500);
  const doi = requestedKind === "doi" ? normDoi(input) : undefined;
  const arxiv = arxivIdFromDoi(doi);
  const kind = arxiv ? "arxiv" : requestedKind;
  const identifier = arxiv ?? (kind === "doi" ? doi : kind === "arxiv" ? normArxiv(input) : normalizeIsbn(input));
  if (!identifier || (kind === "doi" && !DOI.test(identifier)) || (kind === "arxiv" && !ARXIV_NEW.test(identifier) && !ARXIV_OLD.test(identifier)))
    throw new Error(`lit add --${requestedKind}: invalid identifier; pass a valid ${requestedKind} to ares lit add`);
  const { dir, study } = openStudy(dirArg);
  return withLock(dir, async () => {
    const approval = requireGate(dir, study, "scope", binder(dir));
    const scope = readScope(dir)!;
    let metadata;
    if (kind === "isbn") metadata = await lookupIsbn(ctx.http, identifier);
    else {
      const lookup = await lookupIdentifier(ctx.http, kind, identifier);
      const via = lookup.via ?? (kind === "doi" ? "crossref" : "arxiv");
      if (!lookup.registry) {
        const host = REGISTRY_HOST[via];
        const detail = lookup.exists === "no" ? `${host}: no record (${kind === "arxiv" ? 200 : 404})` : lookup.error ?? `${host}: lookup failed`;
        throw new Error(`${detail}; check the identifier or registry and retry ares lit add`);
      }
      metadata = { ...lookup.registry, source: via };
    }
    const list = loadCandidates(dir), result = mergeExactCandidate(list, metadata, kind, identifier, scope.maxCandidates);
    const data = { kind, identifier, ...result, via: metadata.source };
    commit(dir, [candidatesFile(dir, list)], [...approval, { actor: ctx.actor, type: "lit.add", data }]);
    return data;
  });
}

export async function litDocumentAdd(dirArg: string, input: unknown, ctx: Ctx) {
  const declaration = documentDeclaration(input), id = `document:${sha256(declaration.url)}`;
  const { dir, study } = openStudy(dirArg);
  return withLock(dir, () => {
    const approval = requireGate(dir, study, "scope", binder(dir));
    const all = loadCandidates(dir), index = all.findIndex(c => c.id === id);
    if (index < 0 && all.length >= readScope(dir)!.maxCandidates)
      throw new Error("document intake exceeds the scope candidate limit; raise maxCandidates in ares scope");
    const previous = all[index];
    const candidate: Candidate = {
      ...(previous ?? { id, sources: ["document"], status: "new", addedAt: new Date().toISOString() }),
      title: declaration.title, year: declaration.year, url: declaration.url,
      authors: [declaration.publisher], corporateAuthor: declaration.publisher,
      document: { ...declaration, ...(previous?.document?.pin ? { pin: previous.document.pin } : {}), ...(previous?.document?.check ? { check: previous.document.check } : {}), ...(previous?.document?.accessedAt ? { accessedAt: previous.document.accessedAt } : {}) },
    };
    if (index < 0) all.push(candidate); else all[index] = candidate;
    commit(dir, [candidatesFile(dir, all)], [...approval, { actor: ctx.actor, type: "lit.document.declared", data: { id, declarationSha256: sha256(JSON.stringify(declaration)) } }]);
    return { id, added: index < 0 };
  });
}

export const queries = (dir: string) => litQueries(dir);
export const flowMarkdownView = (dir: string) => ({ markdown: flowMarkdown(dir) });
export const litFlowView = (dir: string) => litFlow(dir);
export function flow(dir: string, format: "json" | "markdown" = "json", by?: "sq") {
  if (by === "sq" && format === "markdown") throw new Error("lit flow: --by sq cannot be combined with --markdown; use --json or the human view");
  return by === "sq" ? litFlowBySq(dir) : format === "markdown" ? flowMarkdownView(dir) : litFlow(dir);
}
function checkListLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new OptionValueError("--limit: 1..500");
  return limit;
}
export function list(dirArg: string, options: { status?: string; limit?: number }) {
  const limit = checkListLimit(options.limit ?? 50);
  if (options.status !== undefined && !["new", "included", "excluded"].includes(options.status)) throw new OptionValueError("--status: new, included or excluded");
  const { dir } = openStudy(dirArg);
  const all = loadCandidates(dir).filter(c => !options.status || c.status === options.status);
  const verified = referenceEligibility(readLedger(dir));
  const questions = all.some(c => c.sq?.length) ? scopeSubquestions(readScope(dir)) : [];
  const tags = (candidate: Candidate) => {
    if (!Array.isArray(candidate.sq)) return {};
    const sq = taggedSubquestions(questions, candidate.sq).map(tag => tag.id);
    const staleSq = candidate.sq.filter(tag => !questions.some(q => q.id === tag.id && q.sha256 === tag.sha256))
      .map(tag => ({ id: tag.id, stale: true as const }));
    return { sq, ...(staleSq.length ? { staleSq } : {}) };
  };
  return {
    total: all.length,
    candidates: all.slice(0, limit).map(c => ({
      id: c.id, title: c.title, authors: c.authors.slice(0, 5), citationLabel: citationLabel(c), ...(corporateAuthor(c) ? { corporateAuthor: corporateAuthor(c) } : {}), ...(c.isbn ? { isbn: c.isbn } : {}), ...tags(c), year: c.year, venue: c.venue, sources: c.sources, status: c.status,
      ...(c.reason ? { reason: c.reason } : {}), ...(c.citekey ? { citekey: c.citekey } : {}), ...(c.duplicates?.length ? { duplicates: c.duplicates } : {}),
      verified: isVerified(c), ...(c.document ? { document: c.document, verificationGrade: verified(c) ? "document" : null } : {}), ...(c.verify ? { verify: { syntax: c.verify.syntax, exists: c.verify.exists, match: c.verify.match, ...(c.verify.via === undefined ? {} : { via: c.verify.via }), ...(c.verify.reason === undefined ? {} : { reason: c.verify.reason }) } } : {}),
      ...(c.abstract ? { abstract: c.abstract.slice(0, 600) } : {}),
    })),
  };
}

export async function screen(dirArg: string, values: string[], decision: "include" | "exclude", reason: string | undefined, ctx: Ctx, guard?: () => void, code?: string, sq?: string[]) {
  const { dir, study } = openStudy(dirArg), wanted = ids(values), why = reason === undefined ? undefined : boundedText(reason, "--reason", 500);
  if (sq !== undefined && decision !== "include") throw new Error("lit screen: --sq requires --include; omit tags when excluding");
  if (sq !== undefined && (!Array.isArray(sq) || !sq.length || sq.length > 30 || new Set(sq).size !== sq.length || !sq.every(id => /^SQ[1-9][0-9]?$/.test(id))))
    throw new Error("lit screen: invalid --sq list; pass distinct scope IDs such as SQ1,SQ2");
  if (code !== undefined && decision !== "exclude") throw new Error("lit screen: --code applies only with --exclude; drop --code or exclude instead");
  return withLock(dir, () => {
    guard?.();
    if (code !== undefined) {
      const declared = readScope(dir)?.exclusionCodes ?? [];
      if (!declared.some(item => item.code === code)) throw new Error(`lit screen: unknown exclusion code ${JSON.stringify(code).slice(0, 40)}; declare it in scope.json exclusionCodes (${declared.length ? declared.map(item => item.code).join(", ") : "none declared"}) and rerun ares scope, or omit --code`);
    }
    const questions = sq === undefined ? undefined : scopeSubquestions(readScope(dir));
    const tags = sq?.map(id => {
      const question = questions?.find(item => item.id === id);
      if (!question) throw new Error(`lit screen: unknown subquestion ${id}; use an SQ ID from the current scope subquestions`);
      return { id, sha256: question.sha256 };
    });
    let cleared = false;
    const all = loadCandidates(dir), at = new Date().toISOString(), status = decision === "include" ? "included" : "excluded";
    for (const id of wanted) find(all, id);
    const approval = requireGate(dir, study, "scope", binder(dir));
    for (const id of wanted) {
      const c = find(all, id);
      c.status = status; c.decidedBy = ctx.actor; c.decidedAt = at;
      if (why) c.reason = why; else delete c.reason;
      if (code !== undefined) c.exclusionCode = code; else delete c.exclusionCode;
      if (tags) c.sq = tags;
      else if (decision === "exclude" && c.sq !== undefined) { delete c.sq; cleared = true; }
    }
    commit(dir, [candidatesFile(dir, all)], [...approval, { actor: ctx.actor, type: "lit.screen", data: { ids: wanted, decision, ...(why ? { reason: why } : {}), ...(code !== undefined ? { code } : {}), ...(tags || cleared ? { sq: tags ?? [] } : {}) } }]);
    return { decision, ids: wanted, gate: gateState("screen", readLedger(dir), binder(dir)) };
  });
}

export async function card(dirArg: string, id: string, raw: unknown, ctx: Ctx, reason?: string) {
  const { dir, study } = openStudy(dirArg), value = validateCard(raw);
  const why = reason === undefined ? undefined : boundedText(reason, "--reason", 500);
  return withLock(dir, () => {
    const c = find(loadCandidates(dir), id);
    if (c.status !== "included") throw new Error(`${id}: cards are recorded for included candidates only`);
    const approval = requireGate(dir, study, "scope", binder(dir));
    const path = cardPath(dir, id), text = JSON.stringify({ id, ...value }, null, 2) + "\n";
    const { files, previousSha256 } = cardWriteFiles(dir, id, text, why);
    commit(dir, files, [...approval, { actor: ctx.actor, type: "lit.card", data: { id, sha256: sha256(text), ...(previousSha256 ? { previousSha256, reason: why } : {}) } }]);
    return { id, path };
  });
}

/** Read-only without --confirm; with the current fingerprint, writes each card to its vault reference note. Needs the scope gate. */
export async function cardExport(dirArg: string, ids: string[], options: { vault: string; confirm?: string; modelFamily?: string }, ctx: Pick<Ctx, "actor" | "runner">, env: NodeJS.ProcessEnv = sessionEnv()) {
  const { dir, study } = openStudy(dirArg);
  if (options.confirm === undefined) { const { payloads: _p, ...preview } = previewCardExport(dir, options.vault, ids, options.modelFamily); return { ...preview, wouldWrite: true }; }
  const client = createVaultClient(options.vault, dir, ctx.runner, env);
  return exportCards(dir, options.vault, ids, options.confirm, ctx.actor, client, () => requireGate(dir, study, "scope", binder(dir)), options.modelFamily);
}
/** Copies cards from vault reference notes for included, identifier-verified candidates; needs the scope gate and never changes verification, screening or other gates. */
/** Read-only without --confirm; with the current fingerprint, creates missing vault reference notes (and, with --with-cards, adds own cards). Needs the screen gate. */
export async function exportReferences(dirArg: string, ids: string[], options: { vault: string; withCards?: boolean; confirm?: string }, ctx: Pick<Ctx, "actor" | "runner">, env: NodeJS.ProcessEnv = sessionEnv()) {
  const { dir, study } = openStudy(dirArg), withCards = options.withCards === true;
  const client = createVaultClient(options.vault, dir, ctx.runner, env, options.confirm === undefined ? undefined : exportDeadline());
  if (options.confirm === undefined) return previewRefExport(dir, options.vault, ids, withCards, client);
  return exportRefs(dir, options.vault, ids, withCards, options.confirm, ctx.actor, client, () => requireGate(dir, study, "screen", binder(dir)));
}
export async function cardImport(dirArg: string, ids: string[], options: { vault: string }, ctx: Pick<Ctx, "actor" | "runner">, env: NodeJS.ProcessEnv = sessionEnv()) {
  const { dir, study } = openStudy(dirArg), client = createVaultClient(options.vault, dir, ctx.runner, env);
  return importCards(dir, options.vault, ids, ctx.actor, client, () => requireGate(dir, study, "scope", binder(dir)));
}
export const cardList = (dir: string) => listCards(dir);

/**
 * Without ids: included candidates never checked, checked against other identifiers, or left unknown, up to 200.
 * Final results (no identifier, not found, title or year mismatch) are skipped so the batch always advances;
 * re-check one by naming its id.
 */
export async function verify(dirArg: string, values: string[], ctx: Ctx) {
  const { dir, study } = openStudy(dirArg), wanted = values.length ? ids(values) : undefined;
  return withLock(dir, async () => {
    const all = loadCandidates(dir);
    const open = (c: Candidate) => c.document ? !c.document.check || c.document.check.state === "unknown" : !c.verify || c.verify.subject !== verifySubject(c) || (c.verify.syntax === "ok" && c.verify.exists === "unknown");
    const pending = wanted ? wanted.map(id => find(all, id)) : all.filter(c => c.status === "included" && !isVerified(c) && open(c));
    const approval = requireGate(dir, study, "scope", binder(dir));
    // Bound document lookup time while the study lock is held.
    let documentLookups = 0;
    const batch = pending.slice(0, MAX_IDS);
    const overflow = batch.findIndex(c => c.document && ++documentLookups > 5);
    if (overflow >= 0) batch.splice(overflow);
    const results = await verifyCandidates(ctx.http, batch.filter(c => !c.document), ctx.sleep ? { sleep: ctx.sleep } : {});
    for (const c of batch) { const v = results.get(c.id); if (v) c.verify = v; }
    for (const c of batch) {
      const d = c.document;
      if (!d) continue;
      const host = new URL(d.url).host;
      try {
        if (!ctx.http.document) throw new Error("document transport unavailable");
        const { bytes, mediaType } = await ctx.http.document(d.url);
        const hash = sha256(bytes);
        d.pin ??= { sha256: hash, mediaType };
        const at = new Date().toISOString();
        const matching = d.pin.sha256 === hash && d.pin.mediaType === mediaType;
        if (matching) d.accessedAt = at;
        d.check = { at, state: matching ? "current" : "changed" };
      } catch (error) {
        const safe = error instanceof DocumentFetchError ? error.message : `${host}: document lookup failed`;
        d.check = { at: new Date().toISOString(), state: "unknown", error: safe };
      }
    }
    const documents = batch.filter(c => c.document).map(c => ({ id: c.id, ...c.document!.check, sha256: c.document!.pin?.sha256 }));
    const tally = { ...(documents.length ? { documents } : {}), checked: batch.length, verified: batch.filter(isVerified).length, notFound: batch.filter(c => c.verify?.exists === "no").length,
      unknown: batch.filter(c => c.verify?.exists === "unknown").length, mismatched: batch.filter(c => c.verify?.exists === "yes" && c.verify.match !== "yes").length,
      noIdentifier: batch.filter(c => !c.document && c.verify?.syntax !== "ok").length, remaining: pending.length - batch.length,
      final: wanted ? 0 : all.filter(c => !c.document && c.status === "included" && !isVerified(c) && !open(c)).length };
    commit(dir, [candidatesFile(dir, all)], [...approval, { actor: ctx.actor, type: "lit.verify", data: tally }]);
    return { ...tally, results: batch.map(c => ({ id: c.id, ...c.verify })) };
  });
}

export async function bib(dirArg: string, ctx: Ctx) {
  const { dir, study } = openStudy(dirArg);
  return withLock(dir, () => {
    const approval = requireGate(dir, study, "screen", binder(dir));
    const all = loadCandidates(dir), verified = referenceEligibility(readLedger(dir));
    const eligible = all.filter(c => c.status === "included" && verified(c));
    const twins = sameWork(all).map(g => g.filter(id => all.find(c => c.id === id)!.status === "included")).filter(g => g.length > 1);
    if (twins.length) throw new Error(`included candidates that are the same work: ${twins.map(g => g.join(" = ")).join("; ")}; exclude all but one of each`);
    if (study.mode === "survey" && eligible.some(c => c.citekey && isSurveyEvidenceKey(c.citekey)))
      throw new Error("bibliography key uses the reserved ev: survey evidence prefix; restore its original bibliography key and update its citations");
    const assigned = assignCitekeys(all, eligible);
    const { text, entries } = renderBib(all, verified), path = join(dir, "refs", "references.bib"), hash = sha256(text);
    commit(dir, [...(assigned ? [candidatesFile(dir, all)] : []), [path, text, BIB_BYTES]], [...approval, { actor: ctx.actor, type: "lit.bib", data: { entries, sha256: hash } }]);
    const left = all.filter(c => c.status === "included" && !verified(c)).map(c => ({ id: c.id, verify: c.verify ? `${c.verify.syntax}/${c.verify.exists}/${c.verify.match}` : "not checked" }));
    return { path, entries, sha256: hash, newKeys: assigned, notInBib: left };
  });
}

function inspectCitations(dirArg: string, draft: string) {
  const { dir, study } = openStudy(dirArg), path = resolve(draft);
  const source = readTextBounded(path, DRAFT_BYTES);
  return { source, result: { draft: path, ...checkCitations(source, loadCandidates(dir), referenceEligibility(readLedger(dir)), study.mode === "survey" ? new Set(loadSurveyEvidence(dir).map(row => row.key)) : undefined) } };
}
export function cite(dirArg: string, draft: string) { return inspectCitations(dirArg, draft).result; }
export function citeHuman(dirArg: string, draft: string) {
  const { source, result } = inspectCitations(dirArg, draft);
  const unknown = new Set(result.unknown), unverified = new Set(result.notVerified);
  let start = 0, line = 1, nextLine = source.indexOf("\n");
  const findings = [];
  for (const citation of citationOccurrences(source)) {
    while (nextLine >= 0 && nextLine < citation.start) {
      start = nextLine + 1;
      nextLine = source.indexOf("\n", start);
      line++;
    }
    if (unknown.has(citation.key) || unverified.has(citation.key)) {
      const kind = unknown.has(citation.key) ? "Unknown" : "Unverified";
      findings.push({ name: `${line}:${citation.start - start + 1}`, state: "failed", detail: `${kind} citation ${citation.key}` });
    }
  }
  return { ...result, checks: findings };
}

export async function planSet(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => setPlan(dir, raw, ctx.actor));
}
export function planShow(dirArg: string) {
  const { dir } = openStudy(dirArg);
  let controller: ReturnType<typeof readPlanOwner> | "none" | { error: string };
  try { controller = readPlanOwner(dir) ?? "none"; }
  catch { controller = { error: "controller owner unreadable; inspect .ares.plan.lock before ares run" }; }
  return { ...readPlanState(dir, readLedger(dir)), controller };
}

export async function planControl(dirArg: string, request: ControlRequest, ctx: Ctx): Promise<ControlResult> {
  const { dir } = openStudy(dirArg);
  const prepared = await withLock(dir, () => {
    const events = readLedger(dir), state = readPlanState(dir, events);
    const prepared = prepareControl(state, events, request, ctx.actor, openStudy(dir).study.autonomy);
    if (!prepared.event) return { result: prepared.result };
    const node = state.nodes.find(n => n.id === request.node);
    const attempt = node?.attemptId ? listAttempts(dir).attempts.find(a => a.id === node.attemptId) : undefined;
    if (request.action === "cancel" && attempt) return { attemptId: attempt.id, dispatchId: node?.dispatchId };
    // A missing record after a crash is uncertain, and explicit retry/cancel may release it.
    if ((request.action === "retry" || request.action === "skip") && attempt?.status === "running") throw new Error(`plan node ${node!.id}: attempt is still running; cancel it or run ares attempt reconcile before retry`);
    commit(dir, [], [prepared.event, ...(prepared.pause ? [prepared.pause] : [])]);
    return { result: prepared.result };
  });
  if (prepared.result) return prepared.result;
  let result: ControlResult | undefined;
  await cancelAttempt(dir, prepared.attemptId!, "plan cancellation", ctx, () => {
    const events = readLedger(dir), state = readPlanState(dir, events);
    // An identical cancel may have committed while this request waited for the attempt control lock.
    const current = prepareControl(state, events, request, ctx.actor, openStudy(dir).study.autonomy);
    if (!current.event) { result = current.result; return []; }
    if (state.nodes.find(node => node.id === request.node)?.dispatchId !== prepared.dispatchId) throw new Error("plan cancel: dispatch changed while cancelling the attempt; inspect ares plan show and retry with a new command-id");
    result = current.result;
    return current.event ? [current.event, ...(current.pause ? [current.pause] : [])] : [];
  });
  return result!;
}


function stepText(node: StepNode, key: string): string {
  return boundedText(node.args[key], `plan step ${node.id}.${key}`, 4096);
}
function stepNumber(node: StepNode, key: string): number | undefined {
  const value = node.args[key];
  if (value === undefined) return undefined;
  if ((typeof value !== "string" && typeof value !== "number") || !/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error(`plan step ${node.id}.${key}: integer required; correct the argument with ares plan set`);
  return Number(value);
}
export async function planRun(dirArg: string, options: { parallel?: number; env?: NodeJS.ProcessEnv }, ctx: Ctx) {
  const { dir } = openStudy(dirArg);
  const attemptOptions = (node: StepNode, retryOf?: string): AttemptOptions => {
    const parent = retryOf ?? (node.args.retry !== undefined ? stepText(node, "retry") : undefined);
    const retry = parent && listAttempts(dir).attempts.some(a => a.id === parent) ? parent : undefined;
    const reuse = node.args.reuse;
    if (reuse !== undefined && reuse !== "off" && reuse !== "eligible") throw new Error("plan attempt reuse: off or eligible required; correct args.reuse with ares plan set <dir>, then retry the node explicitly");
    const forceFresh = node.args["force-fresh"];
    if (forceFresh !== undefined && typeof forceFresh !== "boolean") throw new Error("plan attempt force-fresh: boolean required; correct args.force-fresh with ares plan set <dir>, then retry the node explicitly");
    return {
      repo: resolve(dir, stepText(node, "repo")), commit: stepText(node, "commit"),
      ...(stepNumber(node, "seed") !== undefined ? { seed: stepNumber(node, "seed")! } : {}),
      ...(node.args.run !== undefined ? { run: stepText(node, "run") } : {}),
      ...(node.args.label !== undefined ? { label: stepText(node, "label") } : {}),
      ...(retry ? { retry } : {}), ...(reuse === undefined ? {} : { reuse }), ...(forceFresh === undefined ? {} : { forceFresh }), detach: true,
    };
  };
  const observed = (attempt: ReturnType<typeof showAttempt>): Observation => ({
    progress: sha256(JSON.stringify(attempt)),
    status: attempt.status === "running" ? "dispatched" : attempt.status === "succeeded" ? "done" : attempt.status === "unknown" ? "uncertain" : attempt.status,
    ...(attempt.status === "succeeded" ? { output: { attemptId: attempt.id, sha256: sha256(JSON.stringify(attempt)) } } : {}),
    ...(attempt.status !== "running" && attempt.status !== "succeeded" ? { reason: `attempt ${attempt.status}; inspect ares attempt show before retrying this node` } : {}),
  });
  const runtime: ControllerRuntime = {
    hub: createHubClient(dir, ctx.runner),
    actor: ctx.actor, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.sleep ? { sleep: ctx.sleep } : {}),
    prepare: async (node, state) => {
      if (node.command !== "attempt.run") return {};
      requireCopilotAccept(dir, "hypotheses");
      const design = readDesign(dir);
      if (!design) throw new Error("plan attempt: protocol missing; run ares protocol before resume");
      const options = attemptOptions(node, state.retryOf), snapshot = await resolveSnapshot(options.repo, options.commit, ctx.runner ?? spawnRunner);
      const { attemptId } = await import("./exp/attempts.ts");
      return { attemptId: attemptId(protocolHash(design.protocol), snapshot.commit, snapshot.treeId, options.seed ?? design.protocol.seeds[0]!, options.run ?? "main", options.retry) };
    },
    execute: async (node, state) => {
      if (node.command === "attempt.run") {
        try { return observed(await runAttempt(dir, { ...attemptOptions(node, state.retryOf), expectedId: state.attemptId! }, ctx)); }
        catch (error) {
          if (error instanceof GpuAdmissionDeferred) return { status: "failed", reason: `deferred:${error.result.reason}; ${error.result.message}; run ares plan control <dir> retry ${node.id} --command-id ID --expected-revision N` };
          throw error;
        }
      }
      let result: unknown, ok = true;
      switch (node.command) {
        case "watch.run": {
          const result = await watchRun(dir, ctx);
          return result.ok ? { status: "done", output: { added: result.added } } : { status: "failed", reason: "watch: every source failed; inspect ares watch show and retry the plan node" };
        }
        case "lit.search": {
          const value = await search(dir, stepText(node, "query"), { ...(node.args.source !== undefined ? { source: stepText(node, "source") } : {}), ...(stepNumber(node, "limit") !== undefined ? { limit: stepNumber(node, "limit")! } : {}), ...(stepNumber(node, "year-from") !== undefined ? { yearFrom: stepNumber(node, "year-from")! } : {}), ...(node.args.intent !== undefined ? { intent: stepText(node, "intent") } : {}) }, ctx);
          ok = value.sources.some(s => s.ok); result = value; break;
        }
        case "lit.verify": result = await verify(dir, (node.args.ids as string[] | undefined) ?? [], ctx); break;
        case "lit.bib": result = await bib(dir, ctx); break;
        case "investigate.close": {
          await investigateClose(dir, ctx);
          const { result, sha256 } = readClosedInvestigation(dir);
          return { status: "done", output: { sha256, winner: result.winner } };
        }
        case "ablate.close": {
          const result = await ablateClose(dir, ctx);
          return { status: "done", output: { sha256: sha256(JSON.stringify(result, null, 2) + "\n"), status: "closed" } };
        }
        case "final.close": {
          await finalClose(dir, ctx);
          const { result, sha256 } = readClosedFinal(dir);
          return { status: "done", output: { sha256, status: result.status } };
        }
        case "paper.build": {
          const result = await paperBuild(dir, ctx);
          return { status: "done", output: { sha256: result.evidenceSha256 } };
        }
        case "paper.render": {
          // Fail closed: every renderer refusal is a failed step with its reason and no study write (#163).
          try { const result = await paperRenderStep(dir, ctx, options.env ?? sessionEnv()); return { status: "done", output: { sha256: result.sha256 } }; }
          catch (error) { if (error instanceof StudyLockBusyError) throw error; return { status: "failed", reason: error instanceof Error ? error.message : "renderer failed; run ares renderer check" }; }
        }
        case "cite.check": { const value = cite(dir, resolve(dir, stepText(node, "draft"))); result = value; ok = value.ok; break; }
      }
      return { status: ok ? "done" : "failed", ...(ok ? { output: { sha256: sha256(JSON.stringify(result)) } } : { reason: "step reported failure; inspect its command result and inputs before retry" }) };
    },
    reconcile: async (node, state) => {
      if (!state.attemptId || !listAttempts(dir).attempts.some(a => a.id === state.attemptId)) return { status: "uncertain", reason: "expected attempt record missing; explicitly retry or skip this node" };
      const before = showAttempt(dir, state.attemptId), requested = attemptOptions(node, state.retryOf);
      const recordedMode = before.v === 3 ? before.reuse!.mode : before.freshRequest?.reuse ?? "off", recordedForce = before.v === 3 ? before.reuse!.forceFresh : before.freshRequest?.forceFresh ?? false;
      if ((requested.reuse ?? "off") !== recordedMode || (requested.forceFresh ?? false) !== recordedForce) return { status: "uncertain", reason: `attempt recorded reuse=${recordedMode}, forceFresh=${recordedForce}; inspect ares attempt show, then retry this plan node explicitly` };
      if (before.status === "running") await reconcileAttempts(dir, ctx);
      return observed(showAttempt(dir, state.attemptId));
    },
  };
  return runPlan(dir, options, runtime);
}


export async function selection(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => {
    const design = readDesign(dir);
    if (!design) throw new Error("selection: protocol missing; run ares protocol <dir> --file PATH before setting a selection");
    const result = setSelection(dir, raw, design.protocol, ctx.actor);
    return { ...result, gate: gateState("design", readLedger(dir), binder(dir)) };
  });
}


export async function selectionCalibrate(dirArg: string, options: CalibrationOptions, ctx: Pick<Ctx, "actor">) {
  const { dir, study } = openStudy(dirArg);
  requireExperiment(study);
  return withLock(dir, () => calibrateSelection(dir, options, ctx.actor));
}

export async function ideaCategories(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => setCategories(dir, raw, ctx.actor));
}
/** Read-only and advisory: no lock, no write, no gate. */
export const ideaReport = (dir: string, options: { run?: string; window?: number } = {}) => foldIdeaReport(dir, options);
export const investigateShow = (dir: string, bootstrapSeed?: number) => showInvestigation(dir, bootstrapSeed);
export async function investigateClose(dirArg: string, ctx: Pick<Ctx, "actor">, bootstrapSeed?: number) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => closeInvestigation(dir, ctx.actor, bootstrapSeed));
}


export async function ideaAdd(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => addIdea(dir, raw, ctx.actor));
}
export async function ideaDecide(dirArg: string, id: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => decideIdea(dir, id, raw, ctx.actor));
}


export async function finalSeeds(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => {
    const design = readDesign(dir);
    if (!design) throw new Error("final seeds: protocol missing; run ares protocol <dir> --file PATH first");
    const result = setFinalSeeds(dir, raw, design.protocol, ctx.actor, () => {
      const attempts = listAttempts(dir).attempts;
      if (attempts.some(attempt => !Number.isSafeInteger(attempt.seed))) throw new Error("final seeds: attempt seed metadata is malformed; restore valid attempt records before reserving seeds");
      return new Set(attempts.map(attempt => attempt.seed));
    });
    return { ...result, gate: gateState("design", readLedger(dir), binder(dir)) };
  });
}


export async function ablateAdd(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => addAblation(dir, raw, ctx.actor));
}
export const ablateShow = (dir: string) => showAblate(dir);
export async function ablateClose(dirArg: string, ctx: Pick<Ctx, "actor">) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => closeAblate(dir, ctx.actor));
}


export async function finalClose(dirArg: string, ctx: Pick<Ctx, "actor">, bootstrapSeed?: number) {
  const { dir, study } = openStudy(dirArg); requireExperiment(study);
  return withLock(dir, () => closeFinal(dir, ctx.actor, bootstrapSeed));
}

export const posthocShow = (dir: string) => showPosthoc(dir);

export const paperCheck = (dir: string, doc?: PaperDocument) => checkPaper(dir, doc);
export async function surveyEvidenceAdd(dirArg: string, input: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => addSurveyEvidence(dir, input, ctx.actor));
}
export async function datasetAdd(dirArg: string, name: string, input: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => addDatasetItems(dir, name, input, ctx.actor));
}
export async function datasetFreeze(dirArg: string, name: string, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg);
  return withLock(dir, () => freezeDataset(dir, name, ctx.actor));
}
export const datasetList = (dirArg: string) => listDatasets(openStudy(dirArg).dir);
export const datasetShow = (dirArg: string, name: string) => showDataset(openStudy(dirArg).dir, name);
export function surveyEvidenceList(dirArg: string) {
  const { dir } = openStudy(dirArg);
  requireSurveyEvidence(dir);
  return { records: loadSurveyEvidence(dir) };
}

export async function paperPlanSet(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg); return withLock(dir, () => setPaperPlan(dir, raw, ctx.actor));
}
export const paperPlanShow = (dir: string) => showPaperPlan(dir);

export async function paperBuild(dirArg: string, ctx: Pick<Ctx, "actor">, doc?: PaperDocument) {
  const { dir } = openStudy(dirArg); return withLock(dir, () => buildPaper(dir, ctx.actor, doc));
}
/** Records an external render of the current build; never runs a renderer (#162). */
export async function paperRenderRecord(dirArg: string, file: string, receipt: string, ctx: Pick<Ctx, "actor">, doc?: PaperDocument) {
  const { dir } = openStudy(dirArg); return withLock(dir, () => recordPaperRender(dir, file, receipt, ctx.actor, doc));
}
export const paperRenderShow = (dir: string, doc?: PaperDocument) => showPaperRender(dir, doc);
/** Machine-local renderer settings live under the family home, never in the study (#163). */
export const rendererSet = (dir: string, raw: { command: unknown; timeoutS?: unknown }, env: NodeJS.ProcessEnv) => setRenderer(consoleHome(env), dir, raw);
export const rendererShow = (dir: string, env: NodeJS.ProcessEnv) => showRenderer(consoleHome(env), dir);
export const rendererCheck = (dir: string, env: NodeJS.ProcessEnv) => checkRenderer(consoleHome(env), dir, env);
export async function paperRenderStep(dirArg: string, ctx: Pick<Ctx, "actor" | "runner">, env: NodeJS.ProcessEnv) {
  const { dir } = openStudy(dirArg);
  return runRenderStep(dir, { home: consoleHome(env), actor: ctx.actor, ...(ctx.runner ? { runner: ctx.runner } : {}) }, (file, receipt) => withLock(dir, () => recordPaperRender(dir, file, receipt, ctx.actor)));
}

export async function rubricSet(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg); return withLock(dir, () => setRubric(dir, raw, ctx.actor));
}
export function rubricShow(dirArg: string) {
  const { dir } = openStudy(dirArg); return readRubric(dir) ?? { rubric: null, sha256: null };
}
export async function judgeRecord(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg); return withLock(dir, () => recordJudge(dir, raw, ctx.actor));
}

export async function reviewAdd(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg); return withLock(dir, () => addReview(dir, raw, ctx.actor));
}
export async function reviewAddFromArev(dirArg: string, receiptFile: string, options: { sidecar?: string; checklist?: string }, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg);
  const jsonFile = (path: string, field: string): unknown => {
    try { return JSON.parse(readTextBounded(path, AREV_INPUT_BYTES)); }
    catch { throw new Error(`review arev: cannot read ${field} as JSON within 1 MiB; pass a valid regular JSON file and retry`); }
  };
  const receipt = parseArevReceipt(jsonFile(receiptFile, "receipt"));
  const sidecar = options.sidecar === undefined ? undefined : jsonFile(options.sidecar, "sidecar");
  const checklist = options.checklist === undefined ? undefined : jsonFile(options.checklist, "checklist");
  const report = convertArevReview(receipt, sidecar, checklist);
  return withLock(dir, () => addReview(dir, report, ctx.actor, receipt));
}
export async function reviewResolve(dirArg: string, target: string, reason: string, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg); return withLock(dir, () => resolveReview(dir, target, reason, ctx.actor));
}
export const reviewShow = (dir: string) => reviewReadiness(dir);
export const reviewChecklistShow = () => reviewChecklist();

/** Preview is read-only; confirmed outward writes and receipts share the study lock. */
export async function archive(dirArg: string, options: { confirm?: string }, ctx: Pick<Ctx, "actor" | "runner" | "now">, env: NodeJS.ProcessEnv = sessionEnv(), guard?: () => void, sourceOptions?: SkillCheckOptions): Promise<ArchivePreview | ArchiveResult> {
  const { dir } = openStudy(dirArg);
  if (options.confirm === undefined) return previewArchive(dir);
  return withLock(dir, lock => {guard?.(); return exportArchive(dir, options.confirm!, ctx.actor, ctx.runner, env, {...(sourceOptions ?? ctx), env: sourceOptions?.env ?? env, lock});});
}

/** The study cwd binds amem's project; search and optional intent brief never write study files. */
export async function lessons(dirArg: string, options: LessonRankOptions & { for?: string }, ctx: Pick<Ctx, "runner" | "now"> = {}, env: NodeJS.ProcessEnv = sessionEnv()) {
  const { dir, study } = openStudy(dirArg), now = ctx.now?.() ?? Date.now();
  rankLessons([], now, options);
  if (options.for !== undefined && (!options.for.trim() || options.for.includes("\0") || options.for.length > 1000)) throw new Error("lessons intent: blank, NUL or over 1000 characters; pass --for with nonblank intent text within that bound");
  const client = createAmemClient(dir, ctx.runner, env), hits = await client.search(options.for ?? study.question);
  const ranked = rankLessons(hits, now, options);
  const brief = options.for === undefined ? undefined : await client.brief(options.for, 2048);
  return { lessons: ranked, ...(brief === undefined ? {} : { brief }) };
}

export const lessonPropose = (dir: string, raw: unknown, ctx: Ctx, env: NodeJS.ProcessEnv = sessionEnv()) => withLock(dir, lock => proposeLesson(dir, raw, ctx.actor, {...ctx, env, lock}));
export const lessonList = (dir: string) => listLessonCandidates(dir);
export const lessonCheck = (dir: string, name: string, ctx: Pick<Ctx, "runner" | "now"> = {}, env: NodeJS.ProcessEnv = sessionEnv()) => checkLesson(dir, name, {...ctx, env});
export const lessonDecide = (dir: string, name: string, raw: unknown, ctx: Ctx, env: NodeJS.ProcessEnv = sessionEnv()) => withLock(dir, lock => decideLesson(dir, name, raw, ctx.actor, {...ctx, env, lock}));
export async function skillPropose(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor" | "runner" | "now">, env: NodeJS.ProcessEnv = sessionEnv()) {
  const { dir } = openStudy(dirArg); return withLock(dir, lock => proposeSkill(dir, raw, ctx.actor, {...ctx, env, lock}));
}
export async function skillDecide(dirArg: string, name: string, decision: string, reason: string, pr: string | undefined, ctx: Pick<Ctx, "actor" | "runner" | "now">, guard?: () => void, env: NodeJS.ProcessEnv = sessionEnv()) {
  const { dir } = openStudy(dirArg); return withLock(dir, lock => { guard?.(); return decideSkill(dir, name, decision, reason, pr, ctx.actor, {...ctx, env, lock}); });
}
export const skillCheck = (dir: string, name: string, ctx: Pick<Ctx, "runner" | "now"> = {}, env: NodeJS.ProcessEnv = sessionEnv()) => checkSkill(dir, name, {...ctx, env});
export const skillList = (dir: string) => listSkills(dir);

export const setup = (target: string, mode: SetupMode, env: NodeJS.ProcessEnv, options: { cwd?: string; root?: string } = {}) => runSetup(target, mode, { ...options, env });

/** For the report only: an unreadable scope leaves inherited sources undetermined. watchPreflight still refuses it. */
function watchScope(dir: string) { try { return readScope(dir); } catch { return undefined; } }
export async function watchSet(dirArg: string, raw: unknown, ctx: Pick<Ctx, "actor">) {
  const { dir } = openStudy(dirArg); return withLock(dir, () => {
    const result = setWatch(dir, raw, ctx.actor); return { ...result, perRun: watchPerRun(result.config, watchScope(dir)) };
  });
}
function watchPreflight(dir: string, study: Study): WatchSnapshot {
  const snapshot = readWatchSnapshot(dir), scope = readScope(dir);
  if (!snapshot) throw new Error("watch: no config; run ares watch set <dir> --file PATH before watch run");
  if (!scope) throw new Error("gate scope: no scope yet; run ares scope before watch run");
  requireGate(dir, study, "scope", binder(dir));
  for (const query of snapshot.config.queries) if ((query.yearFrom ?? scope.yearFrom ?? 1000) > (scope.yearTo ?? 2100)) throw new Error(`watch query ${query.id}: yearFrom exceeds scope yearTo; correct that query or the scope before running`);
  return snapshot;
}
function watchRunLocked(dir: string, snapshot: WatchSnapshot, ctx: Ctx) {
  return runWatch(dir, snapshot, ctx.actor, query => {
    // Refresh the held lock between bounded searches, with no recurring timer.
    const time = new Date(); utimesSync(join(dir, ".ares.lock"), time, time);
    return searchLocked(dir, query.query, query, ctx, false);
  });
}
export async function watchRun(dirArg: string, ctx: Ctx) {
  const { dir, study } = openStudy(dirArg);
  return withLock(dir, () => watchRunLocked(dir, watchPreflight(dir, study), ctx));
}
export interface WatchStarted { started: true; configSha256: string }
/** Acknowledge only validated admission; the finite pass keeps the same lock until its receipt is written. */
export function watchRunDetached(dirArg: string, ctx: Ctx, track?: (completion: Promise<void>, terminate: () => void) => void): Promise<WatchStarted> {
  const { dir, study } = openStudy(dirArg);
  const report = (message: string) => {
    const tty = Boolean(process.stderr.isTTY);
    const columns = Math.min(streamWidth(tty, process.stderr.columns) ?? 80, 80);
    console.error(renderError(fillMessage(message, { dir }), tty, colorFor({}, tty) === true, outputAscii({}, sessionEnv()), columns));
  };
  let accept!: (value: WatchStarted) => void, reject!: (cause: unknown) => void, started = false;
  let terminate = () => {};
  const admission = new Promise<WatchStarted>((resolve, refuse) => { accept = resolve; reject = refuse; });
  const completion = withLock(dir, async () => {
    const snapshot = watchPreflight(dir, study);
    let settled = false;
    terminate = () => {
      if (settled) return; settled = true;
      recordWatchFailure(dir, snapshot, ctx.actor, "terminated");
      report("watch: terminated; run ares watch show <dir>");
    };
    started = true; accept({ started: true, configSha256: snapshot.sha256 });
    try { await watchRunLocked(dir, snapshot, ctx); settled = true; }
    catch (cause) {
      if (settled) return; settled = true;
      const kind = watchFailureClass(cause);
      recordWatchFailure(dir, snapshot, ctx.actor, kind);
      report(`watch: background pass failed (${kind}); run ares watch show <dir>`);
    }
  }).then(() => {}, cause => {
    if (!started) reject(cause);
    else report(`watch: failure receipt could not be written (${watchFailureClass(cause)}); restore study storage and run ares watch show <dir>`);
  });
  track?.(completion, () => terminate());
  return admission;
}
/** `limit` bounds only the listed new candidates; their total, the config, runs and perRun are always complete. */
export function watchShow(dirArg: string, options: { limit?: number } = {}) {
  const limit = checkListLimit(options.limit ?? 500);
  // Runs before candidates: a pass finishing between the two reads must not show a run without its additions.
  const { dir } = openStudy(dirArg), shown = showWatch(dir);
  return { ...shown, perRun: shown.config && watchPerRun(shown.config, watchScope(dir)), newCandidates: list(dir, { status: "new", limit }) };
}

function consoleHome(env: NodeJS.ProcessEnv): string {
  return env.AGENTHUB_HOME?.trim() || join(sessionHome(env), ".agenthub");
}
export const consoleAdd = (dir: string, env: NodeJS.ProcessEnv) => addStudy(consoleHome(env), dir);
export const consoleRemove = (dir: string, env: NodeJS.ProcessEnv) => removeStudy(consoleHome(env), dir);
export const consoleList = (env: NodeJS.ProcessEnv) => readRegistry(consoleHome(env));

/** Local source-derived reads. Optional comparison summaries are descriptive. */
export function lineageShow(dir: string, options: ProvenanceOptions = {}): ProvenancePage {
  return readProvenance(dir, options);
}
export function lineageCompare(dir: string, options: Parameters<typeof compareLineage>[1] = {}): LineageComparison {
  return compareLineage(dir, options);
}
