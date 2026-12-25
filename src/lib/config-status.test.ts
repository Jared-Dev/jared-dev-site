import { afterEach, describe, expect, it, vi } from "vitest";
import { configStatus, placeholderNames, secretState } from "./config-status";

describe("secretState", () => {
  it("treats missing, empty and whitespace as empty", () => {
    expect(secretState(undefined)).toBe("empty");
    expect(secretState("")).toBe("empty");
    expect(secretState("  \n\t")).toBe("empty");
    expect(secretState(null)).toBe("empty");
  });

  it("recognizes Cloudflare's Turnstile test secrets", () => {
    for (const prefix of ["1x", "2x", "3x"]) {
      expect(secretState(`${prefix}0000000000000000000000000000000AA`)).toBe(
        "test-key",
      );
    }
  });

  it("reports anything else as set", () => {
    expect(secretState("re_real_key")).toBe("set");
  });
});

describe("placeholderNames", () => {
  it("splits, trims, dedupes and drops non-names", () => {
    expect(placeholderNames(" A_KEY, B ,,A_KEY,lower,1BAD")).toEqual([
      "A_KEY",
      "B",
    ]);
    expect(placeholderNames(undefined)).toEqual([]);
  });
});

describe("configStatus", () => {
  it("reports states only, never values", () => {
    const status = configStatus("jared-dev-site", {
      CONFIG_PLACEHOLDERS: "ANTHROPIC_API_KEY,CONTACT_EMAIL,TURNSTILE_SECRET_KEY,DAVID_PHONE",
      CONFIG_BASELINE_AT: "2026-12-25T06:19:34Z",
      ANTHROPIC_API_KEY: "sk-ant-secret-value",
      CONTACT_EMAIL: "",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      UNLISTED: "should-not-appear",
    });
    expect(status).toEqual({
      worker: "jared-dev-site",
      baselineAt: "2026-12-25T06:19:34Z",
      secrets: {
        ANTHROPIC_API_KEY: "set",
        CONTACT_EMAIL: "empty",
        TURNSTILE_SECRET_KEY: "test-key",
        DAVID_PHONE: "empty",
      },
    });
    const json = JSON.stringify(status);
    expect(json).not.toContain("sk-ant-secret-value");
    expect(json).not.toContain("should-not-appear");
  });

  it("has a null baseline when the var is missing", () => {
    expect(configStatus("w", {}).baselineAt).toBeNull();
  });
});

describe("GET /api/config-status", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is private, uncached and noindex", async () => {
    vi.stubEnv("CONFIG_PLACEHOLDERS", "CONTACT_PHONE");
    vi.stubEnv("CONFIG_BASELINE_AT", "2026-12-25T06:19:34Z");
    vi.stubEnv("CONTACT_PHONE", "   ");
    const { GET } = await import("@/app/api/config-status/route");
    const res = GET();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(await res.json()).toEqual({
      worker: "jared-dev-site",
      baselineAt: "2026-12-25T06:19:34Z",
      secrets: { CONTACT_PHONE: "empty" },
    });
  });
});
