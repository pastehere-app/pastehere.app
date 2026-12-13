import { getDb } from "@/lib/db";
import { requireRoomMember } from "@/lib/auth";
import { blobExists, deleteBlobs, signBlobDownload } from "@/lib/blob-store";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// blobRef param format: {uuid}.bin
// Strip the ^/$ anchors from UUID_RE.source before wrapping them.
const UUID_SOURCE = UUID_RE.source.replace(/^\^|\$$/g, "");
const BLOB_REF_RE = new RegExp(
  `^${UUID_SOURCE}\\.bin$`,
  "i",
);

export async function GET(
  req: Request,
  ctx: { params: Promise<{ roomId: string; blobRef: string }> },
) {
  const { roomId, blobRef } = await ctx.params;
  const fullBlobRef = `${roomId}/${blobRef}`;

  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid roomId" }, { status: 400 });
  }

  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  if (!BLOB_REF_RE.test(blobRef)) {
    return Response.json({ error: "Invalid blobRef" }, { status: 400 });
  }

  // Verify the blob belongs to this room by querying messages table
  let found: boolean;
  try {
    const rows = await getDb()`
      select 1 from messages
      where room_id = ${roomId} and blob_ref = ${fullBlobRef}
      limit 1`;
    found = rows.length > 0;
  } catch (e) {
    console.error("blob room verification failed", e);
    return Response.json(
      { error: "Couldn't verify blob" },
      { status: 500 },
    );
  }

  if (!found) {
    return Response.json(
      { error: "Blob not found in this room", code: "blob_not_found" },
      { status: 404 },
    );
  }

  // Hand back a short-lived signed URL so the browser fetches the (encrypted)
  // bytes directly from the blob store — keeps large downloads off this server.
  try {
    return Response.json({ url: await signBlobDownload(fullBlobRef) });
  } catch (e) {
    console.error("signBlobDownload failed", e);
    return Response.json(
      { error: "Blob not found", code: "blob_not_found" },
      { status: 404 },
    );
  }
}

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ roomId: string; blobRef: string }> },
) {
  const { roomId, blobRef } = await ctx.params;
  const fullBlobRef = `${roomId}/${blobRef}`;

  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid roomId" }, { status: 400 });
  }

  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  if (!BLOB_REF_RE.test(blobRef)) {
    return Response.json({ error: "Invalid blobRef" }, { status: 400 });
  }

  // If this is an upload no message has claimed, the client is giving it up
  // (its PUT or its message failed): stop counting it against the quota. The
  // row itself stays until the sweep, which removes the object again in case
  // the still-valid signed URL is used after this.
  try {
    await getDb()`
      update blob_uploads set settled_at = now()
      where blob_ref = ${fullBlobRef} and room_id = ${roomId}
        and settled_at is null`;
  } catch (e) {
    console.warn("upload release failed", e);
  }

  let exists: boolean;
  try {
    exists = await blobExists(fullBlobRef);
  } catch (e) {
    console.error("blob lookup failed", e);
    return Response.json(
      { error: "Couldn't verify blob" },
      { status: 500 },
    );
  }

  if (!exists) {
    return Response.json(
      { error: "Blob not found", code: "blob_not_found" },
      { status: 404 },
    );
  }

  try {
    await deleteBlobs([fullBlobRef]);
  } catch (e) {
    console.error("blob delete failed", e);
    return Response.json(
      { error: "Failed to delete blob" },
      { status: 500 },
    );
  }

  return new Response(null, { status: 204 });
}
