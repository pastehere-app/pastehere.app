import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Liveness for container healthchecks and uptime monitors: 200 when the
 * database answers and its schema is in place, 503 otherwise. Says nothing
 * about why; the server log does.
 */
export async function GET() {
  try {
    // Fails until the migrations have run (lib/startup.ts).
    await getDb()`select 1 from schema_migrations limit 1`;
    return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.warn("health: database check failed:", (e as Error).message);
    return Response.json(
      { ok: false },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
