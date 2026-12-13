// Uploads the server has issued a signed URL for (table blob_uploads).
//
// The bytes of a file go straight from the browser to the blob store, so the
// server only learns about an object when a message points at it. Without a
// record of what it signed, a client could upload and never post the message,
// or post one that understates the size, and store any amount outside the
// room quota. So every signed URL gets a row: it reserves its size against
// the quota, a file message has to claim it, and whatever is left over is
// removed here.
//
// Server-only by nature, but not marked `import "server-only"`: lib/startup.ts
// runs it from instrumentation.
import { getDb } from "./db";
import { deleteBlobs } from "./blob-store";

/**
 * How long after its URL was issued an upload can still be claimed by a
 * message. After that the row no longer reserves quota and the sweep removes
 * the object unless a message holds it. Must stay well above the signed URL's
 * own lifetime (UPLOAD_URL_TTL in lib/blob-store.ts): a row that went away
 * while its URL still worked would let the object be written back untracked.
 */
export const UPLOAD_WINDOW_SEC = 30 * 60;

/**
 * Drop upload records past the window, deleting the objects no message points
 * at: uploads that were abandoned, and blobs written again through a still
 * valid URL after their message was deleted. A failed store call leaves the
 * rows for the next run.
 */
export async function sweepBlobUploads(): Promise<void> {
  const sql = getDb();
  try {
    // Past the window nothing can claim a row any more, so "referenced" can
    // only go from true to false after this read, never the other way.
    const expired = await sql<{ blob_ref: string; referenced: boolean }[]>`
      select u.blob_ref,
             exists (select 1 from messages m where m.blob_ref = u.blob_ref)
               as referenced
      from blob_uploads u
      where u.created_at < now() - make_interval(secs => ${UPLOAD_WINDOW_SEC})
      order by u.created_at
      limit 1000`;
    if (expired.length === 0) return;

    const orphans = expired.filter((e) => !e.referenced).map((e) => e.blob_ref);
    if (orphans.length > 0) await deleteBlobs(orphans);

    await sql`
      delete from blob_uploads
      where blob_ref in ${sql(expired.map((e) => e.blob_ref))}`;
  } catch (e) {
    console.warn("sweep: blob uploads failed", e);
  }
}
