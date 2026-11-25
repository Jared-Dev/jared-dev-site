import { createHash } from "node:crypto";
import { after } from "next/server";
import { cfEnv } from "@/lib/cf";

/**
 * URL/content-keyed cache of bot responses, in Workers KV (binding
 * `CACHE`).
 *
 * Keyed by (prompt hash, content hash) where:
 *  - promptHash captures the entire eval system prompt (which already
 *    includes the brief). Any edit to the brief OR the system prompt
 *    prose in fit-prompt.ts produces a new promptHash, so all prior
 *    cached responses are effectively orphaned.
 *  - contentHash captures the JD content the bot is being asked about.
 *    If a recruiter pastes the same JD again, we hit. If the JD page
 *    has been updated even slightly (one new bullet), the hash differs
 *    and we re-evaluate.
 *
 * TTL is a week. Long because freshness is enforced by the content hash,
 * not by the clock; KV's own expiry just keeps dead entries from piling
 * up, so nothing needs to sweep them.
 *
 * KV is eventually consistent (a write can take up to ~60s to be visible
 * in other locations), which only means an occasional extra miss. It's
 * fail-open like the database: any KV error is a miss, a dropped write.
 *
 * The cache only applies on the FIRST turn of a fresh session (no
 * conversation history). Follow-up questions go through the live model
 * since their answer depends on conversational context.
 */

const RESPONSE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const KEY_PREFIX = "fit-response";

const promptHashes = new Map<string, string>();

function shortHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}

/** Memoized: the prompt is ~20 KB and identical for an instance's life. */
export function promptHash(systemPrompt: string): string {
  let hash = promptHashes.get(systemPrompt);
  if (!hash) {
    hash = shortHash(systemPrompt);
    promptHashes.clear();
    promptHashes.set(systemPrompt, hash);
  }
  return hash;
}

export function contentHash(input: string): string {
  return shortHash(input);
}

function cacheKey(ph: string, ch: string): string {
  return `${KEY_PREFIX}:${ph}:${ch}`;
}

function warn(label: string, err: unknown): void {
  console.warn(
    `[response-cache] ${label} failed: ${err instanceof Error ? err.message : String(err)}`,
  );
}

export async function getCachedResponse(
  input: string,
  systemPrompt: string,
): Promise<{ response: string; contentHash: string; promptHash: string } | null> {
  const ph = promptHash(systemPrompt);
  const ch = contentHash(input);
  try {
    const { CACHE } = await cfEnv();
    const response = await CACHE.get(cacheKey(ph, ch));
    return response ? { response, contentHash: ch, promptHash: ph } : null;
  } catch (err) {
    warn("get", err);
    return null;
  }
}

/**
 * Stores after the response is sent (Next's `after` → ctx.waitUntil).
 * `response` may resolve later (a stream); if it rejects or is empty,
 * nothing is stored. Outside a request scope (tests) it runs now. Never
 * rejects.
 */
export function setCachedResponseAfter(
  input: string,
  systemPrompt: string,
  response: Promise<string>,
): Promise<void> {
  const key = cacheKey(promptHash(systemPrompt), contentHash(input));
  const run = async () => {
    let text: string;
    try {
      text = await response;
    } catch {
      return;
    }
    if (!text) return;
    try {
      const { CACHE } = await cfEnv();
      await CACHE.put(key, text, { expirationTtl: RESPONSE_CACHE_TTL_SECONDS });
    } catch (err) {
      warn("put", err);
    }
  };
  try {
    after(run);
    return Promise.resolve();
  } catch {
    return run();
  }
}
