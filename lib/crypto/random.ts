export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(n));
  crypto.getRandomValues(out);
  return out;
}

export function randomIV(): Uint8Array<ArrayBuffer> {
  return randomBytes(12);
}

/**
 * The pairing code a user sees is `LLL SSS SSS`: a 3-digit **locator** the
 * server assigns (it's just a ticket number for finding the session) followed
 * by a 6-digit **secret** that never leaves the two devices in any form — it's
 * only ever the CPace password.
 *
 * Keeping the two independent is the whole point: the
 * server used to look sessions up by SHA-256(code), and with 10^6 possible
 * codes that hash *is* the code to anyone who builds the table. Anything the
 * server can match on must carry no information about the secret.
 */
export const PAIRING_LOCATOR_LENGTH = 3;
export const PAIRING_SECRET_LENGTH = 6;
export const PAIRING_CODE_LENGTH = PAIRING_LOCATOR_LENGTH + PAIRING_SECRET_LENGTH;

/** `n` uniform decimal digits. Rejection-samples to avoid modulo bias. */
export function randomDigits(n: number): string {
  const max = 10 ** n;
  const limit = Math.floor(0xffffffff / max) * max;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return String(buf[0] % max).padStart(n, "0");
  }
}

export function randomPairingSecret(): string {
  return randomDigits(PAIRING_SECRET_LENGTH);
}

/** Split a typed/scanned code into locator + secret, or null if malformed. */
export function splitPairingCode(
  code: string,
): { locator: string; secret: string } | null {
  if (!new RegExp(`^\\d{${PAIRING_CODE_LENGTH}}$`).test(code)) return null;
  return {
    locator: code.slice(0, PAIRING_LOCATOR_LENGTH),
    secret: code.slice(PAIRING_LOCATOR_LENGTH),
  };
}

/**
 * The pairing link a QR code carries is `${origin}/#pair=<code>`. The code is
 * in the fragment because browsers never send that part to a server: a query
 * string would put the secret in the request line and in access logs.
 */
export function pairingLink(origin: string, code: string): string {
  return `${origin}/#pair=${code}`;
}

/** The code in a pairing link (or in a bare `#pair=…` fragment), if valid. */
export function pairingCodeFromLink(link: string): string | null {
  const hash = link.indexOf("#");
  if (hash === -1) return null;
  const code = new URLSearchParams(link.slice(hash + 1)).get("pair");
  return code && splitPairingCode(code) ? code : null;
}
