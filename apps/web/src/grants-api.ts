// Browser side of 許可 and of the Client IDs issued here (features.md §9, ADR-0013).
import { postJson, request } from "./api";
import type { GrantScope } from "./grant";

/** An エージェント as the server read it out of the request; `name` is its own claim. */
export type Agent = {
  name: string;
  /** Who publishes its Client ID. Null for one issued here. */
  domain: string | null;
  /** Where its token goes. */
  redirectHost: string;
  /** That is this very machine. */
  local: boolean;
};

/** What the consent screen shows. `refuseTo` takes the refusal back to the エージェント. */
export type GrantRequest = { agent: Agent; requested: GrantScope[]; refuseTo: string };

export type GrantSummary = {
  id: string;
  clientId: string;
  agent: Agent;
  scopes: GrantScope[];
  createdAt: number;
  /** When it ends unless used before; null while the エージェント has yet to pick it up. */
  expiresAt: number | null;
};

/** A Client ID issued to an エージェント that publishes none. It is no secret. */
export type IssuedAgent = { id: string; name: string; redirectUri: string; createdAt: number };

// `query` is what /authorize was opened with, as it stands: the server reads it
// anew at each step.
export const readGrantRequest = (query: string): Promise<GrantRequest> =>
  postJson("/api/grants/request", { query });

export const giveGrant = (query: string, scopes: GrantScope[]): Promise<{ redirectTo: string }> =>
  postJson("/api/grants", { query, scopes });

export const listGrants = (): Promise<GrantSummary[]> => request("/api/grants");

export const revokeGrant = (id: string): Promise<Record<string, never>> =>
  request(`/api/grants/${encodeURIComponent(id)}`, { method: "DELETE" });

export const listAgents = (): Promise<IssuedAgent[]> => request("/api/agents");

export const issueAgent = (agent: { name: string; redirectUri: string }): Promise<IssuedAgent> =>
  postJson("/api/agents", agent);

/** Takes back every 許可 given to it too. */
export const deleteAgent = (id: string): Promise<Record<string, never>> =>
  request(`/api/agents/${encodeURIComponent(id)}`, { method: "DELETE" });
