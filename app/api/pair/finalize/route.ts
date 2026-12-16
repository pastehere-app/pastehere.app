import { b64ToBuffer, getDb } from "@/lib/db";
import { checkAndRecord, clientIp } from "@/lib/rate-limit";
import { requireRoomMember } from "@/lib/auth";
import { isLocator, pairTopic } from "@/lib/pair-session";
import { publish, roomTopic } from "@/lib/events";

export async function POST(req: Request) {
  const ip = clientIp(req);
  if (await checkAndRecord(ip, "pair_finalize", 10)) {
    return Response.json({ error: "Rate limit" }, { status: 429 });
  }

  let body: {
    locator?: unknown;
    box?: unknown;
    boxIv?: unknown;
    confirmationA?: unknown;
    claimedDeviceType?: unknown;
    authToken?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { locator, box, boxIv, confirmationA, authToken } = body;
  const claimedDeviceType =
    body.claimedDeviceType === "phone" || body.claimedDeviceType === "computer"
      ? body.claimedDeviceType
      : "computer";

  if (
    !isLocator(locator) ||
    typeof box !== "string" ||
    typeof boxIv !== "string" ||
    typeof confirmationA !== "string" ||
    typeof authToken !== "string" ||
    box.length > 128 ||
    boxIv.length > 32 ||
    confirmationA.length > 64 ||
    // 32-byte token → 44 b64 chars.
    authToken.length > 64
  ) {
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }

  let boxBytes: Buffer;
  let boxIvBytes: Buffer;
  let confirmationABytes: Buffer;
  let authTokenBytes: Buffer;
  try {
    boxBytes = b64ToBuffer(box);
    boxIvBytes = b64ToBuffer(boxIv);
    confirmationABytes = b64ToBuffer(confirmationA);
    authTokenBytes = b64ToBuffer(authToken);
  } catch {
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }

  const sql = getDb();

  interface SessionRow {
    room_id: string;
    sid: Buffer;
    claimed_device_id: string | null;
    msg_b: Buffer | null;
    confirmation_b: Buffer | null;
    initiator_device_id: string;
    box: Buffer | null;
    expires_at: Date;
  }
  let session: SessionRow | undefined;
  try {
    [session] = await sql<SessionRow[]>`
      select room_id, sid, claimed_device_id, msg_b, confirmation_b,
             initiator_device_id, box, expires_at
      from pair_sessions
      where locator = ${locator}`;
  } catch (e) {
    console.error("pair finalize lookup failed", e);
    return Response.json({ error: "Couldn't finalize pairing" }, { status: 500 });
  }

  if (!session) {
    return Response.json({ error: "No such session" }, { status: 404 });
  }
  if (session.expires_at.getTime() < Date.now()) {
    return Response.json({ error: "Session expired" }, { status: 410 });
  }
  if (!session.claimed_device_id || !session.msg_b || !session.confirmation_b) {
    return Response.json({ error: "Not yet claimed" }, { status: 409 });
  }
  if (session.box) {
    // One-shot: the box was already delivered. Refuse to overwrite.
    return Response.json({ error: "Already finalized" }, { status: 409 });
  }

  // The initiator must be an authenticated member of the session's room
  // and must match the device that initiated this session.
  const auth = await requireRoomMember(req, session.room_id);
  if (auth instanceof Response) return auth;
  if (auth.deviceId !== session.initiator_device_id) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const duplicate = new Error("Device already paired");
  try {
    // A box is only usable if its token was registered in the same commit.
    const finalized = await sql.begin(async (tx) => {
      const updated = await tx`
        update pair_sessions
        set box = ${boxBytes}, box_iv = ${boxIvBytes}, confirmation_a = ${confirmationABytes}
        where locator = ${locator} and sid = ${session.sid} and box is null
        returning room_id`;
      if (!updated.length) return false;

      const inserted = await tx`
        insert into room_devices (
          room_id, device_id, device_type, added_by_device_id, auth_token
        ) values (
          ${session.room_id}, ${session.claimed_device_id}, ${claimedDeviceType},
          ${session.initiator_device_id}, ${authTokenBytes}
        )
        on conflict (room_id, device_id) do nothing
        returning device_id`;
      if (!inserted.length) throw duplicate;
      return true;
    });
    if (!finalized) {
      return Response.json({ error: "Already finalized" }, { status: 409 });
    }
  } catch (e) {
    if (e === duplicate) {
      return Response.json({ error: duplicate.message }, { status: 409 });
    }
    console.error("pair finalize failed", e);
    return Response.json({ error: "Couldn't finalize pairing" }, { status: 500 });
  }

  // Tell devices already in the room that a new device joined, so they refresh
  // their device list without waiting on the slow safety-net poll. Best-effort.
  publish(roomTopic(session.room_id), "device-joined", {
    deviceId: session.claimed_device_id,
  });

  // Notify Device B that the box is ready.
  publish(pairTopic(session.sid), "finalized", { box, boxIv, confirmationA });

  return Response.json({ ok: true, roomId: session.room_id });
}
