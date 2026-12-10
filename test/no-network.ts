import { beforeEach, spyOn } from "bun:test";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";

function checkHost(host: string): void {
  const address = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (address === "localhost" || address === "::1" || (net.isIPv4(address) && address.startsWith("127."))) return;
  throw new Error(`Test network blocked: ${host}`);
}

function checkProxy(proxy: Bun.FetchProxyOption | undefined): void {
  if (proxy) checkHost(new URL(typeof proxy === "object" && !(proxy instanceof URL) ? proxy.url : proxy).hostname);
}

const fetchImpl = globalThis.fetch;
const localFetchSchemes = new Set(["data:", "blob:", "file:"]);
const guardedFetch = Object.assign(async (input: Request | URL | string, init?: BunFetchRequestInit) => {
  const proxy = init?.proxy;
  checkProxy(proxy);
  const transport = { proxy: proxy ?? false, unix: init?.unix, tls: init?.tls };
  let request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
  for (let redirects = 0; ; redirects++) {
    const url = new URL(request.url);
    if (localFetchSchemes.has(url.protocol)) return fetchImpl(request, transport);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`Test network blocked: ${url.hostname || url.protocol}`);
    }
    checkHost(url.hostname);
    if (request.redirect !== "follow") return fetchImpl(request, transport);
    const response = await fetchImpl(request.clone() as Request, { ...transport, redirect: "manual" });
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return response;
    const next = new URL(location, url);
    await response.body?.cancel();
    checkHost(next.hostname);
    if (redirects === 19) throw new TypeError("Too many fetch redirects");
    const headers = new Headers(request.headers);
    if (next.origin !== url.origin) headers.delete("authorization");
    const useGet = (response.status === 303 && request.method !== "HEAD") ||
      ([301, 302].includes(response.status) && request.method === "POST");
    if (useGet) {
      headers.delete("content-type");
      headers.delete("content-length");
    }
    request = new Request(next.href, {
      method: useGet ? "GET" : request.method,
      body: useGet ? null : request.body,
      headers,
      signal: request.signal,
    });
  }
}, {
  preconnect(input: string | URL) {
    checkHost(new URL(input).hostname);
    fetchImpl.preconnect(input);
  },
});

globalThis.fetch = guardedFetch;

// A global mock restore can remove the spy between tests. Reinstall only when it has been removed.
let guardedBunFetch: typeof Bun.fetch | undefined;
function installBunFetchGuard(): void {
  if (Bun.fetch === guardedBunFetch) return;
  guardedBunFetch = Object.assign(spyOn(Bun, "fetch").mockImplementation(guardedFetch), {
    preconnect: guardedFetch.preconnect,
  });
}
installBunFetchGuard();
beforeEach(installBunFetchGuard);

const bunConnect = Bun.connect;
Bun.connect = (async (options: Bun.TCPSocketConnectOptions<unknown> | Bun.UnixSocketOptions<unknown>) => {
  if ("hostname" in options) checkHost(options.hostname);
  return Reflect.apply(bunConnect, Bun, [options]);
}) as typeof bunConnect;

globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
  construct(target, args, newTarget) {
    checkHost(new URL(String(args[0])).hostname);
    checkProxy(args[1]?.proxy);
    return Reflect.construct(target, args, newTarget);
  },
});

type SocketOptions = { host?: string; path?: string };
function checkSocket(args: unknown[]): void {
  const normalized = Array.isArray(args[0]) ? args[0] : args;
  const [first, second, third] = normalized;
  const options = [first, second, third].find(value => value && typeof value === "object") as SocketOptions | undefined;
  if (options?.path) return;
  if (typeof first === "string" && !/^\d+$/.test(first)) return; // Unix socket
  checkHost(options?.host ?? (typeof second === "string" ? second : "localhost"));
}

const socketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  checkSocket(args);
  return Reflect.apply(socketConnect, this, args);
} as typeof socketConnect;

const tlsConnect = tls.connect;
tls.connect = function (...args: unknown[]) {
  checkSocket(args);
  return Reflect.apply(tlsConnect, tls, args);
} as typeof tlsConnect;

type HttpOptions = { hostname?: string; host?: string; socketPath?: string };
function checkHttp([input, overrides]: unknown[]): void {
  const url = typeof input === "string" || input instanceof URL ? new URL(input) : undefined;
  const options = (url ? overrides : input) as HttpOptions | undefined;
  if (!options?.socketPath) checkHost(options?.hostname || options?.host || url?.hostname || "localhost");
}

http.ClientRequest = new Proxy(http.ClientRequest, {
  construct(target, args, newTarget) {
    checkHttp(args);
    return Reflect.construct(target, args, newTarget);
  },
});

for (const module of [http, https]) {
  for (const method of ["request", "get"] as const) {
    const send = module[method];
    module[method] = function (...args: unknown[]) {
      checkHttp(args);
      return Reflect.apply(send, module, args);
    } as typeof send;
  }
}
syncBuiltinESMExports();
