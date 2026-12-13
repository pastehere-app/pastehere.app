// Work the server does on boot and in the background. Called once from
// instrumentation.ts.
import { getDb } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { sweepBlobUploads } from "@/lib/blob-uploads";
import { blobEndpoint } from "@/lib/blob-endpoint";
import { sweepOrphanedRooms } from "@/lib/room-sweep";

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

/**
 * The server cannot work. In production, exit so the container's restart
 * policy tries again and the failure is visible as a crash loop, not as a
 * running server whose every request fails. In development, stay up: the
 * message is on screen and the pages still render.
 */
function fatal(message: string, cause?: unknown): void {
  console.error(message, cause ?? "");
  if (process.env.NODE_ENV === "production") process.exit(1);
}

export async function startup(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    return fatal("startup: DATABASE_URL is not set — every API request will fail");
  }
  if (!blobEndpoint()) {
    // Not fatal: text works without a file store.
    console.error("startup: S3_ENDPOINT is not set — file uploads will fail");
  }

  for (let attempt = 1; ; attempt++) {
    try {
      await migrate();
      break;
    } catch (e) {
      if (attempt >= MIGRATE_ATTEMPTS) {
        return fatal("startup: database migration failed, giving up", e);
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
    void sweepOrphanedRooms();
  };
  sweep();
  // unref: the timer alone shouldn't keep the process alive on shutdown.
  setInterval(sweep, SWEEP_INTERVAL_MS).unref();
}
