import { describe, expect, it } from "vitest";
import * as server from "../worker/core/grant";
import { GRANT_SCOPES, isAuthorizePath } from "./grant";

describe("許可 in the browser", () => {
  it("has the server's names, in its order", () => {
    expect(GRANT_SCOPES).toEqual(server.GRANT_SCOPES);
  });

  it("knows where an エージェント asks for one", () => {
    expect(isAuthorizePath("/authorize")).toBe(true);
    expect(isAuthorizePath("/authorize/x")).toBe(false);
    expect(isAuthorizePath("/")).toBe(false);
  });
});
