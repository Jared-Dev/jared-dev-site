import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
  // Dev-only: lets the iPhone on the LAN connect to HMR / dev resources
  // when hitting the Windows host by IP. Ignored by `next build`/`start`.
  allowedDevOrigins: ["192.168.1.69"],
};

export default nextConfig;

// `next dev` only: exposes the wrangler.jsonc bindings (D1, KV, R2) to
// getCloudflareContext() as local miniflare copies under .wrangler/state,
// so local work never touches the production resources.
initOpenNextCloudflareForDev();
