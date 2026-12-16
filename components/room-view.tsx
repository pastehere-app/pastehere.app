"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { ClipboardItem } from "@/lib/types";
import { detectType } from "@/lib/utils";
import { SharePreview } from "@/components/incoming-share";
import { PasteCard } from "@/components/paste-card";
import { ItemsList } from "@/components/items-list";
import { PairModal } from "@/components/pair-modal";
import { JoinRoomDialog } from "@/components/join-room-dialog";
import { RoomAdminPanel } from "@/components/room-admin-panel";
import {
  b64decode,
  b64encode,
  decryptText,
  deleteAuthToken,
  deleteRoomKey,
  encryptText,
  loadRoomCredentials,
  loadRoomKey,
} from "@/lib/crypto";
import { decryptFilename, encryptFile } from "@/lib/crypto/file";
import { openName, sealName } from "@/lib/device-name";
import {
  clearMessages,
  decodeWireBlob,
  deleteBlob,
  deleteMessage,
  getRoomStorage,
  listMessages,
  listRoomDevices,
  postFileMessage,
  postTextMessage,
  renameDevice,
  RoomGoneError,
  UnauthorizedError,
  uploadBlob,
  type RoomDevice,
  type WireMessage,
} from "@/lib/api";
import { subscribeToRoom } from "@/lib/realtime";
import { PAIR_ON_OPEN_KEY } from "@/lib/pairing";
import { useToast } from "@/lib/toast-context";
import { useMaxFileBytes } from "@/lib/instance-context";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Server-side storage cost of a message — matches room_storage_used():
// octet_length(ciphertext) for text, blob_size for files. Used to adjust the
// storage bar incrementally instead of refetching /storage on every message.
function wireStorageBytes(m: WireMessage): number {
  if (m.kind === "file") return m.blob_size ?? 0;
  if (m.ciphertext) {
    try {
      return b64decode(m.ciphertext).length;
    } catch {
      return 0;
    }
  }
  return 0;
}
interface RoomViewProps {
  code: string;
}

type Status =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "unpaired" }
  | { kind: "ready"; key: CryptoKey }
  | { kind: "error"; message: string };

interface DisplayItem extends ClipboardItem {
  id: string; // server id, used for dedupe
}

export function RoomView({ code }: RoomViewProps) {
  const router = useRouter();
  const { showToast } = useToast();
  const t = useTranslations("room");
  const maxFileBytes = useMaxFileBytes();
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [items, setItems] = useState<DisplayItem[]>([]);
  // Flash guard: only show the loading skeleton if boot takes longer than
  // ~150ms, so instant (warm) loads don't flash a skeleton-then-gone.
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [ready, setReady] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [selfDeviceId, setSelfDeviceId] = useState<string>("");
  // Single source of truth for the room's device list. The admin panel reads
  // it as a prop, and we derive `senderMap` from it for ItemCard — no more
  // duplicate /devices fetches between room-view and the panel.
  const [devices, setDevices] = useState<RoomDevice[] | null>(null);
  const senderMap = useMemo(() => {
    const map: Record<string, RoomDevice> = {};
    for (const d of devices ?? []) {
      map[d.deviceId] = d;
    }
    return map;
  }, [devices]);
  // Storage-only refresh trigger — bumped on actions that change room size.
  // Devices are no longer coupled to this; they refresh on their own poll +
  // explicit refreshDevices() calls.
  const [storageRefreshKey, setStorageRefreshKey] = useState(0);
  const bumpStorage = useCallback(
    () => setStorageRefreshKey((k) => k + 1),
    [],
  );
  // Incremental storage signal: message inserts adjust the bar by a known byte
  // delta instead of refetching /storage. `seq` bumps each call so the panel
  // applies it exactly once. Deletes / clears / reconnect still do an
  // authoritative refetch via bumpStorage, which also self-heals any drift.
  const [storageDelta, setStorageDelta] = useState({ seq: 0, bytes: 0 });
  const applyStorageDelta = useCallback(
    (bytes: number) => setStorageDelta((d) => ({ seq: d.seq + 1, bytes })),
    [],
  );
  const seenIdsRef = useRef<Set<string>>(new Set());
  // Refs so the long-lived subscription closure can read latest values.
  const selfDeviceIdRef = useRef<string>("");
  const evictRoomRef = useRef<() => void>(() => {});
  const verifyAndMaybeEvictRef = useRef<() => Promise<boolean>>(async () => false);
  const refreshDevicesRef = useRef<() => void>(() => {});
  const bumpStorageRef = useRef<() => void>(() => {});
  const applyStorageDeltaRef = useRef<(bytes: number) => void>(() => {});
  const reconcileMessagesRef = useRef<(key: CryptoKey) => void>(() => {});

  const roomKey = status.kind === "ready" ? status.key : undefined;
  const refreshDevices = useCallback(() => {
    if (!roomKey) return;
    listRoomDevices(code)
      .then((rows) =>
        Promise.all(
          rows.map(async ({ encryptedName, ...d }) => ({
            ...d,
            name: await openName(roomKey, code, d.deviceId, encryptedName),
          })),
        ),
      )
      .then(setDevices)
      .catch(() => {
        /* non-fatal — keep last-known list */
      });
  }, [code, roomKey]);

  const renameRoomDevice = useCallback(
    async (deviceId: string, name: string) => {
      if (!roomKey) throw new Error("Room unavailable");
      await renameDevice(code, deviceId, await sealName(roomKey, code, deviceId, name));
      // We already know the plaintext, so show it now rather than waiting for
      // the device-renamed refetch (which may never come if the stream is down).
      setDevices((ds) =>
        ds && ds.map((d) => (d.deviceId === deviceId ? { ...d, name: name.trim() } : d)),
      );
    },
    [code, roomKey],
  );

  // Server says the room is gone → wipe local key + token + bounce to landing.
  const evictRoom = useCallback(async () => {
    try {
      await deleteRoomKey(code);
    } catch (e) {
      console.warn("deleteRoomKey failed", e);
    }
    try {
      await deleteAuthToken(code);
    } catch (e) {
      console.warn("deleteAuthToken failed", e);
    }
    router.replace("/");
  }, [code, router]);

  // Verify before evict: incoming events are NOT trusted to destroy local state, even
  // though the stream is now members-only. We confirm with the (authed) server
  // first. Only RoomGone (410) or Unauthorized (401, i.e. we were genuinely
  // unpaired) actually evict; any other outcome means the broadcast was likely
  // a forge and we ignore it.
  const verifyAndMaybeEvict = useCallback(async (): Promise<boolean> => {
    try {
      await listRoomDevices(code);
      return false;
    } catch (e) {
      if (e instanceof RoomGoneError || e instanceof UnauthorizedError) {
        await evictRoom();
        return true;
      }
      // Transient (network) — keep local state and let the next poll resolve.
      console.warn("verifyAndMaybeEvict transient", e);
      return false;
    }
  }, [code, evictRoom]);

  // ── boot: validate roomId, load key, fetch history, subscribe ─────────────
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    (async () => {
      if (!UUID_RE.test(code)) {
        setStatus({ kind: "invalid" });
        return;
      }

      const key = await loadRoomKey(code);
      if (cancelled) return;
      if (!key) {
        setStatus({ kind: "unpaired" });
        return;
      }

      // Subscribe BEFORE the GET so we don't miss messages that land in-between.
      let firstSubscribe = true;
      unsubscribe = subscribeToRoom(code, {
        onSubscribed: () => {
          // The initial SUBSCRIBED is covered by the history GET below; only
          // act on reconnects, where events may have been missed while down.
          if (firstSubscribe) {
            firstSubscribe = false;
            return;
          }
          refreshDevicesRef.current();
          reconcileMessagesRef.current(key);
        },
        onMessage: (m) => {
          ingestRemote(m, key, code)
            .then((ingested) => {
              // Adjust the storage bar by this message's exact byte cost
              // rather than refetching /storage; skip duplicate broadcasts.
              if (ingested) applyStorageDeltaRef.current(wireStorageBytes(m));
            })
            .catch((e) => console.warn("decrypt failed", e));
        },
        onDeviceRenamed: () => refreshDevicesRef.current(),
        onDeviceJoined: () => {
          refreshDevicesRef.current();
        },
        onDeviceUnpaired: (deviceId) => {
          // If the broadcast names us as the kicked device, verify with the
          // server before evicting our local key — an event alone must not
          // be able to wipe our access.
          if (deviceId === selfDeviceIdRef.current) {
            void verifyAndMaybeEvictRef.current();
          } else {
            refreshDevicesRef.current();
          }
        },
        onRoomDestroyed: () => {
          // Same defense: confirm the room actually went away before evicting.
          void verifyAndMaybeEvictRef.current();
        },
        onMessageDeleted: (id) => {
          seenIdsRef.current.delete(id);
          setItems((prev) => prev.filter((it) => it.id !== id));
          bumpStorageRef.current();
        },
        onMessagesCleared: () => {
          seenIdsRef.current.clear();
          setItems([]);
          bumpStorageRef.current();
        },
      });

      try {
        const history = await listMessages(code);
        if (cancelled) return;
        // history is newest-first from the server; show in that order.
        const decoded: DisplayItem[] = [];
        for (const m of history) {
          if (m.kind === "text" && m.ciphertext) {
            try {
              const { iv, ciphertext } = decodeWireBlob(m);
              const text = await decryptText(key, code, iv, ciphertext!);
              seenIdsRef.current.add(m.id);
              decoded.push({
                id: m.id,
                kind: detectType(text),
                content: text,
                source: "remote",
                time: new Date(m.created_at).getTime(),
                senderDeviceId: m.sender_device_id ?? null,
              });
            } catch (e) {
              console.warn("decrypt history item failed", e);
            }
          } else if (
            m.kind === "file" &&
            m.blob_ref &&
            m.filename_iv &&
            m.filename_ct
          ) {
            try {
              const filenameIv = b64decode(m.filename_iv);
              const filenameCt = b64decode(m.filename_ct);
              const { name, mime } = await decryptFilename(
                key,
                code,
                filenameIv,
                filenameCt,
              );
              seenIdsRef.current.add(m.id);
              const blobRef = m.blob_ref;
              const iv = m.iv;
              const filenameIvStr = m.filename_iv;
              const filenameCtStr = m.filename_ct;
              decoded.push({
                id: m.id,
                kind: mime.startsWith("image/") ? "image" : "file",
                content: name,
                source: "remote",
                time: new Date(m.created_at).getTime(),
                senderDeviceId: m.sender_device_id ?? null,
                fileMeta: {
                  name,
                  mime,
                  size: m.blob_size ?? 0,
                  blobRef,
                  iv,
                  filenameIv: filenameIvStr,
                  filenameCt: filenameCtStr,
                },
                blobState: "ready",
              });
            } catch (e) {
              console.warn("decrypt file metadata failed", e);
            }
          }
        }
        if (cancelled) return;
        setItems(decoded);
        setStatus({ kind: "ready", key });
      } catch (e) {
        if (cancelled) return;
        if (e instanceof RoomGoneError || e instanceof UnauthorizedError) {
          await evictRoom();
          return;
        }
        setStatus({
          kind: "error",
          message: e instanceof Error ? e.message : t("loadFailed"),
        });
      }
    })();

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  // ingest broadcast events
  const ingestRemote = useCallback(
    async (
      m: WireMessage,
      key: CryptoKey,
      roomId: string,
    ): Promise<boolean> => {
      if (seenIdsRef.current.has(m.id)) return false;

      if (m.kind === "text" && m.ciphertext) {
        seenIdsRef.current.add(m.id);
        const { iv, ciphertext } = decodeWireBlob(m);
        const text = await decryptText(key, roomId, iv, ciphertext!);
        setItems((prev) => [
          {
            id: m.id,
            kind: detectType(text),
            content: text,
            source: "remote",
            time: new Date(m.created_at).getTime(),
            senderDeviceId: m.sender_device_id ?? null,
          },
          ...prev,
        ]);
        return true;
      } else if (
        m.kind === "file" &&
        m.blob_ref &&
        m.filename_iv &&
        m.filename_ct
      ) {
        seenIdsRef.current.add(m.id);
        const filenameIv = b64decode(m.filename_iv);
        const filenameCt = b64decode(m.filename_ct);
        const { name, mime } = await decryptFilename(
          key,
          roomId,
          filenameIv,
          filenameCt,
        );
        const blobRef = m.blob_ref;
        const iv = m.iv;
        const filenameIvStr = m.filename_iv;
        const filenameCtStr = m.filename_ct;
        setItems((prev) => [
          {
            id: m.id,
            kind: mime.startsWith("image/") ? "image" : "file",
            content: name,
            source: "remote",
            time: new Date(m.created_at).getTime(),
            senderDeviceId: m.sender_device_id ?? null,
            fileMeta: {
              name,
              mime,
              size: m.blob_size ?? 0,
              blobRef,
              iv,
              filenameIv: filenameIvStr,
              filenameCt: filenameCtStr,
            },
            blobState: "ready",
          },
          ...prev,
        ]);
        return true;
      }
      return false;
    },
    [],
  );

  // Reconverge messages after a realtime (re)connect: pull the server's view
  // and feed it through ingestRemote (which dedupes via seenIds) so anything
  // that landed while the socket was down gets added. When we hold the full
  // set (server caps at 200), also prune locally-held items the server no
  // longer has — that covers deletes/clears missed during the disconnect.
  const reconcileMessages = useCallback(
    async (key: CryptoKey) => {
      let history: WireMessage[];
      try {
        history = await listMessages(code);
      } catch (e) {
        if (e instanceof RoomGoneError || e instanceof UnauthorizedError) {
          await evictRoom();
        }
        return;
      }
      // Oldest-first so each prepend leaves the newest on top.
      for (let i = history.length - 1; i >= 0; i--) {
        try {
          await ingestRemote(history[i], key, code);
        } catch (err) {
          console.warn("reconcile decrypt failed", err);
        }
      }
      bumpStorageRef.current();
      if (history.length < 200) {
        const serverIds = new Set(history.map((m) => m.id));
        setItems((prev) => prev.filter((it) => !it.id || serverIds.has(it.id)));
        for (const id of seenIdsRef.current) {
          if (!serverIds.has(id)) seenIdsRef.current.delete(id);
        }
      }
    },
    [code, ingestRemote, evictRoom],
  );

  // ── connection indicator: flip to "ready" shortly after the room loads ────
  useEffect(() => {
    if (status.kind !== "ready" || ready) return;
    const t = setTimeout(() => setReady(true), 600);
    return () => clearTimeout(t);
  }, [status.kind, ready]);

  // ── first visit after creating this room: open pairing straight away ──────
  useEffect(() => {
    if (!ready) return;
    try {
      if (sessionStorage.getItem(PAIR_ON_OPEN_KEY) !== code) return;
      sessionStorage.removeItem(PAIR_ON_OPEN_KEY);
    } catch {
      return;
    }
    setPairOpen(true);
  }, [ready, code]);

  // ── flash guard: defer the loading skeleton ~150ms ────────────────────────
  useEffect(() => {
    if (status.kind !== "loading") return;
    const t = setTimeout(() => setShowSkeleton(true), 150);
    return () => clearTimeout(t);
  }, [status.kind]);

  // ── device id ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (status.kind !== "ready") return;
    loadRoomCredentials(code)
      .then((i) => {
        setSelfDeviceId(i.deviceId);
        selfDeviceIdRef.current = i.deviceId;
      })
      .catch(() => {
        /* non-fatal */
      });
  }, [code, status.kind]);

  // ── devices: fully event-driven — initial fetch on ready, then kept current
  // by device-joined / device-renamed / device-unpaired / room-destroyed
  // broadcasts and a refetch on every realtime reconnect (onSubscribed). No
  // polling. ──
  useEffect(() => {
    if (status.kind !== "ready") return;
    refreshDevices();
  }, [status.kind, refreshDevices]);

  // Keep refs current for the long-lived subscription closure.
  useEffect(() => {
    evictRoomRef.current = evictRoom;
  }, [evictRoom]);
  useEffect(() => {
    verifyAndMaybeEvictRef.current = verifyAndMaybeEvict;
  }, [verifyAndMaybeEvict]);
  useEffect(() => {
    refreshDevicesRef.current = refreshDevices;
  }, [refreshDevices]);
  useEffect(() => {
    bumpStorageRef.current = bumpStorage;
  }, [bumpStorage]);
  useEffect(() => {
    applyStorageDeltaRef.current = applyStorageDelta;
  }, [applyStorageDelta]);
  useEffect(() => {
    reconcileMessagesRef.current = reconcileMessages;
  }, [reconcileMessages]);

  // ── send ──────────────────────────────────────────────────────────────────
  const handleSend = useCallback(
    async (text: string) => {
      if (status.kind !== "ready") return false;
      try {
        const { iv, ciphertext } = await encryptText(status.key, code, text);
        const wire = await postTextMessage(code, iv, ciphertext);
        if (seenIdsRef.current.has(wire.id)) return true;
        seenIdsRef.current.add(wire.id);
        setItems((prev) => [
          {
            id: wire.id,
            kind: detectType(text),
            content: text,
            source: "local",
            time: new Date(wire.created_at).getTime(),
            senderDeviceId: wire.sender_device_id ?? selfDeviceId,
          },
          ...prev,
        ]);
        // We get no realtime echo for our own sends (the room stream skips
        // them, see app/api/rooms/[roomId]/events), so
        // grow the storage bar by the ciphertext byte count directly.
        applyStorageDelta(ciphertext.length);
        return true;
      } catch (e) {
        if (e instanceof RoomGoneError || e instanceof UnauthorizedError) {
          await evictRoom();
          return false;
        }
        console.error("send failed", e);
        // Surface failures (e.g. a 507 quota rejection) instead of silently
        // dropping the message.
        showToast(
          e instanceof Error && e.message ? e.message : t("sendFailed"),
        );
        return false;
      }
    },
    [status, code, evictRoom, selfDeviceId, showToast, t, applyStorageDelta],
  );

  const handleFileDrop = useCallback(
    async (files: FileList | File[]) => {
      if (status.kind !== "ready") return false;
      const key = status.key;

      // Snapshot the FileList *synchronously* before any await. The file-input
      // path resets `input.value = ""` right after calling us, which empties
      // the live FileList — by the time the await below resolves, iterating the
      // original `files` would yield nothing (drag-and-drop was unaffected
      // because dataTransfer.files isn't reset).
      const fileList = Array.from(files);

      // Best-effort room-quota pre-check: fetch current usage once so we can
      // reject files that won't fit before encrypting + uploading them (the
      // server otherwise returns a 507 only after the full round-trip). The
      // server stays authoritative — this check is racy by nature.
      let projectedBytes: number | null = null;
      let maxBytes = Infinity;
      try {
        const storage = await getRoomStorage(code);
        projectedBytes = storage.bytes;
        maxBytes = storage.max;
      } catch (e) {
        if (e instanceof RoomGoneError || e instanceof UnauthorizedError) {
          await evictRoom();
          return false;
        }
        // Non-fatal — fall back to server-side enforcement.
      }

      let success = true;
      for (const file of fileList) {
        // Reject oversized files up front — the server caps each blob (see
        // lib/limits.ts) and would otherwise reject the upload after encrypting.
        if (file.size > maxFileBytes) {
          showToast(
            t("tooLarge", {
              name: file.name,
              max: Math.floor(maxFileBytes / (1024 * 1024)),
            }),
          );
          success = false;
          continue;
        }
        // AES-GCM adds a 16-byte tag; the server counts the ciphertext size.
        const estBytes = file.size + 16;
        if (projectedBytes !== null && projectedBytes + estBytes > maxBytes) {
          showToast(t("notEnoughStorage", { name: file.name }));
          success = false;
          continue;
        }
        if (projectedBytes !== null) projectedBytes += estBytes;
        const tempId = crypto.randomUUID();
        setItems((prev) => [
          {
            id: tempId,
            clientKey: tempId,
            kind: file.type.startsWith("image/") ? "image" : "file",
            content: file.name,
            source: "local",
            time: Date.now(),
            senderDeviceId: selfDeviceId,
            fileMeta: {
              name: file.name,
              mime: file.type,
              size: file.size,
              blobRef: "",
              iv: "",
              filenameIv: "",
              filenameCt: "",
            },
            blobState: "uploading",
          },
          ...prev,
        ]);
        let blobRef: string | undefined;
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const enc = await encryptFile(key, code, {
            bytes,
            name: file.name,
            mime: file.type,
          });
          // Direct-to-bucket upload gives no byte-progress events, so the
          // card shows an indeterminate "uploading" bar (see ItemCard).
          const uploadResult = await uploadBlob(code, enc.ciphertext);
          blobRef = uploadResult.blobRef;
          const wire = await postFileMessage(code, {
            iv: enc.iv,
            blobRef: uploadResult.blobRef,
            blobSize: uploadResult.blobSize,
            filenameIv: enc.filenameIv,
            filenameCt: enc.filenameCt,
          });
          if (seenIdsRef.current.has(wire.id)) {
            setItems((prev) => prev.filter((it) => it.id !== tempId));
            continue;
          }
          seenIdsRef.current.add(wire.id);
          setItems((prev) =>
            prev.map((it) =>
              it.id === tempId
                ? {
                    ...it,
                    id: wire.id,
                    time: new Date(wire.created_at).getTime(),
                    senderDeviceId: wire.sender_device_id ?? selfDeviceId,
                    fileMeta: {
                      name: file.name,
                      mime: file.type,
                      size: uploadResult.blobSize,
                      blobRef: uploadResult.blobRef,
                      iv: b64encode(enc.iv),
                      filenameIv: b64encode(enc.filenameIv),
                      filenameCt: b64encode(enc.filenameCt),
                    },
                    blobState: "ready",
                  }
                : it,
            ),
          );
          // No self-echo for our own send — grow the bar by the blob size.
          applyStorageDelta(uploadResult.blobSize);
        } catch (e) {
          if (e instanceof RoomGoneError || e instanceof UnauthorizedError) {
            await evictRoom();
            return false;
          }
          success = false;
          if (blobRef) {
            try {
              await deleteBlob(code, blobRef);
            } catch (cleanupErr) {
              console.warn("orphaned blob cleanup failed", cleanupErr);
            }
          }
          console.error("file upload failed", e);
          // Surface the failure (e.g. a 413/quota rejection that slipped past
          // the client-side size check) instead of failing silently.
          showToast(
            e instanceof Error && e.message
              ? t("uploadFailedReason", { name: file.name, reason: e.message })
              : t("uploadFailed", { name: file.name }),
          );
          setItems((prev) =>
            prev.map((it) =>
              it.id === tempId ? { ...it, blobState: "error" } : it,
            ),
          );
        }
      }
      return success;
    },
    [status, code, evictRoom, selfDeviceId, showToast, t, applyStorageDelta, maxFileBytes],
  );

  // ── page-wide drag-and-drop ───────────────────────────────────────────────
  // Files can be dropped anywhere on the room page, not just the paste box.
  // A depth counter keeps the overlay stable: dragenter/dragleave also fire as
  // the cursor crosses child elements, so a naive show/hide on a single
  // container flickers. We only flip off when the counter returns to zero
  // (cursor has actually left the window).
  useEffect(() => {
    if (status.kind !== "ready") return;
    let dragDepth = 0;

    const hasFiles = (e: DragEvent) =>
      !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      setIsDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // required for the drop event to fire
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setIsDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepth = 0;
      setIsDragging(false);
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        handleFileDrop(e.dataTransfer.files);
      }
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [status.kind, handleFileDrop]);

  // Delete a single message: optimistic local removal + server delete.
  // The broadcast updates other devices; failures roll back via refetch.
  const handleDeleteItem = useCallback(
    (id: string) => {
      setItems((prev) => prev.filter((it) => it.id !== id));
      seenIdsRef.current.delete(id);
      // Storage refresh is driven by the realtime echo (onMessageDeleted).
      deleteMessage(code, id).catch((e) => {
        if (e instanceof RoomGoneError || e instanceof UnauthorizedError) {
          void evictRoom();
          return;
        }
        console.error("delete message failed", e);
      });
    },
    [code, evictRoom],
  );

  const handleClear = useCallback(() => {
    setItems([]);
    seenIdsRef.current.clear();
    // Storage refresh is driven by the realtime echo (onMessagesCleared).
    clearMessages(code).catch((e) => {
      if (e instanceof RoomGoneError || e instanceof UnauthorizedError) {
        void evictRoom();
        return;
      }
      console.error("clear messages failed", e);
    });
  }, [code, evictRoom]);

  // ── states ────────────────────────────────────────────────────────────────
  if (status.kind === "loading") {
    // Blank until the flash-guard elapses, then the skeleton.
    return showSkeleton ? <RoomSkeleton label={t("loading")} /> : null;
  }
  if (status.kind === "invalid") {
    return (
      <CenterMessage title={t("invalidTitle")} body={t("invalidBody")} />
    );
  }
  if (status.kind === "unpaired") {
    return (
      <CenterMessage title={t("unpairedTitle")} body={t("unpairedBody")} />
    );
  }
  if (status.kind === "error") {
    return <CenterMessage title={t("errorTitle")} body={status.message} />;
  }

  return (
    <div className="ph-fade-in flex min-h-screen flex-col items-center px-4 pt-20 pb-12 md:pt-24">
      {isDragging && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: "var(--bg-overlay)", backdropFilter: "blur(2px)" }}
        >
          <div
            className="flex flex-col items-center gap-3 rounded-radius-lg border-2 border-dashed border-accent px-12 py-10"
            style={{ background: "var(--bg-elev)", boxShadow: "var(--shadow-xl)" }}
          >
            <svg
              width="40"
              height="40"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--accent)"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <path d="M12 3v12M7 8l5-5 5 5" />
            </svg>
            <span className="text-lg font-medium text-accent">
              {t("dropToSend")}
            </span>
          </div>
        </div>
      )}
      <div className="flex w-full max-w-[720px] flex-col gap-5">
        <SharePreview key={code} send={handleSend} upload={handleFileDrop} limit={maxFileBytes} />
        <PasteCard onSend={handleSend} onFileDrop={handleFileDrop} />

        {items.length === 0 ? (
          <EmptyRoom onPair={() => setPairOpen(true)} />
        ) : (
          <ItemsList
            items={items}
            selfDeviceId={selfDeviceId}
            senderMap={senderMap}
            roomId={code}
            roomKey={status.kind === "ready" ? status.key : undefined}
            onClear={handleClear}
            onDeleteItem={handleDeleteItem}
          />
        )}
      </div>

      <RoomAdminPanel
        roomId={code}
        selfDeviceId={selfDeviceId}
        ready={ready}
        onPair={() => setPairOpen(true)}
        onJoinOther={() => setJoinOpen(true)}
        onRoomDestroyed={evictRoom}
        onSelfUnpaired={evictRoom}
        devices={devices}
        onRename={renameRoomDevice}
        refreshDevices={refreshDevices}
        storageRefreshKey={storageRefreshKey}
        storageDelta={storageDelta}
      />

      {joinOpen && (
        <JoinRoomDialog
          roomId={code}
          // Unknown device list → assume others exist: an unpair that strands
          // data is recoverable-ish (cleanup script); a wrong destroy is not.
          lastDevice={devices !== null && devices.length <= 1}
          onClose={() => setJoinOpen(false)}
        />
      )}

      {pairOpen && (
        <PairModal
          roomId={code}
          onClose={() => {
            setPairOpen(false);
            refreshDevices();
          }}
        />
      )}
    </div>
  );
}

/* ── Empty state ────────────────────────────────────────────────────────── */

function EmptyRoom({ onPair }: { onPair: () => void }) {
  const t = useTranslations("room");
  return (
    <div
      className="flex flex-col items-center justify-center gap-4 rounded-radius-lg border border-dashed border-line px-6 py-12 text-center"
      style={{ minHeight: 260 }}
    >
      <DevicesArt />
      <div>
        <h2 className="text-base font-semibold text-ink">{t("emptyTitle")}</h2>
        <p className="mt-1.5 text-sm text-ink-mute">{t("emptyBody")}</p>
      </div>
      <button
        type="button"
        onClick={onPair}
        className="inline-flex items-center gap-2 rounded-radius-md border border-line-strong bg-bg-elev px-4 py-2 text-sm font-medium text-ink transition-colors"
        style={{ marginTop: 4 }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = "var(--accent-soft)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = "var(--bg-elev)";
        }}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <rect x="1.5" y="3" width="9" height="7" rx="1.2" />
          <path d="M3.5 12.5h5" />
          <rect x="11" y="6.5" width="3.5" height="6" rx="0.8" />
        </svg>
        {t("pairAnother")}
      </button>
    </div>
  );
}

function DevicesArt() {
  return (
    <svg
      width="84"
      height="64"
      viewBox="0 0 84 64"
      fill="none"
      aria-hidden
      style={{ color: "var(--ink-faint)" }}
    >
      {/* laptop */}
      <rect
        x="8"
        y="14"
        width="42"
        height="28"
        rx="3"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="var(--bg-elev)"
      />
      <path
        d="M4 44h50l-2.5 4h-45z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        fill="var(--bg-elev)"
      />
      {/* phone */}
      <rect
        x="58"
        y="20"
        width="20"
        height="32"
        rx="3"
        stroke="currentColor"
        strokeWidth="1.5"
        fill="var(--bg-elev)"
      />
      <circle cx="68" cy="47" r="1" fill="currentColor" />
      {/* sync arc */}
      <path
        d="M50 26 Q 54 18 58 22"
        stroke="var(--accent)"
        strokeWidth="1.4"
        strokeLinecap="round"
        fill="none"
        opacity="0.8"
      />
      <path
        d="M58 36 Q 54 44 50 40"
        stroke="var(--accent)"
        strokeWidth="1.4"
        strokeLinecap="round"
        fill="none"
        opacity="0.5"
      />
    </svg>
  );
}

// One placeholder card mirroring ItemCard's shell (kind tile + two text lines
// + meta footer) so the loaded list slots into the same positions.
function SkeletonCard({ widths, delay }: { widths: [string, string]; delay: number }) {
  return (
    <div
      className="ph-fade-in"
      style={{
        border: "1px solid var(--line)",
        borderRadius: 10,
        background: "var(--bg-elev)",
        boxShadow: "var(--shadow-sm)",
        overflow: "hidden",
        animationDelay: `${delay}ms`,
      }}
    >
      <div style={{ display: "flex", gap: 11, alignItems: "flex-start", padding: "11px 12px" }}>
        <div
          className="skeleton-block"
          style={{ width: 28, height: 28, flexShrink: 0, borderRadius: 8 }}
        />
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 8, paddingTop: 4 }}>
          <div className="skeleton-block" style={{ height: 9, width: widths[0] }} />
          <div className="skeleton-block" style={{ height: 9, width: widths[1] }} />
        </div>
      </div>
      <div style={{ height: 30, background: "var(--bg-subtle)", borderTop: "1px solid var(--line)" }} />
    </div>
  );
}

// Loading state that mirrors the real room layout (paste box + a few cards) so
// it morphs into the loaded view instead of swapping from a centered message.
function RoomSkeleton({ label }: { label: string }) {
  const rows: Array<[string, string]> = [
    ["72%", "44%"],
    ["58%", "66%"],
    ["64%", "38%"],
  ];
  return (
    <div
      className="flex min-h-screen flex-col items-center px-4 pt-20 pb-12 md:pt-24"
      role="status"
      aria-busy="true"
      aria-label={label}
    >
      <div className="flex w-full max-w-[720px] flex-col gap-5">
        {/* Paste box placeholder */}
        <div className="ph-fade-in relative w-full rounded-radius-lg border border-line bg-bg-elev shadow-shadow-md">
          <div className="p-4" style={{ display: "flex", flexDirection: "column", gap: 9 }}>
            <div className="skeleton-block" style={{ height: 11, width: "52%" }} />
            <div className="skeleton-block" style={{ height: 11, width: "28%" }} />
          </div>
          <div className="flex items-center justify-between border-t border-line px-4 py-3">
            <div style={{ display: "flex", gap: 8 }}>
              <div className="skeleton-block" style={{ height: 24, width: 92, borderRadius: 999 }} />
              <div className="skeleton-block" style={{ height: 24, width: 24, borderRadius: 8 }} />
            </div>
            <div className="skeleton-block" style={{ height: 28, width: 64, borderRadius: 8 }} />
          </div>
        </div>
        {rows.map((w, i) => (
          <SkeletonCard key={i} widths={w} delay={i * 60} />
        ))}
      </div>
    </div>
  );
}

function CenterMessage({ title, body }: { title: string; body?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center px-6">
      <div className="max-w-md text-center">
        <h1 className="text-lg font-semibold text-ink">{title}</h1>
        {body && <p className="mt-3 text-sm text-ink-mute">{body}</p>}
      </div>
    </div>
  );
}
