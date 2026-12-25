import { pathKey } from "./view";

// 許可 (CONTEXT.md, ADR-0013) in the browser. The three names are
// worker/core/grant.ts's, spelled once more because the SPA must not import
// Worker modules; grant.test.ts holds the two together.

export const GRANT_SCOPES = ["post:read", "post:write", "post:edit"] as const;

export type GrantScope = (typeof GRANT_SCOPES)[number];

export const SCOPE_LABELS: Record<GrantScope, string> = {
  "post:read": "読む",
  "post:write": "積む",
  "post:edit": "編集する",
};

/** Whether a pathname is where an エージェント sends the 管理人 to ask for a 許可. */
export const isAuthorizePath = (pathname: string): boolean => pathKey(pathname) === "/authorize";
