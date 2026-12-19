import { describe, expect, it } from "vitest";
import { claimedIdentity, refusalOf } from "./oidc";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const WORKER = "fedcba9876543210fedcba9876543210";
const iss = `https://oidc.cloudflare.com/accounts/${ACCOUNT}`;
const sub = `worker:${WORKER}`;

describe("claimedIdentity", () => {
  it("reads the issuer and the subject of a deployed Worker", () => {
    expect(claimedIdentity({ iss, sub, aud: "anyone" })).toEqual({ issuer: iss, subject: sub });
  });

  it.each([
    // Where the keys are fetched from must never be the caller's choice.
    ["another host", { iss: `https://oidc.example.com/accounts/${ACCOUNT}`, sub }],
    ["our host as a prefix", { iss: `https://oidc.cloudflare.com.example.com/accounts/${ACCOUNT}`, sub }],
    ["our host as userinfo", { iss: `https://oidc.cloudflare.com@example.com/accounts/${ACCOUNT}`, sub }],
    ["plain http", { iss: `http://oidc.cloudflare.com/accounts/${ACCOUNT}`, sub }],
    ["a path that climbs out", { iss: `${iss}/../../x`, sub }],
    // The issuer of `federated_credentials`, whose tokens never leave the binding.
    ["the federated issuer", { iss: `${iss}/federated`, sub }],
    ["a trailing newline", { iss: `${iss}\n`, sub }],
    ["a Preview", { iss, sub: `${sub}:preview:0a1b` }],
    ["a local dev session", { iss, sub: `${sub}:dev` }],
    ["an upper-case id", { iss, sub: `worker:${WORKER.toUpperCase()}` }],
    ["no subject", { iss }],
    ["no issuer", { sub }],
    ["claims that are not strings", { iss: [iss], sub: [sub] }],
  ])("refuses %s", (_, claims) => {
    expect(claimedIdentity(claims)).toBeNull();
  });
});

describe("refusalOf", () => {
  const now = 1_797_490_211_500;
  const signedAt = 1_797_490_211;
  const claims = { execution: "deployed", nbf: signedAt, exp: signedAt + 300 };

  it("lets a fresh token of a deployed Worker stand", () => {
    expect(refusalOf(claims, now)).toBeNull();
  });

  it.each([
    ["a Preview", { ...claims, execution: "preview" }, "not_deployed"],
    ["no execution", { nbf: signedAt, exp: signedAt + 300 }, "not_deployed"],
    ["no nbf", { execution: "deployed", exp: signedAt + 300 }, "not_yet_valid"],
    ["no exp", { execution: "deployed", nbf: signedAt }, "expired"],
    ["times as text", { ...claims, exp: String(signedAt + 300) }, "expired"],
  ])("%s -> %s", (_, refused, want) => {
    expect(refusalOf(refused, now)).toBe(want);
  });

  it("allows the signer's clock a minute, and no more", () => {
    expect(refusalOf({ ...claims, nbf: signedAt + 60 }, now)).toBeNull();
    expect(refusalOf({ ...claims, nbf: signedAt + 61 }, now)).toBe("not_yet_valid");
  });

  it("allows nothing past exp", () => {
    const exp = signedAt + 300;
    expect(refusalOf(claims, exp * 1000 - 1)).toBeNull();
    expect(refusalOf(claims, exp * 1000)).toBe("expired");
  });
});
