/**
 * The production D1 database for admin scripts (view-logs, list-blocks,
 * unblock, usage-stats), over Cloudflare's D1 HTTP API, shaped like the
 * Worker's D1 binding so the same query code in src/lib runs unchanged.
 *
 * Needs, in .env.local (never a Worker secret):
 *   CLOUDFLARE_ACCOUNT_ID      ab77f6065ff68606b92a44140f758871
 *   CLOUDFLARE_D1_DATABASE_ID  from wrangler.jsonc (read from there if unset)
 *   CLOUDFLARE_API_TOKEN       a token named for this project with only
 *                              "Account › D1 › Edit" (D1 Read is enough
 *                              for everything but `unblock`)
 *
 * Import for its side effect, before anything touches the database:
 *   import "./remote-d1";
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setCfEnv } from "../src/lib/cf";

interface QueryResult {
  results: Record<string, unknown>[];
  success: boolean;
  meta: Record<string, unknown>;
}

function databaseIdFromWrangler(): string | undefined {
  const text = readFileSync(join(process.cwd(), "wrangler.jsonc"), "utf8");
  return /"database_id"\s*:\s*"([^"]+)"/.exec(text)?.[1];
}

function config() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const databaseId =
    process.env.CLOUDFLARE_D1_DATABASE_ID ?? databaseIdFromWrangler();
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !databaseId || !token) {
    throw new Error(
      "Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env.local (see scripts/remote-d1.ts).",
    );
  }
  return {
    url: `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`,
    token,
  };
}

async function query(
  body: { sql: string; params: unknown[] } | { batch: { sql: string; params: unknown[] }[] },
): Promise<QueryResult[]> {
  const { url, token } = config();
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as {
    success: boolean;
    errors: { message: string }[];
    result: QueryResult[];
  };
  if (!res.ok || !json.success) {
    throw new Error(
      `D1 HTTP API ${res.status}: ${json.errors?.map((e) => e.message).join("; ") || "unknown error"}`,
    );
  }
  return json.result;
}

class RemoteStatement {
  constructor(
    readonly sql: string,
    readonly params: unknown[] = [],
  ) {}

  bind(...params: unknown[]) {
    return new RemoteStatement(this.sql, params);
  }

  async all<T>() {
    const [r] = await query({ sql: this.sql, params: this.params });
    return { ...r!, results: r!.results as T[] };
  }

  async first<T>() {
    const { results } = await this.all<T>();
    return results[0] ?? null;
  }

  run() {
    return this.all();
  }
}

const remoteD1 = {
  prepare: (sql: string) => new RemoteStatement(sql),
  async batch(statements: RemoteStatement[]) {
    return query({
      batch: statements.map((s) => ({ sql: s.sql, params: s.params })),
    });
  },
};

setCfEnv({ DB: remoteD1 as unknown as D1Database });
