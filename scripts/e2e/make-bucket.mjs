/**
 * Creates the bucket named by S3_BUCKET in the store the S3_* variables point
 * at, if it is not there yet. Used by run.sh against its throwaway MinIO.
 */
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: process.env.S3_REGION ?? "auto",
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  },
});

const deadline = Date.now() + 60_000;
for (;;) {
  try {
    await s3.send(new CreateBucketCommand({ Bucket: process.env.S3_BUCKET }));
    break;
  } catch (e) {
    if (e.name === "BucketAlreadyOwnedByYou" || e.name === "BucketAlreadyExists") break;
    // The store may still be starting.
    if (Date.now() > deadline) throw e;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
console.log(`bucket ${process.env.S3_BUCKET} ready`);
