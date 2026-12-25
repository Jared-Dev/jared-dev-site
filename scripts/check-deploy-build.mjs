#!/usr/bin/env node
// Pre-deploy gate for the OpenNext build in .open-next (run by
// `pnpm run cf:deploy`, so Workers Builds and local deploys both pass it).
//
// NEXT_PUBLIC_TURNSTILE_SITE_KEY is inlined into the client bundle at
// build time. A build made with Cloudflare's always-pass test sitekey
// (e.g. from a dev .env file) would ship a site whose Turnstile gate
// passes every bot, and a build with no key falls back to "dev-bypass"
// and fails every visitor. Refuse both.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const DIR = ".open-next/assets/_next/static";
// https://developers.cloudflare.com/turnstile/troubleshooting/testing/
const TEST_SITEKEY = /\b[123]x0{20}[A-F]{2}\b/;
const REAL_SITEKEY = /\b0x4[0-9A-Za-z_-]{16,}\b/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (name.endsWith(".js")) yield path;
  }
}

let test = null;
let real = false;
try {
  for (const path of files(DIR)) {
    const text = readFileSync(path, "utf8");
    test ??= TEST_SITEKEY.test(text) ? path : null;
    real ||= REAL_SITEKEY.test(text);
  }
} catch (err) {
  console.error(`[check-deploy-build] FATAL: no build at ${DIR} (${err.message}). Run \`pnpm run cf:build\`.`);
  process.exit(1);
}

if (test) {
  console.error(
    `[check-deploy-build] FATAL: the build inlines a Cloudflare TEST Turnstile sitekey (${test}).\n` +
      "Test keys belong in .env.development.local (dev only). Rebuild with the real key, then deploy.",
  );
  process.exit(1);
}
if (!real) {
  console.error(
    "[check-deploy-build] FATAL: no Turnstile sitekey in the build. Set NEXT_PUBLIC_TURNSTILE_SITE_KEY " +
      "where the build runs (.env locally, build variables in Workers Builds).",
  );
  process.exit(1);
}
console.log("[check-deploy-build] Turnstile sitekey ok");

// `opennextjs-cloudflare build` copies the values of the local .env files
// (.env, .env.production, .env.local, ...) into the Worker bundle
// (.open-next/cloudflare/next-env.mjs), and the Worker falls back to them
// for any variable that isn't set as a secret. A build made on a dev
// machine would ship local secrets in the bundle's code (and a dev-only
// Turnstile test secret, or stale contact details, for anything not yet
// set on the Worker). Only NEXT_PUBLIC_ values, which are public anyway,
// may be embedded; everything else belongs in `wrangler secret`.
const ENV_FILE = ".open-next/cloudflare/next-env.mjs";
let embedded = [];
try {
  const mod = await import(pathToFileURL(ENV_FILE).href);
  embedded = Object.keys(mod.production ?? {}).filter((k) => !k.startsWith("NEXT_PUBLIC_"));
} catch (err) {
  console.error(`[check-deploy-build] FATAL: cannot read ${ENV_FILE} (${err.message}).`);
  process.exit(1);
}
if (embedded.length > 0) {
  console.error(
    `[check-deploy-build] FATAL: the build embeds server-side values from local .env files: ${embedded.join(", ")}.\n` +
      "Build from a clean checkout with no .env files (Workers Builds, or a fresh `git worktree`), passing\n" +
      "NEXT_PUBLIC_TURNSTILE_SITE_KEY in the environment, and set server values with `wrangler secret`.",
  );
  process.exit(1);
}
console.log("[check-deploy-build] no server-side .env values embedded");
