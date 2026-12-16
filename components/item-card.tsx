"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { ClipboardItem } from "@/lib/types";
import { prettySize } from "@/lib/utils";
import { downloadBlob, type RoomDevice } from "@/lib/api";
import { b64decode } from "@/lib/crypto";
import { decryptFile } from "@/lib/crypto/file";
import { outgoingData } from "@/lib/native-share";
import { useToast } from "@/lib/toast-context";
import { DeviceIcon } from "@/components/device-icon";

interface ItemCardProps {
  item: ClipboardItem;
  selfDeviceId: string;
  senderMap: Record<string, RoomDevice>;
  roomId?: string;
  roomKey?: CryptoKey;
  variant?: "hero" | "compact";
  onDelete?: () => void;
}

// Per-kind color + glyph. Alpha-based bg so the tile picks up the card
// surface underneath and works in both light and dark themes.
const KIND_STYLES: Record<
  ClipboardItem["kind"],
  { fg: string; bg: string; icon: React.ReactNode }
> = {
  text: {
    fg: "rgb(96, 165, 250)",
    bg: "rgba(96, 165, 250, 0.15)",
    icon: (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <path d="M3 4h10M3 8h10M3 12h7" />
      </svg>
    ),
  },
  code: {
    fg: "rgb(251, 191, 36)",
    bg: "rgba(251, 191, 36, 0.18)",
    icon: (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 4 2 8l4 4M10 4l4 4-4 4" />
      </svg>
    ),
  },
  link: {
    fg: "rgb(52, 211, 153)",
    bg: "rgba(52, 211, 153, 0.18)",
    icon: (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7 9a3 3 0 0 0 4.5.3l2-2a3 3 0 0 0-4.2-4.2L8.2 4.2" />
        <path d="M9 7a3 3 0 0 0-4.5-.3l-2 2a3 3 0 0 0 4.2 4.2L7.8 11.8" />
      </svg>
    ),
  },
  image: {
    fg: "rgb(244, 114, 182)",
    bg: "rgba(244, 114, 182, 0.18)",
    icon: (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
        <rect x="2" y="2" width="12" height="12" rx="1.5" />
        <circle cx="6" cy="6" r="1.2" fill="currentColor" stroke="none" />
        <path d="m2.5 12 3-3 3.5 3.5 2-2 2.5 2.5" />
      </svg>
    ),
  },
  file: {
    fg: "rgb(167, 139, 250)",
    bg: "rgba(167, 139, 250, 0.18)",
    icon: (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
        <path d="M3.5 2h6L13 5.5V14H3.5z" />
        <path d="M9.5 2v3.5H13" />
      </svg>
    ),
  },
};

export function ItemCard({
  item,
  selfDeviceId,
  senderMap,
  roomId,
  roomKey,
  variant = "compact",
  onDelete,
}: ItemCardProps) {
  const t = useTranslations("room.card");
  const tTime = useTranslations("room.time");
  const [copied, setCopied] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      objectUrlsRef.current.clear();
    };
  }, []);



  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(item.content);
    } catch {
      // Fallback: hidden textarea + execCommand
      const t = document.createElement("textarea");
      t.value = item.content;
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.appendChild(t);
      t.select();
      try {
        document.execCommand("copy");
      } finally {
        document.body.removeChild(t);
      }
    }
    setCopied(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopied(false), 1400);
  }, [item.content]);

  const isFileLike = item.kind === "file" || item.kind === "image";

  const onCardClick = (e: React.MouseEvent) => {
    // Don't copy when the user clicked an action button inside the card.
    if ((e.target as HTMLElement).closest("[data-card-action]")) return;
    // Files/images are download targets, not copy targets — clicking the card
    // shouldn't silently copy the filename.
    if (isFileLike) return;
    handleCopy();
  };

  const openLink = useCallback(() => {
    const raw = item.content.trim();
    const href = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    window.open(href, "_blank", "noopener,noreferrer");
  }, [item.content]);

  const downloadContent = useCallback(() => {
    const first = item.content.trim().split(/\s|\n/)[0] ?? "";
    const name = /\.[a-z0-9]{1,8}$/i.test(first)
      ? first
      : `pastehere-${Date.now()}.txt`;
    const blob = new Blob([item.content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [item.content]);

  const readFile = useCallback(async () => {
    if (!roomId || !roomKey || !item.fileMeta) throw new Error("Missing file");
    const ciphertext = await downloadBlob(roomId, item.fileMeta.blobRef);
    const iv = b64decode(item.fileMeta.iv);
    const filenameIv = b64decode(item.fileMeta.filenameIv);
    const filenameCt = b64decode(item.fileMeta.filenameCt);
    return decryptFile(
      roomKey,
      roomId,
      iv,
      ciphertext,
      filenameIv,
      filenameCt,
    );
  }, [roomId, roomKey, item.fileMeta]);

  const { showToast } = useToast();
  const [canShare, setCanShare] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const prepared = useRef<File | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!navigator.share) return;
    const meta = item.fileMeta;
    setCanShare(isFileLike
      ? !!meta && item.blobState === "ready" && !!navigator.canShare?.({
          files: [new File([], meta.name, { type: meta.mime })],
        })
      : true);
    return () => {
      if (expiry.current) clearTimeout(expiry.current);
      prepared.current = null;
    };
  }, [isFileLike, item.fileMeta, item.blobState]);

  async function share() {
    if (preparing) return;
    setPreparing(true);
    try {
      let data = outgoingData(item.kind, item.content);
      if (isFileLike) {
        let file = prepared.current;
        if (!file) {
          const { bytes, name, mime } = await readFile();
          file = new File([bytes], name, { type: mime });
        }
        data = { files: [file] };
        if (!navigator.canShare(data)) throw new Error("Unsupported file");
        // A slow download can outlive the browser's transient user activation.
        if (navigator.userActivation?.isActive === false) {
          prepared.current = file;
          if (expiry.current) clearTimeout(expiry.current);
          expiry.current = setTimeout(() => { prepared.current = null; }, 60_000);
          showToast(t("shareAgain"));
          return;
        }
      }
      prepared.current = null;
      await navigator.share(data);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        showToast(t("shareFailed"));
      }
    } finally {
      setPreparing(false);
    }
  }

  const handleFileDownload = useCallback(async () => {
    if (!roomId || !roomKey || !item.fileMeta) return;
    setDownloading(true);
    let url: string | null = null;
    try {
      const { bytes, name, mime } = await readFile();
      const blob = new Blob([bytes], { type: mime });
      url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e) {
      console.warn("file download failed", e);
    } finally {
      if (url) {
        // Delay revoke so the browser has time to start the download
        setTimeout(() => URL.revokeObjectURL(url!), 2000);
      }
      setDownloading(false);
    }
  }, [roomId, roomKey, item.fileMeta, readFile]);

  const handleShowPreview = useCallback(async () => {
    if (imageUrl || !roomId || !roomKey || !item.fileMeta) return;
    setImageLoading(true);
    let objectUrl: string | null = null;
    try {
      const { bytes, mime } = await readFile();
      const blob = new Blob([bytes], { type: mime });
      objectUrl = URL.createObjectURL(blob);
      objectUrlsRef.current.add(objectUrl);
      setImageUrl(objectUrl);
    } catch (e) {
      console.warn("image preview failed", e);
    } finally {
      setImageLoading(false);
    }
  }, [imageUrl, roomId, roomKey, item.fileMeta, readFile]);

  const isHero = variant === "hero";
  const kindStyle = KIND_STYLES[item.kind];
  const isSelf = !!item.senderDeviceId && item.senderDeviceId === selfDeviceId;
  // Your own items keep "This device": a custom name would hide at a glance
  // that you sent it.
  const senderLabel = !item.senderDeviceId
    ? t("unknownDevice")
    : isSelf
      ? t("thisDevice")
      : senderMap[item.senderDeviceId]?.name ||
        t("deviceLabel", { id: item.senderDeviceId.slice(0, 6) });
  // Localized compact relative time ("just now", "5m ago", …).
  const diffSec = Math.floor((Date.now() - item.time) / 1000);
  const timeLabel =
    diffSec < 5
      ? tTime("justNow")
      : diffSec < 60
        ? tTime("secondsAgo", { n: diffSec })
        : diffSec < 3600
          ? tTime("minutesAgo", { n: Math.floor(diffSec / 60) })
          : diffSec < 86400
            ? tTime("hoursAgo", { n: Math.floor(diffSec / 3600) })
            : tTime("daysAgo", { n: Math.floor(diffSec / 86400) });
  const senderKind: "phone" | "computer" = item.senderDeviceId
    ? (senderMap[item.senderDeviceId]?.deviceType === "phone" ? "phone" : "computer")
    : "computer";

  return (
    <button
      type="button"
      onClick={onCardClick}
      aria-label={
        isFileLike
          ? item.content.slice(0, 60)
          : t("copyAria", { text: item.content.slice(0, 60) })
      }
      style={{
        width: "100%",
        textAlign: "left",
        border: `1px solid ${isHero ? "var(--line-strong)" : "var(--line)"}`,
        borderRadius: isHero ? 12 : 10,
        // Hero gets a subtle accent wash layered over the surface so it reads
        // as the freshest item without shouting.
        background: isHero
          ? "linear-gradient(var(--accent-soft), var(--accent-soft)), var(--bg-elev)"
          : "var(--bg-elev)",
        padding: 0,
        cursor: "pointer",
        position: "relative",
        overflow: "hidden",
        boxShadow: "var(--shadow-sm)",
        fontFamily: "var(--font-sans)",
        color: "var(--ink)",
      }}
    >
      {/* Content area */}
      <div
        style={{
          padding: isHero ? "16px 18px" : "11px 12px",
          display: "flex",
          gap: isHero ? 14 : 11,
          alignItems: "flex-start",
        }}
      >
        <KindTile style={kindStyle} size={isHero ? 32 : 28} />
        {item.blobState === "uploading" ? (
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              gap: 6,
              justifyContent: "center",
            }}
          >
            <div
              style={{
                fontSize: isHero ? 14.5 : 13,
                lineHeight: 1.5,
                color: "var(--ink)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {item.content}
            </div>
            <ProgressBar />
          </div>
        ) : item.blobState === "error" ? (
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              gap: 2,
              justifyContent: "center",
            }}
          >
            <div
              style={{
                fontSize: isHero ? 14.5 : 13,
                lineHeight: 1.5,
                color: "var(--ink)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {item.content}
            </div>
            <div
              style={{
                fontSize: 11,
                color: "var(--danger, #d63b3b)",
                lineHeight: 1.4,
              }}
            >
              {t("uploadFailed")}
            </div>
          </div>
        ) : item.kind === "image" && imageUrl ? (
          <img
            src={imageUrl}
            alt={item.content}
            style={{
              flex: 1,
              minWidth: 0,
              maxWidth: "100%",
              maxHeight: isHero ? 320 : 160,
              borderRadius: 8,
              objectFit: "contain",
              display: "block",
            }}
          />
        ) : item.kind === "image" && imageLoading ? (
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: isHero ? 14.5 : 13,
              color: "var(--ink-mute)",
              lineHeight: 1.5,
            }}
          >
            <Spinner size={16} />
            {t("loadingPreview")}
          </div>
        ) : item.kind === "image" ? (
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: isHero ? 14.5 : 13,
              color: "var(--ink-mute)",
              lineHeight: 1.5,
            }}
          >
            <ActionButton
              label={t("showPreview")}
              title={t("showPreview")}
              onClick={handleShowPreview}
              icon={
                <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <rect x="1.5" y="2.5" width="11" height="9" rx="1.5" />
                  <circle cx="5" cy="6" r="1" fill="currentColor" stroke="none" />
                  <path d="m1.5 10 3-3 2.5 2.5 2-2 2 2" />
                </svg>
              }
            />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {item.content}
            </span>
          </div>
        ) : item.kind === "file" ? (
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              gap: 2,
              justifyContent: "center",
            }}
          >
            <div
              style={{
                fontSize: isHero ? 14.5 : 13,
                lineHeight: 1.5,
                color: "var(--ink)",
                wordBreak: "break-word",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {item.content}
            </div>
            {item.fileMeta && (
              <div
                style={{
                  fontSize: 11,
                  color: "var(--ink-mute)",
                  lineHeight: 1.4,
                }}
              >
                {prettySize(item.fileMeta.size)}
              </div>
            )}
          </div>
        ) : (
          <p
            style={{
              margin: 0,
              flex: 1,
              minWidth: 0,
              fontFamily:
                item.kind === "code" ? "var(--font-mono)" : "var(--font-sans)",
              fontSize: isHero ? 14.5 : 13,
              lineHeight: 1.5,
              color: "var(--ink)",
              wordBreak: "break-word",
              display: "-webkit-box",
              WebkitBoxOrient: "vertical",
              WebkitLineClamp: isHero ? 6 : 2,
              overflow: "hidden",
            }}
          >
            {item.content}
          </p>
        )}
      </div>

      {/* Meta footer — subtler bg + top divider so it reads as chrome, not content */}
      <div
        style={{
          padding: isHero ? "8px 14px" : "6px 12px",
          background: "var(--bg-subtle)",
          borderTop: "1px solid var(--line)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: 11,
          color: "var(--ink-mute)",
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 7,
            minWidth: 0,
          }}
        >
          <DeviceIcon
            kind={senderKind}
            active={isSelf}
            size={16}
            color={isSelf ? "var(--ink-soft)" : "var(--ink-mute)"}
          />
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              color: isSelf ? "var(--ink-soft)" : "var(--ink-mute)",
              fontWeight: isSelf ? 500 : 400,
            }}
          >
            {senderLabel}
          </span>
          <span
            style={{
              width: 3,
              height: 3,
              borderRadius: "50%",
              background: "var(--ink-faint)",
              flexShrink: 0,
            }}
            aria-hidden
          />
          <span style={{ flexShrink: 0 }}>{timeLabel}</span>
        </div>

        {/* Right cluster: type action · copy hint · delete */}
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            flexShrink: 0,
          }}
        >
          {item.kind === "link" && (
            <ActionButton
              label={t("open")}
              title={t("openTitle")}
              onClick={openLink}
              icon={
                <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M5.5 2.5H3a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V8.5" />
                  <path d="M8 2.5h3.5V6M11.5 2.5 6 8" />
                </svg>
              }
            />
          )}
          {(item.kind === "file" || item.kind === "image") &&
            item.blobState === "ready" && (
            <ActionButton
              label={downloading ? t("downloading") : t("download")}
              title={t("download")}
              onClick={handleFileDownload}
              icon={
                downloading ? (
                  <Spinner size={12} />
                ) : (
                  <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M7 2v7M4 6.5 7 9.5l3-3" />
                    <path d="M2.5 11.5h9" />
                  </svg>
                )
              }
            />
          )}

          {/* Copy hint — reflects copied state. Files/images aren't copy
              targets (you download them), so the hint is hidden for them. */}
          {!isFileLike && (
          <span
            aria-hidden
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              fontWeight: copied ? 600 : 400,
              color: copied
                ? "var(--success, #34c759)"
                : "var(--ink-mute)",
              transition: "color .15s ease",
              whiteSpace: "nowrap",
            }}
          >
            {copied && (
              <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M2.5 6 5 8.5 9.5 3.5" />
              </svg>
            )}
            {copied ? t("copied") : t("tapToCopy")}
          </span>
          )}

          {canShare && (
            <ActionButton
              label=""
              title={preparing ? t("downloading") : t("share")}
              onClick={share}
              icon={
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M12 16V3m-5 5 5-5 5 5M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
                </svg>
              }
            />
          )}
          {onDelete && (
            <span
              data-card-action
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
                objectUrlsRef.current.clear();
                onDelete();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
                  objectUrlsRef.current.clear();
                  onDelete();
                }
              }}
              aria-label={t("delete")}
              title={t("delete")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 22,
                height: 22,
                borderRadius: 6,
                color: "var(--ink-faint)",
                cursor: "pointer",
                transition: "color .15s, background-color .15s",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = "var(--danger, #d63b3b)";
                e.currentTarget.style.background = "var(--bg-elev)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = "var(--ink-faint)";
                e.currentTarget.style.background = "transparent";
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
                <path d="M3 4h8M5.5 4V2.5h3V4M5.5 7v3M8.5 7v3M4 4l.5 8h5L10 4" />
              </svg>
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

function ActionButton({
  label,
  title,
  icon,
  onClick,
}: {
  label: string;
  title: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <span
      data-card-action
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      title={title}
      aria-label={title}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "3px 8px",
        borderRadius: 6,
        border: "1px solid var(--line)",
        background: "var(--bg-elev)",
        color: "var(--ink-soft)",
        fontSize: 11,
        fontWeight: 500,
        cursor: "pointer",
        transition: "color .15s, border-color .15s",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.color = "var(--ink)";
        e.currentTarget.style.borderColor = "var(--line-strong)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.color = "var(--ink-soft)";
        e.currentTarget.style.borderColor = "var(--line)";
      }}
    >
      {icon}
      {label}
    </span>
  );
}

// Indeterminate bar: the direct-to-bucket signed-upload flow emits no
// byte-progress events, so we animate activity rather than a fake percentage.
function ProgressBar() {
  const t = useTranslations("room.card");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div style={{ fontSize: 11, color: "var(--ink-mute)", lineHeight: 1.4 }}>
        {t("uploading")}
      </div>
      <div
        style={{
          position: "relative",
          height: 4,
          borderRadius: 999,
          background: "var(--line)",
          overflow: "hidden",
        }}
      >
        <style>{"@keyframes ph-indeterminate { 0% { left: -40%; } 100% { left: 100%; } }"}</style>
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            width: "40%",
            borderRadius: 999,
            background: "var(--accent)",
            animation: "ph-indeterminate 1.1s ease-in-out infinite",
          }}
        />
      </div>
    </div>
  );
}

function KindTile({
  style,
  size,
}: {
  style: { fg: string; bg: string; icon: React.ReactNode };
  size: number;
}) {
  return (
    <span
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: 8,
        background: style.bg,
        color: style.fg,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
      }}
      aria-hidden
    >
      {style.icon}
    </span>
  );
}

function Spinner({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      style={{ animation: "spin 1s linear infinite" }}
    >
      <style>{"@keyframes spin { to { transform: rotate(360deg); } }"}</style>
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeDasharray="24"
        strokeDashoffset="8"
        opacity="0.75"
      />
    </svg>
  );
}
