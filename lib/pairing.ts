import {
  AUTH_TOKEN_BYTES,
  b64encode,
  b64decode,
  generateAuthToken,
  loadRoomKeyBytes,
  PAIRING_CODE_LENGTH,
  randomPairingSecret,
  saveAuthToken,
  splitPairingCode,
  saveRoomKey,
} from "@/lib/crypto";
import { getRoomAuthHeaders, listRoomDevices } from "@/lib/api";
import {
  cpaceStart,
  cpaceDeriveISK,
  cpaceKeys,
  confirmTag,
  ctEqual,
  sealRoomKey,
  openRoomKey,
  randomSid,
  type CPaceStart,
  type PakeKeys,
} from "@/lib/crypto/pake";
import { detectDeviceType } from "@/lib/device-type";
import { openEventStream } from "@/lib/sse";

// Mirrors the server's session TTL (app/api/pair/init). Long enough to read and
// type 9 digits; CPace allows one guess per session regardless of length.
export const PAIR_TTL_SEC = 90;
const TTL_SEC = PAIR_TTL_SEC;

const CODE_PLACEHOLDER = "-".repeat(PAIRING_CODE_LENGTH);

// sessionStorage flag: set to a roomId right after that room is created, so the
// room view opens the pair modal on first load. Pairing is the step half of new
// rooms never reach — surfacing it immediately beats a secondary button.
export const PAIR_ON_OPEN_KEY = "pastehere:pair-on-open";

interface InitResponse {
  ttl: number;
  /** Server-assigned first digits of the code; carries nothing about the secret. */
  locator: string;
}

interface ClaimedEvent {
  claimedDeviceId: string;
  msgB: string; // base64
  confirmationB: string; // base64
  claimedDeviceType?: string;
}

interface FinalizedEvent {
  box: string; // base64
  boxIv: string; // base64
  confirmationA: string; // base64
}

interface SessionState {
  stage: "waiting" | "claimed" | "finalized" | "expired" | "gone";
  sid?: string;
  msgA?: string;
  msgB?: string;
  confirmationB?: string;
  claimedDeviceId?: string;
  box?: string;
  boxIv?: string;
  confirmationA?: string;
  roomId?: string;
}

async function postJSON<T>(
  url: string,
  body: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(extraHeaders ?? {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    throw Object.assign(new Error(b.error ?? `HTTP ${res.status}`), {
      status: res.status,
    });
  }
  return res.json() as Promise<T>;
}

/* ── Device A (initiator) ──────────────────────────────────────────────────── */

export type PairAStatus =
  | { kind: "waiting"; code: string; expiresAt: number }
  | { kind: "claimed" }
  | { kind: "finalizing" }
  | { kind: "done" }
  | { kind: "expired" }
  | { kind: "cancelled" }
  | { kind: "error"; message: string };

export interface PairAController {
  getStatus(): PairAStatus;
  subscribe(onChange: (s: PairAStatus) => void): () => void;
  cancel(): void;
}

export function runPairAsA(roomId: string): PairAController {
  let status: PairAStatus = {
    kind: "waiting",
    code: CODE_PLACEHOLDER,
    expiresAt: Date.now() + TTL_SEC * 1000,
  };
  const listeners = new Set<(s: PairAStatus) => void>();
  let cancelled = false;
  let closeEvents: (() => void) | null = null;
  let rerollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let currentLocator = "";
  let currentSid: Uint8Array | null = null;
  let currentStart: CPaceStart | null = null;
  let initiatorDeviceId: string | null = null;
  // Session epoch so a stale poll/event from a previous code can't poison
  // the next session after a reroll.
  let epoch = 0;

  const set = (s: PairAStatus) => {
    if (cancelled && s.kind !== "cancelled") return;
    status = s;
    for (const l of listeners) l(s);
  };

  const cleanupChannel = () => {
    closeEvents?.();
    closeEvents = null;
  };

  const clearTimers = () => {
    if (rerollTimer) {
      clearTimeout(rerollTimer);
      rerollTimer = null;
    }
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const stop = () => {
    clearTimers();
    cleanupChannel();
  };

  const handleClaimed = async (claimed: ClaimedEvent, atEpoch: number) => {
    if (cancelled || atEpoch !== epoch || status.kind !== "waiting") return;
    if (!currentStart || !currentSid) return;

    set({ kind: "claimed" });

    try {
      const msgB = b64decode(claimed.msgB);
      const confirmationBRemote = b64decode(claimed.confirmationB);

      // Derive ISK + keys from A's scalar and B's message.
      const isk = cpaceDeriveISK({
        scalar: currentStart.scalar,
        peerY: msgB,
        sid: currentSid,
        initiatorY: currentStart.Y,
        responderY: msgB,
      });
      const keys: PakeKeys = cpaceKeys(isk);

      // Key confirmation: B's confirmation proves it derived the same ISK from
      // the same code. A wrong code or an active relay that swapped messages
      // produces a different ISK, and this MAC will not match. Refusing here
      // is what prevents roomKey from ever being sent to anyone but the real B.
      const expectedB = confirmTag(keys.macKey, "responder");
      if (!ctEqual(confirmationBRemote, expectedB)) {
        throw new Error("Pairing failed — wrong code or tampered handshake");
      }

      // Load the room key and pair it with a freshly-generated auth token for
      // B. The token rides inside the box so only B can read it; the
      // server gets a separate plaintext copy in the finalize body to store on
      // B's room_devices row for future auth checks. Layout: roomKey ‖ token.
      const roomKeyBytes = await loadRoomKeyBytes(roomId);
      if (!roomKeyBytes) throw new Error("Room key missing on this device");
      if (roomKeyBytes.length !== 32) {
        throw new Error("Unexpected roomKey length");
      }
      const authTokenForB = generateAuthToken();
      const boxPlaintext = new Uint8Array(roomKeyBytes.length + AUTH_TOKEN_BYTES);
      boxPlaintext.set(roomKeyBytes, 0);
      boxPlaintext.set(authTokenForB, roomKeyBytes.length);

      const sealed = await sealRoomKey(keys.encKey, currentSid, boxPlaintext);
      const confirmationA = confirmTag(keys.macKey, "initiator");

      // Best-effort scrub of the raw key/token bytes after sealing.
      roomKeyBytes.fill(0);
      boxPlaintext.fill(0);

      set({ kind: "finalizing" });
      if (cancelled || atEpoch !== epoch) return;

      const headers = await getRoomAuthHeaders(roomId);
      await postJSON(
        "/api/pair/finalize",
        {
          locator: currentLocator,
          box: b64encode(sealed.box),
          boxIv: b64encode(sealed.iv),
          confirmationA: b64encode(confirmationA),
          claimedDeviceType: claimed.claimedDeviceType ?? "computer",
          authToken: b64encode(authTokenForB),
        },
        headers,
      );
      // Scrub the in-memory copy after the token has left the device.
      authTokenForB.fill(0);

      set({ kind: "done" });
      stop();
    } catch (e) {
      set({
        kind: "error",
        message: e instanceof Error ? e.message : String(e),
      });
      stop();
    }
  };

  const startSession = async () => {
    if (cancelled) return;
    cleanupChannel();
    clearTimers();
    const myEpoch = ++epoch;

    // The secret is the CPace password and never leaves this device; the
    // server only ever learns the locator it assigns below.
    const secret = randomPairingSecret();
    const sid = randomSid();
    const start = cpaceStart(secret, sid);

    currentLocator = "";
    currentSid = sid;
    currentStart = start;

    if (cancelled || myEpoch !== epoch) return;

    // Blank the previous code while the server assigns a locator, so a stale
    // code can't be read off the screen during a reroll.
    set({
      kind: "waiting",
      code: CODE_PLACEHOLDER,
      expiresAt: Date.now() + TTL_SEC * 1000,
    });

    let init: InitResponse;
    try {
      const headers = await getRoomAuthHeaders(roomId);
      if (cancelled || myEpoch !== epoch) return;
      initiatorDeviceId = headers["x-device-id"];
      init = await postJSON<InitResponse>(
        "/api/pair/init",
        {
          roomId,
          initiatorDeviceId,
          sid: b64encode(sid),
          msgA: b64encode(start.Y),
        },
        headers,
      );
    } catch (e) {
      if (cancelled || myEpoch !== epoch) return;
      set({
        kind: "error",
        message: e instanceof Error ? e.message : String(e),
      });
      return;
    }
    if (cancelled || myEpoch !== epoch) return;

    currentLocator = init.locator;
    const locator = init.locator;
    set({
      kind: "waiting",
      code: locator + secret,
      expiresAt: Date.now() + init.ttl * 1000,
    });

    // Stream keyed by the 128-bit random sid, not the locator.
    closeEvents = openEventStream(
      `/api/pair/events?sid=${encodeURIComponent(b64encode(sid))}`,
      {
        onEvent: (event, data) => {
          if (event === "claimed") void handleClaimed(data as ClaimedEvent, myEpoch);
        },
      },
    );

    // Polling fallback in case the stream is flaky.
    const poll = async () => {
      if (cancelled || myEpoch !== epoch || status.kind !== "waiting") return;
      try {
        const res = await fetch(
          `/api/pair/status?locator=${encodeURIComponent(locator)}`,
        );
        if (res.ok) {
          const j = (await res.json()) as SessionState;
          if (
            j.stage === "claimed" &&
            j.msgB &&
            j.confirmationB &&
            j.claimedDeviceId
          ) {
            void handleClaimed(
              {
                claimedDeviceId: j.claimedDeviceId,
                msgB: j.msgB,
                confirmationB: j.confirmationB,
              },
              myEpoch,
            );
            return;
          }
        }
      } catch {
        /* swallow */
      }
      if (!cancelled && myEpoch === epoch && status.kind === "waiting") {
        pollTimer = setTimeout(poll, 2000);
      }
    };
    pollTimer = setTimeout(poll, 2000);

    rerollTimer = setTimeout(() => {
      if (cancelled || myEpoch !== epoch || status.kind !== "waiting") return;
      void startSession();
    }, init.ttl * 1000);
  };

  void startSession();

  return {
    getStatus: () => status,
    subscribe(onChange) {
      listeners.add(onChange);
      onChange(status);
      return () => {
        listeners.delete(onChange);
      };
    },
    cancel() {
      const shouldRevoke =
        status.kind === "waiting" && initiatorDeviceId !== null;
      cancelled = true;
      set({ kind: "cancelled" });
      stop();
      if (shouldRevoke) {
        // Best-effort: pull headers, fire and forget. If we have no token on
        // file we just skip — the row will TTL-expire anyway.
        void (async () => {
          try {
            const headers = await getRoomAuthHeaders(roomId);
            await fetch("/api/pair/cancel", {
              method: "POST",
              headers: { "content-type": "application/json", ...headers },
              body: JSON.stringify({ roomId, initiatorDeviceId }),
              keepalive: true,
            });
          } catch {
            /* ignore */
          }
        })();
      }
    },
  };
}

/* ── Device B (responder) ──────────────────────────────────────────────────── */

export interface PairBResult {
  roomId: string;
}

export async function runPairAsB(typedCode: string, currentRoomId?: string): Promise<PairBResult> {
  const parts = splitPairingCode(typedCode);
  if (!parts) {
    throw new Error(`Code must be ${PAIRING_CODE_LENGTH} digits`);
  }
  // Only the locator goes to the server. The secret stays on this device as
  // the CPace password.
  const { locator, secret } = parts;

  // Step 1 — fetch A's public init data (sid, msgA) before attempting to claim.
  const stateRes = await fetch(
    `/api/pair/status?locator=${encodeURIComponent(locator)}`,
  );
  if (!stateRes.ok) throw new Error("Invalid or expired code");
  const state = (await stateRes.json()) as SessionState;
  if (state.stage !== "waiting" || !state.sid || !state.msgA) {
    throw new Error("Invalid or expired code");
  }
  // A locator alone cannot prove membership. Reuse only a confirmed local room.
  if (currentRoomId && state.roomId === currentRoomId) {
    await listRoomDevices(currentRoomId);
    return { roomId: currentRoomId };
  }
  const sidB64 = state.sid;
  const sid = b64decode(sidB64);
  const msgA = b64decode(state.msgA);

  // Step 2 — run CPace on B's side and prepare confirmation MAC.
  const start = cpaceStart(secret, sid);
  const isk = cpaceDeriveISK({
    scalar: start.scalar,
    peerY: msgA,
    sid,
    initiatorY: msgA,
    responderY: start.Y,
  });
  const keys = cpaceKeys(isk);
  const confirmationB = confirmTag(keys.macKey, "responder");

  // Step 3 — atomic single-claim. Server rejects if already claimed/expired.
  // A stale membership may still exist after local credentials were lost.
  const deviceId = crypto.randomUUID();
  const claimRes = await postJSON<{ roomId: string }>(
    "/api/pair/claim",
    {
      locator,
      deviceId,
      msgB: b64encode(start.Y),
      confirmationB: b64encode(confirmationB),
      deviceType: detectDeviceType(),
    },
  );
  const roomId = claimRes.roomId;

  return new Promise<PairBResult>((resolve, reject) => {
    let done = false;
    const settle = (fn: () => void) => {
      if (done) return;
      done = true;
      fn();
    };

    let closeEvents: () => void = () => {};

    const finish = async (ev: FinalizedEvent) => {
      try {
        const confirmationARemote = b64decode(ev.confirmationA);
        const expectedA = confirmTag(keys.macKey, "initiator");

        // Mutual auth: A's confirmation proves the box came from someone who
        // also knew the code (not a racing attacker / forged broadcast).
        if (!ctEqual(confirmationARemote, expectedA)) {
          throw new Error("Pairing failed — invalid initiator confirmation");
        }

        const iv = b64decode(ev.boxIv);
        const box = b64decode(ev.box);
        const plaintext = await openRoomKey(keys.encKey, sid, iv, box);
        if (plaintext.length !== 32 + AUTH_TOKEN_BYTES) {
          throw new Error("Pairing failed — unexpected box payload");
        }
        const roomKeyBytes = plaintext.subarray(0, 32);
        const authToken = plaintext.subarray(32, 32 + AUTH_TOKEN_BYTES);
        await saveRoomKey(roomId, roomKeyBytes);
        await saveAuthToken(roomId, authToken, deviceId);
        plaintext.fill(0);

        settle(() => {
          closeEvents();
          resolve({ roomId });
        });
      } catch (e) {
        settle(() => {
          closeEvents();
          reject(e);
        });
      }
    };

    closeEvents = openEventStream(
      `/api/pair/events?sid=${encodeURIComponent(sidB64)}`,
      {
        onEvent: (event, data) => {
          if (event !== "finalized") return;
          const p = data as FinalizedEvent | null;
          if (p?.box && p?.boxIv && p?.confirmationA) void finish(p);
        },
      },
    );

    // Polling fallback.
    const startedAt = Date.now();
    const poll = async () => {
      if (done) return;
      if (Date.now() - startedAt > 60_000) {
        settle(() => {
          closeEvents();
          reject(new Error("Pairing timed out"));
        });
        return;
      }
      try {
        const res = await fetch(
          `/api/pair/status?locator=${encodeURIComponent(locator)}`,
        );
        if (res.ok) {
          const j = (await res.json()) as SessionState;
          if (
            j.stage === "finalized" &&
            j.box &&
            j.boxIv &&
            j.confirmationA
          ) {
            void finish({
              box: j.box,
              boxIv: j.boxIv,
              confirmationA: j.confirmationA,
            });
            return;
          }
          if (j.stage === "expired" || j.stage === "gone") {
            settle(() => {
              closeEvents();
              reject(new Error("Code expired before pairing completed"));
            });
            return;
          }
        }
      } catch {
        /* swallow */
      }
      setTimeout(poll, 1500);
    };
    setTimeout(poll, 1500);
  });
}
