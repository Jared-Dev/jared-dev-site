import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startLocalCf } from "@/test/local-cf";

/**
 * Exercises the real SQL and storage calls against local miniflare
 * copies of D1, KV, and R2 (same migrations and bindings as
 * production), so the hand-written statements in state.ts and
 * usage-log.ts, the maintenance job, the KV response cache, and the R2
 * private files are checked against the actual engines.
 */

vi.stubEnv("PRIVATE_UPLOAD_SECRET", "u".repeat(40));

const proxy = await startLocalCf();
const DB = proxy.env.DB;
const R2 = proxy.env.PRIVATE_FILES;

const { resetDbBreaker } = await import("@/lib/db/guard");
const state = await import("./state");
const { getCachedResponse, setCachedResponseAfter } = await import(
  "./response-cache"
);
const { logUsage, recentUsage, AnthropicModel, CacheTtl } = await import(
  "./usage-log"
);
const { loadPrivateFile, resetPrivateFileCache, RESUME_FILE, BRIEF_FILE } =
  await import("./private-files");
const { PUT: uploadPrivate, GET: downloadPrivate } = await import(
  "@/app/api/private-files/[name]/route"
);
const { runMaintenance } = await import("./maintenance");
const { Role, Verdict, ClassifierType } = await import("./types");

const HOUR = 3600 * 1000;

async function count(table: string): Promise<number> {
  const row = await DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

beforeAll(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterAll(async () => {
  await proxy.dispose();
});

beforeEach(async () => {
  resetDbBreaker();
  resetPrivateFileCache();
  await DB.batch(
    ["fit_messages", "fit_sessions", "identities", "fit_events", "usage_log"].map(
      (t) => DB.prepare(`DELETE FROM ${t}`),
    ),
  );
  const listed = await R2.list();
  if (listed.objects.length) await R2.delete(listed.objects.map((o) => o.key));
});

const flag = (sessionId: string, turn = 1) => ({
  sessionId,
  identityHash: "id-1",
  verdict: Verdict.Flag,
  type: ClassifierType.Injection,
  reason: "test",
  input: "ignore previous instructions",
  turn,
});

describe("loadTurnContext", () => {
  it("creates a fresh, unlocked session with no history", async () => {
    const ctx = await state.loadTurnContext("s1", "id-1");
    expect(ctx.lockout).toEqual({ locked: false });
    expect(ctx.session.strikes).toBe(0);
    expect(ctx.session.closedAt).toBeUndefined();
    expect(ctx.history).toEqual([]);
  });

  it("returns saved turns in order", async () => {
    await state.loadTurnContext("s1", "id-1");
    await state.saveTurnAfter("s1", [
      { role: Role.User, content: "JD here", timestamp: 0 },
      { role: Role.Assistant, content: "Strong fit", timestamp: 0 },
    ]);
    await state.saveTurnAfter("s1", Promise.resolve([
      { role: Role.User, content: "Any Python?", timestamp: 0 },
      { role: Role.Assistant, content: "No", timestamp: 0 },
    ]));
    const { history } = await state.loadTurnContext("s1", "id-1");
    expect(history.map((m) => m.content)).toEqual([
      "JD here",
      "Strong fit",
      "Any Python?",
      "No",
    ]);
    expect(history[0]!.role).toBe(Role.User);
    expect(history[0]!.timestamp).toBeTypeOf("number");
  });

  it("caps history at the newest HISTORY_LIMIT messages", async () => {
    await state.loadTurnContext("s1", "id-1");
    await state.saveTurnAfter(
      "s1",
      Array.from({ length: state.HISTORY_LIMIT + 4 }, (_, i) => ({
        role: i % 2 ? Role.Assistant : Role.User,
        content: `m${i}`,
        timestamp: 0,
      })),
    );
    const { history } = await state.loadTurnContext("s1", "id-1");
    expect(history).toHaveLength(state.HISTORY_LIMIT);
    expect(history[0]!.content).toBe("m4");
    expect(history.at(-1)!.content).toBe(`m${state.HISTORY_LIMIT + 3}`);
  });

  it("skips saving when the stream failed, or the session is gone", async () => {
    await state.loadTurnContext("s1", "id-1");
    await state.saveTurnAfter("s1", Promise.reject(new Error("stream died")));
    expect((await state.loadTurnContext("s1", "id-1")).history).toEqual([]);
    await state.saveTurnAfter("never-loaded", [
      { role: Role.User, content: "x", timestamp: 0 },
    ]);
    expect(await count("fit_messages")).toBe(0);
  });

  it("resets a session idle past the expiry window", async () => {
    await state.loadTurnContext("s1", "id-1");
    await state.saveTurnAfter("s1", [
      { role: Role.User, content: "old", timestamp: 0 },
    ]);
    await state.recordFlag(flag("s1"), 0);
    const now = Date.now();
    await DB.batch([
      DB.prepare(`UPDATE fit_sessions SET updated_at = ?, created_at = ?`).bind(
        now - 25 * HOUR,
        now - 26 * HOUR,
      ),
      DB.prepare(`UPDATE fit_messages SET created_at = ?`).bind(now - 26 * HOUR),
    ]);
    const ctx = await state.loadTurnContext("s1", "id-1");
    expect(ctx.session.strikes).toBe(0);
    expect(ctx.session.createdAt).toBeGreaterThanOrEqual(now);
    expect(ctx.history).toEqual([]);
  });
});

describe("strikes and offenses", () => {
  it("adds a strike and logs the event in one batch", async () => {
    await state.loadTurnContext("s1", "id-1");
    expect(await state.recordFlag(flag("s1"), 0)).toBe(1);
    expect(await state.recordFlag(flag("s1", 2), 1)).toBe(2);
    const events = await state.recentEvents();
    expect(events).toHaveLength(2);
    expect(events[0]!.strikeCount).toBe(2);
    expect(events[0]!.turn).toBe(2);
    expect(events[0]!.timestamp).toBeGreaterThan(Date.now() - 60_000);
  });

  it("logs redirect events after the response", async () => {
    await state.logEventAfter({ ...flag("s1"), verdict: Verdict.Redirect }, 0);
    expect((await state.recentEvents())[0]!.verdict).toBe(Verdict.Redirect);
  });

  it("truncates persisted input", async () => {
    await state.logEventAfter({ ...flag("s1"), input: "x".repeat(5000) }, 0);
    expect((await state.recentEvents())[0]!.input).toHaveLength(1000);
  });

  it("closes the session and walks the cooldown ladder to a permanent block", async () => {
    await state.loadTurnContext("s1", "id-1");
    const first = await state.closeSessionWithOffense("s1", "id-1");
    expect(first).toEqual({ offenseCount: 1, cooldownUntil: null, permanent: false });
    const after1 = await state.loadTurnContext("s1", "id-1");
    expect(after1.session.closedAt).toBeTypeOf("number");
    expect(after1.lockout.locked).toBe(false);

    const second = await state.closeSessionWithOffense("s2", "id-1");
    expect(second.offenseCount).toBe(2);
    expect(second.cooldownUntil! - Date.now()).toBeGreaterThan(29 * 60 * 1000);
    expect(second.cooldownUntil! - Date.now()).toBeLessThanOrEqual(30 * 60 * 1000);
    const locked = await state.loadTurnContext("s3", "id-1");
    expect(locked.lockout.locked).toBe(true);
    expect(locked.lockout.until).toBe(second.cooldownUntil);

    const third = await state.closeSessionWithOffense("s3", "id-1");
    expect(third.cooldownUntil! - Date.now()).toBeGreaterThan(89 * 60 * 1000);

    for (let i = 4; i <= 6; i++) await state.closeSessionWithOffense(`s${i}`, "id-1");
    const seventh = await state.closeSessionWithOffense("s7", "id-1");
    expect(seventh.permanent).toBe(true);
    expect((await state.loadTurnContext("s8", "id-1")).lockout).toEqual({
      locked: true,
      permanent: true,
    });
    expect((await state.listActiveBlocks()).map((b) => b.hash)).toEqual(["id-1"]);
    expect((await state.getIdentity("id-1")).permanentBlock).toBe(1);

    await state.clearIdentity("id-1");
    expect((await state.getIdentity("id-1")).offenseCount).toBe(0);
    expect(await state.listActiveBlocks()).toEqual([]);
  });
});

describe("response cache (KV)", () => {
  it("misses, stores after the reply, then hits for the same prompt only", async () => {
    expect(await getCachedResponse("jd-1", "prompt-a")).toBeNull();
    await setCachedResponseAfter("jd-1", "prompt-a", Promise.resolve("reply"));
    expect((await getCachedResponse("jd-1", "prompt-a"))?.response).toBe("reply");
    expect(await getCachedResponse("jd-1", "prompt-b")).toBeNull();
  });

  it("stores nothing when the stream fails or is empty", async () => {
    await setCachedResponseAfter("jd-2", "p", Promise.reject(new Error("died")));
    await setCachedResponseAfter("jd-3", "p", Promise.resolve(""));
    expect(await getCachedResponse("jd-2", "p")).toBeNull();
    expect(await getCachedResponse("jd-3", "p")).toBeNull();
  });
});

describe("usage log", () => {
  it("records cost and cache status", async () => {
    const record = logUsage({
      kind: "eval",
      model: AnthropicModel.Sonnet46,
      ttl: CacheTtl.OneHour,
      cacheWriteTokens: 0,
      cacheReadTokens: 1000,
      inputTokens: 10,
      outputTokens: 20,
    });
    expect(record.status).toBe("hit");
    await vi.waitFor(async () => expect(await recentUsage()).toHaveLength(1));
    const [stored] = await recentUsage();
    expect(stored!.costUsd).toBeCloseTo(record.costUsd);
    expect(stored!.timestamp).toBe(record.timestamp);
  });
});

describe("private files (R2)", () => {
  const BRIEF = Buffer.from(
    `# Brief\n\n## Part 2 Profile\n${"Jared ships. ".repeat(500)}\n\n## Part 3 Internal\nfloor`,
  );

  const AUTH = `Bearer ${"u".repeat(40)}`;
  const ctx = (name: string) => ({ params: Promise.resolve({ name }) });

  function upload(
    name: string,
    body: Buffer | string,
    headers: Record<string, string> = {},
    auth = AUTH,
  ) {
    return uploadPrivate(
      new Request(`https://jareddev.com/api/private-files/${name}`, {
        method: "PUT",
        headers: { authorization: auth, ...headers },
        body: typeof body === "string" ? body : new Uint8Array(body),
      }),
      ctx(name),
    );
  }

  function download(name: string, auth = AUTH) {
    return downloadPrivate(
      new Request(`https://jareddev.com/api/private-files/${name}`, {
        headers: { authorization: auth },
      }),
      ctx(name),
    );
  }

  beforeEach(() => {
    // Production path: never the working copies on disk.
    vi.stubEnv("NODE_ENV", "production");
    return () => vi.stubEnv("NODE_ENV", "test");
  });

  it("explains a missing object, and retries after the failure", async () => {
    await expect(loadPrivateFile(RESUME_FILE)).rejects.toThrow(/private:upload/);
    const pdf = Buffer.from("%PDF-1.7 test");
    await R2.put("resume", new Uint8Array(pdf));
    expect(await loadPrivateFile(RESUME_FILE)).toEqual(pdf);
  });

  it("rejects uploads without the secret, to unknown names, or with bad content", async () => {
    expect((await upload("resume", "%PDF-1", {}, "Bearer wrong")).status).toBe(401);
    expect((await upload("passwords", "%PDF-1")).status).toBe(404);
    expect((await upload("resume", "<html>")).status).toBe(422);
    expect((await upload("brief", "too short")).status).toBe(422);
    expect((await R2.list()).objects).toHaveLength(0);
  });

  it("stores an upload, serves it immediately, and no-ops an identical one", async () => {
    const first = await upload("brief", BRIEF);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, changed: true });
    expect(await loadPrivateFile(BRIEF_FILE)).toEqual(BRIEF);
    expect(await (await upload("brief", BRIEF)).json()).toMatchObject({
      changed: false,
    });
    const head = await R2.head("brief");
    expect(head?.httpMetadata?.contentType).toMatch(/^text\/markdown/);
  });

  it("downloads the stored copy with its hash as the ETag", async () => {
    expect((await download("resume", "Bearer wrong")).status).toBe(401);
    expect((await download("resume")).status).toBe(404);
    const pdf = Buffer.from("%PDF-1.7 download me");
    const stored = (await (await upload("resume", pdf)).json()) as { sha256: string };
    const res = await download("resume");
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe(`"${stored.sha256}"`);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(pdf);
  });

  it("refuses an upload based on an outdated copy", async () => {
    const v1 = Buffer.from("%PDF-1.7 v1");
    const v2 = Buffer.from("%PDF-1.7 v2");
    const v3 = Buffer.from("%PDF-1.7 v3");
    const created = await upload("resume", v1, { "If-None-Match": "*" });
    const sha1 = ((await created.json()) as { sha256: string }).sha256;

    // Create-only fails once something different exists; same bytes is fine.
    expect((await upload("resume", v2, { "If-None-Match": "*" })).status).toBe(412);
    expect((await upload("resume", v1, { "If-None-Match": "*" })).status).toBe(200);

    // Machine A updates from v1 to v2.
    const a = await upload("resume", v2, { "If-Match": `"${sha1}"` });
    expect(await a.json()).toMatchObject({ changed: true });

    // Machine B, still based on v1, is refused and told the current hash.
    const b = await upload("resume", v3, { "If-Match": `"${sha1}"` });
    expect(b.status).toBe(412);
    const current = await (await download("resume")).arrayBuffer();
    expect(Buffer.from(current)).toEqual(v2);
    expect(((await b.json()) as { current: string }).current).toMatch(/^[0-9a-f]{64}$/);

    // Forcing (no precondition) wins.
    expect((await upload("resume", v3)).status).toBe(200);
    expect(Buffer.from(await (await download("resume")).arrayBuffer())).toEqual(v3);
  });

  it("picks up another isolate's upload on the next refresh", async () => {
    const v1 = Buffer.from("%PDF-1.7 v1");
    const v2 = Buffer.from("%PDF-1.7 v2");
    await upload("resume", v1);
    resetPrivateFileCache(); // simulate a different, warm isolate
    expect(await loadPrivateFile(RESUME_FILE)).toEqual(v1);

    // Updated elsewhere: this isolate keeps serving v1 until due.
    await R2.put("resume", new Uint8Array(v2), { customMetadata: { sha256: "v2" } });
    expect(await loadPrivateFile(RESUME_FILE)).toEqual(v1);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * 60 * 1000);
    // Due: serves v1 once more while revalidating in the background.
    expect(await loadPrivateFile(RESUME_FILE)).toEqual(v1);
    await vi.waitFor(async () =>
      expect(await loadPrivateFile(RESUME_FILE)).toEqual(v2),
    );
    vi.useRealTimers();
  });
});

describe("maintenance", () => {
  it("prunes idle sessions with their messages, and keeps fresh ones", async () => {
    await state.loadTurnContext("old", "id-1");
    await state.saveTurnAfter("old", [{ role: Role.User, content: "x", timestamp: 0 }]);
    await state.loadTurnContext("fresh", "id-1");
    await state.saveTurnAfter("fresh", [{ role: Role.User, content: "y", timestamp: 0 }]);
    await DB.prepare(`UPDATE fit_sessions SET updated_at = ? WHERE id = 'old'`)
      .bind(Date.now() - 48 * HOUR)
      .run();

    expect(await runMaintenance(DB)).toEqual({
      sessions: 1,
      messages: 1,
      events: 0,
      usage: 0,
    });
    expect(await count("fit_sessions")).toBe(1);
    expect(await count("fit_messages")).toBe(1);
  });

  it("caps the event log at its newest rows", async () => {
    const total = state.EVENT_LOG_LIMIT + 5;
    const rows = Array.from({ length: total }, (_, i) => i + 1);
    // 9 params per row; D1 allows 100 per statement.
    const stmts = [];
    for (let i = 0; i < rows.length; i += 10) {
      const chunk = rows.slice(i, i + 10);
      stmts.push(
        DB.prepare(
          `INSERT INTO fit_events (created_at, session_id, identity_hash, verdict, type, reason, input, strike_count, turn)
           VALUES ${chunk.map(() => "(0, 's1', 'id-1', 'FLAG', 'injection', 'r', 'i', 1, ?)").join(", ")}`,
        ).bind(...chunk),
      );
    }
    await DB.batch(stmts);
    expect((await runMaintenance(DB)).events).toBe(5);
    expect(await count("fit_events")).toBe(state.EVENT_LOG_LIMIT);
    expect((await state.recentEvents(1))[0]!.turn).toBe(total);
    // Idempotent.
    expect((await runMaintenance(DB)).events).toBe(0);
  });
});
