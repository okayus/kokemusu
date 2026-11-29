import { lt } from "drizzle-orm";
import { createDb, type Db } from "./db";
import { invite, session } from "./db/schema";
import type { Bindings } from "./types";

/**
 * The sessions past their expiry. A presented one is deleted on the spot
 * (middleware/session.ts, the same `expires_at < now`); this catches the ones
 * never presented again — a cleared cookie, another device.
 */
export const sweepExpiredSessions = (db: Db, now: number) =>
  db.delete(session).where(lt(session.expiresAt, now));

/**
 * The 招待 past their expiry (ADR-0011). They no longer open the door
 * (register/begin and verify check `expires_at`) and the settings list leaves
 * them out; this only keeps the table to the live ones.
 */
export const sweepExpiredInvites = (db: Db, now: number) =>
  db.delete(invite).where(lt(invite.expiresAt, now));

// Hourly (wrangler.jsonc triggers). The counts go to the log (`wrangler tail`),
// one line each — the sessions line keeps the wording docs/status.md checks.
export async function runScheduled(event: ScheduledController, env: Bindings): Promise<void> {
  const db = createDb(env.DB);
  const sessions = await sweepExpiredSessions(db, event.scheduledTime).run();
  console.log("[cron] swept expired sessions:", sessions.meta.changes);
  const invites = await sweepExpiredInvites(db, event.scheduledTime).run();
  console.log("[cron] swept expired invites:", invites.meta.changes);
}
