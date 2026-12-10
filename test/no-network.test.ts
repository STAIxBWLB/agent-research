import { expect, jest, mock, test } from "bun:test";
import { ClientRequest, get as httpGet } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";

test("Bun test preload blocks outbound requests at each network entry point", async () => {
  const host = "outside.invalid", error = `Test network blocked: ${host}`;
  await expect(fetch(`https://${host}/`)).rejects.toThrow(error);
  expect(() => fetch.preconnect(`https://${host}/`)).toThrow(error);
  expect(() => httpGet(`http://${host}/`)).toThrow(error);
  expect(() => httpsRequest({ hostname: host })).toThrow(error);
  expect(() => netConnect(443, host)).toThrow(error);
  expect(() => tlsConnect({ port: 443, host })).toThrow(error);
});

test("loopback HTTP remains available and fetch checks redirect destinations", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/redirect") return Response.redirect("http://outside.invalid/");
      return new Response("loopback");
    },
  });
  try {
    expect(await (await fetch(server.url)).text()).toBe("loopback");
    await expect(fetch(new URL("/redirect", server.url))).rejects.toThrow("Test network blocked: outside.invalid");
  } finally {
    await server.stop(true);
  }
});

test("ClientRequest, Bun.fetch, Bun.connect and WebSocket refuse external hosts", async () => {
  const host = "outside.invalid", error = `Test network blocked: ${host}`;
  expect(() => new ClientRequest(`http://${host}/`)).toThrow(error);
  await expect(Bun.fetch(`https://${host}/`)).rejects.toThrow(error);
  expect(() => Bun.fetch.preconnect(`https://${host}/`)).toThrow(error);
  await expect(Bun.connect({ hostname: host, port: 443, socket: { data() {} } })).rejects.toThrow(error);
  expect(() => new WebSocket(`wss://${host}/`)).toThrow(error);
  expect(() => new WebSocket("ws://localhost/", { proxy: `http://${host}/` })).toThrow(error);
});

test("the additional network guards preserve loopback connections", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) {
      if (new URL(request.url).pathname === "/socket" && server.upgrade(request)) return;
      return new Response("loopback");
    },
    websocket: { message(socket, message) { socket.send(message); } },
  });
  try {
    expect(await (await Bun.fetch(server.url)).text()).toBe("loopback");
    const response = await new Promise<string>((resolve, reject) => {
      const request = new ClientRequest(server.url, response => {
        let body = "";
        response.setEncoding("utf8").on("data", chunk => { body += chunk; });
        response.on("end", () => resolve(body)).on("error", reject);
      });
      request.on("error", reject);
      request.end();
    });
    expect(response).toBe("loopback");

    const socket = await Bun.connect({ hostname: "127.0.0.1", port: server.port!, socket: { data() {} } });
    socket.end();

    const url = new URL("/socket", server.url);
    url.protocol = "ws:";
    const webSocket = new WebSocket(url);
    try {
      const echo = await new Promise<unknown>((resolve, reject) => {
        webSocket.addEventListener("error", reject, { once: true });
        webSocket.addEventListener("open", () => webSocket.send("loopback"), { once: true });
        webSocket.addEventListener("message", event => resolve(event.data), { once: true });
      });
      expect(echo).toBe("loopback");
    } finally {
      webSocket.close();
    }
  } finally {
    await server.stop(true);
  }
});

test("both fetch entry points refuse S3 before delegating to Bun", async () => {
  const url = "s3://outside.invalid/object";
  // An already-aborted signal keeps a guard regression from making a real request.
  const init = { signal: AbortSignal.abort() };
  await expect(fetch(url, init)).rejects.toThrow("Test network blocked: outside.invalid");
  await expect(Bun.fetch(url, init)).rejects.toThrow("Test network blocked: outside.invalid");
  expect(await (await Bun.fetch("data:text/plain,local")).text()).toBe("local");
});

for (const [name, restore] of [
  ["mock.restore", () => mock.restore()],
  ["jest.restoreAllMocks", () => jest.restoreAllMocks()],
] as const) {
  test(`${name} can restore the native Bun.fetch`, () => {
    const installed = Bun.fetch;
    restore();
    expect(Bun.fetch).not.toBe(installed);
  });

  test(`the test after ${name} gets guarded Bun.fetch and preconnect`, async () => {
    const url = "https://outside.invalid/", error = "Test network blocked: outside.invalid";
    await expect(Bun.fetch(url, { signal: AbortSignal.abort() })).rejects.toThrow(error);
    expect(() => Bun.fetch.preconnect(url)).toThrow(error);
  });
}
