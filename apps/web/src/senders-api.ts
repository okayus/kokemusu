// Browser side of 送り側の登録 (features.md §7, ADR-0012).
import { postJson, request } from "./api";

/** A Cloudflare Worker that may post, known by the `iss` and `sub` of its tokens. */
export type WorkerSender = { name: string; issuer: string; subject: string };

export type SenderSummary = WorkerSender & {
  id: string;
  scopes: string[];
  createdAt: number;
  lastUsedAt: number | null;
};

export const listSenders = (): Promise<SenderSummary[]> => request("/api/senders");

export const registerSender = (sender: WorkerSender): Promise<SenderSummary> =>
  postJson("/api/senders", sender);

export const removeSender = (id: string): Promise<Record<string, never>> =>
  request(`/api/senders/${encodeURIComponent(id)}`, { method: "DELETE" });
