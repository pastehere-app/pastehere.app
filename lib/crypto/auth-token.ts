/**
 * Per-room device auth tokens.
 *
 * Each paired device holds an opaque 256-bit token that the server stores
 * server-side in `room_devices.auth_token`. Mutating + reading room routes
 * verify the caller supplies it (via `x-device-id` + `x-room-token` headers).
 * The token is not crypto material — it does not decrypt anything; losing it
 * to an attacker only lets them spam/delete/destroy the room, never read it.
 *
 * Generated client-side: at room creation by the creator, and during pairing
 * by the initiator A (concatenated with `roomKey` inside the CPace box so the
 * new device B receives it confidentially).
 */
import { getDeviceIdentity } from "./identity";
import { idb } from "./idb";
import { randomBytes } from "./random";
import { b64encode } from "./b64";

const STORE = "roomAuth" as const;

export const AUTH_TOKEN_BYTES = 32;

export function generateAuthToken(): Uint8Array<ArrayBuffer> {
  return randomBytes(AUTH_TOKEN_BYTES);
}

interface RoomCredentials {
  deviceId: string;
  token: Uint8Array;
}

export function saveAuthToken(roomId: string, token: Uint8Array, deviceId: string) {
  return idb.put(STORE, roomId, { deviceId, token });
}

export async function loadRoomCredentials(roomId: string): Promise<RoomCredentials> {
  const saved = await idb.get<RoomCredentials | Uint8Array>(STORE, roomId);
  if (!saved) throw new Error("MISSING_ROOM_TOKEN");
  // Older clients stored only the token and used the profile ID in every room.
  if (saved instanceof Uint8Array) {
    return { deviceId: (await getDeviceIdentity()).deviceId, token: saved };
  }
  return saved;
}

export function deleteAuthToken(roomId: string): Promise<unknown> {
  return idb.delete(STORE, roomId);
}

/**
 * Build the header map for an authenticated room request. Throws if no token
 * is on file for this room (caller should treat as unauthorized → evict).
 */
export async function authHeaders(roomId: string): Promise<Record<string, string>> {
  const { deviceId, token } = await loadRoomCredentials(roomId);
  return {
    "x-device-id": deviceId,
    "x-room-token": b64encode(token),
  };
}
