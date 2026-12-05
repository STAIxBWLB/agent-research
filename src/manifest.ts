import { MCP_ENV } from "./session.ts";
import { PAPER_DOCUMENTS, type PaperDocument } from "./paper/document.ts";
import { version } from "../package.json";
import { COMMANDS } from "./commands-table.ts";
import { ARES_TOOLS } from "./mcp-tools.ts";

/** Implemented family-readable records only; private inputs and future integrations are not contracts. */
export const FORMAT_VERSIONS = {
  manifest: 1,
  harnessRound: 1,
  lessonProposal: 1,
  harnessTransition: 1,
  harnessStream: 1,
  harnessExperience: 1,
  harnessFixtureProjection: 1,
  study: 2,
  paperEvidence: 4,
  paperPlan: 4,
  paperRender: 1,
  structuredRubric: 1,
  rubricJudgment: 1,
  rendererConfig: 1,
  skillProposal: 2,
  studyRegistry: 1,
  watchConfig: 1,
  studyPlan: 1,
  ledgerEvent: 1,
  experimentProtocol: 2,
  protocolScreen: 1,
  experimentSelection: 2,
  selectionCalibration: 1,
  pairedStatistics: 1,
  experimentFinalSeeds: 1,
  ablateResult: 1,
  finalResult: 1,
  investigateResult: 1,
  ideaCategories: 1,
  ideaReport: 1,
  lineageAggregation: 1,
  executor: 1,
  experimentAttempt: 3,
  studyStream: 1,
  studyBundle: 1,
} as const;
export const MEMORY_LEDGER_EVENTS = ["archive.exported", "skill.proposed", "skill.decided", "lesson.proposed", "lesson.decided"] as const;
export const WATCH_LEDGER_EVENTS = ["watch.set", "watch.ran"] as const;
export const LEDGER_EVENTS = [...MEMORY_LEDGER_EVENTS, ...WATCH_LEDGER_EVENTS, "rubric.set", "judge.recorded", "autonomy.set", "harness.round.set", "harness.probe.declared", "harness.contrast.recorded", "harness.composition.recorded", "harness.adoption.decided", "harness.round.closed", "experience.stream.set", "experience.frozen", "retention.pruned", "attempt.pipeline.code", "attempt.pipeline.inputs", "attempt.screen.refused", "attempt.stage.terminated", "attempt.reuse.preflight", "attempt.reuse.fresh-intent", "attempt.reuse.materialized", "attempt.reuse.miss", "attempt.stage.reused", "paper.plan.set", "paper.rendered", "selection.calibrated", "idea.categories.set", "lit.refs.exported", "runners.set", "attempt.attested", "attempt.attestation.refused", "lit.add", "lit.document.declared", "survey.evidence.added", "dataset.added", "dataset.frozen"] as const;
export interface Manifest {
  v: 1;
  name: "ares";
  version: string;
  instructionBlock: string;
  commands: { name: string; usage: string }[];
  formats: typeof FORMAT_VERSIONS;
  paperDocuments: PaperDocument[];
  ledgerEvents: typeof LEDGER_EVENTS[number][];
  mcp: { server: "ares"; shared: true; env: string[]; tools: { name: string; readOnly: boolean }[] };
}
export function manifest(): Manifest {
  return { v: 1, name: "ares", version, instructionBlock: "src/instructions.md", commands: COMMANDS.map(({ name, usage }) => ({ name, usage })), formats: { ...FORMAT_VERSIONS }, paperDocuments: [...PAPER_DOCUMENTS], ledgerEvents: [...LEDGER_EVENTS], mcp: { server: "ares", shared: true, env: [...MCP_ENV], tools: ARES_TOOLS.map(tool => ({ name: tool.name, readOnly: tool.annotations.readOnlyHint === true && tool.annotations.openWorldHint !== true })) } };
}
