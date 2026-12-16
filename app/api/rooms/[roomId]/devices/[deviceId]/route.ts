import { getDb } from "@/lib/db";
import { requireRoomMember } from "@/lib/auth";
import { publish, roomTopic } from "@/lib/events";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ roomId: string; deviceId: string }> },
) {
  const { roomId, deviceId } = await ctx.params;
  if (!UUID_RE.test(roomId) || !UUID_RE.test(deviceId)) {
    return Response.json({ error: "Invalid id" }, { status: 400 });
  }
  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  try {
    await getDb()`
      delete from room_devices
      where room_id = ${roomId} and device_id = ${deviceId}`;
  } catch (e) {
    console.error("unpair device failed", e);
    return Response.json(
      { error: "Couldn't unpair device" },
      { status: 500 },
    );
  }

  // Hint broadcast — kicked device verifies with the server before evicting
  // its local key (verify before evict).
  publish(roomTopic(roomId), "device-unpaired", { deviceId });

  return Response.json({ ok: true });
}

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ roomId: string; deviceId: string }> },
) {
  const { roomId, deviceId } = await ctx.params;
  if (!UUID_RE.test(roomId) || !UUID_RE.test(deviceId)) {
    return Response.json({ error: "Invalid id" }, { status: 400 });
  }
  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  const body = await req.json().catch(() => null);
  const name = body?.encryptedName;
  // 12-byte IV, 128 padded bytes and a 16-byte tag, encoded in base64.
  if (name !== null && (typeof name !== "string" || !/^[A-Za-z0-9+/]{208}$/.test(name))) {
    return Response.json({ error: "Invalid encrypted name" }, { status: 400 });
  }
  const rows = await getDb()`
    update room_devices set encrypted_name = ${name}
    where room_id = ${roomId} and device_id = ${deviceId}
    returning device_id`;
  if (!rows.length) return Response.json({ error: "Device missing" }, { status: 404 });

  publish(roomTopic(roomId), "device-renamed", { deviceId });
  return Response.json({ ok: true });
}
