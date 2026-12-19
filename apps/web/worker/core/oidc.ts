// Worker identities (features.md §7, ADR-0012) — the pure half, beside
// core/pat.ts. The boundary (middleware/oidc.ts) reads D1, fetches the keys and
// checks the signature.

/**
 * `iss` of the tokens a Worker gets from its `oidc_tokens` binding: one issuer
 * per Cloudflare account. The signing keys are fetched from under this URL, so
 * the shape is also what keeps a caller from choosing where we fetch.
 */
export const WORKER_ISSUER = /^https:\/\/oidc\.cloudflare\.com\/accounts\/[0-9a-f]{32}$/;

/**
 * `sub` of a deployed Worker. Deliberately too narrow for a Preview
 * (`worker:<id>:preview:<id>`) and a local dev session (`worker:<id>:dev`).
 */
export const WORKER_SUBJECT = /^worker:[0-9a-f]{32}$/;

export type WorkerIdentity = { issuer: string; subject: string };

/** Who a token says it is from, before anything proves it; null when no such Worker could be registered. */
export function claimedIdentity(claims: Record<string, unknown>): WorkerIdentity | null {
  const { iss, sub } = claims;
  if (typeof iss !== "string" || !WORKER_ISSUER.test(iss)) return null;
  if (typeof sub !== "string" || !WORKER_SUBJECT.test(sub)) return null;
  return { issuer: iss, subject: sub };
}

/** `nbf` is the second of signing, so a signer whose clock runs ahead of ours looks early. */
const CLOCK_SKEW_MS = 60_000;

export type TokenRefusal = "not_deployed" | "not_yet_valid" | "expired";

/** What still speaks against a token whose signature, issuer, subject and audience hold. A missing claim refuses. */
export function refusalOf(claims: Record<string, unknown>, now: number): TokenRefusal | null {
  const { execution, nbf, exp } = claims;
  if (execution !== "deployed") return "not_deployed";
  if (typeof nbf !== "number" || nbf * 1000 > now + CLOCK_SKEW_MS) return "not_yet_valid";
  if (typeof exp !== "number" || exp * 1000 <= now) return "expired";
  return null;
}
