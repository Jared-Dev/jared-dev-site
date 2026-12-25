/**
 * Placeholder status for GET /api/config-status. Says whether each Worker
 * secret named in the CONFIG_PLACEHOLDERS var (wrangler.jsonc) has been
 * filled in since the placeholders were created at CONFIG_BASELINE_AT,
 * without revealing anything about the value: no value, length or hash.
 */

export type SecretState = "empty" | "set" | "test-key";

export type ConfigStatus = {
  worker: string;
  baselineAt: string | null;
  secrets: Record<string, SecretState>;
};

// Cloudflare's documented Turnstile testing secrets:
// https://developers.cloudflare.com/turnstile/troubleshooting/testing/
const TURNSTILE_TEST_SECRETS = new Set([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
]);

const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;

/** Empty, missing or whitespace-only counts as "empty". */
export function secretState(value: unknown): SecretState {
  if (typeof value !== "string") return "empty";
  const trimmed = value.trim();
  if (!trimmed) return "empty";
  return TURNSTILE_TEST_SECRETS.has(trimmed) ? "test-key" : "set";
}

/** "A, B,,C" -> ["A", "B", "C"]; anything that isn't an env-var name is dropped. */
export function placeholderNames(list: unknown): string[] {
  if (typeof list !== "string") return [];
  const names = list
    .split(",")
    .map((name) => name.trim())
    .filter((name) => SECRET_NAME.test(name));
  return [...new Set(names)];
}

export function configStatus(
  worker: string,
  env: Record<string, unknown>,
): ConfigStatus {
  const baseline = env.CONFIG_BASELINE_AT;
  const secrets: Record<string, SecretState> = {};
  for (const name of placeholderNames(env.CONFIG_PLACEHOLDERS)) {
    secrets[name] = secretState(env[name]);
  }
  return {
    worker,
    baselineAt:
      typeof baseline === "string" && baseline.trim() ? baseline.trim() : null,
    secrets,
  };
}
