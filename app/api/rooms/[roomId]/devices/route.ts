import { getDb } from "@/lib/db";
import { requireRoomMember } from "@/lib/auth";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  req: Request,
  ctx: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await ctx.params;
  if (!UUID_RE.test(roomId)) {
    return Response.json({ error: "Invalid id" }, { status: 400 });
  }
  const auth = await requireRoomMember(req, roomId);
  if (auth instanceof Response) return auth;

  let rows: { device_id: string; encrypted_name: string | null; device_type: string | null; added_at: Date }[];
  try {
    rows = await getDb()`
      select device_id, encrypted_name, device_type, added_at from room_devices
      where room_id = ${roomId}
      order by added_at asc`;
  } catch (e) {
    console.error("devices GET failed", e);
    return Response.json(
      { error: "Couldn't load devices" },
      { status: 500 },
    );
  }

  const devices = rows.map((d) => ({
    deviceId: d.device_id,
    encryptedName: d.encrypted_name,
    deviceType: d.device_type ?? "browser",
    addedAt: d.added_at.toISOString(),
  }));

  return Response.json({ count: devices.length, devices });
}
