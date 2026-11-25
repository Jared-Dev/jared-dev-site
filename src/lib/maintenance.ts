/**
 * Daily D1 maintenance, run by the Worker's Cron Trigger (schedule in
 * wrangler.jsonc, handler in custom-worker.ts). Not reachable over HTTP.
 *
 * One batch (a single round trip, run as a transaction) prunes:
 *  - sessions idle past SESSION_IDLE_HOURS, with their messages,
 *  - event and usage logs beyond their row caps.
 * The response cache needs no pruning: KV expires it (response-cache.ts).
 *
 * It doubles as the health check: if D1 is unreachable the handler
 * throws, so the run shows as failed under the Worker's Cron Events and
 * in its logs, even though every user-facing path fails open.
 *
 * Idempotent: a skipped or duplicated run is harmless.
 *
 * Relative imports only: wrangler bundles this straight into the Worker.
 */

import {
  EVENT_LOG_LIMIT,
  SESSION_IDLE_HOURS,
  USAGE_LOG_LIMIT,
} from "./retention";

export interface MaintenanceResult {
  sessions: number;
  messages: number;
  events: number;
  usage: number;
}

/** DELETEs every row of `table` older than its newest `keep` rows. */
function capRows(d: D1Database, table: string, keep: number) {
  return d
    .prepare(
      `DELETE FROM ${table}
       WHERE id <= (SELECT id FROM ${table} ORDER BY id DESC LIMIT 1 OFFSET ?)`,
    )
    .bind(keep);
}

export async function runMaintenance(
  d: D1Database,
  now = Date.now(),
): Promise<MaintenanceResult> {
  const idleCutoff = now - SESSION_IDLE_HOURS * 3600 * 1000;
  const [messages, sessions, events, usage] = await d.batch([
    // Explicit rather than relying on the ON DELETE CASCADE, so the
    // count is reported and the prune doesn't depend on foreign_keys.
    d
      .prepare(
        `DELETE FROM fit_messages
         WHERE session_id IN (SELECT id FROM fit_sessions WHERE updated_at < ?)`,
      )
      .bind(idleCutoff),
    d.prepare(`DELETE FROM fit_sessions WHERE updated_at < ?`).bind(idleCutoff),
    capRows(d, "fit_events", EVENT_LOG_LIMIT),
    capRows(d, "usage_log", USAGE_LOG_LIMIT),
  ]);
  return {
    sessions: sessions!.meta.changes,
    messages: messages!.meta.changes,
    events: events!.meta.changes,
    usage: usage!.meta.changes,
  };
}
