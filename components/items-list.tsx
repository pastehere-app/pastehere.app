"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AnimatePresence, motion } from "framer-motion";
import type { ClipboardItem } from "@/lib/types";
import type { RoomDevice } from "@/lib/api";
import { ItemCard } from "./item-card";

interface ItemsListProps {
  items: ClipboardItem[];
  selfDeviceId: string;
  senderMap: Record<string, RoomDevice>;
  roomId?: string;
  roomKey?: CryptoKey;
  onClear?: () => void;
  onDeleteItem?: (id: string) => void;
}

const itemVariants = {
  // New earlier items arrive from above — the previous hero demoting downward.
  initial: { opacity: 0, y: -10, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, x: -16, scale: 0.97 },
};

export function ItemsList({
  items,
  selfDeviceId,
  senderMap,
  roomId,
  roomKey,
  onClear,
  onDeleteItem,
}: ItemsListProps) {
  const t = useTranslations("room.list");
  const [query, setQuery] = useState("");
  const [clearArmed, setClearArmed] = useState(false);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const armClear = () => {
    setClearArmed(true);
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => setClearArmed(false), 6000);
  };
  const disarmClear = () => {
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    setClearArmed(false);
  };
  const confirmClear = () => {
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    setClearArmed(false);
    onClear?.();
  };
  useEffect(
    () => () => {
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    },
    [],
  );

  const hero = items[0] ?? null;
  const earlierAll = items.slice(1);
  // Prefer clientKey: it's stable across an optimistic upload's id swap
  // (tempId → server id), so the card doesn't re-mount + flicker on completion.
  const keyOf = (it: ClipboardItem) =>
    it.clientKey ?? it.id ?? `${it.time}-${it.content.slice(0, 24)}`;

  const earlier = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return earlierAll;
    return earlierAll.filter((it) => it.content.toLowerCase().includes(q));
  }, [earlierAll, query]);

  if (!hero) return null;

  return (
    <div className="flex flex-col gap-4">
      {/* Hero — new items drop in from the paste box above */}
      <section>
        <SectionHeader label={t("latest")} />
        <div style={{ position: "relative" }}>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={keyOf(hero)}
              initial={{ opacity: 0, y: -16, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
              transition={{ duration: 0.34, ease: [0.16, 1, 0.3, 1] }}
            >
              <ItemCard
                item={hero}
                selfDeviceId={selfDeviceId}
                senderMap={senderMap}
                roomId={roomId}
                roomKey={roomKey}
                variant="hero"
                onDelete={
                  onDeleteItem && hero.id
                    ? () => onDeleteItem(hero.id!)
                    : undefined
                }
              />
            </motion.div>
          </AnimatePresence>
        </div>
      </section>

      {/* Earlier */}
      {earlierAll.length > 0 && (
        <section>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              marginBottom: 10,
              paddingLeft: 2,
              paddingRight: 2,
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
              {t("earlier")}{" "}
              <span style={{ color: "var(--ink-faint)", fontWeight: 500 }}>
                · {earlierAll.length}
              </span>
            </span>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <SearchInput value={query} onChange={setQuery} />
              {onClear && (
                <button
                  type="button"
                  onClick={armClear}
                  style={{
                    fontSize: 11,
                    fontWeight: 500,
                    color: clearArmed ? "var(--ink-faint)" : "var(--ink-mute)",
                    background: "transparent",
                    border: 0,
                    padding: "4px 6px",
                    cursor: "pointer",
                    fontFamily: "var(--font-sans)",
                    transition: "color .15s",
                  }}
                  onMouseEnter={(e) => {
                    if (clearArmed) return;
                    e.currentTarget.style.color = "var(--danger, #d63b3b)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.color = clearArmed
                      ? "var(--ink-faint)"
                      : "var(--ink-mute)";
                  }}
                >
                  {t("clearAll")}
                </button>
              )}
            </div>
          </div>

          {/* Inline clear confirmation */}
          <AnimatePresence initial={false}>
            {clearArmed && (
              <motion.div
                initial={{ opacity: 0, height: 0, marginBottom: 0 }}
                animate={{ opacity: 1, height: "auto", marginBottom: 10 }}
                exit={{ opacity: 0, height: 0, marginBottom: 0 }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                style={{ overflow: "hidden" }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "10px 12px",
                    borderRadius: 10,
                    border: "1px solid var(--line-strong)",
                    background: "var(--bg-subtle)",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: "var(--ink)",
                      }}
                    >
                      {t("clearTitle")}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: "var(--ink-mute)",
                        marginTop: 2,
                        lineHeight: 1.4,
                      }}
                    >
                      {t("clearBody")}
                    </div>
                  </div>
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      flexShrink: 0,
                    }}
                  >
                    <button
                      type="button"
                      onClick={disarmClear}
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: "var(--ink-soft)",
                        background: "transparent",
                        border: "1px solid var(--line)",
                        borderRadius: 7,
                        padding: "6px 12px",
                        cursor: "pointer",
                        fontFamily: "var(--font-sans)",
                      }}
                    >
                      {t("cancel")}
                    </button>
                    <button
                      type="button"
                      onClick={confirmClear}
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: "white",
                        background: "var(--danger, #d63b3b)",
                        border: "1px solid var(--danger, #d63b3b)",
                        borderRadius: 7,
                        padding: "6px 12px",
                        cursor: "pointer",
                        fontFamily: "var(--font-sans)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {t("clearAll")}
                    </button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {earlier.length === 0 ? (
            <div
              style={{
                padding: "20px 12px",
                textAlign: "center",
                fontSize: 12.5,
                color: "var(--ink-mute)",
                border: "1px dashed var(--line)",
                borderRadius: 10,
              }}
            >
              {t("noMatch", { query })}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <AnimatePresence mode="popLayout" initial={false}>
                {earlier.map((item) => (
                  <motion.div
                    key={keyOf(item)}
                    layout
                    variants={itemVariants}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    transition={{
                      duration: 0.24,
                      ease: [0.16, 1, 0.3, 1],
                    }}
                  >
                    <ItemCard
                      item={item}
                      selfDeviceId={selfDeviceId}
                      senderMap={senderMap}
                      roomId={roomId}
                      roomKey={roomKey}
                      variant="compact"
                      onDelete={
                        onDeleteItem && item.id
                          ? () => onDeleteItem(item.id!)
                          : undefined
                      }
                    />
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function SectionHeader({ label }: { label: string }) {
  return (
    <div
      style={{
        marginBottom: 10,
        paddingLeft: 2,
        fontSize: 11,
        fontWeight: 600,
        letterSpacing: "0.04em",
        color: "var(--ink-mute)",
        textTransform: "uppercase",
      }}
    >
      {label}
    </div>
  );
}

function SearchInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const t = useTranslations("room.list");
  const [focused, setFocused] = useState(false);
  return (
    <div
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
      }}
    >
      <svg
        width="11"
        height="11"
        viewBox="0 0 14 14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        style={{
          position: "absolute",
          left: 8,
          color: "var(--ink-mute)",
          pointerEvents: "none",
        }}
      >
        <circle cx="6" cy="6" r="4.5" />
        <path d="M9.5 9.5l3 3" />
      </svg>
      <input
        type="search"
        placeholder={t("search")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          width: focused || value ? 160 : 110,
          padding: "5px 8px 5px 24px",
          fontSize: 12,
          borderRadius: 7,
          border: `1px solid ${focused ? "var(--line-strong)" : "var(--line)"}`,
          background: "var(--bg-elev)",
          color: "var(--ink)",
          outline: "none",
          fontFamily: "var(--font-sans)",
          transition: "width .2s ease, border-color .15s",
        }}
      />
    </div>
  );
}
