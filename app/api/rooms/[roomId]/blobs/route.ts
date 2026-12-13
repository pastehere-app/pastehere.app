import { getDb } from "@/lib/db";
import { MAX_ROOM_BYTES } from "@/lib/room-cleanup";
import { requireRoomMember } from "@/lib/auth";
import { signBlobUpload } from "@/lib/blob-store";
import { UPLOAD_WINDOW_SEC } from "@/lib/blob-uploads";
import { checkAndRecord, clientIp } from "@/lib/rate-limit";
import { randomUUID } from "crypto";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Ciphertext ceiling = 15 MB plaintext + AES-GCM tag headroom. Enforced here
// and made tamper-proof by the signed upload URL, which only accepts exactly
// the size it was issued for.
const MAX_BLOB_BYTES = 16 * 1024 * 1024; // 16 MB

// Issue a short-lived signed upload URL so the client can PUT the encrypted
// blob straight to the blob store. The bytes never pass through this server.
export async function POST(
  req: Request,
  ctx: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await ctx.params;
  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid roomId" }, { status: 400 });
  }

  if (await checkAndRecord(clientIp(req), "blob_upload", 60)) {
    return Response.json({ error: "Rate limit" }, { status: 429 });
  }

  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  // The client tells us the ciphertext size up front for the quota pre-check.
  // The signed URL below is bound to it, so the upload can't be any larger.
  let body: { size?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const size = typeof body.size === "number" ? body.size : NaN;
  if (!Number.isInteger(size) || size <= 0) {
    return Response.json({ error: "Invalid size" }, { status: 400 });
  }
  if (size > MAX_BLOB_BYTES) {
    return Response.json(
      { error: "File too large", code: "file_too_large" },
      { status: 413 },
    );
  }

  // --- Reserve the upload against the room quota ---
  // The reservation (a blob_uploads row) is what lets a file message point at
  // this blob later, and what the sweep uses to remove it if none ever does.
  // Uploads that are signed but not yet in a message count too, so the quota
  // can't be sidestepped by uploading without posting.
  const blobId = randomUUID();
  const blobRef = `${roomId}/${blobId}.bin`;

  let outcome: "ok" | "room_gone" | "quota_exceeded";
  try {
    outcome = await getDb().begin(async (tx) => {
      // Row lock: concurrent requests for one room are checked one at a time.
      // "no key update" leaves message inserts (which only need the key) alone.
      const [room] = await tx`
        select auto_cleanup from rooms where id = ${roomId} for no key update`;
      if (!room) return "room_gone";

      const [usage] = await tx`
        select room_storage_used(${roomId}) as used,
               (select coalesce(sum(size), 0)::bigint from blob_uploads
                 where room_id = ${roomId}
                   and settled_at is null
                   and created_at > now() - make_interval(secs => ${UPLOAD_WINDOW_SEC})
               ) as pending`;
      // bigint arrives as a string.
      const reserved = Number(usage.pending) + size;

      // With auto_cleanup ON the file message POST evicts the oldest messages
      // to make room, so stored bytes don't block here; open uploads still
      // may not add up to more than a whole room. With it OFF, hard-block.
      if (
        reserved > MAX_ROOM_BYTES ||
        (!room.auto_cleanup && Number(usage.used) + reserved > MAX_ROOM_BYTES)
      ) {
        return "quota_exceeded";
      }

      await tx`
        insert into blob_uploads (blob_ref, room_id, size)
        values (${blobRef}, ${roomId}, ${size})`;
      return "ok";
    });
  } catch (e) {
    console.error("quota check failed", e);
    return Response.json(
      { error: "Couldn't check storage quota" },
      { status: 500 },
    );
  }

  if (outcome === "room_gone") {
    return Response.json(
      { error: "Room no longer exists", code: "room_gone" },
      { status: 410 },
    );
  }
  if (outcome === "quota_exceeded") {
    return Response.json(
      { error: "Room storage quota exceeded", code: "quota_exceeded" },
      { status: 507 },
    );
  }

  let uploadUrl: string;
  try {
    uploadUrl = await signBlobUpload(blobRef, size);
  } catch (e) {
    console.error("signBlobUpload failed", e);
    // No URL went out, so nothing can be uploaded: release the reservation.
    await getDb()`
      update blob_uploads set settled_at = now() where blob_ref = ${blobRef}`
      .catch(() => {});
    return Response.json({ error: "Couldn't start upload" }, { status: 500 });
  }

  return Response.json({ blob_ref: blobRef, upload_url: uploadUrl });
}
