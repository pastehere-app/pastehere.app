// Encrypted file blobs live in an S3-compatible store (the bundled Garage, or
// Cloudflare R2 and the like). Keys are
// `{roomId}/{uuid}.bin` — the same value stored in messages.blob_ref.
//
// Server-only by nature (it reads the store's secret), but deliberately not marked
// `import "server-only"` so the Bun scripts in scripts/ can share it.
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { blobEndpoint, publicBlobEndpoint } from "./blob-endpoint";

const UPLOAD_URL_TTL = 300; // 5 minutes
const DOWNLOAD_URL_TTL = 120; // 2 minutes

let cached: { client: S3Client; signer: S3Client; bucket: string } | null =
  null;

/**
 * `client` is for the server's own calls to the store. `signer` makes the URLs
 * handed to browsers, so their host is the one browsers can reach
 * (publicBlobEndpoint); it is the same client unless S3_PUBLIC_ENDPOINT is set.
 */
export function getBlobStore(): {
  client: S3Client;
  signer: S3Client;
  bucket: string;
} {
  if (cached) return cached;

  // S3_* names work with any S3-compatible store; the R2_* names are the
  // original Cloudflare-only spelling and keep working.
  const endpoint = blobEndpoint();
  const accessKeyId =
    process.env.S3_ACCESS_KEY_ID ?? process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey =
    process.env.S3_SECRET_ACCESS_KEY ?? process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.S3_BUCKET ?? process.env.R2_BUCKET;

  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error(
      "Blob store env not configured: set S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_BUCKET (or the R2_* equivalents)",
    );
  }

  const makeClient = (endpoint: string) =>
    new S3Client({
      // R2 ignores the region and wants "auto"; other stores may need a real one.
      region: process.env.S3_REGION ?? "auto",
      endpoint,
      // Path-style keeps every signed URL on the one endpoint host, which is
      // what the CSP connect-src allows (see proxy.ts).
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
      // The SDK's default CRC32 checksum params end up in presigned URLs and
      // the browser can't satisfy them.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });

  const client = makeClient(endpoint);
  const publicEndpoint = publicBlobEndpoint();
  const signer =
    publicEndpoint && publicEndpoint !== endpoint ? makeClient(publicEndpoint) : client;

  cached = { client, signer, bucket };
  return cached;
}

/**
 * Presigned PUT for exactly `size` bytes. Content-Length is part of the
 * signature, so an upload of any other size is rejected by the store — this is the
 * hard per-file cap (the caller has already checked `size` against the limit).
 */
export async function signBlobUpload(
  blobRef: string,
  size: number,
): Promise<string> {
  const { signer, bucket } = getBlobStore();
  return getSignedUrl(
    signer,
    new PutObjectCommand({ Bucket: bucket, Key: blobRef, ContentLength: size }),
    {
      expiresIn: UPLOAD_URL_TTL,
      signableHeaders: new Set(["content-length"]),
    },
  );
}

export async function signBlobDownload(blobRef: string): Promise<string> {
  const { signer, bucket } = getBlobStore();
  return getSignedUrl(
    signer,
    new GetObjectCommand({ Bucket: bucket, Key: blobRef }),
    { expiresIn: DOWNLOAD_URL_TTL },
  );
}

export async function blobExists(blobRef: string): Promise<boolean> {
  const { client, bucket } = getBlobStore();
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: blobRef }));
    return true;
  } catch (e) {
    const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata
      ?.httpStatusCode;
    if (status === 404) return false;
    throw e;
  }
}

/** Delete blobs by ref. Missing objects are not an error. */
export async function deleteBlobs(blobRefs: string[]): Promise<void> {
  const { client, bucket } = getBlobStore();
  // DeleteObjects takes at most 1000 keys per call.
  for (let i = 0; i < blobRefs.length; i += 1000) {
    const res = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: blobRefs.slice(i, i + 1000).map((Key) => ({ Key })),
          Quiet: true,
        },
      }),
    );
    // S3 and R2 report a missing key as deleted; some stores (Garage) return
    // NoSuchKey for it instead. Either way the object is gone.
    const errors = (res.Errors ?? []).filter((e) => e.Code !== "NoSuchKey");
    if (errors.length > 0) {
      const first = errors[0];
      throw new Error(
        `Failed to delete ${errors.length} blob(s): ${first.Key} ${first.Code} ${first.Message}`,
      );
    }
  }
}

/** Refs of every blob stored under a room, whether or not a message points at it. */
export async function listRoomBlobs(roomId: string): Promise<string[]> {
  const { client, bucket } = getBlobStore();
  const refs: string[] = [];
  let token: string | undefined;
  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: `${roomId}/`,
        ContinuationToken: token,
      }),
    );
    for (const o of res.Contents ?? []) if (o.Key) refs.push(o.Key);
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return refs;
}
