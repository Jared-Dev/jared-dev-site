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

Placeholder secrets: `ANTHROPIC_API_KEY`, `TYPESAFE_API_KEY`, `CONTACT_EMAIL`, `CONTACT_PHONE`, `DAVID_PHONE`, `MALLERIE_PHONE` exist on the Worker as empty values, ready to be filled in on the Cloudflare dashboard (Workers & Pages → `jared-dev-site` → Settings → Variables and Secrets). Blank counts as unset. `GET /api/config-status` reports each name listed in the `CONFIG_PLACEHOLDERS` var as `empty`, `set` or `test-key` (a Cloudflare Turnstile testing secret), never the value, alongside `CONFIG_BASELINE_AT` (when the placeholders were created). It is `private, no-store` and `noindex`. While empty: `/api/fit` answers 503, Jev stays off, `/contact` shows only the details that are set, and recommendation cards drop the phone line.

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

From a machine, build from a clean checkout, never the working copy: `opennextjs-cloudflare build` copies every local `.env*` value into the Worker bundle, and the Worker falls back to them for anything not set as a secret, so `cf:deploy` refuses such a build (`scripts/check-deploy-build.mjs`).

```bash
pnpm exec wrangler login
git worktree add --detach ../jds-deploy HEAD && cd ../jds-deploy
pnpm install --frozen-lockfile
NEXT_PUBLIC_TURNSTILE_SITE_KEY=0x4AAAAAADOhWejD5mfFPTmU pnpm run deploy
cd - && git worktree remove ../jds-deploy
```

## Moving from Vercel (one-time)

What the live Vercel site actually runs is the pre-Postgres build (commit 98f099f, Upstash Redis): the Postgres build failed to deploy (no `DATABASE_URL`), so no production data ever reached Postgres. Its state (strikes, cooldowns, logs) lives in Upstash under the old `IP_HASH_SALT`, which Vercel won't reveal, so it isn't carried over: D1 starts empty and the Worker has a fresh salt.

Done on workers.dev: D1, KV, and R2 created, D1 migrated, brief and resume seeded in R2, Worker deployed with `TURNSTILE_SECRET_KEY`, a fresh `IP_HASH_SALT`, and a fresh `PRIVATE_UPLOAD_SECRET` (also in this machine's `.env.local`; copy it to other machines). The Turnstile widget already allows `jared-dev-site.jareddev.workers.dev`.

Left:

1. Set the remaining secrets: `ANTHROPIC_API_KEY`, `TYPESAFE_API_KEY` (new keys named for this project), `CONTACT_EMAIL`, `CONTACT_PHONE`, `DAVID_PHONE`, `MALLERIE_PHONE`.
2. Test on <https://jared-dev-site.jareddev.workers.dev>: Fit Tool (paste, URL, PDF, DOCX), /contact reveal, resume download, recommendations.
3. Cutover: add `jareddev.com` to Cloudflare as a zone and switch the nameservers at Namecheap. **Before switching, make sure the imported DNS records include the email records (MX, SPF/DKIM/DMARC TXT) for `@jareddev.com`.** Then add `"routes": [{ "pattern": "jareddev.com", "custom_domain": true }, { "pattern": "www.jareddev.com", "custom_domain": true }]` to `wrangler.jsonc` and deploy.
4. Connect Workers Builds (above), then disconnect the Vercel project's Git integration. `scripts/import-postgres.ts` and the `pg` / `@types/pg` dev dependencies can be deleted: there is no production Postgres data to import.
