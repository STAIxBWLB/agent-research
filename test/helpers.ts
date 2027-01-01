import { DocumentFetchError, documentResponseType } from "../src/lit/document-fetch.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "bun:test";
import { createHttp, createHttpPacing, type HttpPacing, type FetchLike } from "../src/http.ts";
import type { ProcessRequest, ProcessResult, ProcessRunner } from "../src/exp/executor.ts";

/** Scripted process boundary. Unexpected calls fail loudly; no child process is started. */
export function fakeRunner(script: (ProcessResult | Error | ((request: ProcessRequest) => ProcessResult))[]) {
  const requests: ProcessRequest[] = [];
  const runner: ProcessRunner = async request => {
    requests.push({ ...request, args: [...request.args] });
    const next = script.shift();
    if (!next) throw new Error("unscripted process request");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(request) : next;
  };
  return { runner, requests, remaining: () => script.length };
}

/** Backward-compatible name for executor fixtures. */
export const fakeDocker = fakeRunner;

export const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
export function tempDir(): string { const dir = mkdtempSync(join(tmpdir(), "ares-test-")); dirs.push(dir); return dir; }

export type Route = { status: number; body?: string; headers?: Record<string, string> } | "network";
/** A fetch that answers by URL prefix and records every requested URL. Unrouted URLs fail the test loudly. */
export function fakeHttp(routes: [string, Route][], env: NodeJS.ProcessEnv = {}, pacing?: HttpPacing) {
  // Each fixture owns virtual time; tests can explicitly share an injected limiter.
  let now = 0;
  pacing ??= createHttpPacing({ now: () => now, sleep: async ms => { now += ms; } });
  const requested: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    requested.push({ url, headers: init?.headers ?? {} });
    const hit = routes.find(([prefix]) => url.startsWith(prefix));
    if (!hit) throw new Error(`unrouted request: ${url}`);
    const route = hit[1];
    if (route === "network") throw new TypeError("connection refused");
    return new Response(route.body ?? "", { status: route.status, headers: route.headers });
  };
  const http = createHttp(env, fetchImpl, pacing);
  http.document = async url => {
    const host = new URL(url).host;
    let response: Response;
    try { response = await fetchImpl(url, { headers: { "accept-encoding": "identity" }, redirect: "manual" }); }
    catch { throw new DocumentFetchError(host, "network"); }
    const mediaType = documentResponseType(response.headers.get("content-type") ?? undefined, response.headers.get("content-encoding") ?? undefined);
    if (response.status !== 200 || !mediaType) throw new DocumentFetchError(host, "refused response", response.status);
    return { bytes: new Uint8Array(await response.arrayBuffer()), mediaType };
  };
  return { http, requested, fetchImpl };
}
export const ok = (body: string): Route => ({ status: 200, body });
export const status = (code: number): Route => ({ status: code, body: "" });
export const searchRoutes = (s2: Route = ok(fixture("s2.json"))): [string, Route][] => [
  ["https://api.openalex.org/works", ok(fixture("openalex.json"))],
  ["https://api.semanticscholar.org/graph/v1/paper/search", s2],
  ["https://export.arxiv.org/api/query?search_query", ok(fixture("arxiv-search.xml"))],
];

/** Explicit barriers for controller tests; no timers, Docker, hub or network. */
export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}


/** Read-only scripted hub boundary. Records references, never contacts a daemon. */
export function fakeHubClient(read: (campaign: string, unit: string, taskId?: number) => Promise<import("../src/plan/hub.ts").HubObservation>) {
  const calls: { campaign: string; unit: string; taskId?: number }[] = [];
  const client: import("../src/plan/hub.ts").HubClient = { observe: async (campaign, unit, taskId) => {
    calls.push({ campaign, unit, ...(taskId !== undefined ? { taskId } : {}) });
    return read(campaign, unit, taskId);
  } };
  return { client, calls };
}

/** True for the portable `sh -c "COPYFILE_DISABLE=1 tar --no-xattrs -C <staging> -cf - ..."` task archive. */
export function isTaskArchive(request: ProcessRequest): boolean {
  return request.command === "sh" && request.args[0] === "-c" && /^COPYFILE_DISABLE=1 tar --no-xattrs -C \S*ares-task-\S* -cf - /.test(request.args[1] ?? "");
}
/** True for any tar process request, including the portable task archive. */
export function isTarRequest(request: ProcessRequest): boolean {
  return request.command === "tar" || isTaskArchive(request);
}

/**
 * Archive side of a fake tar host: the task archive is a real tar of ares's private staging copy, so the member check
 * sees genuine members; other archive reads get the given synthetic bytes. Runs a local tar on synthetic files only.
 */
export async function fakeTarSource(request: ProcessRequest, synthetic: Uint8Array): Promise<void> {
  const bytes = isTaskArchive(request) ? new Uint8Array(spawnSync(request.command, request.args, { maxBuffer: 128 * 1024 * 1024 }).stdout) : synthetic;
  await request.stdoutSink!(bytes);
}

/** Shell next steps wrap with a backslash-newline. Compare the copyable command. */
export function unwrapShellContinuations(stderr: string): string {
  return stderr.replace(/ \\\r?\n[ \t]*/g, " ");
}
