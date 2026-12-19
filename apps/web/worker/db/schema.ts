// Kokemusu schema — the shape of docs/data-model.md, in Drizzle form.
//
// Two rules this file is built around (docs/plans/vertical-slice.md, skill
// `cloudflare-d1-drizzle-migration`):
//
//  1. Migrations never REBUILD a table. D1 ignores `PRAGMA foreign_keys=OFF`,
//     so any change that rebuilds one (NULL → NOT NULL, type change, rename)
//     emits `DROP TABLE <parent>` and cascade-deletes every child row. `user`,
//     `post` and `tag` are CASCADE parents, so their NOT NULL columns are
//     decided here and never touched again. Safe shapes: a NULLABLE column, a
//     new leaf table, an index — and DROPPING a column, which SQLite does in
//     place, so it is subtractive without being a rebuild (drop the index
//     first: an indexed column cannot be dropped). `migrations.test.ts` is the
//     guard — it fails on the rebuild markers in any generated file.
//     The exceptions on record, both while the data was small and both with
//     `post_tags` stashed in a plain table across the `DROP TABLE post` and
//     restored after the rename: 0004 (ADR-0005) gave `post` its NOT NULL day
//     axis, and 0006 (ADR-0007) carved the 厚み CHECKs into it — a CHECK cannot
//     be added in place either. The guard exempts those two files alone and
//     pins their statement order instead.
//  2. Timestamps are epoch ms in a plain `integer` (docs/data-model.md 規約),
//     not Drizzle's `timestamp_ms` mode: the domain functions (`dayKey`) take
//     numbers, and the wire format stays JSON-native.
//
// Deliberately NOT here — all leaf tables, addable later without a rebuild:
// `tag_alias` (Phase 2), `attachment` (Phase 4). `api_token` joined in 0002
// exactly that way (additive: one CREATE TABLE + two indexes), `invite` in
// 0007 with `user.invited_at` as a NULLABLE column beside it (ADR-0011), and
// `sender` in 0008 (ADR-0012); `deleted_at`
// left `post` in 0003 the other safe way (DROP INDEX → ALTER TABLE DROP COLUMN),
// and `title` (the 見出し, retired by ADR-0006) in 0005 the same way — no index
// covered it, so the one DROP COLUMN was the whole migration.

import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { POST_KINDS } from "../core/kind";

/**
 * A 庭's 持ち主 (CONTEXT.md). Passkey-only, so no password column. One row is
 * the 管理人's 庭 — made through the registration token — and every other row
 * is a 庭 made through an 招待 (ADR-0011).
 */
export const user = sqliteTable(
  "user",
  {
    id: text("id").primaryKey(),
    displayName: text("display_name").notNull(),
    createdAt: integer("created_at").notNull(),
    // When the 招待 was used. NULL = the 管理人's 庭: a NULLABLE column so 0007
    // could add it in place, and every row before 0007 is the 管理人's.
    invitedAt: integer("invited_at"),
  },
  (t) => [
    // At most one 管理人's 庭. SQLite's UNIQUE lets NULLs repeat, so the index
    // is over the expression instead: every row the WHERE keeps evaluates it to
    // the same 1, and a second such row is a UNIQUE violation. Raw SQL rather
    // than ${t.invitedAt}, which drizzle-kit would qualify as "user"."invited_at".
    uniqueIndex("user_operator_unq")
      .on(sql`(invited_at IS NULL)`)
      .where(sql`invited_at IS NULL`),
  ],
);

/**
 * 招待 (CONTEXT.md, ADR-0011): a single-use way into a new 庭, issued by the
 * 管理人 only. The raw token — base64url of 32 random bytes — rides in the
 * link's fragment and is shown once; D1 holds its sha256. Using it
 * (register/verify) or revoking it deletes the row, so a row that exists is an
 * 招待 that still opens the door until `expires_at`. A leaf table: nothing
 * references it, and it references nothing.
 */
export const invite = sqliteTable(
  "invite",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [uniqueIndex("invite_token_hash_unq").on(t.tokenHash)],
);

/** A registered WebAuthn passkey. `id` is the credential ID itself, not a UUID. */
export const credential = sqliteTable(
  "credential",
  {
    // base64url credential ID — what `login/verify` looks up from `response.id`.
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // COSE public key, base64url. Text rather than BLOB so a `d1 execute` dump
    // stays readable.
    publicKey: text("public_key").notNull(),
    // Signature counter. Synced passkeys (iCloud / Google) always report 0, so
    // the regression check must run only when the stored value is non-zero.
    counter: integer("counter").notNull(),
    // JSON array of AuthenticatorTransport ("internal" / "hybrid" / …).
    transports: text("transports"),
    deviceName: text("device_name"),
    backedUp: integer("backed_up", { mode: "boolean" }).notNull(),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
  },
  (t) => [index("credential_user_id_idx").on(t.userId)],
);

/**
 * Server-side backing for the session JWT: the `sid` claim is this row's id, so
 * deleting the row revokes the session immediately. 30-day sliding expiry.
 * WebAuthn challenges get no table — they live in a signed 5-minute cookie.
 */
export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("session_user_id_idx").on(t.userId),
    // Cron sweep of expired rows.
    index("session_expires_at_idx").on(t.expiresAt),
  ],
);

/**
 * Personal access token for API 自動投稿 (features.md §7, ADR-0002). The raw
 * token — `kokemusu_pat_` + base64url(32 random bytes) — is shown once at mint
 * time and never stored: `token_hash` is sha256(token + PAT_PEPPER) hex, so a
 * D1 dump holds no live credential. `revoked_at` is a soft flag; the row stays
 * as the audit trail (name / created / last used / when it died).
 */
export const apiToken = sqliteTable(
  "api_token",
  {
    // Public id (the settings list and DELETE /api/tokens/:id) — NOT the token.
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // User-chosen label, e.g. "mazuoboeru".
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    // JSON array of Scope (core/pat.ts). Unknown entries are dropped on parse.
    scopes: text("scopes").notNull(),
    createdAt: integer("created_at").notNull(),
    // Throttled to ≤ 1 write per hour per token (core/pat.ts shouldTouchLastUsed).
    lastUsedAt: integer("last_used_at"),
    // null = no expiry (the senders are long-running Workers; revocation is the control).
    expiresAt: integer("expires_at"),
    // null = live. Set instead of DELETE so "いつ死んだか" stays visible.
    revokedAt: integer("revoked_at"),
  },
  (t) => [
    // The auth hot path: one indexed point read per Bearer request.
    uniqueIndex("api_token_token_hash_unq").on(t.tokenHash),
    // The settings list.
    index("api_token_user_id_revoked_at_idx").on(t.userId, t.revokedAt),
  ],
);

/**
 * 送り側の登録 (CONTEXT.md, ADR-0012): a Cloudflare Worker that may create 苔片
 * by proving who it is, with no PAT to hold. `issuer` and `subject` are the
 * `iss` and `sub` of its OIDC tokens, compared whole. None of it is a secret,
 * so 登録を外す deletes the row instead of marking it dead. A leaf table.
 */
export const sender = sqliteTable(
  "sender",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // User-chosen label, e.g. "mazuoboeru".
    name: text("name").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    // JSON array of Scope (core/pat.ts), as in api_token.
    scopes: text("scopes").notNull(),
    createdAt: integer("created_at").notNull(),
    // Throttled to ≤ 1 write per hour, as in api_token.
    lastUsedAt: integer("last_used_at"),
  },
  // The auth hot path, and the rule that one Worker posts into one 庭.
  (t) => [uniqueIndex("sender_issuer_subject_unq").on(t.issuer, t.subject)],
);

/**
 * 苔片 — one entry. The body is ciphertext; everything else is plaintext.
 *
 * The axis every visualization stacks on is the 「日」 range `first_day` …
 * `last_day` (ADR-0005), not `created_at`: a 苔片 can be stacked on a past day,
 * or span the days it was there (続く苔片, CONTEXT.md). Both are JST calendar
 * days as `YYYY-MM-DD` text, so comparing the strings IS comparing the days and
 * the read side never converts a zone — `dayKey()` runs on the write side only.
 *
 * The days are one of two shapes (core/stacking.ts `Stacking`, ADR-0007): a
 * single day, or a range with a 厚み. The three CHECKs below are that sum type
 * carved into the table, so no row can be a third thing — NULL `thickness`
 * means "single day" and nothing else.
 */
export const post = sqliteTable(
  "post",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // `k<keyId>.<iv>.<ciphertext>` (ADR-0001). Plaintext never reaches D1.
    body: text("body").notNull(),
    // Plaintext metadata describing how the DECRYPTED body should be read.
    bodyFormat: text("body_format").notNull().default("markdown"),
    // First and last 「日」, inclusive. A single-day 苔片 has them equal — never
    // NULL, so no reader needs a COALESCE (the forgotten-`isNull(deleted_at)`
    // class of bug ADR-0003 retired). Writers keep first_day <= last_day <= today.
    firstDay: text("first_day").notNull(),
    lastDay: text("last_day").notNull(),
    // 厚み (CONTEXT.md, ADR-0007): of a 続く苔片, 1..100 — the share of its days
    // it was worked on, so its 量 is days × thickness / 100, computed on read
    // (core/stacking.ts `amountOf`) and never stored. NULL ⇔ `first_day =
    // last_day` (post_thickness_iff_span below): a single day has no 厚み — it
    // IS one day at 100% — so the NULL is not a sentinel but the other case.
    thickness: integer("thickness"),
    // 向き (core/kind.ts): input / output / both. NULL = 未分類 — every row from
    // before 0004, and any 苔片 stacked without one. The enum is TypeScript-only
    // (no CHECK constraint), so widening it later is not a rebuild.
    kind: text("kind", { enum: POST_KINDS }),
    // Epoch ms of the moment the row was written (投稿した瞬間) — the same meaning
    // as every other created_at, and the one column with a time of day in it.
    // Not the axis: 0001–0003 read the day out of it with dayKey(); 0004 moved
    // that day into first_day / last_day for good.
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    // No `deleted_at`: deletion is physical (ADR-0003). 0001 carried the column
    // and its index; 0003 dropped both — see rule 1 at the top of this file.
    // No `title` either: ADR-0006 retired the 見出し and 0005 dropped it the
    // same way (0001–0004 carried it, encrypted like the body).
  },
  (t) => [
    // The feed's order (first_day DESC, created_at DESC, id DESC) and the
    // `first_day <= to` half of every period overlap. 0004 replaced
    // post_user_id_created_at_idx with it.
    index("post_user_id_first_day_created_at_idx").on(t.userId, t.firstDay, t.createdAt),
    // The `Stacking` sum type (core/stacking.ts) as constraints, so the table
    // itself cannot hold a shape the type has no case for. Changing any of
    // them is a rebuild (rule 1) — they are meant to be permanent.
    // 1. A range runs forwards (day keys of 4-digit years order as strings).
    check("post_days_ordered", sql`${t.firstDay} <= ${t.lastDay}`),
    // 2. Exactly the ranges carry a 厚み: single day ⇔ NULL.
    check("post_thickness_iff_span", sql`(${t.firstDay} = ${t.lastDay}) = (${t.thickness} IS NULL)`),
    // 3. A 厚み is 1..100 (core's branded `Thickness`).
    check("post_thickness_range", sql`${t.thickness} IS NULL OR ${t.thickness} BETWEEN 1 AND 100`),
  ],
);

/** A tag (石). `norm` absorbs the ways the same tag gets typed. */
export const tag = sqliteTable(
  "tag",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Display form — whatever spelling created the tag first ("TypeScript").
    name: text("name").notNull(),
    // trim + NFKC + toLowerCase, computed in `normalizeTagName`. Unique per
    // user, so "TypeScript" / "typescript" / " typescript " land on one stone.
    // `COLLATE NOCASE` would only fold ASCII case, missing e.g. "ＴＳ".
    norm: text("norm").notNull(),
    color: text("color"),
    emoji: text("emoji"),
    description: text("description"),
    archivedAt: integer("archived_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("tag_user_id_norm_unq").on(t.userId, t.norm)],
);

/**
 * post ↔ tag. The composite primary key already gives SQLite an implicit index
 * over (post_id, tag_id), which covers every `WHERE post_id = ?` lookup — so
 * only the reverse direction needs an explicit index.
 */
export const postTags = sqliteTable(
  "post_tags",
  {
    postId: text("post_id")
      .notNull()
      .references(() => post.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tag.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.tagId] }),
    index("post_tags_tag_id_idx").on(t.tagId),
  ],
);
