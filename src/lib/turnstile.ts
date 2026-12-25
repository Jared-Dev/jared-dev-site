import { TURNSTILE_ACTION } from "@/lib/turnstile-action";

export { TURNSTILE_ACTION };

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/**
 * Cloudflare's published test secrets
 * (https://developers.cloudflare.com/turnstile/troubleshooting/testing/).
 * Their siteverify responses carry a dummy hostname ("example.com") and no
 * action, so the hostname and action checks can't apply to them. Local dev
 * only: the deploy guard refuses a build with a test sitekey.
 */
const TEST_SECRET = /^[123]x0{30,}AA$/;

export interface VerifyOptions {
  /** Visitor IP, forwarded to Cloudflare as `remoteip`. */
  ip?: string;
  /**
   * Hostname the request was served on. The token must have been issued
   * on the same hostname, so one minted on another site using this widget
   * (or a stolen one replayed from elsewhere) is refused.
   */
  hostname?: string;
}

interface SiteverifyResponse {
  success?: boolean;
  hostname?: string;
  action?: string;
}

/**
 * Verify a Cloudflare Turnstile token server-side. Returns true only on
 * success with the expected action and hostname. Any error or invalid
 * response is treated as failure.
 */
export async function verifyTurnstile(
  token: string,
  { ip, hostname }: VerifyOptions = {},
): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  // Dev bypass: allows local testing without setting up a real Turnstile site.
  // Configure both NEXT_PUBLIC_TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY to
  // "dev-bypass" in .env.local; never use these values in production.
  if (secret === "dev-bypass" && token === "dev-bypass") return true;
  if (!secret) return false;
  const form = new URLSearchParams();
  form.set("secret", secret);
  form.set("response", token);
  if (ip) form.set("remoteip", ip);

  try {
    const res = await fetch(VERIFY_URL, {
      method: "POST",
      body: form,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (!res.ok) return false;
    const json = (await res.json()) as SiteverifyResponse;
    if (json.success !== true) return false;
    if (TEST_SECRET.test(secret)) return true;
    if (json.action !== TURNSTILE_ACTION) return false;
    if (!hostname || json.hostname?.toLowerCase() !== hostname.toLowerCase()) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
