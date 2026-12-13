import { NextRequest, NextResponse } from "next/server";
import createMiddleware from "next-intl/middleware";
import { isEnglishOnlyPath, routing } from "./i18n/routing";
import { publicBlobEndpoint } from "./lib/blob-endpoint";

const isDev = process.env.NODE_ENV !== "production";

// next-intl locale routing (prefix "as-needed": English unprefixed, others at
// /es, /fr, …). Its internal next()/rewrite forwards request.headers verbatim,
// so injecting x-nonce + content-security-policy onto the request it receives
// is enough to propagate them to the rendered route.
const handleI18nRouting = createMiddleware(routing);

// English-only sections are served unprefixed whatever the visitor's locale
// cookie says. With detection on, /privacy would redirect a Spanish visitor to
// /es/privacy, which the redirect below sends straight back - a loop.
const handleEnglishOnlyRouting = createMiddleware({ ...routing, localeDetection: false });

const LOCALE_PREFIX = new RegExp(
  `^/(${routing.locales.filter((l) => l !== routing.defaultLocale).join("|")})(/.*)$`,
);

// The only origin the browser talks to besides our own: the blob store that
// presigned upload/download URLs point at. Resolved on first request rather
// than at module load, so the value comes from the running server's env.
let cachedConnectSources: string[] | null = null;

function connectSources(): string[] {
  if (cachedConnectSources) return cachedConnectSources;
  const sources = ["'self'"];
  const endpoint = publicBlobEndpoint();
  if (endpoint) {
    try {
      sources.push(new URL(endpoint).origin);
    } catch {
      console.error(`proxy: ignoring malformed blob endpoint: ${endpoint}`);
    }
  }
  if (isDev) sources.push("ws://localhost:*", "http://localhost:*");
  cachedConnectSources = sources;
  return sources;
}

/**
 * Per-request CSP with a nonce. This lives in proxy (not next.config) so each
 * response can carry a fresh nonce that authorizes Next's own bundled scripts
 * and any inline <script> an instance adds (instance/extras.tsx) under a
 * strict policy.
 *
 * Dev keeps the previous permissive script policy ('unsafe-eval'/'unsafe-inline',
 * no nonce) so Turbopack HMR is untouched. Production uses
 * 'self' 'nonce-…' 'strict-dynamic' — no 'unsafe-inline', so any un-nonced
 * inline script is rejected. The other static security headers stay in
 * next.config (they don't need per-request values).
 */
export function proxy(request: NextRequest) {
  // /es/privacy → /privacy for sections that only exist in English (see
  // englishOnlySections in instance/nav.ts). Permanent, so search engines keep
  // the one English URL.
  const prefixed = LOCALE_PREFIX.exec(request.nextUrl.pathname);
  if (prefixed && isEnglishOnlyPath(prefixed[2])) {
    const url = request.nextUrl.clone();
    url.pathname = prefixed[2];
    return NextResponse.redirect(url, 308);
  }

  const nonce = btoa(crypto.randomUUID());

  const csp = [
    "default-src 'self'",
    isDev
      ? "script-src 'self' 'unsafe-eval' 'unsafe-inline'"
      : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSources().join(" ")}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
  ].join("; ");

  // Forwarding the CSP on the *request* lets Next.js apply the nonce to the
  // scripts it renders; x-nonce lets our Server Components read it.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);

  // Hand the locale router a request carrying our headers so it forwards them
  // into the rewrite/next it emits. The response may be a locale redirect, an
  // internal rewrite (e.g. "/" → "/en"), or a pass-through — in every case we
  // still stamp the CSP onto the outgoing response headers.
  const route = isEnglishOnlyPath(request.nextUrl.pathname)
    ? handleEnglishOnlyRouting
    : handleI18nRouting;
  const response = route(
    new NextRequest(request, { headers: requestHeaders }),
  );
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  // HTML routes only — skip API, static assets, and the metadata/image routes.
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|icon.svg|icon-\\d+|apple-touch-icon|manifest.webmanifest|sw.js|opengraph-image|robots.txt|sitemap.xml|llms.txt).*)",
  ],
};
