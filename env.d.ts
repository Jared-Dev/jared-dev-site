/**
 * Type augmentation for process.env so server code gets `string`
 * instead of `string | undefined` for the env vars this app expects.
 *
 * On Cloudflare, Worker secrets (`wrangler secret put`) and vars are
 * exposed on process.env by OpenNext (nodejs_compat). NEXT_PUBLIC_
 * prefixed vars are different: Next.js inlines them into client bundles
 * at build time, so they must be set where the build runs (.env locally,
 * build variables in Workers Builds). Everything else is server-only
 * (the browser reads it as undefined).
 *
 * NOTE: this is a type-level promise, not a runtime guarantee.
 */

declare namespace NodeJS {
  interface ProcessEnv {
    // Server-only — never inlined into the client bundle.
    TURNSTILE_SECRET_KEY: string;
    IP_HASH_SALT: string;
    // Optional in the type: these Worker secrets start as empty placeholders
    // (CONFIG_PLACEHOLDERS in wrangler.jsonc), so readers treat missing and
    // blank alike. /api/fit answers 503 without the key; /api/contact-reveal
    // returns null for whichever contact detail is unset.
    ANTHROPIC_API_KEY?: string;
    CONTACT_EMAIL?: string;
    CONTACT_PHONE?: string;
    // Optional on purpose: when unset, getRecommenderContacts drops the
    // entry rather than shipping an undefined phone the UI would crash on.
    // Keep these honest so callers are forced to handle the missing case.
    MALLERIE_PHONE?: string;
    DAVID_PHONE?: string;
    // Optional: TypeSafe Jev key. When unset or blank, the Fit Tool skips
    // the Jev intake read and runs the pre-Jev classifier flow unchanged.
    TYPESAFE_API_KEY?: string;
    // Authorizes /api/private-files/* (brief + resume sync). Same value
    // as a Worker secret and in .env.local. Optional in the type because
    // the endpoint refuses every request while it's unset or short.
    PRIVATE_UPLOAD_SECRET?: string;
    // Optional: where `pnpm run private:upload` sends files (default
    // https://jareddev.com).
    PRIVATE_UPLOAD_URL?: string;

    // Admin scripts and `pnpm db:studio` only (local .env.local, never a
    // Worker secret): the production D1 over Cloudflare's HTTP API. See
    // scripts/remote-d1.ts.
    CLOUDFLARE_ACCOUNT_ID?: string;
    CLOUDFLARE_D1_DATABASE_ID?: string;
    CLOUDFLARE_API_TOKEN?: string;

    // Public — Next.js inlines into the client bundle at build time.
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: string;
    NEXT_PUBLIC_CALENDAR_URL?: string;

    // wrangler.jsonc vars read by /api/config-status.
    CONFIG_PLACEHOLDERS?: string;
    CONFIG_BASELINE_AT?: string;
  }
}

/**
 * The Worker's bindings (wrangler.jsonc). Merges with the CloudflareEnv
 * interface @opennextjs/cloudflare declares (ASSETS, IMAGES, ...). Keep in
 * step with wrangler.jsonc; runtime types live in worker-runtime.d.ts
 * (`pnpm cf-typegen`).
 */
interface CloudflareEnv {
  DB: D1Database;
  CACHE: KVNamespace;
  PRIVATE_FILES: R2Bucket;
}
