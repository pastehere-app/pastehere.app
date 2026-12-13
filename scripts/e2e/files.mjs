/**
 * End-to-end check of file handling against a RUNNING server and a real
 * S3-compatible store: presigned upload and download, size and signature
 * enforcement, bucket CORS, and object removal on delete, clear, auto-cleanup
 * and destroy.
 *
 * Creates and destroys one room; use a throwaway database and bucket. Set the
 * bucket's CORS first (scripts/bucket-cors.ts http://localhost:3000).
 *
 *   BASE=http://127.0.0.1:3000 DATABASE_URL=postgresql://… node scripts/e2e/files.mjs
 *
 * With the server's S3_* variables set here as well, it also asks the store
 * directly about an upload that was never posted.
 */
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
const U = process.env.BASE ?? "http://127.0.0.1:3000";
const sql = postgres(process.env.DATABASE_URL);
const b64 = (n) => randomBytes(n).toString("base64");
let pass = 0, fail = 0; let ipn = 0;
const ok = (c, name, extra = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${name}${c ? "" : "  " + extra}`); };
const roomId = randomUUID(), deviceId = randomUUID(), token = b64(32);
const req = (method, path, body) => fetch(U + path, { method, headers: { "x-device-id": deviceId, "x-room-token": token, "x-real-ip": `10.2.0.${ipn++ % 250}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
let r = await fetch(U + "/api/rooms", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ roomId, device: { deviceId, deviceType: "computer", publicKey: b64(32), ephemeralPubkey: b64(32), wrapIv: b64(12), wrappedRoomKey: b64(48), authToken: token } }) });
ok(r.status === 200, "create room");

async function upload(bytes) {
  const r = await req("POST", `/api/rooms/${roomId}/blobs`, { size: bytes.length }); const j = await r.json();
  const put = await fetch(j.upload_url, { method: "PUT", body: bytes, headers: { "content-type": "application/octet-stream" } });
  return { ...j, putStatus: put.status, putBody: put.ok ? "" : (await put.text()).slice(0, 200) };
}
async function addFile(bytes) {
  const up = await upload(bytes);
  const r = await req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: up.blob_ref, blob_size: bytes.length, filename_iv: b64(12), filename_ct: b64(24) });
  return { up, msg: await r.json(), status: r.status };
}
// Reserve an upload and post its file message without uploading anything.
async function addEmpty(size) {
  const j = await (await req("POST", `/api/rooms/${roomId}/blobs`, { size })).json();
  return req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: j.blob_ref, blob_size: size, filename_iv: b64(12), filename_ct: b64(24) });
}
// A signed download URL for a blob that is in a message. It stays valid for
// two minutes, so it can be fetched again after the message is gone to see
// whether the object itself was removed.
const urlOf = async (ref) => (await (await req("GET", `/api/rooms/${roomId}/blobs/${ref.split("/")[1]}`)).json()).url;
const exists = async (ref) => { const r = await req("GET", `/api/rooms/${roomId}/blobs/${ref.split("/")[1]}`); if (r.status !== 200) return `route ${r.status}`; const d = await fetch((await r.json()).url); return d.status; };

const data = randomBytes(256 * 1024);
const f1 = await addFile(data);
ok(f1.up.putStatus === 200, "presigned PUT accepted by the S3 server", `${f1.up.putStatus} ${f1.up.putBody}`);
ok(f1.status === 200, "file message stored");
r = await req("GET", `/api/rooms/${roomId}/blobs/${f1.up.blob_ref.split("/")[1]}`); let j = await r.json();
const f1Url = j.url;
const dl = await fetch(f1Url); const got = Buffer.from(await dl.arrayBuffer());
ok(dl.status === 200 && got.equals(data), "presigned GET returns the exact bytes", `${dl.status} len ${got.length}`);

// size is bound into the signature
r = await req("POST", `/api/rooms/${roomId}/blobs`, { size: 1000 }); j = await r.json();
let put = await fetch(j.upload_url, { method: "PUT", body: randomBytes(5000) });
ok(put.status >= 400, "upload of a different size than signed is rejected", String(put.status));
put = await fetch(j.upload_url.replace(/X-Amz-Signature=[0-9a-f]{8}/, "X-Amz-Signature=00000000"), { method: "PUT", body: randomBytes(1000) });
ok(put.status === 403, "tampered signature rejected", String(put.status));

// browser preflight (CORS) as set by scripts/bucket-cors.ts
const pre = await fetch(f1.up.upload_url, { method: "OPTIONS", headers: { origin: "http://localhost:3000", "access-control-request-method": "PUT", "access-control-request-headers": "content-type" } });
ok(pre.status < 300 && pre.headers.get("access-control-allow-origin") === "http://localhost:3000", "CORS preflight allows the site origin", `${pre.status} ${pre.headers.get("access-control-allow-origin")}`);
const preBad = await fetch(f1.up.upload_url, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "PUT" } });
ok(preBad.status >= 400 || preBad.headers.get("access-control-allow-origin") === null, "CORS preflight refuses another origin", `${preBad.status} ${preBad.headers.get("access-control-allow-origin")}`);

// delete single message → object removed, queue drained
r = await req("DELETE", `/api/rooms/${roomId}/messages/${f1.msg.id}`);
ok(r.status === 200, "delete file message");
ok((await sql`select count(*)::int n from pending_blob_deletions where room_id=${roomId}`)[0].n === 0, "blob queue drained after delete");
ok((await exists(f1.up.blob_ref)) === "route 404", "blob no longer served for the room");

// object really gone from the store: the download URL signed above now 404s
ok((await fetch(f1Url)).status === 404, "object is gone from the S3 server");

// an upload that never becomes a message can be given up, which removes it
const stray = await upload(randomBytes(2048));
r = await req("DELETE", `/api/rooms/${roomId}/blobs/${stray.blob_ref.split("/")[1]}`);
ok(stray.putStatus === 200 && r.status === 204, "unposted upload deleted", `${stray.putStatus} ${r.status}`);
r = await req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: stray.blob_ref, blob_size: 2048, filename_iv: b64(12), filename_ct: b64(24) });
ok(r.status === 400, "a given-up upload can't be posted", String(r.status));

// clear → all objects removed
const a = await addFile(randomBytes(4096)), b = await addFile(randomBytes(8192));
const urlA = await urlOf(a.up.blob_ref), urlB = await urlOf(b.up.blob_ref);
await req("DELETE", `/api/rooms/${roomId}/messages`);
ok((await fetch(urlA)).status === 404 && (await fetch(urlB)).status === 404, "clear removed every object");

// auto-cleanup eviction removes the evicted object
await req("PATCH", `/api/rooms/${roomId}`, { autoCleanup: true });
const first = await addFile(randomBytes(2048));
const urlFirst = await urlOf(first.up.blob_ref);
const big = 16 * 1024 * 1024;
for (let i = 0; i < 6; i++) await addEmpty(big);
r = await req("GET", `/api/rooms/${roomId}/messages`); j = await r.json();
ok(!j.messages.some((m) => m.id === first.msg.id), "auto-cleanup evicted the oldest file message");
ok((await fetch(urlFirst)).status === 404, "evicted object removed from the S3 server");

// destroy → objects removed
await req("DELETE", `/api/rooms/${roomId}/messages`);
await req("PATCH", `/api/rooms/${roomId}`, { autoCleanup: false });
const last = await addFile(randomBytes(1024));
const unposted = await upload(randomBytes(1024));
r = await req("GET", `/api/rooms/${roomId}/blobs/${last.up.blob_ref.split("/")[1]}`); const lastUrl = (await r.json()).url;
ok((await fetch(lastUrl)).status === 200, "object present before destroy");
r = await req("DELETE", `/api/rooms/${roomId}`);
ok(r.status === 200 && (await fetch(lastUrl)).status === 404, "destroy removed the room's objects");
// The unposted upload has no download route, so ask the store directly. Needs
// the server's S3_* variables in this script's environment too.
if (process.env.S3_ENDPOINT) {
  const { S3Client, HeadObjectCommand } = await import("@aws-sdk/client-s3");
  const s3 = new S3Client({ region: process.env.S3_REGION ?? "auto", endpoint: process.env.S3_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY } });
  const head = await s3.send(new HeadObjectCommand({ Bucket: process.env.S3_BUCKET, Key: unposted.blob_ref })).then(() => 200, (e) => e.$metadata?.httpStatusCode);
  ok(unposted.putStatus === 200 && head === 404, "destroy removed an upload that was never posted", `${unposted.putStatus} ${head}`);
} else {
  console.log("SKIP  destroy removed an upload that was never posted (S3_* not set for this script)");
}

console.log(`\n${pass} passed, ${fail} failed`); await sql.end(); process.exit(fail ? 1 : 0);
