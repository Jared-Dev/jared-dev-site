/**
 * Fit Tool state in D1: sessions, conversation memory, the per-identity
 * offense ladder, and the classifier event log.
 *
 * Runtime functions are fail-open (db/guard.ts): with the database down,
 * a turn runs as a fresh session with no history and no lockout, and
 * writes are dropped. Each is a single D1 batch (one round trip, run as
 * a transaction) so a turn costs one round trip before the model call
 * (two on a flagged message), with all other writes deferred until after
 * the response.
 *
 * Admin functions (recentEvents, getIdentity, clearIdentity,
 * listActiveBlocks) talk to the database directly and throw on failure,
 * because the CLI scripts that use them should fail loudly.
 *
 * Timestamps are Unix milliseconds, taken from the Worker's clock and
 * bound as parameters.
 */

import { db, rowsOf } from "@/lib/db";
import { guardDb, guardDbAfter } from "@/lib/db/guard";
import {
  EVENT_LOG_LIMIT,
  HISTORY_LIMIT,
  SESSION_IDLE_HOURS,
} from "@/lib/retention";
import {
  type ClassifierType,
  type IdentityRecord,
  type LogEntry,
  type MessageRecord,
  type SessionRecord,
  type Verdict,
} from "@/lib/types";

export { EVENT_LOG_LIMIT, HISTORY_LIMIT, SESSION_IDLE_HOURS };

const IDLE_MS = SESSION_IDLE_HOURS * 3600 * 1000;
const MAX_INPUT_PERSIST_CHARS = 1000;

/**
 * iPhone-style progressive cooldown ladder, indexed by offense number (1-based).
 * Offense 1: no cooldown (just session reset).
 * Beyond the ladder: permanent (Jared-cleared only).
 */
const COOLDOWN_LADDER_SECONDS: readonly number[] = [
  0,
  30 * 60,
  90 * 60,
  12 * 3600,
  24 * 3600,
  30 * 24 * 3600,
];

export function cooldownForOffense(offenseCount: number): {
  cooldownSeconds: number;
  permanent: boolean;
} {
  if (offenseCount <= 0) return { cooldownSeconds: 0, permanent: false };
  if (offenseCount > COOLDOWN_LADDER_SECONDS.length) {
    return { cooldownSeconds: 0, permanent: true };
  }
  return { cooldownSeconds: COOLDOWN_LADDER_SECONDS[offenseCount - 1]!, permanent: false };
}

const LADDER_LEN = COOLDOWN_LADDER_SECONDS.length;
// Trusted constants inlined as a CASE: cooldown seconds for the offense
// this upsert is recording (the existing row's offense_count + 1).
const NEXT_OFFENSE_COOLDOWN = `CASE offense_count + 1 ${COOLDOWN_LADDER_SECONDS.map(
  (s, i) => `WHEN ${i + 1} THEN ${s}`,
).join(" ")} ELSE 0 END`;

type Row = Record<string, unknown>;

function msOrNull(value: unknown): number | null {
  return value == null ? null : Number(value);
}

// ---------- Turn context (one batch) ----------

export interface LockoutStatus {
  locked: boolean;
  permanent?: boolean;
  /** Unix ms when cooldown lifts. Absent if not locked or permanent. */
  until?: number;
}

export interface TurnContext {
  lockout: LockoutStatus;
  session: SessionRecord;
  history: MessageRecord[];
}

function lockoutFrom(permanent: boolean, cooldownUntilMs: number | null): LockoutStatus {
  if (permanent) return { locked: true, permanent: true };
  if (cooldownUntilMs && cooldownUntilMs > Date.now()) {
    return { locked: true, until: cooldownUntilMs };
  }
  return { locked: false };
}

/**
 * Upserts the session (resetting it if idle past SESSION_IDLE_HOURS),
 * and in the same round trip reads the identity's lockout state and the
 * session's recent history.
 */
export function loadTurnContext(
  sessionId: string,
  identityHash: string,
): Promise<TurnContext> {
  const fallback: TurnContext = {
    lockout: { locked: false },
    session: { strikes: 0, createdAt: Date.now() },
    history: [],
  };
  return guardDb("loadTurnContext", fallback, async (d) => {
    const now = Date.now();
    const idleBefore = now - IDLE_MS;
    const [session, identity, history] = await d.batch([
      // In DO UPDATE, bare column names are the existing row's values.
      d
        .prepare(
          `INSERT INTO fit_sessions (id, strikes, created_at, updated_at)
           VALUES (?1, 0, ?2, ?2)
           ON CONFLICT (id) DO UPDATE SET
             strikes    = CASE WHEN updated_at < ?3 THEN 0    ELSE strikes    END,
             closed_at  = CASE WHEN updated_at < ?3 THEN NULL ELSE closed_at  END,
             created_at = CASE WHEN updated_at < ?3 THEN ?2   ELSE created_at END,
             updated_at = ?2
           RETURNING strikes, created_at, closed_at`,
        )
        .bind(sessionId, now, idleBefore),
      d
        .prepare(
          `SELECT permanent_block, cooldown_until FROM identities WHERE hash = ?`,
        )
        .bind(identityHash),
      // Runs after the upsert, so a just-reset session sees no history.
      d
        .prepare(
          `SELECT role, content, created_at AS timestamp FROM (
             SELECT id, role, content, created_at FROM fit_messages
             WHERE session_id = ?1
               AND created_at >= (SELECT created_at FROM fit_sessions WHERE id = ?1)
             ORDER BY id DESC
             LIMIT ?2
           ) ORDER BY id`,
        )
        .bind(sessionId, HISTORY_LIMIT),
    ]);
    const s = rowsOf(session)[0];
    if (!s) return fallback;
    const i = rowsOf(identity)[0];
    const closedAt = msOrNull(s.closed_at);
    return {
      lockout: lockoutFrom(
        Boolean(i?.permanent_block),
        msOrNull(i?.cooldown_until),
      ),
      session: {
        strikes: Number(s.strikes),
        createdAt: Number(s.created_at),
        ...(closedAt !== null && { closedAt }),
      },
      history: rowsOf<MessageRecord>(history).map((m) => ({
        role: m.role,
        content: m.content,
        timestamp: Number(m.timestamp),
      })),
    };
  });
}

// ---------- Flags and offenses ----------

export interface FlagEvent {
  sessionId: string;
  identityHash: string;
  verdict: Verdict;
  type: ClassifierType;
  reason: string;
  input: string;
  turn: number;
}

function insertEvent(
  d: D1Database,
  event: FlagEvent,
  now: number,
  strikeCount: number,
  /** Read the session's (just updated) strikes instead, when it exists. */
  fromSession = false,
) {
  return d
    .prepare(
      `INSERT INTO fit_events
         (created_at, session_id, identity_hash, verdict, type, reason, input, strike_count, turn)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ${
         fromSession
           ? "coalesce((SELECT strikes FROM fit_sessions WHERE id = ?2), ?8)"
           : "?8"
       }, ?9)`,
    )
    .bind(
      now,
      event.sessionId,
      event.identityHash,
      event.verdict,
      event.type,
      event.reason,
      event.input.slice(0, MAX_INPUT_PERSIST_CHARS),
      strikeCount,
      event.turn,
    );
}

/**
 * Adds a strike to the session and logs the flag event in one batch.
 * Returns the new strike count. Fail-open: with the database down it
 * returns currentStrikes + 1 (strikes can't accumulate).
 */
export function recordFlag(
  event: FlagEvent,
  currentStrikes: number,
): Promise<number> {
  const fallback = currentStrikes + 1;
  return guardDb("recordFlag", fallback, async (d) => {
    const now = Date.now();
    const [updated] = await d.batch([
      d
        .prepare(
          `UPDATE fit_sessions SET strikes = strikes + 1, updated_at = ?
           WHERE id = ? RETURNING strikes`,
        )
        .bind(now, event.sessionId),
      insertEvent(d, event, now, fallback, true),
    ]);
    const row = rowsOf(updated)[0];
    return row ? Number(row.strikes) : fallback;
  });
}

export interface OffenseResult {
  offenseCount: number;
  cooldownUntil: number | null;
  permanent: boolean;
}

/**
 * Tier-3 close: marks the session closed and advances the identity's
 * offense ladder in one batch. Returns the new status so callers can
 * communicate it to the user.
 */
export function closeSessionWithOffense(
  sessionId: string,
  identityHash: string,
): Promise<OffenseResult> {
  const fallback: OffenseResult = {
    offenseCount: 0,
    cooldownUntil: null,
    permanent: false,
  };
  const first = cooldownForOffense(1);
  return guardDb("closeSessionWithOffense", fallback, async (d) => {
    const now = Date.now();
    const [, upserted] = await d.batch([
      d
        .prepare(
          `UPDATE fit_sessions SET closed_at = ?1, updated_at = ?1 WHERE id = ?2`,
        )
        .bind(now, sessionId),
      // In DO UPDATE, bare column names are the existing row's values.
      d
        .prepare(
          `INSERT INTO identities (hash, offense_count, cooldown_until, permanent_block)
           VALUES (?1, 1, ?2, ?3)
           ON CONFLICT (hash) DO UPDATE SET
             offense_count   = offense_count + 1,
             permanent_block = permanent_block OR offense_count + 1 > ${LADDER_LEN},
             cooldown_until  = CASE
               WHEN offense_count + 1 <= ${LADDER_LEN} AND (${NEXT_OFFENSE_COOLDOWN}) > 0
               THEN ?4 + (${NEXT_OFFENSE_COOLDOWN}) * 1000
               ELSE cooldown_until
             END
           RETURNING offense_count, permanent_block, cooldown_until`,
        )
        .bind(
          identityHash,
          first.cooldownSeconds > 0 ? now + first.cooldownSeconds * 1000 : null,
          first.permanent ? 1 : 0,
          now,
        ),
    ]);
    const row = rowsOf(upserted)[0];
    if (!row) return fallback;
    const offenseCount = Number(row.offense_count);
    const { cooldownSeconds } = cooldownForOffense(offenseCount);
    return {
      offenseCount,
      cooldownUntil: cooldownSeconds > 0 ? msOrNull(row.cooldown_until) : null,
      permanent: Boolean(row.permanent_block),
    };
  });
}

// ---------- Deferred writes ----------

/** Logs a non-SAFE, non-FLAG verdict after the response is sent. */
export function logEventAfter(
  event: FlagEvent,
  strikeCount: number,
): Promise<void> {
  return guardDbAfter("logEvent", (d) =>
    insertEvent(d, event, Date.now(), strikeCount).run(),
  );
}

/**
 * Saves a completed turn (user message + assistant reply) after the
 * response is sent. `turn` may be a promise that resolves when a stream
 * finishes; if it rejects (stream error), nothing is saved.
 */
export function saveTurnAfter(
  sessionId: string,
  turn: Promise<MessageRecord[]> | MessageRecord[],
): Promise<void> {
  const ready = Promise.resolve(turn);
  return guardDbAfter(
    "saveTurn",
    async (d) => {
      const messages = (await ready).filter((m) => m.content.length > 0);
      if (messages.length === 0) return;
      const now = Date.now();
      // One statement per message, in order, in one transaction. The
      // EXISTS guard skips the write if maintenance pruned the session.
      await d.batch(
        messages.map((m) =>
          d
            .prepare(
              `INSERT INTO fit_messages (session_id, role, content, created_at)
               SELECT ?1, ?2, ?3, ?4
               WHERE EXISTS (SELECT 1 FROM fit_sessions WHERE id = ?1)`,
            )
            .bind(sessionId, m.role, m.content, now),
        ),
      );
    },
    ready,
  );
}

// ---------- Admin (direct; throws on failure) ----------

export async function recentEvents(limit = 100): Promise<LogEntry[]> {
  const d = await db();
  const { results } = await d
    .prepare(
      `SELECT created_at, session_id, identity_hash, verdict, type, reason, input,
              strike_count, turn
       FROM fit_events ORDER BY id DESC LIMIT ?`,
    )
    .bind(limit)
    .all<Row>();
  return results.map((r) => ({
    timestamp: Number(r.created_at),
    sessionId: String(r.session_id),
    identityHash: String(r.identity_hash),
    verdict: r.verdict as Verdict,
    type: r.type as ClassifierType,
    reason: String(r.reason),
    input: String(r.input),
    strikeCount: Number(r.strike_count),
    turn: Number(r.turn),
  }));
}

function identityFrom(r: Row | null | undefined): IdentityRecord {
  return {
    offenseCount: Number(r?.offense_count ?? 0),
    cooldownUntil: Number(r?.cooldown_until ?? 0),
    permanentBlock: r?.permanent_block ? 1 : 0,
  };
}

const IDENTITY_COLUMNS = `hash, offense_count, permanent_block, cooldown_until`;

export async function getIdentity(hash: string): Promise<IdentityRecord> {
  const d = await db();
  const row = await d
    .prepare(`SELECT ${IDENTITY_COLUMNS} FROM identities WHERE hash = ?`)
    .bind(hash)
    .first<Row>();
  return identityFrom(row);
}

export async function clearIdentity(hash: string): Promise<void> {
  const d = await db();
  await d.prepare(`DELETE FROM identities WHERE hash = ?`).bind(hash).run();
}

export async function listActiveBlocks(): Promise<
  Array<{ hash: string; identity: IdentityRecord }>
> {
  const d = await db();
  const { results } = await d
    .prepare(
      `SELECT ${IDENTITY_COLUMNS} FROM identities
       WHERE permanent_block OR cooldown_until > ?
       ORDER BY cooldown_until DESC NULLS FIRST`,
    )
    .bind(Date.now())
    .all<Row>();
  return results.map((r) => ({ hash: String(r.hash), identity: identityFrom(r) }));
}
