/**
 * Test harness: real local D1, KV, and R2 (miniflare, in memory) from the
 * bindings in wrangler.jsonc, with the D1 migrations in ./drizzle
 * applied, installed as the app's bindings via setCfEnv.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { setCfEnv } from "@/lib/cf";

export async function startLocalCf() {
  const proxy = await getPlatformProxy<CloudflareEnv>({
    persist: false,
    // No .env / .dev.vars: tests never see real secrets.
    envFiles: [],
    remoteBindings: false,
  });
  const dir = join(process.cwd(), "drizzle");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const text = await readFile(join(dir, f), "utf8");
    for (const stmt of text.split("--> statement-breakpoint")) {
      if (stmt.trim()) await proxy.env.DB.prepare(stmt).run();
    }
  }
  setCfEnv(proxy.env);
  return proxy;
}
