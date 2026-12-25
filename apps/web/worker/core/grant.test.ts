import { describe, expect, it } from "vitest";
import { grantRefOf, grantScopes, isRedirectUri } from "./grant";

describe("grantScopes", () => {
  it("keeps the 許可 there are, each once, in one order", () => {
    expect(grantScopes(["post:edit", "openid", "post:read", "post:edit"])).toEqual([
      "post:read",
      "post:edit",
    ]);
  });
});

describe("grantRefOf", () => {
  it("reads which 許可 a credential says it belongs to", () => {
    expect(grantRefOf("garden-1:grant_1:secret")).toEqual({ userId: "garden-1", grantId: "grant_1" });
  });

  it.each([
    ["nothing", ""],
    ["a PAT", "kokemusu_pat_x"],
    ["two parts", "garden:grant"],
    ["four parts", "garden:grant:secret:more"],
    ["an empty part", "garden::secret"],
    ["a trailing newline", "garden:grant:secret\n"],
    ["a part no KV key could hold", `${"g".repeat(513)}:grant:secret`],
  ])("is null for %s", (_, credential) => {
    expect(grantRefOf(credential)).toBeNull();
  });
});

describe("isRedirectUri", () => {
  it.each([
    "https://agent.example/oauth/callback",
    "http://localhost/oauth/callback",
    "http://127.0.0.1:33418",
    "http://[::1]:7777/oauth/callback",
  ])("takes %s", (uri) => {
    expect(isRedirectUri(uri)).toBe(true);
  });

  it.each([
    "http://agent.example/oauth/callback",
    "http://localhost.agent.example/oauth/callback",
    "https://localhost@agent.example/oauth/callback",
    "https://agent.example/oauth/callback#",
    "agent://oauth/callback",
    "javascript:alert(1)",
    "localhost/oauth/callback",
    "",
  ])("refuses %j", (uri) => {
    expect(isRedirectUri(uri)).toBe(false);
  });
});
