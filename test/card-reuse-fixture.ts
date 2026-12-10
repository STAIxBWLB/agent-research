import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { fakeHttp, tempDir, searchRoutes, fixture, ok, status } from "./helpers.ts";

const person = { kind: "person" as const };

const ARX = "arxiv:2502.04321", DOI = "doi:10.1234/jrl.2024.001", UNVERIFIED = "arxiv:2501.01234";

async function study() {
  const dir = join(tempDir(), "s");
  ops.init(dir, { question: "Q?", autonomy: "auto" }, { actor: person });
  const fake = fakeHttp([
    ...searchRoutes(),
    ["https://api.crossref.org/works/10.1234/jrl.2024.001", ok(fixture("crossref.json"))],
    ["https://api.crossref.org/", status(404)],
    ["https://doi.org/", status(404)],
    ["https://api.datacite.org/dois/10.5555/budget.2025.7", ok(fixture("datacite.json"))],
    ["https://export.arxiv.org/api/query?id_list=", ok(fixture("arxiv-search.xml"))],
  ]);
  const ctx = { actor: person, http: fake.http, sleep: async () => {} };
  await ops.scope(dir, { question: "Q?" }, ctx);
  await ops.search(dir, "agent review", {}, ctx);
  await ops.screen(dir, [DOI, ARX, UNVERIFIED], "include", undefined, ctx);
  await ops.verify(dir, [], ctx);
  return { dir, ctx };
}

export { ARX, DOI, UNVERIFIED, study };
