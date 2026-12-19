import { describe, expect, it } from "vitest";
import { app } from "../index";
import { TEST_ORIGIN, testEnv } from "../test-support";
import { createSenderSchema } from "./senders";

// D1-free like tokens.test.ts: the gates and the shape. The registration
// round-trip is e2e (e2e/senders.spec.ts).

describe("送り側の登録 sits behind the session gate", () => {
  it.each([
    ["GET", "/api/senders"],
    ["POST", "/api/senders"],
    ["DELETE", "/api/senders/some-id"],
  ])("%s %s without a session is 401", async (method, path) => {
    const res = await app.request(path, { method, headers: { Origin: TEST_ORIGIN } }, testEnv());
    expect(res.status).toBe(401);
  });
});

describe("createSenderSchema", () => {
  const sender = {
    name: "mazuoboeru",
    issuer: `https://oidc.cloudflare.com/accounts/${"a".repeat(32)}`,
    subject: `worker:${"1".repeat(32)}`,
  };

  it("takes what `wrangler deploy` prints, spaces around it included", () => {
    const pasted = { name: " mazuoboeru ", issuer: `${sender.issuer}\n`, subject: ` ${sender.subject}` };
    expect(createSenderSchema.parse(pasted)).toEqual(sender);
  });

  it.each([
    ["a blank name", { name: "   " }],
    ["an oversized name", { name: "x".repeat(101) }],
    ["another issuer", { issuer: "https://token.actions.githubusercontent.com" }],
    ["the federated issuer", { issuer: `${sender.issuer}/federated` }],
    ["a bare Worker id", { subject: "1".repeat(32) }],
    ["a Preview", { subject: `${sender.subject}:preview:0a1b` }],
    ["a prefix match", { subject: "worker:*" }],
  ])("refuses %s", (_, over) => {
    expect(createSenderSchema.safeParse({ ...sender, ...over }).success).toBe(false);
  });
});
