/**
 * Server-side loader for content that must not live in this public
 * repo: the Fit Bot brief (comp floor, honest gaps) and the resume PDF
 * (email + phone).
 *
 * The plaintext files are gitignored working copies at the repo root.
 * `pnpm run private:upload` (also run by the pre-push hook) PUTs them to
 * /api/private-files/[name], which validates and stores them in R2
 * (binding PRIVATE_FILES, a private bucket); production reads them from
 * there. Local dev reads the file on disk when present, so edits show up
 * immediately.
 *
 * Each isolate keeps the bytes in memory and revalidates at most every
 * REFRESH_MS in the background: the check is a conditional GET on the
 * object's ETag, which transfers no body unless the object changed, so
 * an update goes live within a few minutes without a deploy, and an R2
 * blip during a refresh keeps serving the last good copy. A failed first
 * load isn't cached, so the next request retries.
 *
 * Each object carries its SHA-256 in custom metadata; that's the version
 * the sync CLI compares (ETag header on the endpoint, .private-sync.json).
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cfEnv } from "@/lib/cf";
import { sha256Hex, type PrivateFile } from "@/lib/private-file-defs";

export {
  BRIEF_FILE,
  PRIVATE_FILES,
  RESUME_FILE,
  looksLikePdf,
  privateFileByName,
  sha256Hex,
  type PrivateFile,
} from "@/lib/private-file-defs";

const REFRESH_MS = 5 * 60 * 1000;

interface Entry {
  bytes: Buffer | null;
  /** R2's ETag for `bytes`, for the conditional revalidation. */
  etag: string | null;
  checkedAt: number;
  pending: Promise<Buffer> | null;
}

const entries = new Map<string, Entry>();

async function bucket(): Promise<R2Bucket> {
  const { PRIVATE_FILES } = await cfEnv();
  if (!PRIVATE_FILES) throw new Error("R2 binding PRIVATE_FILES is not configured");
  return PRIVATE_FILES;
}

function storedSha(obj: R2Object, bytes?: Uint8Array): string {
  return obj.customMetadata?.sha256 ?? (bytes ? sha256Hex(bytes) : "");
}

function readPlain(file: PrivateFile): Buffer | null {
  // Dev only (see fetchLatest). turbopackIgnore keeps the tracer from
  // pulling the whole project, including these gitignored files, into
  // the production bundle.
  const path = join(/*turbopackIgnore: true*/ process.cwd(), file.plain);
  return existsSync(path) ? readFileSync(path) : null;
}

/**
 * The current bytes. With a cached copy, the GET is conditional on its
 * ETag, so an unchanged check returns metadata only.
 */
async function fetchLatest(file: PrivateFile, entry: Entry): Promise<Buffer> {
  if (process.env.NODE_ENV !== "production") {
    const local = readPlain(file);
    if (local) return local;
  }
  const b = await bucket();
  const obj =
    entry.bytes && entry.etag
      ? await b.get(file.name, { onlyIf: { etagDoesNotMatch: entry.etag } })
      : await b.get(file.name);
  if (!obj) {
    throw new Error(
      `R2 has no "${file.name}" object. Run \`pnpm run private:upload\`.`,
    );
  }
  // A failed etagDoesNotMatch returns the metadata only, same ETag.
  if (entry.bytes && obj.etag === entry.etag) return entry.bytes; // unchanged
  const bytes = Buffer.from(await (obj as R2ObjectBody).arrayBuffer());
  const problem = file.validate(bytes);
  if (problem) throw new Error(`${file.name}: ${problem}`);
  entry.etag = obj.etag;
  return bytes;
}

function refresh(file: PrivateFile, entry: Entry): Promise<Buffer> {
  const pending = fetchLatest(file, entry)
    .then((bytes) => {
      entry.bytes = bytes;
      return bytes;
    })
    .finally(() => {
      entry.checkedAt = Date.now();
      entry.pending = null;
    });
  entry.pending = pending;
  return pending;
}

/** The file's bytes; throws with a specific reason when never loaded. */
export function loadPrivateFile(file: PrivateFile): Promise<Buffer> {
  let entry = entries.get(file.name);
  if (!entry) {
    entry = { bytes: null, etag: null, checkedAt: 0, pending: null };
    entries.set(file.name, entry);
  }
  if (entry.bytes) {
    // Serve what we have; revalidate in the background when due. A
    // failed revalidation keeps the last good copy.
    if (!entry.pending && Date.now() - entry.checkedAt > REFRESH_MS) {
      refresh(file, entry).catch((err: unknown) =>
        console.warn(`[private-files] refresh of "${file.name}" failed:`, err),
      );
    }
    return Promise.resolve(entry.bytes);
  }
  return entry.pending ?? refresh(file, entry);
}

/**
 * Optimistic-concurrency guard for uploads, so a machine with an older
 * copy can't silently overwrite newer content:
 *  - `ifMatch`: the SHA-256 this upload was based on; refused if the
 *    stored copy has since changed.
 *  - `ifNoneMatch`: only create; refused if a different copy exists.
 * Neither (a forced upload) always writes.
 */
export interface StorePrecondition {
  ifMatch?: string;
  ifNoneMatch?: boolean;
}

export type StoreResult =
  | { status: "stored"; changed: boolean; sha256: string }
  | { status: "conflict"; current: string };

/**
 * Validates and stores new content (the upload endpoint). Updates this
 * isolate's copy immediately; others pick it up on their next refresh.
 * Uploading content identical to what's stored always succeeds as a
 * no-op, whatever the precondition.
 *
 * The precondition is checked against a HEAD, and the PUT is then
 * conditional on that HEAD's ETag, so a write that lands in between is
 * reported as a conflict rather than overwritten.
 */
export async function storePrivateFile(
  file: PrivateFile,
  bytes: Buffer,
  pre: StorePrecondition = {},
): Promise<StoreResult> {
  const problem = file.validate(bytes);
  if (problem) throw new InvalidPrivateFileError(problem);
  const sha256 = sha256Hex(bytes);
  const b = await bucket();
  const head = await b.head(file.name);
  const current = head ? storedSha(head) : null;

  const remember = (etag: string) =>
    entries.set(file.name, { bytes, etag, checkedAt: Date.now(), pending: null });

  if (head && current === sha256) {
    remember(head.etag);
    return { status: "stored", changed: false, sha256 };
  }
  const guarded = Boolean(pre.ifNoneMatch || pre.ifMatch);
  if (head && (pre.ifNoneMatch || (pre.ifMatch && current !== pre.ifMatch))) {
    return { status: "conflict", current: current ?? "" };
  }

  const put = await b.put(file.name, bytes, {
    ...(guarded && head && { onlyIf: { etagMatches: head.etag } }),
    sha256,
    customMetadata: { sha256 },
    httpMetadata: { contentType: file.contentType },
  });
  if (!put) {
    // Someone else wrote between the HEAD and the PUT.
    const now = await b.head(file.name);
    return { status: "conflict", current: now ? storedSha(now) : "" };
  }
  remember(put.etag);
  return { status: "stored", changed: true, sha256 };
}

/** The stored copy as-is (the download endpoint), or null if never uploaded. */
export async function readStoredPrivateFile(
  file: PrivateFile,
): Promise<{ bytes: Buffer; sha256: string; updatedAt: string } | null> {
  const obj = await (await bucket()).get(file.name);
  if (!obj) return null;
  const bytes = Buffer.from(await obj.arrayBuffer());
  return {
    bytes,
    sha256: storedSha(obj, bytes),
    updatedAt: obj.uploaded.toISOString(),
  };
}

export class InvalidPrivateFileError extends Error {}

/** Test hook. */
export function resetPrivateFileCache(): void {
  entries.clear();
}
