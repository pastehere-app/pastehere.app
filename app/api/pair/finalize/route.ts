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

  let stored: boolean;
  try {
    // One transaction: B polls for the box, and a box whose token was never
    // saved would leave B holding a token every request rejects.
    stored = await sql.begin(async (tx) => {
      // Store the sealed roomKey for B to fetch. The box is encrypted under the
      // CPace transport key; the server never sees roomKey or the secret.
      const updated = await tx`
        update pair_sessions
        set box = ${boxBytes}, box_iv = ${boxIvBytes}, confirmation_a = ${confirmationABytes}
        where locator = ${locator} and sid = ${session.sid} and box is null`;
      // A concurrent finalize won; its box carries a different token.
      if (updated.count === 0) return false;

      // Register B as a member of the room (no server-stored wrapped key under
      // PAKE). The auth_token is the one A generated for B and placed inside the
      // CPace box; B will recover it on decrypt. B may already have a row: a
      // device that lost its key or token keeps its device id. The box holds a
      // new token, so the old one has to be replaced.
      await tx`
        insert into room_devices (
          room_id, device_id, device_type, added_by_device_id, auth_token
        ) values (
          ${session.room_id}, ${session.claimed_device_id}, ${claimedDeviceType},
          ${session.initiator_device_id}, ${authTokenBytes}
        )
        on conflict (room_id, device_id) do update
        set auth_token = excluded.auth_token, device_type = excluded.device_type`;
      return true;
    });
  } catch (e) {
    console.error("pair finalize failed", e);
    return Response.json({ error: "Couldn't finalize pairing" }, { status: 500 });
  }

  if (!stored) {
    return Response.json({ error: "Already finalized" }, { status: 409 });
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
