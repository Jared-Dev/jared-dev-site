import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// Every page is either prerendered at build time or fully dynamic; nothing
// uses ISR or revalidation. So prerendered pages are served straight from
// the Worker's static assets: no R2/KV cache bucket, no extra cost.
// Switch to r2IncrementalCache if a page ever adds `revalidate`.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
});
