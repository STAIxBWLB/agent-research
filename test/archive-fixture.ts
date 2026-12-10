import * as ops from "../src/commands.ts";
import { commit } from "../src/study.ts";
import { tempDir } from "./helpers.ts";
const actor = { kind: "agent" as const, id: "synthetic-agent" };

async function setup(count = 2) {
  const dir = tempDir(); ops.init(dir, { question: "Synthetic question", mode: "experiment" }, { actor });
  const pending = Array.from({ length: count }, (_, i) => [
    { actor, type: "idea.added", data: { idea: { id: `idea-${i}`, title: `Synthetic title ${i}`, hypothesis: "Synthetic hypothesis" } } },
    { actor, type: "idea.decided", data: { id: `idea-${i}`, decision: "pivot", reason: "Synthetic failure", attempts: [], cause: "Synthetic cause", retryWhen: "Synthetic new evidence" } },
  ]).flat();
  if (pending.length) commit(dir, [], pending);
  return dir;
}

export { setup };
