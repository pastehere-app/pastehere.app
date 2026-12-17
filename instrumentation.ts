import { startErrorReporting } from "@/instance/errors";

// A deployment's error reporting, if it has any (instance/errors.ts).
export { onRequestError } from "@/instance/errors";

// Next.js calls register() once when the server process starts.
export async function register() {
  // First, so a failing startup can be reported.
  await startErrorReporting();
  // Not in the edge runtime: the database driver needs Node.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startup } = await import("@/lib/startup");
  // Not awaited: the server starts taking requests while the database is
  // still being reached, instead of hanging its own boot on it.
  void startup();
}
