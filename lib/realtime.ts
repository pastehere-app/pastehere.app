import { getRoomAuthHeaders, type WireMessage } from "@/lib/api";
import { openEventStream } from "@/lib/sse";

interface RoomSubscriptionHandlers {
  onMessage: (m: WireMessage) => void;
  /**
   * Fires on the initial subscribe and again after every reconnect. Use it to
   * reconverge state that may have drifted while the stream was down —
   * events are best-effort with no replay, so any that land during a
   * disconnect window are lost.
   */
  onSubscribed?: () => void;
  /** Fires when any member renames a device; the payload carries no name. */
  onDeviceRenamed?: () => void;
  /** Fires when a new device finishes pairing into the room. */
  onDeviceJoined?: (deviceId: string) => void;
  /** Fires when any device is unpaired from the room. */
  onDeviceUnpaired?: (deviceId: string) => void;
  /** Fires when the room is destroyed. */
  onRoomDestroyed?: () => void;
  /** Fires when a single message is deleted. */
  onMessageDeleted?: (id: string) => void;
  /** Fires when all messages are cleared. */
  onMessagesCleared?: () => void;
}

export function subscribeToRoom(
  roomId: string,
  handlers: RoomSubscriptionHandlers | ((m: WireMessage) => void),
): () => void {
  const h: RoomSubscriptionHandlers =
    typeof handlers === "function" ? { onMessage: handlers } : handlers;

  // Members only: the stream carries the same device-token headers as every
  // other room request. Events are still treated as hints — anything
  // destructive is verified with the server before the UI acts on it.
  return openEventStream(`/api/rooms/${roomId}/events`, {
    headers: () => getRoomAuthHeaders(roomId),
    onEvent: (event, data) => {
      switch (event) {
        case "ready":
          h.onSubscribed?.();
          break;
        case "message":
          h.onMessage(data as WireMessage);
          break;
        case "device-renamed":
          h.onDeviceRenamed?.();
          break;
        case "device-joined": {
          const p = data as { deviceId?: string } | null;
          if (p?.deviceId) h.onDeviceJoined?.(p.deviceId);
          break;
        }
        case "device-unpaired": {
          const p = data as { deviceId?: string } | null;
          if (p?.deviceId) h.onDeviceUnpaired?.(p.deviceId);
          break;
        }
        case "room-destroyed":
          h.onRoomDestroyed?.();
          break;
        case "message-deleted": {
          const p = data as { id?: string } | null;
          if (p?.id) h.onMessageDeleted?.(p.id);
          break;
        }
        case "messages-cleared":
          h.onMessagesCleared?.();
          break;
      }
    },
    // Refused outright: this device was unpaired or the room destroyed while
    // we were disconnected. Same path as hearing it live.
    onRejected: () => h.onRoomDestroyed?.(),
  });
}
