import "server-only";
import { getDb } from "@/lib/db";
import { deleteBlobs } from "@/lib/blob-store";
import { publish, roomTopic } from "@/lib/events";
import { MAX_ROOM_BYTES } from "@/lib/limits";

export { MAX_ROOM_BYTES };
// Auto-cleanup keeps a room at/under this. 80% of quota.
export const CLEANUP_TARGET_BYTES = Math.floor(MAX_ROOM_BYTES * 0.8);

/** Bytes the room counts against its quota (inline ciphertext + blobs). */
export async function roomStorageUsed(roomId: string): Promise<number> {
  const [row] = await getDb()<{ used: string }[]>`
    select room_storage_used(${roomId}) as used`;
  // bigint arrives as a string.
  return Number(row?.used ?? 0);
}

/**
 * Forget queued blob deletions for a room. Called after the app has already
 * removed those objects itself, so nothing tries to delete them again.
 */
export async function drainPendingBlobDeletions(roomId: string): Promise<void> {
  try {
    await getDb()`delete from pending_blob_deletions where room_id = ${roomId}`;
  } catch (e) {
    console.warn("failed to drain pending_blob_deletions", e);
  }
}

/**
 * Roll-off eviction for rooms with auto_cleanup enabled: delete oldest
 * messages until the room fits under 80% of quota *including* the incoming
 * write (so the new message/blob always lands). Removes evicted blobs from
 * Storage, drains the trigger's deletion queue, and broadcasts message-deleted
 * so every connected device prunes its view.
 *
 * Best-effort and not atomic with the subsequent insert (same race profile as
 * the existing quota checks) — fine, since the per-file cap bounds how
 * far over budget a single write can push things.
 */
export async function autoCleanupToFit(
  roomId: string,
  incomingBytes: number,
): Promise<void> {
  const target = Math.max(0, CLEANUP_TARGET_BYTES - incomingBytes);

  let evicted: { id: string; blob_ref: string | null }[];
  try {
    evicted = await getDb()<{ id: string; blob_ref: string | null }[]>`
      select id, blob_ref from room_evict_to_fit(${roomId}, ${target})`;
  } catch (e) {
    console.warn("auto-cleanup eviction failed", e);
    return;
  }
  if (evicted.length === 0) return;

  // Remove evicted blobs from Storage, then drain the trigger's queue for this
  // room (the rows it enqueued during the cascade of these deletes).
  const blobRefs = evicted
    .map((e) => e.blob_ref)
    .filter((r): r is string => !!r);
  if (blobRefs.length > 0) {
    try {
      await deleteBlobs(blobRefs);
    } catch (rmErr) {
      console.warn("auto-cleanup: storage delete failed", rmErr);
    }
  }
  await drainPendingBlobDeletions(roomId);

  // Tell every device (including the sender) to drop the evicted items.
  for (const e of evicted) {
    publish(roomTopic(roomId), "message-deleted", { id: e.id });
  }
}
