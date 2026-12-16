import type { Instrumentation } from "next";

/**
 * Error reporting on the server, for a deployment that sends errors to a
 * tracker. Both are called from instrumentation.ts. Nothing by default.
 */

/**
 * Called once when a server process starts, in every runtime (check
 * process.env.NEXT_RUNTIME), before the app's own startup.
 */
export async function startErrorReporting(): Promise<void> {}

/** Called with every error a request throws on the server. */
export const onRequestError: Instrumentation.onRequestError = () => {};
