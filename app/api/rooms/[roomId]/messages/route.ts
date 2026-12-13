import { getDb, pgCode } from "@/lib/db";
import { b64decode } from "@/lib/crypto";
import { requireRoomMember } from "@/lib/auth";
import { deleteBlobs } from "@/lib/blob-store";
import { UPLOAD_WINDOW_SEC } from "@/lib/blob-uploads";
import {
  autoCleanupToFit,
  drainPendingBlobDeletions,
  MAX_ROOM_BYTES,
  roomStorageUsed,
} from "@/lib/room-cleanup";
import { publish, roomTopic } from "@/lib/events";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BLOB_BYTES = 16 * 1024 * 1024; // 16 MB ciphertext (15 MB plaintext + tag)

interface MessageRow {
  id: string;
  room_id: string;
  iv: Buffer;
  ciphertext: Buffer | null;
  blob_ref: string | null;
  blob_size: string | null; // bigint
  filename_iv: Buffer | null;
  filename_ct: Buffer | null;
  kind: "text" | "file";
  created_at: Date;
  sender_device_id: string | null;
}

function rowToWire(r: MessageRow) {
  return {
    id: r.id,
    kind: r.kind,
    iv: r.iv.toString("base64"),
    ciphertext: r.ciphertext ? r.ciphertext.toString("base64") : null,
    blob_ref: r.blob_ref,
    blob_size: r.blob_size === null ? null : Number(r.blob_size),
    filename_iv: r.filename_iv ? r.filename_iv.toString("base64") : null,
    filename_ct: r.filename_ct ? r.filename_ct.toString("base64") : null,
    created_at: r.created_at.toISOString(),
    sender_device_id: r.sender_device_id,
  };
}

async function roomExists(roomId: string): Promise<boolean> {
  const rows = await getDb()`select 1 from rooms where id = ${roomId}`;
  return rows.length > 0;
}

export async function GET(
  req: Request,
  ctx: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await ctx.params;
  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid roomId" }, { status: 400 });
  }
  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  try {
    if (!(await roomExists(roomId))) {
      return Response.json(
        { error: "Room no longer exists", code: "room_gone" },
        { status: 410 },
      );
    }

    const rows = await getDb()<MessageRow[]>`
      select id, room_id, iv, ciphertext, blob_ref, blob_size, filename_iv,
             filename_ct, kind, created_at, sender_device_id
      from messages
      where room_id = ${roomId}
      order by created_at desc
      limit 200`;
    return Response.json({ messages: rows.map(rowToWire) });
  } catch (e) {
    console.error("messages GET failed", e);
    return Response.json(
      { error: "Couldn't load messages" },
      { status: 500 },
    );
  }
}

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await ctx.params;
  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid roomId" }, { status: 400 });
  }
  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  const sql = getDb();
  try {
    const fileMessages = await sql<{ blob_ref: string | null }[]>`
      select blob_ref from messages
      where room_id = ${roomId} and kind = 'file'`;
    const blobRefs = fileMessages
      .map((m) => m.blob_ref)
      .filter((ref): ref is string => !!ref);
    if (blobRefs.length > 0) {
      try {
        await deleteBlobs(blobRefs);
      } catch (storageError) {
        console.warn("clear messages: storage delete failed", storageError);
      }
    }

    await sql`delete from messages where room_id = ${roomId}`;
  } catch (e) {
    console.error("clear messages failed", e);
    return Response.json(
      { error: "Couldn't clear messages" },
      { status: 500 },
    );
  }

  // The BEFORE DELETE trigger on messages enqueues blob deletions into
  // pending_blob_deletions for every file message row. Since we already
  // removed the blobs inline above, drain the stale queue so the single-
  // message DELETE handler doesn't try to remove them again.
  await drainPendingBlobDeletions(roomId);

  // Broadcast so every connected device empties its list.
  publish(roomTopic(roomId), "messages-cleared", {});

  return Response.json({ ok: true });
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await ctx.params;
  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid roomId" }, { status: 400 });
  }
  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  let body: {
    kind?: string;
    iv?: string;
    ciphertext?: string | null;
    blob_ref?: string | null;
    blob_size?: number | null;
    filename_iv?: string | null;
    filename_ct?: string | null;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (body.kind !== "text" && body.kind !== "file") {
    return Response.json({ error: "kind must be text or file" }, { status: 400 });
  }

  // Pin sender to the authenticated device, so a client cannot spoof
  // attribution by setting a different senderDeviceId.
  const senderDeviceId = auth.deviceId;

  let insertData: {
    iv: Buffer;
    ciphertext: Buffer | null;
    blob_ref: string | null;
    blob_size: number | null;
    filename_iv: Buffer | null;
    filename_ct: Buffer | null;
  };
  // Bytes this write adds to the room (ciphertext for text, blob for file) —
  // used by the quota / auto-cleanup gate below.
  let incomingBytes: number;
  // For a file: the upload reservation (blob_uploads row) this message claims.
  let claimBlobRef: string | null = null;

  if (body.kind === "text") {
    if (typeof body.iv !== "string" || typeof body.ciphertext !== "string") {
      return Response.json({ error: "iv and ciphertext required" }, { status: 400 });
    }

    let iv: Uint8Array, ct: Uint8Array;
    try {
      iv = b64decode(body.iv);
      ct = b64decode(body.ciphertext);
    } catch {
      return Response.json({ error: "Invalid base64 in iv or ciphertext" }, { status: 400 });
    }
    if (iv.length !== 12) {
      return Response.json({ error: "iv must be 12 bytes" }, { status: 400 });
    }
    if (ct.length === 0 || ct.length > 64 * 1024) {
      return Response.json({ error: "ciphertext size out of range" }, { status: 400 });
    }

    incomingBytes = ct.length;
    insertData = {
      iv: Buffer.from(iv),
      ciphertext: Buffer.from(ct),
      blob_ref: null,
      blob_size: null,
      filename_iv: null,
      filename_ct: null,
    };
  } else {
    if (
      typeof body.iv !== "string" ||
      typeof body.blob_ref !== "string" ||
      typeof body.blob_size !== "number" ||
      typeof body.filename_iv !== "string" ||
      typeof body.filename_ct !== "string"
    ) {
      return Response.json(
        { error: "iv, blob_ref, blob_size, filename_iv, and filename_ct required for file messages" },
        { status: 400 },
      );
    }
    if (body.ciphertext !== null && body.ciphertext !== undefined) {
      return Response.json(
        { error: "ciphertext must be null for file messages" },
        { status: 400 },
      );
    }

    const blobRefParts = body.blob_ref.split("/");
    if (blobRefParts.length !== 2) {
      return Response.json({ error: "Invalid blob_ref format" }, { status: 400 });
    }
    const [refRoomId, filename] = blobRefParts;
    if (refRoomId !== roomId) {
      return Response.json({ error: "blob_ref does not belong to this room" }, { status: 400 });
    }
    if (!filename.endsWith(".bin")) {
      return Response.json({ error: "Invalid blob_ref format" }, { status: 400 });
    }
    const blobId = filename.slice(0, -4);
    if (!UUID_RE.test(blobId)) {
      return Response.json({ error: "Invalid blob_ref format" }, { status: 400 });
    }

    let iv: Uint8Array, filenameIv: Uint8Array, filenameCt: Uint8Array;
    try {
      iv = b64decode(body.iv);
      filenameIv = b64decode(body.filename_iv);
      filenameCt = b64decode(body.filename_ct);
    } catch {
      return Response.json(
        { error: "Invalid base64 in iv, filename_iv, or filename_ct" },
        { status: 400 },
      );
    }
    if (iv.length !== 12) {
      return Response.json({ error: "iv must be 12 bytes" }, { status: 400 });
    }
    if (filenameIv.length !== 12) {
      return Response.json({ error: "filename_iv must be 12 bytes" }, { status: 400 });
    }
    if (filenameCt.length === 0) {
      return Response.json({ error: "filename_ct must not be empty" }, { status: 400 });
    }
    if (body.blob_size <= 0 || body.blob_size > MAX_BLOB_BYTES) {
      return Response.json({ error: "blob_size out of range" }, { status: 400 });
    }

    // The blob must be one this server signed an upload URL for, in this room,
    // and not yet used by another message. Its size is the one the URL was
    // signed for (the store accepts no other), not whatever the client says
    // now — otherwise a large blob could be counted as a small one.
    let upload: { size: string } | undefined;
    try {
      [upload] = await getDb()<{ size: string }[]>`
        select size from blob_uploads
        where blob_ref = ${body.blob_ref}
          and room_id = ${roomId}
          and settled_at is null
          and created_at > now() - make_interval(secs => ${UPLOAD_WINDOW_SEC})`;
    } catch (e) {
      console.error("upload lookup failed", e);
      return Response.json({ error: "Couldn't send message" }, { status: 500 });
    }
    if (!upload || Number(upload.size) !== body.blob_size) {
      return Response.json(
        { error: "blob_ref is not a pending upload of this size", code: "upload_not_found" },
        { status: 400 },
      );
    }
    claimBlobRef = body.blob_ref;
    incomingBytes = body.blob_size;
    insertData = {
      iv: Buffer.from(iv),
      ciphertext: null,
      blob_ref: body.blob_ref,
      blob_size: body.blob_size,
      filename_iv: Buffer.from(filenameIv),
      filename_ct: Buffer.from(filenameCt),
    };
  }

  const sql = getDb();
  const kind = body.kind;

  // Quota gate: rooms with auto_cleanup ON roll off oldest messages to stay
  // under 80%; rooms with it OFF hard-block at 100%.
  try {
    const [roomRow] = await sql<{ auto_cleanup: boolean }[]>`
      select auto_cleanup from rooms where id = ${roomId}`;

    if (roomRow?.auto_cleanup) {
      await autoCleanupToFit(roomId, incomingBytes);
    } else if ((await roomStorageUsed(roomId)) + incomingBytes > MAX_ROOM_BYTES) {
      return Response.json(
        { error: "Room storage quota exceeded", code: "quota_exceeded" },
        { status: 507 },
      );
    }
  } catch (e) {
    console.error("quota check failed", e);
    return Response.json(
      { error: "Couldn't check storage quota" },
      { status: 500 },
    );
  }

  let row: MessageRow | undefined;
  try {
    // The claim and the message commit together, so an upload backs at most
    // one message and a failed insert leaves it claimable.
    row = await sql.begin(async (tx) => {
      if (claimBlobRef) {
        const claimed = await tx`
          update blob_uploads set settled_at = now()
          where blob_ref = ${claimBlobRef} and settled_at is null
          returning blob_ref`;
        // Lost a race with another message claiming the same upload.
        if (claimed.length === 0) return undefined;
      }
      const rows = await tx`
        insert into messages (
          room_id, kind, iv, ciphertext, blob_ref, blob_size, filename_iv,
          filename_ct, sender_device_id
        ) values (
          ${roomId}, ${kind}, ${insertData.iv}, ${insertData.ciphertext},
          ${insertData.blob_ref}, ${insertData.blob_size}, ${insertData.filename_iv},
          ${insertData.filename_ct}, ${senderDeviceId}
        )
        returning id, room_id, iv, ciphertext, blob_ref, blob_size, filename_iv,
                  filename_ct, kind, created_at, sender_device_id`;
      return rows[0] as MessageRow;
    });
  } catch (e) {
    // 23503 = foreign_key_violation — the room was deleted.
    if (pgCode(e) === "23503") {
      return Response.json(
        { error: "Room no longer exists", code: "room_gone" },
        { status: 410 },
      );
    }
    console.error("messages POST failed", e);
    return Response.json(
      { error: "Couldn't send message" },
      { status: 500 },
    );
  }
  if (!row) {
    return Response.json(
      { error: "blob_ref is not a pending upload of this size", code: "upload_not_found" },
      { status: 400 },
    );
  }

  const wire = rowToWire(row);

  // Fan out to other devices in the room. Best-effort; failure here doesn't fail the request.
  publish(roomTopic(roomId), "message", wire);

  return Response.json(wire);
}
