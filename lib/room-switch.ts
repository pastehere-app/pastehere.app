import {
  destroyRoom,
  RoomGoneError,
  UnauthorizedError,
  unpairDevice,
} from "@/lib/api";
import { deleteAuthToken, deleteRoomKey, loadRoomCredentials } from "@/lib/crypto";
import { runPairAsB } from "@/lib/pairing";

/**
 * Remove this device from a room and drop its local key + token. If it's the
 * room's only member the room is destroyed instead: nobody else holds the key,
 * so an unpair would just strand the data (an orphaned room).
 *
 * Already-gone / already-unpaired count as success. Other server failures are
 * thrown *after* the local state is dropped, so callers that have already moved
 * on (see switchRoom) can log and continue.
 */
export async function leaveRoom(roomId: string, lastDevice: boolean): Promise<void> {
  let failure: unknown = null;
  try {
    if (lastDevice) {
      await destroyRoom(roomId);
    } else {
      const { deviceId } = await loadRoomCredentials(roomId);
      await unpairDevice(roomId, deviceId);
    }
  } catch (e) {
    if (!(e instanceof RoomGoneError || e instanceof UnauthorizedError)) failure = e;
  }
  await deleteRoomKey(roomId);
  await deleteAuthToken(roomId);
  if (failure) throw failure;
}

/**
 * Move this device from `fromRoomId` into the room behind a pairing `code`.
 * V1 is one room per device, so this pairs *then* leaves: a mistyped or expired
 * code (30s TTL) throws before anything is touched, and the device keeps its
 * current room. Returns the new roomId.
 */
export async function switchRoom(
  fromRoomId: string,
  code: string,
  lastDevice: boolean,
): Promise<string> {
  const { roomId } = await runPairAsB(code, fromRoomId);
  // Scanned a code for the room it's already in — nothing to leave.
  if (roomId === fromRoomId) return roomId;
  try {
    await leaveRoom(fromRoomId, lastDevice);
  } catch (e) {
    // The device is already in the new room and the old key is gone locally;
    // a stale server-side membership is cosmetic (other devices can unpair it).
    console.warn("leaving previous room failed", e);
  }
  return roomId;
}
