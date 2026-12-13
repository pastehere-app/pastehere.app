// Removes rooms nobody can reach any more: every device was unpaired without
// the room being destroyed. No device holds the room key or an auth token, so
// the contents can never be read or deleted through the app; without this they
// would stay in the database and the bucket for good.
//
// scripts/cleanup-orphaned-rooms.ts does the same by hand, with a dry run and
// a listing of the bucket for objects no row knows about.
//
// Server-only by nature, but not marked `import "server-only"`: lib/startup.ts
// runs it from instrumentation.
import { getDb } from "./db";
import { deleteBlobs } from "./blob-store";

/**
 * A room is left alone while an upload URL signed for it may still work
 * (UPLOAD_URL_TTL in lib/blob-store.ts is 5 minutes): deleting the room drops
 * its blob_uploads rows, and an object written afterwards would be tracked by
 * nothing.
 */
const RECENT_UPLOAD_SEC = 15 * 60;

const BATCH = 200;

export async function sweepOrphanedRooms(): Promise<void> {
  const sql = getDb();
  let rooms: { id: string }[];
  try {
    rooms = await sql<{ id: string }[]>`
      select r.id from rooms r
      where not exists (select 1 from room_devices d where d.room_id = r.id)
        and not exists (
          select 1 from blob_uploads u
          where u.room_id = r.id
            and u.created_at > now() - make_interval(secs => ${RECENT_UPLOAD_SEC})
        )
      order by r.created_at
      limit ${BATCH}`;
  } catch (e) {
    console.warn("sweep: orphaned rooms failed", e);
    return;
  }

  let removed = 0;
  for (const { id } of rooms) {
    try {
      // Objects first: once the rows are gone the refs are lost. Same set the
      // destroy handler removes (app/api/rooms/[roomId]/route.ts).
      const refs = await sql<{ blob_ref: string }[]>`
        select blob_ref from messages
        where room_id = ${id} and kind = 'file' and blob_ref is not null
        union
        select blob_ref from blob_uploads where room_id = ${id}`;
      if (refs.length > 0) await deleteBlobs(refs.map((r) => r.blob_ref));

      // Still without a device: nothing can have joined (pairing needs a
      // member to start it), but the check costs nothing. Cascades to
      // messages, pair_sessions, blob_uploads and the blob queue.
      const gone = await sql`
        delete from rooms r
        where r.id = ${id}
          and not exists (select 1 from room_devices d where d.room_id = r.id)
        returning r.id`;
      removed += gone.length;
    } catch (e) {
      // A failed store call leaves the room for the next run.
      console.warn(`sweep: orphaned room ${id} failed`, e);
    }
  }
  if (removed > 0) console.log(`sweep: removed ${removed} orphaned room(s)`);
}
