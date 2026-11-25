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
