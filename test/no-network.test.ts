import { expect, test } from "bun:test";
import { get as httpGet } from "node:http";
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
