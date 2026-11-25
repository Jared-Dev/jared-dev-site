# jareddev.com

Next.js 16 on **Cloudflare Workers** (via [OpenNext](https://opennext.js.org/cloudflare)), with D1, KV, R2, Images, Cron Triggers, Turnstile, and Web Analytics.

## Getting started

This project uses [pnpm](https://pnpm.io) (version pinned in `package.json` under `packageManager`).

```bash
pnpm install
pnpm dev          # applies local D1 migrations first, then `next dev`
```

Open [http://localhost:3000](http://localhost:3000).

Installs only accept package versions published at least 14 days ago (`minimumReleaseAge` in `pnpm-workspace.yaml`). Packages that need install scripts must be approved under `allowBuilds` in the same file.

Call the Lighthouse script as `pnpm run audit`. Plain `pnpm audit` is pnpm's built-in vulnerability audit.

## How it runs

| Piece | Cloudflare service | Where |
| --- | --- | --- |
| The app | Workers + static assets | `wrangler.jsonc`, `custom-worker.ts`, `open-next.config.ts` |
| Fit Tool state: sessions, history, strikes, cooldowns, event and usage logs | D1 (`DB`) | `src/lib/state.ts`, `src/lib/usage-log.ts`, schema in `src/lib/db/schema.ts` |
| First-turn response cache (7-day TTL) | KV (`CACHE`) | `src/lib/response-cache.ts` |
| Brief and resume (not in this public repo) | R2 (`PRIVATE_FILES`, private bucket) | `src/lib/private-files.ts` |
| `next/image` optimization | Images (`IMAGES`) | built into OpenNext |
| Daily maintenance (prune idle sessions, cap logs) | Cron Trigger, `17 9 * * *` | `custom-worker.ts` → `src/lib/maintenance.ts` |
| Bot gate | Turnstile | `src/lib/turnstile.ts`, `src/lib/verified-visitor.ts` |
| Page views + Core Web Vitals | Web Analytics | beacon in `src/app/layout.tsx` |

Prerendered pages are served from the Worker's static assets (`staticAssetsIncrementalCache`); nothing uses ISR. If a page ever adds `revalidate`, switch `open-next.config.ts` to the R2 incremental cache.

Runtime state is fail-open: if D1 or KV is unreachable, requests still succeed with that feature degraded (`src/lib/db/guard.ts`).

## Local development

- `pnpm dev` runs `next dev` with every binding backed by a local miniflare copy under `.wrangler/state` (`initOpenNextCloudflareForDev` in `next.config.ts`), so local work never touches production data.
- `pnpm preview` builds the real Worker and runs it in `workerd` at <http://localhost:8787>, the closest thing to production.
- `pnpm test` runs vitest against in-memory local D1, KV, and R2 with the real migrations (`src/test/local-cf.ts`).
- Secrets for local runs come from `.env` / `.env.local` (both gitignored). **Keep Cloudflare's test Turnstile keys in `.env.development.local`**, which only `next dev` reads. A build that inlines a test sitekey is refused at deploy (`scripts/check-deploy-build.mjs`).

## Database (D1)

- Schema lives in `src/lib/db/schema.ts` (Drizzle, SQLite). `pnpm db:generate` writes a migration to `drizzle/`.
- `pnpm dev` applies pending migrations locally; `pnpm run cf:deploy` applies them to production right before deploying. `pnpm lint` refuses non-additive migrations without a `-- reviewed:` marker.
- Runtime code uses the D1 binding directly with hand-written SQL. Multi-step writes are `db.batch([...])`: one round trip, one transaction.

Admin scripts read production D1 over its HTTP API (`scripts/remote-d1.ts`):

```bash
pnpm run view-logs [n]        # recent non-SAFE classifier events
pnpm run list-blocks          # active cooldowns and permanent blocks
pnpm run unblock <hash>
pnpm run usage-stats [n]      # Anthropic cost and cache hit rate
pnpm db:studio                # Drizzle Studio on production D1
```

They need, in `.env.local`: `CLOUDFLARE_ACCOUNT_ID=ab77f6065ff68606b92a44140f758871` and `CLOUDFLARE_API_TOKEN`, a token made for this project with only **Account › D1 › Edit**. The database id is read from `wrangler.jsonc`.

## Brief and resume

`PROFILE_BRIEF.md` and `resume.pdf` are gitignored (this repo is public). Production reads them from R2, and every machine syncs them through the site:

```bash
pnpm run private:download          # pull both (new machine, or after editing elsewhere)
pnpm run private:upload            # push local edits; the pre-push hook runs this too
pnpm run private:upload -- resume  # just one file
```

Uploads go live within five minutes, no deploy. A gitignored `.private-sync.json` remembers what each machine last synced, git-style: an upload based on an older copy than the site has is refused (download, re-apply, upload), and a download won't overwrite local edits you haven't uploaded. `--force` overrides either. `--url http://localhost:8787` targets a local preview.

Setting up another machine: copy `PRIVATE_UPLOAD_SECRET` from an existing `.env.local` (it must match the Worker secret), then `pnpm run private:download`.

## Secrets and variables

Worker secrets (`pnpm exec wrangler secret put <NAME>`): `ANTHROPIC_API_KEY`, `TURNSTILE_SECRET_KEY`, `IP_HASH_SALT`, `CONTACT_EMAIL`, `CONTACT_PHONE`, `MALLERIE_PHONE`, `DAVID_PHONE`, `TYPESAFE_API_KEY`, `PRIVATE_UPLOAD_SECRET`. The Turnstile gate cookie is signed with a key derived from `IP_HASH_SALT`.

Build variables (inlined into the client at build time, so they must exist where the build runs): `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_CALENDAR_URL`.

After changing bindings in `wrangler.jsonc`, update the `CloudflareEnv` interface in `env.d.ts`; `pnpm cf-typegen` refreshes the Workers runtime types in `worker-runtime.d.ts`.

## Deploying

Workers Builds (Cloudflare dashboard → Workers → `jared-dev-site` → Settings → Build), connected to this GitHub repo:

| Setting | Value |
| --- | --- |
| Production branch | `master` |
| Build command | `pnpm run cf:build` |
| Deploy command | `pnpm run cf:deploy` |
| Non-production branch deploy command | `pnpm run cf:upload` (preview URLs; never migrates D1) |
| Build variables | `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_CALENDAR_URL` |
| API token | create a new one for this project (not one shared with another Worker); it needs D1 Edit for migrations |

From a machine: `pnpm exec wrangler login`, then `pnpm run deploy`.

## Moving from Vercel (one-time)

1. `pnpm exec wrangler login`.
2. Set every Worker secret above. `IP_HASH_SALT` and `PRIVATE_UPLOAD_SECRET` must be the **same values Vercel has**: the salt keeps identity hashes (and the imported blocks) valid, and the upload secret is the one in every machine's `.env.local`.
3. `pnpm run deploy`. The first run creates the D1 tables. The site is then at <https://jared-dev-site.jareddev.workers.dev> (already an allowed Turnstile hostname).
4. Seed R2: `pnpm run private:upload -- --force --url https://jared-dev-site.jareddev.workers.dev`.
5. Test there: Fit Tool (paste, URL, PDF, DOCX), /contact reveal, resume download, recommendations.
6. Cutover: add `jareddev.com` to Cloudflare as a zone and switch the nameservers at the registrar. **Before switching, make sure the imported DNS records include the email records (MX, SPF/DKIM/DMARC TXT) for `@jareddev.com`.** Then add `"routes": [{ "pattern": "jareddev.com", "custom_domain": true }]` to `wrangler.jsonc` and deploy.
7. Right after traffic moves: `DATABASE_URL=<Vercel Postgres URL> pnpm run db:import-postgres -- --replace-logs` copies blocks, the event log, and the usage log into D1 (`--replace-logs` drops the workers.dev test rows).
8. Connect Workers Builds (above), then disconnect the Vercel project's Git integration. Once Postgres is retired, delete `scripts/import-postgres.ts` and the `pg` / `@types/pg` dev dependencies.
