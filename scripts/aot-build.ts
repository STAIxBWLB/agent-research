import { PRODUCER_SOURCES } from "../src/exp/reuse-runtime.ts";
import { isAbsolute } from "node:path";

export function compileCommand(outfile: string, entry = "bin/ares.js"): string[] {
  if (!isAbsolute(outfile)) throw new Error("Pass an absolute output path outside the package");
  return [process.execPath, "compile", entry,
    ...PRODUCER_SOURCES.flatMap(file => ["--asset", `src/exp/${file}`]), "--outfile", outfile];
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error("Usage: bun run scripts/aot-build.ts ABS_OUTFILE");
  const result = Bun.spawnSync(compileCommand(process.argv[2] ?? ""), {
    cwd: import.meta.dir + "/..", stdout: "inherit", stderr: "inherit", timeout: 60_000, killSignal: "SIGKILL",
  });
  process.exitCode = result.exitCode ?? 1;
}
