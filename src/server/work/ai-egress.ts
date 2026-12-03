import { lookup } from "node:dns/promises";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import { HttpError } from "../http";

const invalidAddress = () => new HttpError(400, "Base URL 必须是无账号、查询参数和片段的公网 HTTPS 地址。");

// Reject special-purpose ranges as well as private networks, including mapped IPv4.
export function publicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113));
  }
  if (family !== 6 || address.includes(".")) return false;
  const groups = address.toLowerCase().split("::");
  const left = groups[0] ? groups[0].split(":") : [];
  const right = groups[1] ? groups[1].split(":") : [];
  const parts = groups.length === 1 ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  const value = BigInt(`0x${parts.map((part) => part.padStart(4, "0")).join("")}`);
  const prefix = (base: string, bits: number) => value >> BigInt(128 - bits) === BigInt(base) >> BigInt(128 - bits);
  return prefix("0x20000000000000000000000000000000", 3)
    && !prefix("0x20010000000000000000000000000000", 23)
    && !prefix("0x20010db8000000000000000000000000", 32)
    && !prefix("0x20020000000000000000000000000000", 16)
    && !prefix("0x3fff0000000000000000000000000000", 20);
}

export function normalizeBaseUrl(input: string): string {
  if (input.length > 2048 || /[\\\s]/.test(input)) throw invalidAddress();
  let url: URL;
  try { url = new URL(input); } catch { throw invalidAddress(); }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || url.username || url.password || input.split("/")[2]?.includes("@")
    || url.search || url.hash || input.includes("?") || input.includes("#")
    || !hostname || hostname.endsWith(".") || hostname === "localhost" || hostname.endsWith(".localhost")
    || (isIP(hostname) ? !publicAddress(hostname) : !hostname.includes("."))) throw invalidAddress();
  return url.href.replace(/\/+$/, "");
}

type Address = { address: string; family: number };
export type AddressResolver = (hostname: string) => Promise<Address[]>;
export async function validatedAddresses(url: URL, resolver: AddressResolver = (hostname) => lookup(hostname, { all: true, verbatim: true })): Promise<Address[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await resolver(hostname);
  if (!addresses.length || addresses.some((entry) => !publicAddress(entry.address) || isIP(entry.address) !== entry.family))
    throw invalidAddress();
  return addresses;
}

// Resolve once, validate every answer, then connect only to one of those exact IPs.
// HTTPS still verifies the certificate against the original hostname and keeps its SNI.
export async function publicHttpsRequest(url: URL, init: RequestInit & { method: "GET" | "POST" }, resolver?: AddressResolver): Promise<Response> {
  normalizeBaseUrl(url.href);
  // DNS may outlive an HTTP timeout; stop waiting without ever opening a socket.
  const addresses = await new Promise<Address[]>((resolve, reject) => {
    const aborted = () => reject(new Error("aborted"));
    if (init.signal?.aborted) { aborted(); return; }
    init.signal?.addEventListener("abort", aborted, { once: true });
    validatedAddresses(url, resolver).then(resolve, reject).finally(() => init.signal?.removeEventListener("abort", aborted));
  });
  if (init.signal?.aborted) throw new Error("aborted");
  const selected = addresses[0];
  return new Promise<Response>((resolve, reject) => {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const options: RequestOptions & { autoSelectFamily: false } = {
      method: init.method, headers, agent: false, family: selected.family, autoSelectFamily: false,
      lookup: (_hostname, _options, callback) => callback(null, selected.address, selected.family),
      signal: init.signal ?? undefined,
      rejectUnauthorized: true,
    };
    const req = httpsRequest(url, options, (response) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      const status = response.statusCode;
      if (!status || status < 200 || status > 599) {
        response.destroy();
        reject(new Error("provider status"));
        return;
      }
      if (status >= 300 || status === 204 || status === 205) {
        response.destroy();
        resolve(new Response(null, { status }));
        return;
      }
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 128 * 1024) { response.destroy(new Error("response limit")); return; }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve(new Response(new Uint8Array(Buffer.concat(chunks)), { status })));
    });
    req.on("error", reject);
    req.end(init.method === "POST" ? init.body as string : undefined);
  });
}

export async function publicHttpsPost(url: URL, init: RequestInit, resolver?: AddressResolver): Promise<Response> {
  const response = await publicHttpsRequest(url, { ...init, method: "POST" }, resolver);
  if (!response.ok) throw new Error("provider status");
  return response;
}
