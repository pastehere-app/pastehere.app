// Work the server does on boot and in the background. Called once from
// instrumentation.ts.
import { getDb } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { sweepBlobUploads } from "@/lib/blob-uploads";

const SWEEP_INTERVAL_MS = 5 * 60_000;
// The database may come up after the app (e.g. both started by one compose
// file), so keep trying for about a minute before giving up.
const MIGRATE_ATTEMPTS = 20;
const MIGRATE_RETRY_MS = 3_000;

/**
 * Expired pairing sessions hold their locator until removed. Pair init frees a
 * colliding expired locator on demand; this keeps the table from accumulating
 * the rest.
 */
async function sweepExpiredPairSessions(): Promise<void> {
  try {
    await getDb()`delete from pair_sessions where expires_at < now()`;
  } catch (e) {
    console.warn("sweep: expired pair sessions failed", e);
  }
}

export async function startup(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.error("startup: DATABASE_URL is not set — every API request will fail");
    return;
  }

  for (let attempt = 1; ; attempt++) {
    try {
      await migrate();
      break;
    } catch (e) {
      if (attempt >= MIGRATE_ATTEMPTS) {
        console.error("startup: database migration failed, giving up", e);
        return;
      }
      console.warn(
        `startup: database not ready (attempt ${attempt}/${MIGRATE_ATTEMPTS}): ${(e as Error).message}`,
      );
      await new Promise((r) => setTimeout(r, MIGRATE_RETRY_MS));
    }
  }

  const sweep = () => {
    void sweepExpiredPairSessions();
    void sweepBlobUploads();
  };
  sweep();
  // unref: the timer alone shouldn't keep the process alive on shutdown.
  setInterval(sweep, SWEEP_INTERVAL_MS).unref();
}
