import type { Context } from "hono";
import type { Env } from "../types";

// The whole API speaks one error grammar: `{ error: { type, message? } }` with
// the status derived from the type. `message` is for humans/logs; the SPA
// switches on `type` only.
const STATUS = {
  validation_error: 400,
  challenge_mismatch: 400,
  last_credential: 400,
  // What an エージェント sent the 管理人 to /authorize with is no request 苔むす
  // can grant (ADR-0013).
  agent_request_invalid: 400,
  unauthorized: 401,
  session_expired: 401,
  registration_closed: 403,
  // An 招待 that cannot open the door: malformed, unknown, expired, revoked,
  // or used — one answer for all, so a guess learns nothing (ADR-0011).
  invite_invalid: 403,
  // A 招かれた庭 asking for what only the 管理人's 庭 may do: PATs, 招待, the
  // list of 招かれた庭 (ADR-0011).
  operator_only: 403,
  csrf_origin_mismatch: 403,
  // Authenticated with a Bearer credential where only a cookie session may act
  // (token management — a PAT must never mint or revoke PATs).
  session_required: 403,
  // A Bearer credential whose grants don't include the scope this route demands.
  insufficient_scope: 403,
  not_found: 404,
  // That Worker is already registered as a 送り側 (ADR-0012).
  sender_exists: 409,
  rate_limited: 429,
  internal: 500,
  // The document an エージェント's Client ID points to could not be had (ADR-0013).
  agent_unreachable: 502,
  auth_not_configured: 503,
  encryption_not_configured: 503,
  pat_not_configured: 503,
} as const;

export type ErrorType = keyof typeof STATUS;

export function fail(c: Context<Env>, type: ErrorType, message?: string) {
  return c.json(
    { error: { type, ...(message === undefined ? {} : { message }) } },
    STATUS[type],
  );
}
