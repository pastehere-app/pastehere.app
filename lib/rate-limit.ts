import "server-only";
// All limits are expressed as "N requests per WINDOW". Callers pass N; the
// window is fixed here so every action shares the same cadence.
const WINDOW_MS = 60_000;

// Counters live in this process's memory: the app runs as a single Node server
// (see Dockerfile), so there is nothing to share them with. They reset on
// restart, and no IP is kept longer than two windows.
interface Counter {
  windowStart: number;
  count: number;
  prevCount: number;
}
const counters = new Map<string, Counter>();

// Hard cap on tracked ip+action pairs so a flood of distinct addresses can't
// grow the map without bound. At the cap, unseen callers are blocked until the
// next sweep frees room.
const MAX_COUNTERS = 100_000;
let lastSweep = 0;

function sweep(now: number): void {
  lastSweep = now;
  for (const [key, c] of counters) {
    if (now - c.windowStart >= 2 * WINDOW_MS) counters.delete(key);
  }
}

// Header the client address is read from; see clientIp().
const IP_HEADER = (process.env.CLIENT_IP_HEADER || "x-real-ip").trim().toLowerCase();

/**
 * Resolve the client IP for rate-limiting.
 *
 * `x-real-ip` is set by the reverse proxy (see Caddyfile) to the real
 * connecting client and cannot be forged by the caller. CLIENT_IP_HEADER names
 * a different header for deployments where another hop knows the client, e.g.
 * `cf-connecting-ip` behind Cloudflare; whoever sets it must make sure nothing
 * else can reach the app with that header. The *leftmost* `x-forwarded-for` entry IS
 * caller-controlled (a client can prepend anything), so we never trust it.
 * Without it we fall back to the rightmost XFF hop — the address written by the
 * nearest trusted proxy.
 */
export function clientIp(req: Request): string {
  const real = req.headers.get(IP_HEADER);
  if (real) return real.trim();
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const parts = fwd.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1]!;
  }
  return "unknown";
}

/**
 * Returns true if the request should be blocked (limit exceeded for this
 * ip+action in the current window).
 *
 * Sliding window: the previous fixed window's count is weighted by how much of
 * it still overlaps the last WINDOW_MS, so a burst straddling a window boundary
 * can't get 2x the limit. Blocked requests are not counted.
 *
 * Async so callers don't change if the store ever moves out of process.
 */
export async function checkAndRecord(
  ip: string,
  action: string,
  limit: number,
  now: number = Date.now(),
): Promise<boolean> {
  if (now - lastSweep >= WINDOW_MS) sweep(now);

  const key = `${action}:${ip}`;
  const windowStart = now - (now % WINDOW_MS);
  let c = counters.get(key);
  if (!c) {
    if (counters.size >= MAX_COUNTERS) {
      console.warn("rate-limit: counter cap reached — blocking new callers");
      return true;
    }
    c = { windowStart, count: 0, prevCount: 0 };
    counters.set(key, c);
  } else if (c.windowStart !== windowStart) {
    // Rolled into a new window. Only the immediately preceding one carries over.
    c.prevCount = windowStart - c.windowStart === WINDOW_MS ? c.count : 0;
    c.count = 0;
    c.windowStart = windowStart;
  }

  const prevWeight = 1 - (now - windowStart) / WINDOW_MS;
  if (c.prevCount * prevWeight + c.count >= limit) return true;
  c.count++;
  return false;
}
