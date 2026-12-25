import { getCloudflareContext } from "@opennextjs/cloudflare";
import { configStatus } from "@/lib/config-status";

// Which placeholder secrets have been filled in on this Worker (names from
// the CONFIG_PLACEHOLDERS var). Reports "empty" | "set" | "test-key" only,
// never values, lengths or hashes. Read per request, never prerendered.
export const dynamic = "force-dynamic";

const WORKER = "jared-dev-site";

// The Worker's own bindings (secrets and vars), not process.env, so the
// answer reflects what is set on Cloudflare.
function workerEnv(): Record<string, unknown> {
  try {
    return getCloudflareContext().env as unknown as Record<string, unknown>;
  } catch {
    return process.env;
  }
}

export function GET() {
  return Response.json(configStatus(WORKER, workerEnv()), {
    headers: {
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
    },
  });
}
