import { defineConfig } from "drizzle-kit";

// `pnpm db:generate` only reads the schema and writes SQL to ./drizzle,
// where `wrangler d1 migrations apply` (migrations_dir in wrangler.jsonc)
// picks it up. `pnpm db:studio` opens the production D1 over its HTTP
// API with the same credentials as the admin scripts (see README).
export default defineConfig({
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  driver: "d1-http",
  dbCredentials: {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
    databaseId: process.env.CLOUDFLARE_D1_DATABASE_ID ?? "",
    token: process.env.CLOUDFLARE_API_TOKEN ?? "",
  },
});
