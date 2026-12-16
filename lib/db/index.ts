// The app's only database client: plain Postgres over DATABASE_URL. Works with
// any Postgres 13+ (a container next to the app, a managed instance, or a
// Supabase project used purely as a database).
//
// Server-only by nature (it reads the connection string), but deliberately not
// marked `import "server-only"` so the Bun scripts in scripts/ can share it.
//
// Column types as they arrive from the driver: bytea → Buffer, timestamptz →
// Date, bigint → string, uuid → string.
import postgres from "postgres";

export type Db = postgres.Sql;

// On globalThis so dev hot reloads reuse the pool instead of leaking one per
// reload, and so every route bundle shares it.
const key = Symbol.for("pastehere.db");
const store = globalThis as { [key]?: Db };

export function getDb(): Db {
  if (store[key]) return store[key];

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "Database not configured: set DATABASE_URL to a Postgres connection string",
    );
  }

  return (store[key] = postgres(url, {
    max: 10,
    idle_timeout: 30,
    connect_timeout: 10,
    // Transaction-mode poolers (PgBouncer, Supabase's port 6543) can't keep
    // prepared statements across queries.
    prepare: false,
    onnotice: () => {},
  }));
}

/** Postgres error code (e.g. "23505" unique_violation), if `e` carries one. */
export function pgCode(e: unknown): string | undefined {
  // Not `instanceof postgres.PostgresError`: the build bundles the driver into
  // several chunks, each with its own class, while the pool (and the errors it
  // throws) comes from whichever chunk called getDb() first.
  const code = e instanceof Error ? (e as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** Decode a client-supplied base64 field for a bytea column. Throws on bad input. */
export function b64ToBuffer(s: string): Buffer {
  // atob is strict about the alphabet; Buffer.from(…, "base64") silently
  // skips anything it doesn't recognise.
  return Buffer.from(atob(s), "binary");
}
