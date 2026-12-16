"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AnimatePresence, motion } from "framer-motion";
import {
  destroyRoom,
  getRoomStorage,
  setRoomAutoCleanup,
  unpairDevice,
  type RoomDevice,
} from "@/lib/api";
import { NAME_LIMIT } from "@/lib/device-name";
import { DeviceIcon } from "@/components/device-icon";
import { Toggle } from "@/components/toggle";
import { useSourceUrl } from "@/lib/instance-context";

interface RoomAdminPanelProps {
  roomId: string;
  selfDeviceId: string;
  /** True once the room is loaded and Realtime is subscribed. */
  ready: boolean;
  onPair: () => void;
  /** Opens the "Join another room" dialog (leaves this room for another). */
  onJoinOther: () => void;
  onRoomDestroyed: () => void;
  /** Called after this device successfully unpairs itself. */
  onSelfUnpaired: () => void;
  /** Devices list owned by room-view (single source of truth). */
  devices: RoomDevice[] | null;
  /** Seals and saves a device's name; an empty name clears it. Throws on failure. */
  onRename: (deviceId: string, name: string) => Promise<void>;
  /** Re-fetch devices from the server (used after unpair / pair-complete). */
  refreshDevices: () => void;
  /** Bumped by room-view to force an authoritative storage refetch (delete / clear / reconnect). */
  storageRefreshKey: number;
  /** Incremental byte delta from room-view on message inserts — applied without a refetch. */
  storageDelta: { seq: number; bytes: number };
}

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

export function RoomAdminPanel({
  roomId,
  selfDeviceId,
  ready,
  onPair,
  onJoinOther,
  onRoomDestroyed,
  onSelfUnpaired,
  devices,
  onRename,
  refreshDevices,
  storageRefreshKey,
  storageDelta,
}: RoomAdminPanelProps) {
  const t = useTranslations("room.admin");
  const sourceUrl = useSourceUrl();
  const tRoom = useTranslations("room");
  const tSwitch = useTranslations("hero.switch");
  // Last device leaving would strand the room's data (no other device holds
  // the key), so "leave" becomes "delete room" in that case.
  const selfIsLastDevice = devices?.length === 1;
  const [bytes, setBytes] = useState<number | null>(null);
  const [max, setMax] = useState<number>(100 * 1024 * 1024);
  const [autoCleanup, setAutoCleanup] = useState(false);
  const [destroyArmed, setDestroyArmed] = useState(false);
  const [destroying, setDestroying] = useState(false);
  // deviceId currently in the confirm-unpair state, or null
  const [armedDeviceId, setArmedDeviceId] = useState<string | null>(null);
  // deviceId currently mid-unpair, or null
  const [unpairingDeviceId, setUnpairingDeviceId] = useState<string | null>(null);
  // deviceId whose name is being edited, or null. One at a time.
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const destroyArmRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mobile (<820px): collapse to a bottom storage bar that expands into a
  // full bottom-sheet of the whole panel.
  const [isMobile, setIsMobile] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 820);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  const refreshStorage = useCallback(() => {
    getRoomStorage(roomId)
      .then(({ bytes, max, autoCleanup }) => {
        setBytes(bytes);
        setMax(max);
        setAutoCleanup(autoCleanup);
      })
      .catch(() => {
        /* non-fatal */
      });
  }, [roomId]);

  const toggleAutoCleanup = useCallback(() => {
    const next = !autoCleanup;
    setAutoCleanup(next); // optimistic
    setRoomAutoCleanup(roomId, next).catch((e) => {
      console.warn("toggle auto-cleanup failed", e);
      setAutoCleanup(!next); // revert on failure
    });
  }, [autoCleanup, roomId]);

  // Storage: fetch on mount, on every external bump, and as a 60 s safety net.
  // Storage is fetched on mount and on every storageRefreshKey bump from
  // room-view (message send/delete/clear events, plus a refetch on realtime
  // reconnect). No polling.
  useEffect(() => {
    refreshStorage();
  }, [refreshStorage, storageRefreshKey]);
  // Apply incremental deltas from message inserts without a refetch. The
  // seq===0 initial state is a no-op; the authoritative refetch above corrects
  // any drift on delete / clear / reconnect.
  useEffect(() => {
    if (storageDelta.seq === 0) return;
    setBytes((b) => Math.max(0, (b ?? 0) + storageDelta.bytes));
  }, [storageDelta]);

  const armUnpair = (deviceId: string) => {
    if (unpairingDeviceId) return;
    if (armTimerRef.current) clearTimeout(armTimerRef.current);
    setArmedDeviceId(deviceId);
    armTimerRef.current = setTimeout(() => setArmedDeviceId(null), 6000);
  };

  const cancelUnpair = () => {
    if (armTimerRef.current) clearTimeout(armTimerRef.current);
    setArmedDeviceId(null);
  };

  const confirmUnpair = async (deviceId: string) => {
    if (unpairingDeviceId) return;
    if (armTimerRef.current) clearTimeout(armTimerRef.current);
    setUnpairingDeviceId(deviceId);
    try {
      if (deviceId === selfDeviceId && selfIsLastDevice) {
        await destroyRoom(roomId);
        onRoomDestroyed();
        return;
      }
      await unpairDevice(roomId, deviceId);
      if (deviceId === selfDeviceId) {
        onSelfUnpaired();
        return;
      }
      // Devices live in the parent — bubble up a refresh instead of mutating
      // local state. One round-trip, but cheap and keeps a single source.
      refreshDevices();
      setUnpairingDeviceId(null);
      setArmedDeviceId(null);
    } catch {
      setUnpairingDeviceId(null);
      setArmedDeviceId(null);
      refreshDevices();
    }
  };

  const handleDestroyClick = async () => {
    if (!destroyArmed) {
      setDestroyArmed(true);
      destroyArmRef.current = setTimeout(() => setDestroyArmed(false), 4000);
      return;
    }
    setDestroying(true);
    try {
      await destroyRoom(roomId);
      onRoomDestroyed();
    } catch {
      setDestroying(false);
      setDestroyArmed(false);
    }
  };

  const pct = bytes === null ? 0 : Math.min(1, bytes / max);
  const fillPct = bytes === null ? 0 : Math.max(pct * 100, pct > 0 ? 1.5 : 0);
  const barColor =
    pct > 0.9
      ? "var(--danger, #d63b3b)"
      : pct > 0.75
        ? "var(--warn, #e8a13b)"
        : "var(--accent)";

  const statusSection = (
      <div
        style={{
          padding: "10px 14px",
          display: "flex",
          alignItems: "center",
          gap: 8,
          borderBottom: "1px solid var(--line)",
        }}
      >
        <span
          style={{
            position: "relative",
            width: 8,
            height: 8,
            display: "inline-block",
            flexShrink: 0,
          }}
          aria-hidden
        >
          {ready && (
            <span
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: "50%",
                background: "var(--success, #34c759)",
                opacity: 0.5,
                animation: "ph-ping 1.6s cubic-bezier(0,0,0.2,1) infinite",
              }}
            />
          )}
          <span
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: "50%",
              background: ready
                ? "var(--success, #34c759)"
                : "var(--ink-faint)",
              transition: "background-color .25s ease",
            }}
          />
        </span>
        <span
          style={{
            fontSize: 12.5,
            color: "var(--ink-soft)",
            fontWeight: 500,
          }}
        >
          {ready ? t("ready") : t("connecting")}
        </span>
      </div>
  );

  const storageSection = (
      <div style={{ padding: "14px 14px 12px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: "0.04em",
              color: "var(--ink-mute)",
              textTransform: "uppercase",
            }}
          >
            {t("storage")}
          </span>
          <span
            style={{
              fontSize: 11.5,
              color: "var(--ink-mute)",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {bytes === null
              ? "—"
              : `${formatBytes(bytes)} / ${formatBytes(max)}`}
          </span>
        </div>
        <div
          style={{
            height: 5,
            width: "100%",
            background: "var(--line)",
            borderRadius: 3,
            overflow: "hidden",
            position: "relative",
          }}
        >
          <div
            style={{
              height: "100%",
              width: `${fillPct}%`,
              background: barColor,
              transition:
                "width .6s cubic-bezier(0.16,1,0.3,1), background-color .35s ease",
            }}
          />
        </div>

        {/* Auto-cleanup toggle */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginTop: 12,
          }}
        >
          <div style={{ minWidth: 0, paddingRight: 4 }}>
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--ink)" }}>
              {t("autoClear")}
            </div>
            <div
              style={{
                fontSize: 10.5,
                color: "var(--ink-mute)",
                lineHeight: 1.4,
                marginTop: 1,
              }}
            >
              {t("autoClearDesc")}
            </div>
          </div>
          <Toggle checked={autoCleanup} onChange={toggleAutoCleanup} />
        </div>
      </div>
  );

  const devicesSection = (
      <div
        style={{
          padding: "10px 14px 12px",
          borderTop: "1px solid var(--line)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: "0.04em",
              color: "var(--ink-mute)",
              textTransform: "uppercase",
            }}
          >
            {t("devices")}
          </span>
          {devices && (
            <span
              style={{
                fontSize: 11.5,
                color: "var(--ink-mute)",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {devices.length}
            </span>
          )}
        </div>

        {devices === null && (
          <div
            style={{
              padding: "6px 0",
              fontSize: 12.5,
              color: "var(--ink-mute)",
            }}
          >
            {t("loadingDevices")}
          </div>
        )}
        {devices?.length === 0 && (
          <div
            style={{
              padding: "6px 0",
              fontSize: 12.5,
              color: "var(--ink-mute)",
            }}
          >
            {t("noDevices")}
          </div>
        )}
        {devices?.map((d) => (
          <DeviceRow
            key={d.deviceId}
            device={d}
            onRename={onRename}
            editing={editingDeviceId === d.deviceId}
            onEdit={() => setEditingDeviceId(d.deviceId)}
            // A save that finishes after another row was opened must not close it.
            onEditEnd={() =>
              setEditingDeviceId((id) => (id === d.deviceId ? null : id))
            }
            isSelf={d.deviceId === selfDeviceId}
            deletesRoom={d.deviceId === selfDeviceId && selfIsLastDevice}
            armed={armedDeviceId === d.deviceId}
            busy={unpairingDeviceId === d.deviceId}
            onArm={() => armUnpair(d.deviceId)}
            onConfirm={() => confirmUnpair(d.deviceId)}
            onCancel={cancelUnpair}
          />
        ))}
      </div>
  );

  const pairSection = (
      <div
        style={{
          padding: "10px 14px 12px",
          borderTop: "1px solid var(--line)",
        }}
      >
        <button
          type="button"
          onClick={onPair}
          style={{
            width: "100%",
            background: "var(--accent)",
            color: "var(--accent-ink)",
            border: 0,
            borderRadius: 8,
            padding: "9px 12px",
            fontSize: 13,
            fontWeight: 600,
            cursor: "pointer",
            fontFamily: "var(--font-sans)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            boxShadow: "var(--shadow-xl)",
            transition: "box-shadow .15s, transform .15s",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.boxShadow = "var(--shadow-xl-hover)";
            e.currentTarget.style.transform = "translateY(-1px)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.boxShadow = "var(--shadow-xl)";
            e.currentTarget.style.transform = "translateY(0)";
          }}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <rect x="1.5" y="3" width="9" height="7" rx="1.2" />
            <path d="M3.5 12.5h5" />
            <rect x="11" y="6.5" width="3.5" height="6" rx="0.8" />
          </svg>
          {tRoom("pairAnother")}
        </button>
        <button
          type="button"
          onClick={onJoinOther}
          style={{
            width: "100%",
            marginTop: 8,
            // Secondary, not muted: ink text + strong border so it doesn't
            // read as disabled next to the accent "Pair another device".
            background: "var(--bg-elev)",
            color: "var(--ink)",
            border: "1px solid var(--line-strong)",
            borderRadius: 8,
            padding: "8px 12px",
            fontSize: 13,
            fontWeight: 500,
            cursor: "pointer",
            fontFamily: "var(--font-sans)",
            transition: "background .15s",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = "var(--accent-soft)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = "var(--bg-elev)";
          }}
        >
          {tSwitch("joinTitle")}
        </button>
      </div>
  );

  const destroySection = (
      <div
        style={{
          padding: "10px 14px 12px",
          borderTop: "1px solid var(--line)",
          background: "var(--bg-subtle)",
        }}
      >
        <button
          type="button"
          onClick={handleDestroyClick}
          disabled={destroying}
          style={{
            width: "100%",
            background: destroyArmed
              ? "var(--danger, #d63b3b)"
              : "transparent",
            color: destroyArmed ? "white" : "var(--danger, #d63b3b)",
            border: `1px solid ${destroyArmed ? "var(--danger, #d63b3b)" : "var(--line-strong)"}`,
            borderRadius: 8,
            padding: "8px 12px",
            fontSize: 12.5,
            fontWeight: 600,
            cursor: destroying ? "default" : "pointer",
            fontFamily: "var(--font-sans)",
            transition:
              "background-color .15s, color .15s, border-color .15s",
          }}
        >
          {destroying
            ? t("destroying")
            : destroyArmed
              ? t("destroyConfirm")
              : t("destroy")}
        </button>
        <div
          style={{
            marginTop: 6,
            fontSize: 10.5,
            color: "var(--ink-mute)",
            lineHeight: 1.4,
          }}
        >
          {t("destroyDesc")}
        </div>
        {sourceUrl && (
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: "inline-block",
              marginTop: 14,
              fontSize: 10.5,
              color: "var(--ink-mute)",
              textDecoration: "underline",
            }}
          >
            {t("source")}
          </a>
        )}
      </div>
  );

  if (isMobile) {
    return (
      <>
        {/* Dim behind the panel while expanded; tap to collapse. */}
        <AnimatePresence>
          {expanded && (
            <motion.div
              key="admin-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25 }}
              onClick={() => setExpanded(false)}
              style={{
                position: "fixed",
                inset: 0,
                background: "rgba(0,0,0,0.5)",
                backdropFilter: "blur(4px)",
                zIndex: 55,
              }}
            />
          )}
        </AnimatePresence>

        {/* One element: the storage bar is the always-visible footer; the rest
            of the panel grows upward out of it when expanded. */}
        <motion.div
          initial={{ y: 90, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.34, ease: [0.16, 1, 0.3, 1], delay: 0.15 }}
          role="region"
          aria-label={t("regionLabel")}
          style={{
            position: "fixed",
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 56,
            display: "flex",
            flexDirection: "column",
            background: "var(--bg-elev)",
            borderTop: "1px solid var(--line)",
            borderTopLeftRadius: 18,
            borderTopRightRadius: 18,
            boxShadow: expanded
              ? "0 -16px 48px rgba(0,0,0,0.25)"
              : "0 -6px 24px rgba(0,0,0,0.12)",
            transition: "box-shadow .3s ease",
            overflow: "hidden",
            fontFamily: "var(--font-sans)",
          }}
        >
          {/* Expandable region — the full panel minus the storage bar. */}
          <AnimatePresence initial={false}>
            {expanded && (
              <motion.div
                key="admin-expand"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                style={{ overflow: "hidden" }}
              >
                <div style={{ maxHeight: "68vh", overflowY: "auto" }}>
                  {statusSection}
                  {devicesSection}
                  {pairSection}
                  {destroySection}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Storage bar — collapsed view + expand/collapse toggle. */}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={expanded ? t("collapse") : t("expand")}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              width: "100%",
              padding: "12px 18px calc(12px + env(safe-area-inset-bottom))",
              background: "transparent",
              border: 0,
              borderTop: expanded ? "1px solid var(--line)" : undefined,
              cursor: "pointer",
              textAlign: "left",
              color: "var(--ink)",
              fontFamily: "var(--font-sans)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <span
                  aria-hidden
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: ready ? "var(--success, #34c759)" : "var(--ink-faint)",
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    letterSpacing: "0.04em",
                    color: "var(--ink-mute)",
                    textTransform: "uppercase",
                  }}
                >
                  {t("storage")}
                </span>
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <span
                  style={{
                    fontSize: 11.5,
                    color: "var(--ink-mute)",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {bytes === null ? "—" : `${formatBytes(bytes)} / ${formatBytes(max)}`}
                </span>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="var(--ink-mute)"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                  style={{
                    transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
                    transition: "transform .25s ease",
                  }}
                >
                  <path d="M4 10l4-4 4 4" />
                </svg>
              </span>
            </div>
            <div
              style={{
                height: 5,
                width: "100%",
                background: "var(--line)",
                borderRadius: 3,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: `${fillPct}%`,
                  background: barColor,
                  transition:
                    "width .6s cubic-bezier(0.16,1,0.3,1), background-color .35s ease",
                }}
              />
            </div>
          </button>
        </motion.div>
      </>
    );
  }

  return (
    <motion.aside
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1], delay: 0.2 }}
      style={{
        position: "fixed",
        bottom: 32,
        left: 32,
        width: 280,
        background: "var(--bg-elev)",
        border: "1px solid var(--line)",
        borderRadius: 12,
        boxShadow: "var(--shadow-lg, var(--shadow-md))",
        zIndex: 40,
        overflow: "hidden",
        fontFamily: "var(--font-sans)",
      }}
      aria-label={t("regionLabel")}
    >
      {statusSection}
      {storageSection}
      {devicesSection}
      {pairSection}
      {destroySection}
    </motion.aside>
  );
}

// Display and edit modes share this so opening the editor doesn't shift the list.
const DEVICE_ROW_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "7px 0",
  minHeight: 45,
} as const;

function DeviceRow({
  device,
  isSelf,
  deletesRoom,
  armed,
  busy,
  editing,
  onRename,
  onEdit,
  onEditEnd,
  onArm,
  onConfirm,
  onCancel,
}: {
  device: RoomDevice;
  isSelf: boolean;
  /** Self is the room's last device — confirming deletes the room. */
  deletesRoom: boolean;
  armed: boolean;
  busy: boolean;
  editing: boolean;
  onRename: RoomAdminPanelProps["onRename"];
  onEdit: () => void;
  onEditEnd: () => void;
  onArm: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("room");
  const locale = useLocale();
  const fallback = isSelf
    ? t("card.thisDevice")
    : t("card.deviceLabel", { id: device.deviceId.slice(0, 6) });
  const label = device.name || fallback;
  const renameLabel = t("admin.rename", { name: label });

  if (editing) {
    return (
      <DeviceNameEditor
        device={device}
        fallback={fallback}
        label={renameLabel}
        onRename={onRename}
        onClose={onEditEnd}
      />
    );
  }

  // Localized relative time for "Joined …"; beyond a week, a short date.
  const relJoined = (() => {
    const ts = new Date(device.addedAt).getTime();
    if (Number.isNaN(ts)) return t("time.justNow");
    const min = Math.floor(Math.max(0, Date.now() - ts) / 60_000);
    if (min < 1) return t("time.justNow");
    if (min < 60) return t("time.minutesAgo", { n: min });
    const hr = Math.floor(min / 60);
    if (hr < 24) return t("time.hoursAgo", { n: hr });
    const day = Math.floor(hr / 24);
    if (day < 7) return t("time.daysAgo", { n: day });
    return new Date(device.addedAt).toLocaleDateString(locale, {
      month: "short",
      day: "numeric",
    });
  })();
  const subtitle = t("admin.joined", { time: relJoined });
  const isPhone = device.deviceType === "phone";

  return (
    <div style={DEVICE_ROW_STYLE}>
      {/* Left: icon + label/subtitle. When confirming we dim it. */}
      <motion.div
        animate={{ opacity: armed ? 0.4 : 1 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 9,
          minWidth: 0,
          flex: 1,
        }}
      >
        <DeviceIcon
          kind={isPhone ? "phone" : "computer"}
          active={isSelf}
          size={22}
          color={isSelf ? "var(--ink)" : "var(--ink-mute)"}
        />
        <div style={{ minWidth: 0, display: "flex", flexDirection: "column" }}>
          <span
            style={{
              color: "var(--ink)",
              fontFamily: "var(--font-sans)",
              fontSize: 12.5,
              fontWeight: isSelf ? 600 : 500,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              lineHeight: 1.25,
            }}
          >
            {label}
          </span>
          <span
            style={{
              color: "var(--ink-mute)",
              fontFamily: "var(--font-sans)",
              fontSize: 10.5,
              lineHeight: 1.3,
              marginTop: 1,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {device.name && isSelf && `${fallback} · `}{subtitle}
          </span>
        </div>
      </motion.div>

      {!armed && (
        <button
          type="button"
          onClick={onEdit}
          aria-label={renameLabel}
          title={renameLabel}
          style={{
            background: "transparent",
            border: "1px solid var(--line)",
            borderRadius: 6,
            width: 24,
            height: 22,
            padding: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            color: "var(--ink-mute)",
            flexShrink: 0,
            transition: "color .15s, border-color .15s",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.color = "var(--ink)";
            e.currentTarget.style.borderColor = "var(--line-strong)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = "var(--ink-mute)";
            e.currentTarget.style.borderColor = "var(--line)";
          }}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 14 14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M2 12l.6-2.6 7.2-7.2a1.4 1.4 0 0 1 2 2L4.6 11.4z" />
            <path d="M8.6 3.4l2 2" />
          </svg>
        </button>
      )}
      <div style={{ position: "relative", height: 22 }}>
        <AnimatePresence mode="popLayout" initial={false}>
          {!armed ? (
              <motion.button
                key="leave-icon"
                type="button"
                onClick={onArm}
                disabled={busy}
                aria-label={isSelf ? t("admin.leaveRoom") : t("admin.unpairDevice")}
                title={
                  deletesRoom
                    ? t("admin.leaveDeletes")
                    : isSelf
                      ? t("admin.leaveRoom")
                      : t("admin.unpairDevice")
                }
                initial={{ opacity: 0, scale: 0.85 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.85 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                style={{
                  background: "transparent",
                  border: "1px solid var(--line)",
                  borderRadius: 6,
                  width: 24,
                  height: 22,
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: busy ? "default" : "pointer",
                  color: "var(--ink-mute)",
                  flexShrink: 0,
                  transition: "color .15s, border-color .15s",
                }}
                onMouseEnter={(e) => {
                  if (busy) return;
                  e.currentTarget.style.color = "var(--danger, #d63b3b)";
                  e.currentTarget.style.borderColor =
                    "var(--danger, #d63b3b)";
                }}
                onMouseLeave={(e) => {
                  if (busy) return;
                  e.currentTarget.style.color = "var(--ink-mute)";
                  e.currentTarget.style.borderColor = "var(--line)";
                }}
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 14 14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M5.5 12H2.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h3" />
                  <path d="M9 9.5 11.5 7 9 4.5" />
                  <path d="M11.5 7H5.5" />
                </svg>
              </motion.button>
            ) : (
              <motion.div
                key="leave-confirm"
                initial={{ opacity: 0, scale: 0.92, x: 6 }}
                animate={{ opacity: 1, scale: 1, x: 0 }}
                exit={{ opacity: 0, scale: 0.92, x: 6 }}
                transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  whiteSpace: "nowrap",
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    color: "var(--ink-mute)",
                    marginRight: 2,
                  }}
                >
                  {deletesRoom ? t("admin.confirmDelete") : t("admin.confirm")}
                </span>
                <ConfirmAction
                  variant="yes"
                  deletesRoom={deletesRoom}
                  onClick={onConfirm}
                  disabled={busy}
                  loading={busy}
                />
                <ConfirmAction
                  variant="no"
                  onClick={onCancel}
                  disabled={busy}
                />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function DeviceNameEditor({
  device,
  fallback,
  label,
  onRename,
  onClose,
}: {
  device: RoomDevice;
  fallback: string;
  label: string;
  onRename: RoomAdminPanelProps["onRename"];
  onClose: () => void;
}) {
  const t = useTranslations("room.admin");
  const [draft, setDraft] = useState(device.name);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // Set while a save is in flight or once the editor is closing, so the blur
  // that follows Enter, Escape or Cancel can't start a second save.
  const done = useRef(false);

  const close = () => {
    done.current = true;
    onClose();
  };

  // Clicking away saves, like renaming a file in Finder. The buttons keep focus
  // in the input (see onMouseDown) so a click on them isn't seen as a blur.
  const save = async () => {
    if (done.current) return;
    if (draft.trim() === device.name) return close();
    done.current = true;
    setSaving(true);
    setFailed(false);
    try {
      await onRename(device.deviceId, draft);
      onClose();
    } catch {
      done.current = false;
      setSaving(false);
      setFailed(true);
    }
  };

  const error = t("renameFailed");

  return (
    <form
      style={DEVICE_ROW_STYLE}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input
        autoFocus
        onFocus={(e) => e.target.select()}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !saving) close();
        }}
        aria-label={label}
        aria-invalid={failed}
        title={failed ? error : undefined}
        value={draft}
        placeholder={fallback}
        maxLength={NAME_LIMIT}
        // readOnly rather than disabled: disabling the focused input would blur it.
        readOnly={saving}
        onChange={(e) => {
          setDraft(e.target.value);
          setFailed(false);
        }}
        // Below 16px, iOS zooms the page when the input is focused.
        className="text-[12.5px] pointer-coarse:text-base"
        style={{
          minWidth: 0,
          flex: 1,
          height: 31,
          padding: "0 8px",
          borderRadius: 6,
          color: "var(--ink)",
          background: "transparent",
          border: `1px solid ${failed ? "var(--danger, #d63b3b)" : "var(--accent)"}`,
          outline: "none",
          fontFamily: "var(--font-sans)",
          opacity: saving ? 0.6 : 1,
        }}
      />
      {/* The row has no room for a second line; the red border carries it visually. */}
      {failed && (
        <span role="alert" className="sr-only">
          {error}
        </span>
      )}
      <div
        style={{ display: "inline-flex", gap: 6 }}
        onMouseDown={(e) => e.preventDefault()}
      >
        <ConfirmAction
          variant="yes"
          accent
          label={t("saveName")}
          submit
          disabled={saving}
          loading={saving}
        />
        <ConfirmAction variant="no" onClick={close} disabled={saving} />
      </div>
    </form>
  );
}

function ConfirmAction({
  variant,
  deletesRoom = false,
  accent = false,
  label,
  submit = false,
  onClick,
  disabled,
  loading = false,
}: {
  variant: "yes" | "no";
  deletesRoom?: boolean;
  /** Neutral confirm (save) instead of the destructive red one. */
  accent?: boolean;
  label?: string;
  submit?: boolean;
  onClick?: () => void;
  disabled: boolean;
  loading?: boolean;
}) {
  const t = useTranslations("room.admin");
  const isYes = variant === "yes";
  const yesInk = accent ? "var(--accent-ink)" : "white";
  return (
    <motion.button
      type={submit ? "submit" : "button"}
      onClick={onClick}
      disabled={disabled}
      aria-label={
        label ?? (isYes ? (deletesRoom ? t("yesDelete") : t("yesLeave")) : t("cancel"))
      }
      title={label}
      whileHover={!disabled ? { scale: 1.06 } : undefined}
      whileTap={!disabled ? { scale: 0.94 } : undefined}
      transition={{ duration: 0.12 }}
      style={{
        width: 22,
        height: 22,
        padding: 0,
        border: 0,
        borderRadius: 6,
        background: isYes
          ? accent
            ? "var(--accent)"
            : "var(--danger, #d63b3b)"
          : "var(--bg-subtle)",
        color: isYes ? yesInk : "var(--ink-mute)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        // No `cursor: wait` — the OS wait cursor reads as a full-window freeze.
        // In-flight feedback is shown by the spinner on the confirm button.
        cursor: disabled ? "default" : "pointer",
        transition: "background-color .15s, color .15s",
      }}
    >
      {isYes ? (
        loading ? (
          <Spinner size={11} color={yesInk} />
        ) : (
          <svg
            width="11"
            height="11"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M2.5 6 5 8.5 9.5 3.5" />
          </svg>
        )
      ) : (
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden
        >
          <path d="M2 2L8 8M8 2L2 8" />
        </svg>
      )}
    </motion.button>
  );
}

function Spinner({ size, color }: { size: number; color: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      style={{ animation: "spin 1s linear infinite" }}
      aria-hidden
    >
      <style>{"@keyframes spin { to { transform: rotate(360deg); } }"}</style>
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray="24"
        strokeDashoffset="8"
        opacity="0.85"
      />
    </svg>
  );
}

