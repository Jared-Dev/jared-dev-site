import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_ACTION, verifyTurnstile } from "./turnstile";

const REAL_SECRET = "0x4AAAAAAA-not-a-real-secret-0000000";
const TEST_SECRET = "1x0000000000000000000000000000000AA";

const fetchMock = vi.fn();

function siteverify(body: Record<string, unknown>, status = 200) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("TURNSTILE_SECRET_KEY", REAL_SECRET);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ok = { success: true, hostname: "jareddev.com", action: TURNSTILE_ACTION };

describe("verifyTurnstile", () => {
  it("accepts a token for the expected action and hostname", async () => {
    siteverify(ok);
    await expect(
      verifyTurnstile("tok", { ip: "203.0.113.9", hostname: "jareddev.com" }),
    ).resolves.toBe(true);
    const form = fetchMock.mock.calls[0]![1].body as URLSearchParams;
    expect(form.get("secret")).toBe(REAL_SECRET);
    expect(form.get("response")).toBe("tok");
    expect(form.get("remoteip")).toBe("203.0.113.9");
  });

  it("matches the hostname case-insensitively", async () => {
    siteverify({ ...ok, hostname: "JaredDev.com" });
    await expect(verifyTurnstile("tok", { hostname: "jareddev.com" })).resolves.toBe(true);
  });

  it("rejects a token issued on another hostname", async () => {
    siteverify({ ...ok, hostname: "evil.example" });
    await expect(verifyTurnstile("tok", { hostname: "jareddev.com" })).resolves.toBe(false);
  });

  it("rejects when the expected hostname is unknown", async () => {
    siteverify(ok);
    await expect(verifyTurnstile("tok")).resolves.toBe(false);
  });

  it("rejects a token minted for another action", async () => {
    siteverify({ ...ok, action: "login" });
    await expect(verifyTurnstile("tok", { hostname: "jareddev.com" })).resolves.toBe(false);
  });

  it("rejects an invalid token", async () => {
    siteverify({ success: false, "error-codes": ["invalid-input-response"] });
    await expect(verifyTurnstile("bad", { hostname: "jareddev.com" })).resolves.toBe(false);
  });

  it("rejects on an HTTP error or network failure", async () => {
    siteverify({}, 500);
    await expect(verifyTurnstile("tok", { hostname: "jareddev.com" })).resolves.toBe(false);
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(verifyTurnstile("tok", { hostname: "jareddev.com" })).resolves.toBe(false);
  });

  it("refuses everything when the secret is unset", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    await expect(verifyTurnstile("tok", { hostname: "jareddev.com" })).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips the hostname and action checks for Cloudflare test secrets", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", TEST_SECRET);
    siteverify({ success: true, hostname: "example.com", action: "" });
    await expect(verifyTurnstile("tok", { hostname: "localhost" })).resolves.toBe(true);
  });
});
