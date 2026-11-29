// Browser side of 招待 and the 招かれた庭 (ADR-0011). Minting is the only call
// that ever sees the raw token, in its 201 response — keep it in component
// state, never in a store, the URL or localStorage (like a PAT's).
import { postJson, request } from "./api";

/** An 招待 that still opens the door. */
export type InviteSummary = { id: string; createdAt: number; expiresAt: number };

/** The 201 body of a mint — `token` goes into the link, shown once. */
export type CreatedInvite = InviteSummary & { token: string };

/** A 招かれた庭, as the 管理人 sees it in the list. */
export type GardenSummary = { id: string; displayName: string; invitedAt: number };

export const listInvites = (): Promise<InviteSummary[]> => request("/api/invites");

export const createInvite = (): Promise<CreatedInvite> => postJson("/api/invites");

export const revokeInvite = (id: string): Promise<Record<string, never>> =>
  request(`/api/invites/${encodeURIComponent(id)}`, { method: "DELETE" });

export const listGardens = (): Promise<GardenSummary[]> => request("/api/gardens");

/** A 招かれた庭 — the caller's own (leaving), or one the 管理人 made. */
export const deleteGarden = (id: string): Promise<Record<string, never>> =>
  request(`/api/gardens/${encodeURIComponent(id)}`, { method: "DELETE" });
