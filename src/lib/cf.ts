/**
 * The Worker's Cloudflare bindings (D1, KV, R2), from one place.
 *
 * In the deployed Worker and in `next dev` (via
 * initOpenNextCloudflareForDev in next.config.ts, which runs local
 * miniflare copies of every binding under .wrangler/state) they come from
 * OpenNext's request context. Node processes outside Next (the vitest
 * suite, the admin scripts) install their own with setCfEnv: a local
 * miniflare proxy in tests, the D1 HTTP API in scripts.
 */

import { getCloudflareContext } from "@opennextjs/cloudflare";

export type AppEnv = Pick<CloudflareEnv, "DB" | "CACHE" | "PRIVATE_FILES">;

let override: Partial<AppEnv> | null = null;

/** Node-only (tests, scripts): use these bindings instead of OpenNext's. */
export function setCfEnv(env: Partial<AppEnv> | null): void {
  override = env;
}

export async function cfEnv(): Promise<AppEnv> {
  if (override) return override as AppEnv;
  return (await getCloudflareContext({ async: true })).env;
}
