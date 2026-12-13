import "server-only";
import { getDb } from "@/lib/db";
import { PAIRING_LOCATOR_LENGTH } from "@/lib/crypto/random";

const LOCATOR_RE = new RegExp(`^\\d{${PAIRING_LOCATOR_LENGTH}}$`);

/** Validates a client-supplied session locator (the first digits of the code). */
export function isLocator(v: unknown): v is string {
  return typeof v === "string" && LOCATOR_RE.test(v);
}

/** Event topic (lib/events.ts) for a session. Keyed by the 128-bit random sid, not the
 *  locator, so topic names can't be enumerated. */
export function pairTopic(sid: Buffer): string {
  return `pair:${sid.toString("base64")}`;
}

interface PairSessionRow {
  room_id: string;
  sid: Buffer | null;
  msg_a: Buffer | null;
  msg_b: Buffer | null;
  confirmation_b: Buffer | null;
  claimed_device_id: string | null;
  box: Buffer | null;
  box_iv: Buffer | null;
  confirmation_a: Buffer | null;
  expires_at: Date;
}

/**
 * Canonical public view of a pairing session, shared by the A-poll and B-poll
 * GET endpoints so they can't drift. Everything returned is safe to expose to
 * any caller holding the locator: CPace messages (Ya/Yb) and HMAC confirmations
 * reveal nothing about the secret, and `box` is the roomKey sealed under a
 * secret-derived transport key that an attacker without the secret cannot open.
 * The locator itself carries no information about the secret.
 */
export async function sessionPublicState(locator: string | null): Promise<Response> {
  if (!isLocator(locator)) {
    return Response.json({ error: "Invalid locator" }, { status: 400 });
  }

  let data: PairSessionRow | undefined;
  try {
    [data] = await getDb()<PairSessionRow[]>`
      select room_id, sid, msg_a, msg_b, confirmation_b, claimed_device_id,
             box, box_iv, confirmation_a, expires_at
      from pair_sessions
      where locator = ${locator}`;
  } catch (e) {
    console.error("pair session lookup failed", e);
  }

  if (!data) return Response.json({ stage: "gone" });
  if (data.expires_at.getTime() < Date.now()) {
    return Response.json({ stage: "expired" });
  }

  const base = {
    roomId: data.room_id,
    sid: data.sid ? data.sid.toString("base64") : null,
    msgA: data.msg_a ? data.msg_a.toString("base64") : null,
  };

  if (data.box && data.box_iv && data.confirmation_a) {
    return Response.json({
      stage: "finalized",
      ...base,
      box: data.box.toString("base64"),
      boxIv: data.box_iv.toString("base64"),
      confirmationA: data.confirmation_a.toString("base64"),
    });
  }

  if (data.claimed_device_id && data.msg_b && data.confirmation_b) {
    return Response.json({
      stage: "claimed",
      ...base,
      claimedDeviceId: data.claimed_device_id,
      msgB: data.msg_b.toString("base64"),
      confirmationB: data.confirmation_b.toString("base64"),
    });
  }

  return Response.json({ stage: "waiting", ...base });
}
