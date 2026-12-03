import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createCloudflareAccessVerifier, type OpsPermission } from "./cloudflare-access";

const teamDomain = "deptflow-fixture.cloudflareaccess.com";
const issuer = `https://${teamDomain}`;
const audience = "a".repeat(64);
const diagnostics = `${"b".repeat(32)}.access`;
const deploy = `${"c".repeat(32)}.access`;
const initialTime = 1_900_000_000;
const first = generateKeyPairSync("rsa", { modulusLength: 2048 });
const second = generateKeyPairSync("rsa", { modulusLength: 2048 });

function jwk(kid: string, publicKey: KeyObject) {
  return { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
}

const firstKey = jwk("first", first.publicKey);
const secondKey = jwk("second", second.publicKey);

function signedToken(
  changes: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
  privateKey = first.privateKey,
) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = [
    encode({ alg: "RS256", typ: "JWT", kid: "first", ...header }),
    encode({
      type: "app", sub: "", iss: issuer, aud: [audience], iat: initialTime,
      exp: initialTime + 1800, common_name: diagnostics, ...changes,
    }),
  ].join(".");
  return `${input}.${sign("sha256", Buffer.from(input), privateKey).toString("base64url")}`;
}

function fixture() {
  let now = initialTime * 1000;
  const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ keys: [firstKey] }));
  const permissions = new Map<string, ReadonlySet<OpsPermission>>([
    [diagnostics, new Set(["diagnostics:read"])],
    [deploy, new Set(["diagnostics:read", "deploy:write"])],
  ]);
  const verify = createCloudflareAccessVerifier({ teamDomain, audience, permissionsFor: (id) => permissions.get(id) }, {
    fetch: request, now: () => now,
  });
  return { verify, request, permissions, advance: (seconds: number) => { now += seconds * 1000; } };
}

describe("Cloudflare Access identity for maintenance", () => {
  it("checks the configured team and applies current instance permissions on every request", async () => {
    const { verify, request, permissions } = fixture();
    await expect(verify(signedToken(), "diagnostics:read")).resolves.toEqual({ clientId: diagnostics });
    await expect(verify(signedToken(), "deploy:write")).rejects.toMatchObject({ status: 403 });
    await expect(verify(signedToken({ common_name: deploy }), "deploy:write")).resolves.toEqual({ clientId: deploy });
    permissions.delete(deploy);
    await expect(verify(signedToken({ common_name: deploy }), "deploy:write")).rejects.toMatchObject({ status: 403 });
    expect(request).toHaveBeenCalledExactlyOnceWith(`${issuer}/cdn-cgi/access/certs`, expect.objectContaining({ redirect: "error" }));
  });

  it("rejects missing, mistargeted, user, and out-of-time tokens before fetching keys", async () => {
    const { verify, request } = fixture();
    const tokens = [
      null, "bad.header.signature", "a".repeat(8193),
      signedToken({ iss: "https://other.cloudflareaccess.com" }),
      signedToken({ aud: ["other"] }),
      signedToken({ type: "org" }),
      signedToken({ sub: "user-id" }),
      signedToken({ common_name: undefined }),
      signedToken({ exp: initialTime }),
      signedToken({ iat: initialTime + 1 }),
      signedToken({ nbf: initialTime + 1 }),
      signedToken({}, { alg: "HS256" }),
      signedToken({}, { jku: "https://wrong.example.test/keys" }),
    ];
    for (const token of tokens)
      await expect(verify(token, "diagnostics:read")).rejects.toMatchObject({ status: 401 });
    expect(request).not.toHaveBeenCalled();
    await expect(verify(signedToken({}, {}, second.privateKey), "diagnostics:read")).rejects.toMatchObject({ status: 401 });
  });

  it("refreshes rotated keys once for simultaneous requests and keeps valid keys during a short outage", async () => {
    const { verify, request, advance } = fixture();
    await verify(signedToken(), "diagnostics:read");
    advance(31);
    const rotated = signedToken({}, { kid: "second" }, second.privateKey);
    request.mockImplementationOnce(async () => Response.json({ keys: [secondKey, firstKey] }));
    await Promise.all([
      verify(rotated, "diagnostics:read"),
      verify(rotated, "diagnostics:read"),
      verify(signedToken(), "diagnostics:read"),
    ]);
    expect(request).toHaveBeenCalledTimes(2);

    advance(31);
    request.mockRejectedValue(new Error("unreachable"));
    await expect(verify(signedToken({}, { kid: "unknown" }), "diagnostics:read")).rejects.toMatchObject({ status: 401 });
    await expect(verify(signedToken({}, { kid: "other" }), "diagnostics:read")).rejects.toMatchObject({ status: 401 });
    await expect(verify(rotated, "diagnostics:read")).resolves.toEqual({ clientId: diagnostics });
    expect(request).toHaveBeenCalledTimes(3);
    advance(300);
    await expect(verify(rotated, "diagnostics:read")).rejects.toMatchObject({ status: 503 });
    await expect(verify(signedToken(), "diagnostics:read")).rejects.toMatchObject({ status: 503 });
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("fails closed for oversized or invalid JWKS documents", async () => {
    const { verify, request, advance } = fixture();
    request.mockImplementationOnce(async () => new Response("x".repeat(65 * 1024)));
    await expect(verify(signedToken(), "diagnostics:read")).rejects.toMatchObject({ status: 503 });
    advance(31);
    request.mockImplementationOnce(async () => Response.json({ keys: [firstKey, firstKey] }));
    await expect(verify(signedToken(), "diagnostics:read")).rejects.toMatchObject({ status: 503 });
  });
});
