import { getDb } from "@/lib/db";
import { requireRoomMember } from "@/lib/auth";
import { deleteBlobs } from "@/lib/blob-store";
import { publish, roomTopic } from "@/lib/events";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Update room settings. Today: the auto_cleanup flag (any member may toggle it,
// consistent with the no-owner model where any member can clear/destroy).
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await ctx.params;
  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid id" }, { status: 400 });
  }
  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  let body: { autoCleanup?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (typeof body.autoCleanup !== "boolean") {
    return Response.json({ error: "autoCleanup must be a boolean" }, { status: 400 });
  }

  try {
    await getDb()`
      update rooms set auto_cleanup = ${body.autoCleanup} where id = ${roomId}`;
  } catch (e) {
    console.error("update room settings failed", e);
    return Response.json({ error: "Couldn't update settings" }, { status: 500 });
  }

  return Response.json({ ok: true, autoCleanup: body.autoCleanup });
}

// Destroy a room. Cascade FKs handle room_devices, messages, pair_sessions.
// Any device IN the room can do this — no owner concept, but membership is now
// proven via the x-device-id + x-room-token headers.
export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await ctx.params;
  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid id" }, { status: 400 });
  }
  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  const sql = getDb();

  try {
    // Every blob the room may hold: those in messages, plus uploads that were
    // signed recently and may exist without one (their rows go with the room,
    // so the sweep in lib/blob-uploads.ts would never see them).
    const refs = await sql<{ blob_ref: string }[]>`
      select blob_ref from messages
      where room_id = ${roomId} and kind = 'file' and blob_ref is not null
      union
      select blob_ref from blob_uploads where room_id = ${roomId}`;
    const blobRefs = refs.map((r) => r.blob_ref);
    if (blobRefs.length > 0) {
      try {
        await deleteBlobs(blobRefs);
      } catch (storageError) {
        console.warn("room destroy: storage delete failed", storageError);
      }
    }

    // Cascades to room_devices, messages, pair_sessions and the blob queue.
    await sql`delete from rooms where id = ${roomId}`;
  } catch (e) {
    console.error("destroy room failed", e);
    return Response.json(
      { error: "Couldn't destroy room" },
      { status: 500 },
    );
  }

  // Broadcast is a hint only — clients verify with the server before evicting
  // their local key (verify before evict). Forged broadcasts are harmless.
  publish(roomTopic(roomId), "room-destroyed", { roomId });

  return Response.json({ ok: true });
}
