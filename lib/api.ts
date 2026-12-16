import {
  authHeaders,
  b64decode,
  b64encode,
  getDeviceIdentity,
} from "@/lib/crypto";

export interface WireMessage {
  id: string;
  kind: "text" | "file";
  iv: string;            // base64
  ciphertext: string | null;
  blob_ref: string | null;
  blob_size: number | null;
  filename_iv: string | null;
  filename_ct: string | null;
  created_at: string;
  sender_device_id?: string | null;
}

export class RoomGoneError extends Error {
  constructor(message = "Room no longer exists") {
    super(message);
    this.name = "RoomGoneError";
  }
}

/** Server says we are not a member (no/invalid token, or we were unpaired). */
export class UnauthorizedError extends Error {
  constructor(message = "Unauthorized for this room") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

async function check<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
    };
    // Only treat the server's explicit room-gone contract as an eviction
    // signal. A generic 404 can come from routing/dev-server churn and must not
    // wipe a freshly-created room from local state.
    if (res.status === 410 || body.code === "room_gone") {
      throw new RoomGoneError(body.error);
    }
    if (res.status === 401) {
      throw new UnauthorizedError(body.error);
    }
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/**
 * Wrap a fetch with the (x-device-id, x-room-token) headers required by
 * authed room routes. Throws UnauthorizedError synchronously if no token is
 * on file for this room (treat same as 401 from server).
 */
async function roomFetch(
  roomId: string,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const ident = await getDeviceIdentity();
  let extra: Record<string, string>;
  try {
    extra = await authHeaders(roomId, ident.deviceId);
  } catch {
    throw new UnauthorizedError("Missing room token");
  }
  return fetch(url, {
    ...init,
    headers: { ...(init?.headers as Record<string, string> | undefined), ...extra },
  });
}

/** Exposed for callers (e.g. pairing.ts) that need to add headers themselves. */
export async function getRoomAuthHeaders(
  roomId: string,
): Promise<Record<string, string>> {
  const ident = await getDeviceIdentity();
  return authHeaders(roomId, ident.deviceId);
}

export interface CreateRoomInput {
  roomId: string;
  deviceId: string;
  deviceType: string;       // "phone" | "computer"
  publicKey: string;        // base64
  ephemeralPubkey: string;  // base64
  wrapIv: string;           // base64
  wrappedRoomKey: string;   // base64
  authToken: string;        // base64 — per-device room auth token
}

export async function createRoomWithDevice(input: CreateRoomInput): Promise<void> {
  // Room creation is unauthed (we're bringing the room into existence) — the
  // server stores the authToken we supply so subsequent calls can prove
  // membership.
  const res = await fetch("/api/rooms", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      roomId: input.roomId,
      device: {
        deviceId: input.deviceId,
        deviceType: input.deviceType,
        publicKey: input.publicKey,
        ephemeralPubkey: input.ephemeralPubkey,
        wrapIv: input.wrapIv,
        wrappedRoomKey: input.wrappedRoomKey,
        authToken: input.authToken,
      },
    }),
  });
  await check(res);
}

export async function listMessages(roomId: string): Promise<WireMessage[]> {
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/messages`);
  const { messages } = await check<{ messages: WireMessage[] }>(res);
  return messages;
}

export async function deleteMessage(
  roomId: string,
  messageId: string,
): Promise<void> {
  const res = await roomFetch(
    roomId,
    `/api/rooms/${roomId}/messages/${messageId}`,
    { method: "DELETE" },
  );
  await check(res);
}

export async function clearMessages(roomId: string): Promise<void> {
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/messages`, {
    method: "DELETE",
  });
  await check(res);
}

export async function renameDevice(roomId: string, deviceId: string, encryptedName: string | null) {
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/devices/${deviceId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ encryptedName }),
  });
  await check(res);
}

/** A room member as the server lists it: the name is still sealed. */
export interface WireDevice {
  deviceId: string;
  deviceType: string;
  addedAt: string;
  encryptedName: string | null;
}

/** A room member as the UI shows it. `name` is "" when the device is unnamed. */
export interface RoomDevice {
  deviceId: string;
  deviceType: string;
  addedAt: string;
  name: string;
}

export async function listRoomDevices(roomId: string): Promise<WireDevice[]> {
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/devices`);
  const { devices } = await check<{ devices: WireDevice[] }>(res);
  return devices;
}

export async function unpairDevice(
  roomId: string,
  deviceId: string,
): Promise<void> {
  const res = await roomFetch(
    roomId,
    `/api/rooms/${roomId}/devices/${deviceId}`,
    { method: "DELETE" },
  );
  await check(res);
}

export async function destroyRoom(roomId: string): Promise<void> {
  const res = await roomFetch(roomId, `/api/rooms/${roomId}`, {
    method: "DELETE",
  });
  await check(res);
}

export interface RoomStorage {
  bytes: number;
  max: number;
  autoCleanup: boolean;
}

export async function getRoomStorage(roomId: string): Promise<RoomStorage> {
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/storage`);
  return check<RoomStorage>(res);
}

/** Toggle the room's auto-cleanup policy (roll off oldest at 80%). */
export async function setRoomAutoCleanup(
  roomId: string,
  enabled: boolean,
): Promise<void> {
  const res = await roomFetch(roomId, `/api/rooms/${roomId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ autoCleanup: enabled }),
  });
  await check(res);
}

export async function postTextMessage(
  roomId: string,
  iv: Uint8Array,
  ciphertext: Uint8Array,
): Promise<WireMessage> {
  // The server pins sender_device_id to the authenticated caller, so we do
  // not send it (and a client cannot spoof attribution).
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "text",
      iv: b64encode(iv),
      ciphertext: b64encode(ciphertext),
    }),
  });
  return check<WireMessage>(res);
}

/**
 * Upload an encrypted blob directly to the blob store.
 *
 * The API route only mints a short-lived signed upload URL (tiny JSON); the
 * ciphertext bytes go browser → store and never touch our server. fetch() gives
 * no byte-progress events, so callers should show an indeterminate
 * "uploading" state rather than a percentage.
 */
export async function uploadBlob(
  roomId: string,
  ciphertext: Uint8Array,
): Promise<{ blobRef: string; blobSize: number }> {
  // 1. Ask the server for a signed upload URL (auth + quota happen here).
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/blobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ size: ciphertext.byteLength }),
  });
  const { blob_ref, upload_url } = await check<{
    blob_ref: string;
    upload_url: string;
  }>(res);

  // 2. Upload the ciphertext straight to the store via the signed URL. The URL is
  // bound to the size we declared above. No content-type: an untyped Blob
  // sends none, and the bytes are opaque ciphertext anyway.
  try {
    const putRes = await fetch(upload_url, {
      method: "PUT",
      body: new Blob([ciphertext as BlobPart]),
    });
    if (!putRes.ok) {
      throw new Error(`Upload failed: ${putRes.status}`);
    }
  } catch (e) {
    // The server reserved room quota for this upload; give it back now rather
    // than when the reservation times out. Best-effort.
    await deleteBlob(roomId, blob_ref).catch(() => {});
    throw e;
  }

  return { blobRef: blob_ref, blobSize: ciphertext.byteLength };
}

export async function deleteBlob(
  roomId: string,
  blobRef: string,
): Promise<void> {
  const blobId = blobRef.split('/')[1];
  const res = await roomFetch(
    roomId,
    `/api/rooms/${roomId}/blobs/${blobId}`,
    { method: "DELETE" },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
    };
    if (res.status === 410 && body.code === "room_gone") {
      throw new RoomGoneError(body.error);
    }
    if (res.status === 401) {
      throw new UnauthorizedError(body.error);
    }
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
}

export async function downloadBlob(
  roomId: string,
  blobRef: string,
): Promise<Uint8Array> {
  const blobId = blobRef.split('/')[1];
  // The route returns a short-lived signed URL (not the bytes). `check()` maps
  // 410/401/404 appropriately — a `blob_not_found` 404 stays a generic error
  // (a missing blob must not evict the whole room).
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/blobs/${blobId}`);
  const { url } = await check<{ url: string }>(res);

  const fileRes = await fetch(url);
  if (!fileRes.ok) {
    throw new Error(`Download failed: ${fileRes.status}`);
  }
  const buffer = await fileRes.arrayBuffer();
  return new Uint8Array(buffer);
}

export async function postFileMessage(
  roomId: string,
  {
    iv,
    blobRef,
    blobSize,
    filenameIv,
    filenameCt,
  }: {
    iv: Uint8Array;
    blobRef: string;
    blobSize: number;
    filenameIv: Uint8Array;
    filenameCt: Uint8Array;
  },
): Promise<WireMessage> {
  const res = await roomFetch(roomId, `/api/rooms/${roomId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "file",
      iv: b64encode(iv),
      blob_ref: blobRef,
      blob_size: blobSize,
      filename_iv: b64encode(filenameIv),
      filename_ct: b64encode(filenameCt),
    }),
  });
  return check<WireMessage>(res);
}

export function decodeWireBlob(m: WireMessage): {
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: Uint8Array<ArrayBuffer> | null;
} {
  if (m.kind === "file") {
    return { iv: b64decode(m.iv), ciphertext: null };
  }
  if (!m.ciphertext) throw new Error("Message has no ciphertext");
  return { iv: b64decode(m.iv), ciphertext: b64decode(m.ciphertext) };
}
