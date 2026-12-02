import { lookup } from "node:dns/promises";
import { request, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";
import { documentUrl, type DocumentRecord } from "./documents.ts";

type MediaType = NonNullable<DocumentRecord["pin"]>["mediaType"];
export class DocumentFetchError extends Error {
  constructor(host: string, kind: string, status?: number) { super(`${host}: ${kind}${status ? ` ${status}` : ""}`); }
}
export type DocumentFetch = (url: string) => Promise<{ bytes: Uint8Array; mediaType: MediaType }>;
const MAX_BYTES = 2 * 1024 * 1024;
const blocked = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blocked.addSubnet(address, bits);
for (const [address, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const)
  blocked.addSubnet(address, bits, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function publicDocumentAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4 ? !blocked.check(address) : family === 6 && !address.includes("%") && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

export function documentResponseType(contentType: string | undefined, encoding: string | undefined): MediaType | undefined {
  const mediaType = contentType?.split(";")[0]?.trim().toLowerCase();
  if (encoding && encoding.trim().toLowerCase() !== "identity") return undefined;
  return mediaType === "application/pdf" || mediaType === "text/html" ? mediaType : undefined;
}

export const fetchDocument: DocumentFetch = async input => {
  const url = documentUrl(input), hostname = url.hostname.replace(/^\[|\]$/g, "");
  const signal = AbortSignal.timeout(20_000);
  const fail = (kind: string, status?: number) => new DocumentFetchError(url.host, kind, status);
  const targets = await new Promise<{ address: string; family: number }[]>(resolve => {
    const stop = () => resolve([]);
    signal.addEventListener("abort", stop, { once: true });
    lookup(hostname, { all: true }).then(resolve, stop).finally(() => signal.removeEventListener("abort", stop));
  });
  if (!targets.length || signal.aborted) throw fail("network");
  if (targets.some(target => !publicDocumentAddress(target.address))) throw fail("non-public destination");
  const target = targets[0]!;
  return new Promise((resolve, reject) => {
    const options: RequestOptions & { autoSelectFamily: false } = {
      agent: false, signal, rejectUnauthorized: true, autoSelectFamily: false,
      lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      headers: { "accept-encoding": "identity", accept: "application/pdf, text/html" },
    };
    const req = request(url, options, res => {
      const status = res.statusCode;
      const mediaType = documentResponseType(res.headers["content-type"], res.headers["content-encoding"]);
      const length = res.headers["content-length"];
      if (status !== 200 || !mediaType || (length !== undefined && Number(length) > MAX_BYTES)) {
        res.destroy();
        reject(fail("refused response", status));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          reject(fail("size limit", status));
          res.destroy();
        } else chunks.push(chunk);
      });
      res.on("error", () => reject(fail("network", status)));
      res.on("close", () => { if (!res.complete) reject(fail("incomplete response", status)); });
      res.on("end", () => {
        if (!res.complete || !size || (length !== undefined && Number(length) !== size)) reject(fail("incomplete response", status));
        else resolve({ bytes: Buffer.concat(chunks), mediaType });
      });
    });
    req.on("error", () => reject(fail("network")));
    req.end();
  });
};
