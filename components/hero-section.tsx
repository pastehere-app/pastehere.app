"use client";

import { useState, useEffect, useCallback } from "react";
import { useTranslations } from "next-intl";
import { AnimatePresence, motion, type Variants } from "framer-motion";
import { Link, useRouter } from "@/i18n/navigation";
import { ConnectionIllustration } from "@/components/connection-illustration";
import { CodeInput } from "@/components/code-input";
import { CameraScanner } from "@/components/camera-scanner";
import {
  b64encode,
  deleteAuthToken,
  deleteRoomKey,
  generateAuthToken,
  generateRoomKeyBytes,
  getDeviceIdentity,
  listRoomIds,
  saveAuthToken,
  saveRoomKey,
  pairingCodeFromLink,
  PAIRING_CODE_LENGTH,
  wrapForPubkey,
} from "@/lib/crypto";
import {
  createRoomWithDevice,
  listRoomDevices,
  RoomGoneError,
  UnauthorizedError,
} from "@/lib/api";
import { detectDeviceType } from "@/lib/device-type";
import { PAIR_ON_OPEN_KEY, runPairAsB } from "@/lib/pairing";
import { switchRoom } from "@/lib/room-switch";
import { useCanScanQR } from "@/lib/use-can-scan";
import { SwitchRoomDialog } from "@/components/switch-room-dialog";
import { learnMoreHref } from "@/instance/nav";

/* ── Icons ──────────────────────────────────────────────────────────────── */

// Drop the scanned `#pair=<code>` from the address bar without a navigation.
function stripPairingFragment() {
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
}

function LockIcon({ size = 12, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.5" y="6" width="9" height="6" rx="1.4"/>
      <path d="M4.5 6V4.2a2.5 2.5 0 0 1 5 0V6"/>
    </svg>
  );
}

function ArrowIcon({ size = 14, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8h10M9 4l4 4-4 4"/>
    </svg>
  );
}

function Spinner({ color }: { color: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="6" stroke={color} strokeOpacity="0.3" strokeWidth="2"/>
      <path
        d="M14 8a6 6 0 0 0-6-6"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        style={{ transformOrigin: "8px 8px", animation: "ph-spin 0.8s linear infinite" }}
      />
    </svg>
  );
}

/* ── Entry gate ─────────────────────────────────────────────────────────── */
// Fills the action-area slot during the membership check with a calm,
// typographic moment: a single line of text above a thin sliding-underline.
// `label` swaps between any messages with a 250ms crossfade (Welcome back →
// Opening your room → terminal state like "This room was destroyed"). The
// underline fades out when `working` flips false so a settled end-state isn't
// contradicted by ongoing motion. Fixed height keeps the layout stable across
// every state and against the controls that may replace it.
function EntryGate({
  label,
  working,
  height,
}: {
  label: string;
  working: boolean;
  height: number;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        height,
        width: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 14,
      }}
    >
      <div
        style={{
          position: "relative",
          height: 20,
          width: 280,
          textAlign: "center",
        }}
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={label}
            initial={{ opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -3 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
            style={{
              position: "absolute",
              inset: 0,
              fontSize: 14,
              fontWeight: 500,
              color: "var(--ink)",
              fontFamily: "var(--font-sans)",
              lineHeight: "20px",
            }}
          >
            {label}
          </motion.span>
        </AnimatePresence>
      </div>
      <motion.div
        aria-hidden
        animate={{ opacity: working ? 1 : 0 }}
        transition={{ duration: 0.3, ease: "easeOut" }}
        className="sweep-track"
        style={{ width: 160 }}
      />
    </div>
  );
}

/* ── Entrance animation ─────────────────────────────────────────────────── */
// Subtle fade-in + small rise, lightly staggered between the hero's blocks so
// the landing page feels alive without being showy.
const heroContainer: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.09, delayChildren: 0.05 } },
};
const heroItem: Variants = {
  hidden: { opacity: 0, y: 14 },
  show: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.55, ease: [0.16, 1, 0.3, 1] },
  },
};

/* ── HeroSection ────────────────────────────────────────────────────────── */

export function HeroSection() {
  const t = useTranslations("hero");
  const router = useRouter();
  const [code, setCode] = useState("");
  const [creating, setCreating] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [btnHover, setBtnHover] = useState(false);
  const [gateChecked, setGateChecked] = useState(false);
  // Drives the EntryGate's text + sweep:
  //   idle        — verifying ("Welcome back" + sweep)
  //   found       — proceeding to room ("Opening your room" + sweep)
  //   lost-room   — room destroyed (410); message shown then controls
  //   lost-device — this device unpaired (401); message shown then controls
  const [gateState, setGateState] = useState<
    "idle" | "found" | "lost-room" | "lost-device"
  >("idle");
  // Set when a device that's still a member of a room arrives via a scanned
  // pairing QR — the gate holds on SwitchRoomDialog instead of entering the room.
  const [switchPrompt, setSwitchPrompt] = useState<{
    roomId: string;
    code: string;
    sole: boolean;
  } | null>(null);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  // V1: one room per device. If IDB has one, verify we're still a member with
  // the server *before* redirecting — a device unpaired while offline still
  // holds the key, and blindly entering would bounce landing → room → evict →
  // landing (the loop). On 401/410 we drop the dead room and reveal the
  // controls after briefly explaining why; a network error is transient
  // (enter optimistically so offline users keep access).
  useEffect(() => {
    let cancelled = false;
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;

    const proceedToRoom = (roomId: string) => {
      setGateState("found");
      pendingTimer = setTimeout(() => {
        if (!cancelled) router.replace("/r/" + roomId);
      }, 600);
    };

    const revealControls = (reason: "lost-room" | "lost-device") => {
      setGateState(reason);
      // Hold the explanation long enough to be readable, then drop into the
      // create / enter controls.
      pendingTimer = setTimeout(() => {
        if (!cancelled) setGateChecked(true);
      }, 1800);
    };

    (async () => {
      let ids: string[];
      try {
        ids = await listRoomIds();
      } catch {
        if (!cancelled) setGateChecked(true);
        return;
      }
      if (cancelled) return;
      if (ids.length === 0) {
        setGateChecked(true);
        return;
      }

      const roomId = ids[0];
      const scanned = pairingCodeFromLink(window.location.hash);
      try {
        const devices = await listRoomDevices(roomId); // 200 = still a member
        if (cancelled) return;
        if (scanned) {
          // Previously the redirect below won and the scanned code was dropped
          // silently — a device with a room could never pair into another.
          stripPairingFragment();
          setSwitchPrompt({ roomId, code: scanned, sole: devices.length <= 1 });
          return;
        }
        proceedToRoom(roomId);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof RoomGoneError) {
          await deleteRoomKey(roomId);
          await deleteAuthToken(roomId);
          if (!cancelled) revealControls("lost-room");
        } else if (e instanceof UnauthorizedError) {
          await deleteRoomKey(roomId);
          await deleteAuthToken(roomId);
          if (!cancelled) revealControls("lost-device");
        } else {
          proceedToRoom(roomId); // transient/offline — don't evict
        }
      }
    })();

    return () => {
      cancelled = true;
      if (pendingTimer) clearTimeout(pendingTimer);
    };
  }, [router]);

  useEffect(() => {
    const r = () => setNarrow(window.innerWidth < 820);
    r();
    window.addEventListener("resize", r);
    return () => window.removeEventListener("resize", r);
  }, []);

  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const canScan = useCanScanQR();

  const digitsOnly = code.replace(/\D/g, "");
  const codeReady = digitsOnly.length === PAIRING_CODE_LENGTH;

  // Auto-claim from a scanned QR (/#pair=<code>). Runs once gateChecked is true
  // so we don't fight the "already have a room" redirect.
  useEffect(() => {
    if (!gateChecked) return;
    const scanned = pairingCodeFromLink(window.location.hash);
    if (!scanned) return;

    // Strip the fragment immediately so a refresh / back nav doesn't re-fire,
    // and the code doesn't sit in history any longer than needed.
    stripPairingFragment();

    setCode(scanned);
    setJoining(true);
    setJoinError(null);
    runPairAsB(scanned)
      .then(({ roomId }) => router.push("/r/" + roomId))
      .catch((e) => {
        setJoinError(
          e instanceof Error ? e.message : t("pairingFailed"),
        );
        setJoining(false);
      });
  }, [gateChecked, router, t]);

  const handleCreate = useCallback(async () => {
    if (creating) return;
    setCreating(true);
    try {
      const roomId = crypto.randomUUID();
      const roomKeyBytes = generateRoomKeyBytes();
      const identity = await getDeviceIdentity();
      const wrapped = await wrapForPubkey(identity.publicKey, roomKeyBytes);
      const authToken = generateAuthToken();

      await createRoomWithDevice({
        roomId,
        deviceId: identity.deviceId,
        deviceType: detectDeviceType(),
        publicKey: b64encode(identity.publicKey),
        ephemeralPubkey: b64encode(wrapped.ephemeralPubkey),
        wrapIv: b64encode(wrapped.iv),
        wrappedRoomKey: b64encode(wrapped.ciphertext),
        authToken: b64encode(authToken),
      });

      // Persist locally only after the server commit succeeds.
      await saveRoomKey(roomId, roomKeyBytes);
      await saveAuthToken(roomId, authToken, identity.deviceId);

      try {
        sessionStorage.setItem(PAIR_ON_OPEN_KEY, roomId);
      } catch {
        /* storage blocked — room just opens without the pair modal */
      }
      router.push("/r/" + roomId);
    } catch (e) {
      console.error("create room failed", e);
      setCreating(false);
    }
  }, [creating, router]);

  const handleJoin = useCallback(async (explicitCode?: string) => {
    // onComplete passes the just-completed code directly: relying on `code`
    // state here would read the pre-6th-digit value (setCode hasn't flushed).
    const digits = (explicitCode ?? code).replace(/\D/g, "");
    if (digits.length !== PAIRING_CODE_LENGTH || joining) return;
    setJoining(true);
    setJoinError(null);
    try {
      const { roomId } = await runPairAsB(digits);
      router.push("/r/" + roomId);
    } catch (e) {
      const message =
        e instanceof Error ? e.message : t("pairingFailed");
      setJoinError(message);
      setJoining(false);
    }
  }, [code, joining, router, t]);

  const handleSwitchConfirm = useCallback(async () => {
    if (!switchPrompt || switching) return;
    const { roomId, code: scanned, sole } = switchPrompt;
    setSwitching(true);
    setSwitchError(null);
    try {
      // Pairs first, leaves second — an expired code keeps the current room.
      const newRoomId = await switchRoom(roomId, scanned, sole);
      router.push("/r/" + newRoomId);
    } catch (e) {
      setSwitchError(e instanceof Error ? e.message : t("pairingFailed"));
      setSwitching(false);
    }
  }, [switchPrompt, switching, router, t]);

  const handleSwitchCancel = useCallback(() => {
    if (!switchPrompt || switching) return;
    router.replace("/r/" + switchPrompt.roomId);
  }, [switchPrompt, switching, router]);

  /* Accent glow shadow values — hardcoded per theme but CSS vars handle the color */
  const accentShadow = "var(--shadow-xl)";
  const accentShadowHover = "var(--shadow-xl-hover)";

  // Map gate phases to the EntryGate's two inputs.
  const gateLabel =
    gateState === "found"
      ? t("openingRoom")
      : gateState === "lost-room"
        ? t("roomDestroyed")
        : gateState === "lost-device"
          ? t("deviceUnpaired")
          : t("welcomeBack");
  // Sweep underline runs only while we're actually proceeding; settled
  // end-states (lost-room / lost-device) drop it.
  const gateWorking =
    !switchPrompt && (gateState === "idle" || gateState === "found");

  // Phones/tablets only (useCanScanQR) — shown in both layouts, since a tablet
  // in landscape gets the wide layout.
  const scanButton = (
    <button
      type="button"
      onClick={() => {
        setJoinError(null);
        setScannerOpen(true);
      }}
      disabled={joining}
      style={{
        background: "transparent",
        color: "var(--ink)",
        border: "1px solid var(--line-strong)",
        borderRadius: 10,
        padding: "10px 18px",
        fontSize: 13.5,
        fontWeight: 500,
        cursor: joining ? "default" : "pointer",
        opacity: joining ? 0.5 : 1,
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        fontFamily: "var(--font-sans)",
      }}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M3 5V3.8A.8.8 0 0 1 3.8 3H5" />
        <path d="M13 5V3.8A.8.8 0 0 0 12.2 3H11" />
        <path d="M3 11v1.2a.8.8 0 0 0 .8.8H5" />
        <path d="M13 11v1.2a.8.8 0 0 1-.8.8H11" />
        <path d="M2.5 8h11" />
      </svg>
      {t("scanQR")}
    </button>
  );

  return (
    <>
      {/* Background glow blob */}
      <div className="bg-glow-blob" aria-hidden />

      {/* Main hero area */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: narrow ? "68px 20px 52px" : "96px 48px 84px",
        }}
      >
        {narrow ? (
          /* ─── Mobile layout ─── */
          <motion.div
            variants={heroContainer}
            initial="hidden"
            animate="show"
            style={{
              width: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 0,
            }}
          >
            {/* Illustration card */}
            <motion.div
              variants={heroItem}
              style={{
                width: "100%",
                maxWidth: 280,
                background: "var(--bg-elev)",
                border: "1px solid var(--line)",
                borderRadius: 12,
                padding: "14px 18px",
                boxShadow: "var(--shadow-lg)",
                marginBottom: 14,
              }}
            >
              <ConnectionIllustration />
            </motion.div>

            {/* Headline */}
            <motion.h1
              variants={heroItem}
              style={{
                fontSize: 27,
                fontWeight: 600,
                letterSpacing: "-0.03em",
                lineHeight: 1.05,
                margin: "0 0 10px",
                textAlign: "center",
              }}
             >
               {t("headline")}{" "}
                <span style={{ color: "var(--ink-mute)", fontWeight: 500 }}>
                  {t("headlineAccent")}
                </span>
              </motion.h1>

              <motion.p
                variants={heroItem}
                style={{
                  margin: 0,
                  color: "var(--ink-mute)",
                  fontSize: 14,
                  lineHeight: 1.5,
                  textAlign: "center",
                  maxWidth: 320,
                }}
              >
                {t("body")}
              </motion.p>

              {/* Mobile CTA */}
              <motion.div
                variants={heroItem}
                style={{
                marginTop: 14,
                display: "flex",
                flexDirection: "column",
                gap: 10,
                alignItems: "stretch",
                width: "100%",
                  maxWidth: 340,
                  marginLeft: "auto",
                  marginRight: "auto",
                }}
              >
                {gateChecked ? (
                  <>
                    {/* Create a room (mobile) */}
                    <button
                      onClick={handleCreate}
                      style={{
                        background: "var(--accent)",
                        color: "var(--accent-ink)",
                        fontSize: 15,
                        fontWeight: 600,
                        padding: "14px 22px",
                        borderRadius: 10,
                        boxShadow: accentShadow,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 8,
                        border: 0,
                        cursor: "pointer",
                        fontFamily: "var(--font-sans)",
                        width: "100%",
                      }}
                    >
                      {creating ? (
                        <Spinner color="var(--accent-ink)" />
                      ) : (
                        <>
                          {t("createRoom")}
                          <ArrowIcon size={14} color="var(--accent-ink)" />
                        </>
                      )}
                    </button>

                    {/* or join divider */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        color: "var(--ink-faint)",
                        fontSize: 11,
                        letterSpacing: "0.04em",
                        textTransform: "uppercase",
                        margin: 0,
                      }}
                    >
                      <span style={{ flex: 1, height: 1, background: "var(--line)" }} />
                      <span>{t("orJoin")}</span>
                      <span style={{ flex: 1, height: 1, background: "var(--line)" }} />
                    </div>

                    {/* Code input + QR section */}
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 10,
                      }}
                    >
                      <CodeInput
                        length={PAIRING_CODE_LENGTH}
                        groupSize={3}
                        inputMode="numeric"
                        value={code}
                        onChange={(v) => {
                          setCode(v);
                          setJoinError(null);
                        }}
                        onComplete={(v) => {
                          setCode(v);
                          setJoinError(null);
                          handleJoin(v);
                        }}
                        narrow
                      />

                      {canScan && scanButton}

                      {(joining || joinError) && (
                        <div
                          style={{
                            fontSize: 12.5,
                            color: joinError ? "#d63b3b" : "var(--ink-mute)",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          {joining ? (
                            <>
                              <Spinner color="var(--accent)" />
                              {t("pairing")}
                            </>
                          ) : (
                            joinError
                          )}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <EntryGate label={gateLabel} working={gateWorking} height={132} />
                )}

                {/* E2E mini caption */}
                <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  marginTop: 2,
                  fontSize: 11,
                  color: "var(--ink-mute)",
                }}
              >
                  <LockIcon size={10} color="var(--accent)" />
                  {t("e2e")}
                </div>

                {learnMoreHref && (
                  <Link
                    href={learnMoreHref}
                    style={{
                      display: "inline-block",
                      marginTop: 2,
                      fontSize: 13,
                      color: "var(--ink-mute)",
                      textDecoration: "none",
                      fontFamily: "var(--font-sans)",
                      textAlign: "center",
                    }}
                  >
                    {t("learnMore")} →
                  </Link>
                )}
              </motion.div>
            </motion.div>
          ) : (
          /* ─── Desktop layout ─── */
          <motion.div
            variants={heroContainer}
            initial="hidden"
            animate="show"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 80,
              width: "100%",
              maxWidth: 960,
            }}
          >
            {/* Visual card */}
            <motion.div
              variants={heroItem}
              style={{
                flex: "0 0 360px",
                background: "var(--bg-elev)",
                border: "1px solid var(--line)",
                borderRadius: 12,
                padding: "36px 38px",
                boxShadow: "var(--shadow-lg)",
              }}
            >
              <ConnectionIllustration />
            </motion.div>

            {/* Text column */}
            <motion.div variants={heroItem} style={{ flex: "0 1 480px", maxWidth: 500 }}>
              {/* Headline */}
              <h1
                style={{
                  fontSize: 54,
                  fontWeight: 600,
                  letterSpacing: "-0.035em",
                  lineHeight: 1.02,
                  margin: 0,
                }}
                >
                  {t("headline")}{" "}
                  <span style={{ color: "var(--ink-mute)", fontWeight: 500 }}>
                    {t("headlineAccent")}
                  </span>
                </h1>

              {/* Body text */}
              <p
                style={{
                  margin: "18px 0 0",
                  color: "var(--ink-mute)",
                  fontSize: 15.5,
                  lineHeight: 1.5,
                }}
                >
                  {t("body")}
                </p>

              {/* E2E pill */}
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  marginTop: 16,
                  padding: "6px 12px 6px 10px",
                  borderRadius: 999,
                  background: "rgba(11,18,32,0.05)",
                  border: "1px solid var(--line)",
                  fontSize: 12,
                  fontWeight: 500,
                  color: "var(--ink)",
                }}
                className="e2e-pill-light"
              >
                <LockIcon size={12} color="var(--accent)" />
                <span>{t("e2e")}</span>
              </div>

              {learnMoreHref && (
                <Link
                  href={learnMoreHref}
                  style={{
                    display: "inline-block",
                    marginTop: 12,
                    fontSize: 13.5,
                    color: "var(--ink-mute)",
                    textDecoration: "none",
                    fontFamily: "var(--font-sans)",
                  }}
                >
                  {t("learnMore")} →
                </Link>
              )}

              {/* Desktop CTA */}
              <div
                style={{
                  marginTop: 28,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                  alignItems: "flex-start",
                }}
              >
                {gateChecked ? (
                  <>
                    <CodeInput
                      length={PAIRING_CODE_LENGTH}
                      groupSize={3}
                      inputMode="numeric"
                      value={code}
                      onChange={(v) => {
                        setCode(v);
                        setJoinError(null);
                      }}
                      onComplete={(v) => {
                        setCode(v);
                        setJoinError(null);
                        handleJoin(v);
                      }}
                    />

                    {canScan && scanButton}

                    {(joining || joinError) && (
                      <div
                        style={{
                          fontSize: 12.5,
                          color: joinError ? "#d63b3b" : "var(--ink-mute)",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        {joining ? (
                          <>
                            <Spinner color="var(--accent)" />
                            {t("pairing")}
                          </>
                        ) : (
                          joinError
                        )}
                      </div>
                    )}

                    {/* Button row */}
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      {/* Join room */}
                      <button
                        onClick={() => handleJoin()}
                        disabled={!codeReady || joining}
                        style={{
                          background: "var(--bg-elev)",
                          color: "var(--ink)",
                          border: `1px solid ${codeReady ? "var(--line-strong)" : "var(--line)"}`,
                          fontSize: 14,
                          fontWeight: 600,
                          padding: "12px 22px",
                          borderRadius: 10,
                          cursor: codeReady && !joining ? "pointer" : "default",
                          opacity: codeReady && !joining ? 1 : 0.5,
                          transition: "all .15s",
                          fontFamily: "var(--font-sans)",
                        }}
                      >
                        {joining ? t("pairing") : t("joinRoom")}
                      </button>

                      {/* "or" divider */}
                      <span style={{ color: "var(--ink-faint)", fontSize: 12 }}>{t("or")}</span>

                      {/* Create a room */}
                      <button
                        onClick={handleCreate}
                        onMouseEnter={() => setBtnHover(true)}
                        onMouseLeave={() => setBtnHover(false)}
                        style={{
                          background: "var(--accent)",
                          color: "var(--accent-ink)",
                          border: 0,
                          fontSize: 14.5,
                          fontWeight: 600,
                          padding: "13px 22px",
                          borderRadius: 10,
                          boxShadow: btnHover ? accentShadowHover : accentShadow,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 8,
                          cursor: "pointer",
                          transform: btnHover ? "translateY(-1px)" : "translateY(0)",
                          transition: "transform .15s, box-shadow .15s",
                          fontFamily: "var(--font-sans)",
                        }}
                      >
                        {creating ? (
                          <Spinner color="var(--accent-ink)" />
                        ) : (
                          <>
                            {t("createRoom")}
                            <span style={{ fontFamily: "var(--font-mono)" }}>→</span>
                          </>
                        )}
                      </button>
                    </div>
                  </>
                ) : (
                  <EntryGate label={gateLabel} working={gateWorking} height={92} />
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </div>

      {switchPrompt && (
        <SwitchRoomDialog
          title={t("switch.title")}
          sole={switchPrompt.sole}
          busy={switching}
          error={switchError}
          onConfirm={handleSwitchConfirm}
          onCancel={handleSwitchCancel}
        />
      )}

      {scannerOpen && (
        <CameraScanner
          onCode={(scanned) => {
            setScannerOpen(false);
            setCode(scanned);
            setJoinError(null);
            handleJoin(scanned);
          }}
          onClose={() => setScannerOpen(false)}
        />
      )}

      {/* E2E pill dark mode background override */}
      <style href="ph-hero" precedence="default">{`
        .e2e-pill-light {
          background: rgba(11,18,32,0.05);
        }
        @media (prefers-color-scheme: dark) {
          .e2e-pill-light {
            background: rgba(255,255,255,0.06);
          }
        }
        html.force-light .e2e-pill-light {
          background: rgba(11,18,32,0.05);
        }
        html.force-dark .e2e-pill-light {
          background: rgba(255,255,255,0.06);
        }
      `}</style>

    </>
  );
}
