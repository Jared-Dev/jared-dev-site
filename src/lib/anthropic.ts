import Anthropic from "@anthropic-ai/sdk";
import { CacheTtl } from "@/lib/usage-log";

export const MODELS = {
  classifier: "claude-haiku-4-5-20251001",
  mainEval: "claude-sonnet-4-6",
} as const;

/**
 * Cache TTL for prompt caching. In production we use the 1-hour cache so
 * real recruiter traffic stays warm across visits. In dev we use the
 * 5-minute cache because we're constantly editing prompts and the brief,
 * which invalidates the cache anyway; paying the higher 1h write rate
 * for a cache that lives 30 seconds before the next edit is wasteful.
 */
export const CACHE_TTL: CacheTtl =
  process.env.NODE_ENV === "production" ? CacheTtl.OneHour : CacheTtl.FiveMin;

let cached: Anthropic | undefined;

/**
 * The API key, or undefined when it's missing or blank. The Worker secret
 * exists as an empty placeholder until a key is pasted in, and an empty
 * string must count as unset rather than reach the SDK as a real key.
 */
function apiKey(): string | undefined {
  return process.env.ANTHROPIC_API_KEY?.trim() || undefined;
}

/** False until ANTHROPIC_API_KEY holds a non-blank value. */
export function isAnthropicConfigured(): boolean {
  return apiKey() !== undefined;
}

export function anthropic(): Anthropic {
  if (cached) return cached;
  const key = apiKey();
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set");
  cached = new Anthropic({ apiKey: key });
  return cached;
}
