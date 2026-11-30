// 招待 (CONTEXT.md, ADR-0011) — the pure decision layer. Nothing here reads
// env, touches D1 or logs; the boundary (routes/invites.ts, routes/auth.ts)
// supplies the random bytes and the clock.

import { toBase64Url } from "../lib/base64url";

/** 32 random bytes = 256 bits; base64url makes 43 chars, no padding. */
export const INVITE_TOKEN_BYTES = 32;

/** An 招待 opens the door for 30 days from the moment it is made. */
export const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The raw token: what rides in the link's fragment and is shown once. */
export const inviteTokenFromBytes = (bytes: Uint8Array): string => toBase64Url(bytes);

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Whether a presented token could be one we made. Junk fails here with a regex
 * — no hash, no D1 — so a scanner spraying register/begin never reaches the
 * database, the PAT prefix check's role (core/pat.ts).
 */
export const isInviteTokenShape = (token: string): boolean => TOKEN_SHAPE.test(token);

/** The moment an 招待 made at `createdAt` stops opening the door. */
export const inviteExpiresAt = (createdAt: number): number => createdAt + INVITE_TTL_MS;
