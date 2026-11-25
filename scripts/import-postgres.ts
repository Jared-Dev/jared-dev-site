/**
 * One-off: copy the state worth keeping from the old Vercel Postgres
 * database into D1. Run once, at DNS cutover (Vercel keeps writing to
 * Postgres until traffic moves):
 *
 *   DATABASE_URL=postgres://… pnpm run db:import-postgres [-- --replace-logs]
 *
 * Copies:
 *  - identities (strike ladder, cooldowns, permanent blocks), merged with
 *    any already in D1: the stricter of the two wins.
 *  - fit_events (newest EVENT_LOG_LIMIT) and usage_log (newest
 *    USAGE_LOG_LIMIT), oldest first so D1 ids keep their order. Refused
 *    if D1 already has log rows (test traffic on workers.dev, say),
 *    unless --replace-logs, which deletes those first.
 * Skips sessions, chat history, and the response cache: they expire
 * within a day or a week and rebuild on their own. The brief and resume
 * go up with `pnpm run private:upload -- --force`.
 *
 * Writes to D1 over the HTTP API (scripts/remote-d1.ts credentials).
 * Delete this script and the `pg` dev dependency once Postgres is gone.
 */

import "./remote-d1";
import pg from "pg";
import { db } from "../src/lib/db";
import { EVENT_LOG_LIMIT, USAGE_LOG_LIMIT } from "../src/lib/retention";

type Row = Record<string, unknown>;

/** Statements per D1 HTTP batch call. */
const BATCH = 25;
/** D1 allows 100 bound parameters per statement. */
const MAX_PARAMS = 100;

const ms = (column: string) =>
  `(extract(epoch FROM ${column}) * 1000)::bigint AS ${column}`;

async function insertRows(
  table: string,
  columns: string[],
  rows: Row[],
): Promise<void> {
  const d = await db();
  const perStatement = Math.floor(MAX_PARAMS / columns.length);
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += perStatement) {
    const chunk = rows.slice(i, i + perStatement);
    const placeholders = chunk
      .map(() => `(${columns.map(() => "?").join(", ")})`)
      .join(", ");
    statements.push(
      d
        .prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES ${placeholders}`)
        .bind(...chunk.flatMap((r) => columns.map((c) => normalize(r[c])))),
    );
  }
  for (let i = 0; i < statements.length; i += BATCH) {
    await d.batch(statements.slice(i, i + BATCH));
  }
}

function normalize(value: unknown): unknown {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value); // bigint
  return value ?? null;
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith("postgres")) {
    throw new Error("Set DATABASE_URL to the old Postgres database.");
  }
  const replaceLogs = process.argv.includes("--replace-logs");
  const d = await db();

  const counts = await d
    .prepare(
      `SELECT (SELECT count(*) FROM fit_events) AS events,
              (SELECT count(*) FROM usage_log) AS usage`,
    )
    .first<{ events: number; usage: number }>();
  const existing = Number(counts?.events ?? 0) + Number(counts?.usage ?? 0);
  if (existing > 0 && !replaceLogs) {
    throw new Error(
      `D1 already has ${counts!.events} event and ${counts!.usage} usage rows. ` +
        "Re-run with --replace-logs to delete them and import Postgres's logs.",
    );
  }

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const identities = (
      await client.query(
        `SELECT hash, offense_count, permanent_block, ${ms("cooldown_until")} FROM identities`,
      )
    ).rows as Row[];
    const events = (
      await client.query(
        `SELECT * FROM (
           SELECT id, ${ms("created_at")}, session_id, identity_hash, verdict, type,
                  reason, input, strike_count, turn
           FROM fit_events ORDER BY id DESC LIMIT $1
         ) e ORDER BY id`,
        [EVENT_LOG_LIMIT],
      )
    ).rows as Row[];
    const usage = (
      await client.query(
        `SELECT * FROM (
           SELECT id, ${ms("created_at")}, kind, model, ttl, cache_write_tokens,
                  cache_read_tokens, input_tokens, output_tokens, cost_usd, status
           FROM usage_log ORDER BY id DESC LIMIT $1
         ) u ORDER BY id`,
        [USAGE_LOG_LIMIT],
      )
    ).rows as Row[];
    console.log(
      `[import] Postgres: ${identities.length} identities, ${events.length} events, ${usage.length} usage rows`,
    );

    // Identities: the stricter record wins.
    const upserts = identities.map((r) =>
      d
        .prepare(
          `INSERT INTO identities (hash, offense_count, permanent_block, cooldown_until)
           VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (hash) DO UPDATE SET
             offense_count   = max(offense_count, excluded.offense_count),
             permanent_block = permanent_block OR excluded.permanent_block,
             cooldown_until  = CASE
               WHEN cooldown_until IS NULL THEN excluded.cooldown_until
               WHEN excluded.cooldown_until IS NULL THEN cooldown_until
               ELSE max(cooldown_until, excluded.cooldown_until)
             END`,
        )
        .bind(
          r.hash,
          normalize(r.offense_count),
          normalize(r.permanent_block),
          normalize(r.cooldown_until),
        ),
    );
    for (let i = 0; i < upserts.length; i += BATCH) {
      await d.batch(upserts.slice(i, i + BATCH));
    }

    if (replaceLogs) {
      await d.batch([
        d.prepare(`DELETE FROM fit_events`),
        d.prepare(`DELETE FROM usage_log`),
      ]);
    }
    await insertRows(
      "fit_events",
      ["created_at", "session_id", "identity_hash", "verdict", "type", "reason", "input", "strike_count", "turn"],
      events,
    );
    await insertRows(
      "usage_log",
      ["created_at", "kind", "model", "ttl", "cache_write_tokens", "cache_read_tokens", "input_tokens", "output_tokens", "cost_usd", "status"],
      usage,
    );
    console.log("[import] done");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`[import] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
