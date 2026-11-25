import { cfEnv } from "@/lib/cf";

/**
 * The D1 database (binding `DB` in wrangler.jsonc).
 *
 * Runtime callers never use this directly; they go through guard.ts so a
 * database failure degrades instead of failing the request. Admin
 * scripts use it directly so they fail loudly.
 *
 * Local `pnpm dev` and `opennextjs-cloudflare preview` get a local D1
 * under .wrangler/state, so local work never writes to production.
 */
export type Db = D1Database;

export async function db(): Promise<Db> {
  const { DB } = await cfEnv();
  if (!DB) throw new Error("D1 binding DB is not configured");
  return DB;
}

type Row = Record<string, unknown>;

/** Rows of a statement inside a batch result. */
export function rowsOf<T = Row>(result: D1Result | undefined): T[] {
  return (result?.results ?? []) as T[];
}
