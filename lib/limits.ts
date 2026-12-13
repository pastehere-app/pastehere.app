// Size limits. Read from the environment when the server starts, so one image
// can run with different limits per deployment. Client components get the file
// limit through lib/instance-context.tsx.
//
// Not marked `import "server-only"`: lib/room-cleanup.ts re-exports from here
// and the values hold nothing secret.

const MIB = 1024 * 1024;

/** Whole megabytes from `name`, or `fallback` when unset or not usable. */
export function megabytes(
  value: string | undefined,
  name: string,
  fallback: number,
  max: number,
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    console.error(
      `${name}=${value} is not a whole number between 1 and ${max}; using ${fallback}`,
    );
    return fallback;
  }
  return n;
}

// A file is encrypted in the browser's memory and sent in one request, so the
// ceiling is what a phone can hold twice over, not what the store accepts.
const fileMb = megabytes(process.env.MAX_FILE_MB, "MAX_FILE_MB", 15, 500);
const roomMb = megabytes(process.env.MAX_ROOM_MB, "MAX_ROOM_MB", 100, 100_000);

/** Largest file a device may add, before encryption. */
export const MAX_FILE_BYTES = fileMb * MIB;

/**
 * Largest encrypted blob the server signs an upload for: the file plus room
 * for the AES-GCM tag.
 */
export const MAX_BLOB_BYTES = MAX_FILE_BYTES + MIB;

/** Bytes one room may hold. Never less than one file. */
export const MAX_ROOM_BYTES = Math.max(roomMb * MIB, MAX_BLOB_BYTES);
if (roomMb * MIB < MAX_BLOB_BYTES) {
  console.error(
    `MAX_ROOM_MB=${roomMb} is smaller than one file (MAX_FILE_MB=${fileMb}); using ${MAX_ROOM_BYTES / MIB}`,
  );
}
