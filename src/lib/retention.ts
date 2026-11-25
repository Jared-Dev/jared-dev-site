/**
 * How long D1 keeps each kind of state. Dependency-free so the Worker's
 * scheduled handler (custom-worker.ts → maintenance.ts) can import it
 * without pulling in the Next.js / OpenNext graph.
 */

/** Idle sessions (and their history) expire after this long. */
export const SESSION_IDLE_HOURS = 24;
/** Messages of a session fed back to the model. */
export const HISTORY_LIMIT = 50;
/** Rows kept in fit_events. */
export const EVENT_LOG_LIMIT = 1000;
/** Rows kept in usage_log. */
export const USAGE_LOG_LIMIT = 10_000;
