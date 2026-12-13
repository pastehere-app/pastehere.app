// Where the S3-compatible blob store lives. Kept apart from lib/blob-store.ts
// so proxy.ts can allow it in the CSP without pulling in the AWS SDK.
//
// S3_ENDPOINT points at any S3-compatible store (Garage, Cloudflare R2, AWS…).
// Without it, R2_ACCOUNT_ID selects that account's Cloudflare R2 endpoint.
export function blobEndpoint(): string | null {
  const endpoint = process.env.S3_ENDPOINT;
  if (endpoint) return endpoint;
  const accountId = process.env.R2_ACCOUNT_ID;
  if (accountId) return `https://${accountId}.r2.cloudflarestorage.com`;
  return null;
}

/**
 * Where browsers reach the store: the host in signed upload and download URLs,
 * and the origin the CSP lets the page connect to. S3_PUBLIC_ENDPOINT, when the
 * server reaches the store at another address than browsers do; e.g. the
 * Garage bundled by compose.yml, which the server calls at http://garage:3900
 * and browsers reach through the site's own domain. Otherwise the same as
 * blobEndpoint().
 */
export function publicBlobEndpoint(): string | null {
  return process.env.S3_PUBLIC_ENDPOINT || blobEndpoint();
}
