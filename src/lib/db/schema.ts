/**
 * D1 (SQLite) schema, defined with Drizzle. `pnpm db:generate` writes
 * migrations from this file into ./drizzle; `wrangler d1 migrations
 * apply` runs them (locally for `pnpm dev` and tests, remotely before
 * every deploy). Runtime code queries D1 directly with hand-written SQL
 * (state.ts, usage-log.ts, maintenance.ts); this file is the source of
 * truth for the table shapes.
 *
 * Everything here is non-critical state: abuse control, conversation
 * memory, and logs. Every runtime read and write goes through
 * db/guard.ts, so an outage degrades them instead of failing a request.
 * (The brief and resume live in R2, the response cache in KV.)
 *
 * Timestamps are INTEGER Unix milliseconds, set by the caller.
 */

import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

const ms = (name: string) => integer(name);

/** One Fit Tool conversation. Idle sessions expire after 24h (see state.ts). */
export const fitSessions = sqliteTable("fit_sessions", {
  id: text("id").primaryKey(),
  strikes: integer("strikes").notNull().default(0),
  createdAt: ms("created_at").notNull(),
  updatedAt: ms("updated_at").notNull(),
  closedAt: ms("closed_at"),
});

/** Conversation memory fed back to the model on follow-up turns. */
export const fitMessages = sqliteTable(
  "fit_messages",
  {
    id: integer("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => fitSessions.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: text("content").notNull(),
    createdAt: ms("created_at").notNull(),
  },
  (t) => [index("fit_messages_session_idx").on(t.sessionId, t.id)],
);

/** Per-identity (hashed IP + UA) offense ladder. */
export const identities = sqliteTable(
  "identities",
  {
    hash: text("hash").primaryKey(),
    offenseCount: integer("offense_count").notNull().default(0),
    cooldownUntil: ms("cooldown_until"),
    permanentBlock: integer("permanent_block", { mode: "boolean" })
      .notNull()
      .default(false),
  },
  (t) => [
    // list-blocks reads only the handful of blocked rows.
    index("identities_blocked_idx")
      .on(t.cooldownUntil)
      .where(sql`${t.permanentBlock} OR ${t.cooldownUntil} IS NOT NULL`),
  ],
);

/** Non-SAFE classifier verdicts. Capped by the maintenance cron. */
export const fitEvents = sqliteTable("fit_events", {
  id: integer("id").primaryKey(),
  createdAt: ms("created_at").notNull(),
  sessionId: text("session_id").notNull(),
  identityHash: text("identity_hash").notNull(),
  verdict: text("verdict").notNull(),
  type: text("type").notNull(),
  reason: text("reason").notNull(),
  input: text("input").notNull(),
  strikeCount: integer("strike_count").notNull(),
  turn: integer("turn").notNull(),
});

/** One row per Anthropic call. Capped by the maintenance cron. */
export const usageLog = sqliteTable("usage_log", {
  id: integer("id").primaryKey(),
  createdAt: ms("created_at").notNull(),
  kind: text("kind").notNull(),
  model: text("model").notNull(),
  ttl: text("ttl").notNull(),
  cacheWriteTokens: integer("cache_write_tokens").notNull(),
  cacheReadTokens: integer("cache_read_tokens").notNull(),
  inputTokens: integer("input_tokens").notNull(),
  outputTokens: integer("output_tokens").notNull(),
  costUsd: real("cost_usd").notNull(),
  status: text("status").notNull(),
});
