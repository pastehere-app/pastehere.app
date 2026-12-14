/**
 * Gives the bucket named by S3_BUCKET the CORS rule a deployment with an
 * external store needs (see docs/self-hosting.md), for http://localhost:3000, which is
 * what files.mjs checks. Used by run.sh; the bucket itself is created by
 * selfhost/garage-init.mjs.
 */
import { PutBucketCorsCommand, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: process.env.S3_REGION ?? "auto",
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  },
});

await s3.send(
  new PutBucketCorsCommand({
    Bucket: process.env.S3_BUCKET,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedOrigins: ["http://localhost:3000"],
          AllowedMethods: ["GET", "PUT"],
          AllowedHeaders: ["content-type"],
          MaxAgeSeconds: 3600,
        },
      ],
    },
  }),
);
console.log(`CORS set on ${process.env.S3_BUCKET}`);
