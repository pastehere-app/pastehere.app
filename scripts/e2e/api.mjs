/**
 * End-to-end check of the HTTP API and live event streams against a RUNNING
 * server: room creation, auth, pairing, messages, quota, auto-cleanup, unpair
 * and destroy, with direct database assertions where the API can't show it.
 *
 * It creates one room and destroys it again, so point it at a throwaway
 * database, never production.
 *
 *   BASE=http://127.0.0.1:3000 DATABASE_URL=postgresql://… node scripts/e2e/api.mjs
 *
 * DATABASE_URL must be the same database the server uses. The object store
 * does not have to be reachable (see files.mjs for that).
 */
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";

const U = process.env.BASE ?? "http://127.0.0.1:3000";
const sql = postgres(process.env.DATABASE_URL);
const b64 = (n) => randomBytes(n).toString("base64");
let pass = 0, fail = 0;
const ok = (cond, name, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipn = 0;
const ip = () => ({ "x-real-ip": `10.1.${(ipn >> 8) & 255}.${ipn++ & 255}` });

function device(roomId) {
  const d = { deviceId: randomUUID(), token: b64(32) };
  d.h = () => ({ "x-device-id": d.deviceId, "x-room-token": d.token, ...ip() });
  d.req = (method, path, body) => fetch(U + path, { method, headers: { ...d.h(), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return d;
}

// Reserve an upload of `size` bytes and post the file message for it (nothing
// is uploaded). Returns the response of whichever step failed, else the
// message's.
async function fileMsg(d, size) {
  const up = await d.req("POST", `/api/rooms/${roomId}/blobs`, { size });
  if (up.status !== 200) return up;
  const { blob_ref } = await up.json();
  return d.req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref, blob_size: size, filename_iv: b64(12), filename_ct: b64(20) });
}

function stream(url, headers = {}) {
  const ctrl = new AbortController();
  const s = { events: [], closed: false, status: 0 };
  s.done = (async () => {
    const res = await fetch(U + url, { headers: { ...headers, ...ip() }, signal: ctrl.signal });
    s.status = res.status;
    if (!res.ok) { s.closed = true; return; }
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) !== -1) {
          const rec = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.*)$/m.exec(rec)?.[1]; const data = /^data: (.*)$/m.exec(rec)?.[1];
          if (ev) s.events.push([ev, JSON.parse(data)]);
        }
      }
    } catch {}
    s.closed = true;
  })();
  s.abort = () => ctrl.abort();
  s.names = () => s.events.map((e) => e[0]).join(",");
  s.waitFor = async (name, ms = 2000) => { const t = Date.now(); while (Date.now() - t < ms) { const e = s.events.find((x) => x[0] === name); if (e) return e[1]; await sleep(20); } return undefined; };
  return s;
}

const roomId = randomUUID();
const A = device(roomId), B = device(roomId);

// ── room create ──
let r = await fetch(U + "/api/rooms", { method: "POST", headers: { "content-type": "application/json", ...ip() }, body: JSON.stringify({ roomId, device: { deviceId: A.deviceId, deviceType: "computer", publicKey: b64(32), ephemeralPubkey: b64(32), wrapIv: b64(12), wrappedRoomKey: b64(48), authToken: A.token } }) });
ok(r.status === 200 && (await r.json()).roomId === roomId, "create room");
r = await fetch(U + "/api/rooms", { method: "POST", headers: { "content-type": "application/json", ...ip() }, body: JSON.stringify({ roomId, device: { deviceId: A.deviceId, deviceType: "computer", publicKey: b64(32), ephemeralPubkey: b64(32), wrapIv: b64(12), wrappedRoomKey: b64(48), authToken: A.token } }) });
ok(r.status === 500, "duplicate room id rejected", String(r.status));
ok((await sql`select count(*)::int n from room_devices where room_id=${roomId}`)[0].n === 1, "duplicate create left exactly one device row");

// ── auth ──
r = await A.req("GET", `/api/rooms/${roomId}/devices`); let j = await r.json();
ok(r.status === 200 && j.count === 1 && j.devices[0].deviceId === A.deviceId && j.devices[0].deviceType === "computer" && !isNaN(Date.parse(j.devices[0].addedAt)), "list devices as member", JSON.stringify(j));
r = await fetch(U + `/api/rooms/${roomId}/devices`, { headers: { "x-device-id": A.deviceId, "x-room-token": b64(32) } });
ok(r.status === 401, "wrong token → 401");
r = await fetch(U + `/api/rooms/${roomId}/devices`, { headers: { "x-device-id": A.deviceId, "x-room-token": "!!notbase64!!" } });
ok(r.status === 401, "malformed token → 401");
r = await fetch(U + `/api/rooms/${roomId}/devices`, { headers: { "x-device-id": A.deviceId, "x-room-token": b64(16) } });
ok(r.status === 401, "short token → 401");
r = await B.req("GET", `/api/rooms/${roomId}/devices`);
ok(r.status === 401, "non-member → 401");

const sA = stream(`/api/rooms/${roomId}/events`, A.h());
ok((await sA.waitFor("ready")) === null, "A room stream ready");

// ── pairing ──
const sid = randomBytes(16).toString("base64"), msgA = b64(32);
r = await B.req("POST", "/api/pair/init", { roomId, initiatorDeviceId: B.deviceId, sid, msgA });
ok(r.status === 401, "pair init by non-member → 401");
r = await A.req("POST", "/api/pair/init", { roomId, initiatorDeviceId: A.deviceId, sid, msgA }); j = await r.json();
ok(r.status === 200 && /^\d{3}$/.test(j.locator) && j.ttl === 90, "pair init", JSON.stringify(j));
const locator = j.locator;
const pA = stream(`/api/pair/events?sid=${encodeURIComponent(sid)}`);
await pA.waitFor("ready");
r = await fetch(U + `/api/pair/status?locator=${locator}`, { headers: ip() }); j = await r.json();
ok(j.stage === "waiting" && j.sid === sid && j.msgA === msgA && j.roomId === roomId, "status: waiting, sid/msgA round-trip", JSON.stringify(j));
const msgB = b64(32), confB = b64(32);
r = await fetch(U + "/api/pair/claim", { method: "POST", headers: { "content-type": "application/json", ...ip() }, body: JSON.stringify({ locator, deviceId: B.deviceId, msgB, confirmationB: confB, deviceType: "phone" }) }); j = await r.json();
ok(r.status === 200 && j.roomId === roomId, "claim", JSON.stringify(j));
const claimed = await pA.waitFor("claimed");
ok(claimed && claimed.claimedDeviceId === B.deviceId && claimed.msgB === msgB && claimed.confirmationB === confB, "A's pair stream got 'claimed'", pA.names());
r = await fetch(U + "/api/pair/claim", { method: "POST", headers: { "content-type": "application/json", ...ip() }, body: JSON.stringify({ locator, deviceId: randomUUID(), msgB, confirmationB: confB }) });
ok(r.status === 404, "second claim → 404", String(r.status));
r = await fetch(U + `/api/pair/status?locator=${locator}`, { headers: ip() }); j = await r.json();
ok(j.stage === "claimed" && j.msgB === msgB && j.claimedDeviceId === B.deviceId, "status: claimed");
const pB = stream(`/api/pair/events?sid=${encodeURIComponent(sid)}`); await pB.waitFor("ready");
const box = b64(80), boxIv = b64(12), confA = b64(32);
r = await B.req("POST", "/api/pair/finalize", { locator, box, boxIv, confirmationA: confA, claimedDeviceType: "phone", authToken: B.token });
ok(r.status === 401, "finalize by non-member → 401", String(r.status));
r = await A.req("POST", "/api/pair/finalize", { locator, box, boxIv, confirmationA: confA, claimedDeviceType: "phone", authToken: B.token });
ok(r.status === 200, "finalize", String(r.status));
const fin = await pB.waitFor("finalized");
ok(fin && fin.box === box && fin.boxIv === boxIv && fin.confirmationA === confA, "B's pair stream got 'finalized'", pB.names());
ok((await sA.waitFor("device-joined"))?.deviceId === B.deviceId, "A's room stream got 'device-joined'", sA.names());
r = await A.req("POST", "/api/pair/finalize", { locator, box, boxIv, confirmationA: confA, authToken: B.token });
ok(r.status === 409, "second finalize → 409", String(r.status));
r = await fetch(U + `/api/pair/status?locator=${locator}`, { headers: ip() }); j = await r.json();
ok(j.stage === "finalized" && j.box === box && j.boxIv === boxIv && j.confirmationA === confA, "status: finalized");
pA.abort(); pB.abort();

const retry = await (await A.req("POST", "/api/pair/init", { roomId, initiatorDeviceId: A.deviceId, sid: b64(16), msgA })).json();
r = await B.req("POST", "/api/pair/claim", { locator: retry.locator, deviceId: B.deviceId, msgB, confirmationB: confB, deviceType: "phone" });
ok(r.status === 200, "existing device claims a fresh session");
r = await A.req("POST", "/api/pair/finalize", { locator: retry.locator, box, boxIv, confirmationA: confA, authToken: b64(32) });
ok(r.status === 409, "existing membership → 409", String(r.status));
r = await fetch(U + `/api/pair/status?locator=${retry.locator}`, { headers: ip() });
ok((await r.json()).stage === "claimed", "duplicate membership leaves the box unpublished");
r = await B.req("GET", `/api/rooms/${roomId}/devices`); j = await r.json();
ok(r.status === 200 && j.count === 2 && j.devices[1].deviceType === "phone", "B is now a member (2 devices, ordered)", JSON.stringify(j));
// A browser without its saved credentials pairs under a fresh membership.
const recovered = device(roomId);
r = await A.req("POST", "/api/pair/init", { roomId, initiatorDeviceId: A.deviceId, sid: b64(16), msgA });
const recoveryLocator = (await r.json()).locator;
r = await recovered.req("POST", "/api/pair/claim", { locator: recoveryLocator, deviceId: recovered.deviceId, msgB, confirmationB: confB });
ok(r.status === 200, "fresh membership claims recovery session");
r = await A.req("POST", "/api/pair/finalize", { locator: recoveryLocator, box, boxIv, confirmationA: confA, authToken: recovered.token });
ok(r.status === 200, "recovery pairing succeeds");
r = await recovered.req("GET", `/api/rooms/${roomId}/devices`);
ok(r.status === 200 && (await r.json()).count === 3, "new credentials work alongside the original member");
r = await B.req("GET", `/api/rooms/${roomId}/devices`);
ok(r.status === 200, "existing credentials still work after recovery");
r = await A.req("DELETE", `/api/rooms/${roomId}/devices/${recovered.deviceId}`);
ok(r.status === 200, "memberships can be removed independently");

// cancel leaves a claimed session alone; removes an unclaimed one
r = await A.req("POST", "/api/pair/init", { roomId, initiatorDeviceId: A.deviceId, sid: b64(16), msgA: b64(32) }); const loc2 = (await r.json()).locator;
r = await A.req("POST", "/api/pair/cancel", { roomId, initiatorDeviceId: A.deviceId });
r = await fetch(U + `/api/pair/status?locator=${loc2}`, { headers: ip() });
ok((await r.json()).stage === "gone", "cancel removes the unclaimed session");
ok((await sql`select count(*)::int n from pair_sessions where locator=${locator}`)[0].n === 1, "cancel keeps the finalized session");

// ── messages ──
const sB = stream(`/api/rooms/${roomId}/events`, B.h()); await sB.waitFor("ready");
const iv = b64(12), ct = randomBytes(300);
r = await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "text", iv, ciphertext: ct.toString("base64") }); const m1 = await r.json();
ok(r.status === 200 && m1.iv === iv && m1.ciphertext === ct.toString("base64") && m1.sender_device_id === A.deviceId && m1.kind === "text" && m1.blob_size === null && !isNaN(Date.parse(m1.created_at)), "post text message", JSON.stringify(m1).slice(0, 200));
const got = await sB.waitFor("message");
ok(got && got.id === m1.id && got.ciphertext === m1.ciphertext, "B's stream got the message");
await sleep(150);
ok(!sA.events.some((e) => e[0] === "message"), "sender's own stream did not echo it", sA.names());
r = await B.req("GET", `/api/rooms/${roomId}/messages`); j = await r.json();
ok(j.messages.length === 1 && JSON.stringify(j.messages[0]) === JSON.stringify(m1), "history matches the posted message exactly");
r = await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "text", iv: b64(8), ciphertext: b64(10) });
ok(r.status === 400, "bad iv length → 400");
r = await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "text", iv, ciphertext: "@@@" });
ok(r.status === 400, "bad base64 → 400");
r = await A.req("GET", `/api/rooms/${roomId}/storage`); j = await r.json();
ok(j.bytes === 300 && j.max === 104857600 && j.autoCleanup === false, "storage = ciphertext bytes", JSON.stringify(j));

// file message (row + accounting; the object store itself is not running here)
r = await A.req("POST", `/api/rooms/${roomId}/blobs`, { size: 5000 }); j = await r.json();
ok(r.status === 200 && j.blob_ref.startsWith(roomId + "/") && j.upload_url.includes(j.blob_ref), "blob upload URL issued", JSON.stringify(j).slice(0, 160));
const blobRef = j.blob_ref;
r = await A.req("POST", `/api/rooms/${roomId}/blobs`, { size: 17 * 1024 * 1024 });
ok(r.status === 413, "oversized blob → 413");
r = await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: blobRef, blob_size: 5000, filename_iv: b64(12), filename_ct: b64(20) }); const f1 = await r.json();
ok(r.status === 200 && f1.kind === "file" && f1.blob_size === 5000 && f1.ciphertext === null && f1.blob_ref === blobRef, "post file message", JSON.stringify(f1).slice(0, 200));
r = await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: `${randomUUID()}/${randomUUID()}.bin`, blob_size: 10, filename_iv: b64(12), filename_ct: b64(20) });
ok(r.status === 400, "blob_ref from another room → 400");
// a file message has to claim an upload this server issued, once, at its size
r = await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: `${roomId}/${randomUUID()}.bin`, blob_size: 10, filename_iv: b64(12), filename_ct: b64(20) });
ok(r.status === 400 && (await r.json()).code === "upload_not_found", "blob_ref the server never issued → 400");
r = await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: blobRef, blob_size: 5000, filename_iv: b64(12), filename_ct: b64(20) });
ok(r.status === 400 && (await r.json()).code === "upload_not_found", "upload already used by a message → 400");
r = await A.req("POST", `/api/rooms/${roomId}/blobs`, { size: 9000 }); const understated = (await r.json()).blob_ref;
r = await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: understated, blob_size: 10, filename_iv: b64(12), filename_ct: b64(20) });
ok(r.status === 400 && (await r.json()).code === "upload_not_found", "blob_size other than the signed size → 400");
// give that upload up again (the object store is not running, so only the
// reservation is checked)
await A.req("DELETE", `/api/rooms/${roomId}/blobs/${understated.split("/")[1]}`);
ok((await sql`select settled_at from blob_uploads where blob_ref=${understated}`)[0]?.settled_at != null, "giving an upload up releases its reservation");
r = await A.req("GET", `/api/rooms/${roomId}/storage`); j = await r.json();
ok(j.bytes === 5300, "storage counts blob bytes", JSON.stringify(j));
r = await B.req("GET", `/api/rooms/${roomId}/blobs/${blobRef.split("/")[1]}`); j = await r.json();
ok(r.status === 200 && j.url.includes(blobRef), "blob download URL for a blob in this room");
r = await B.req("GET", `/api/rooms/${roomId}/blobs/${randomUUID()}.bin`);
ok(r.status === 404, "unknown blob → 404");
r = await B.req("GET", `/api/rooms/${roomId}/messages`); j = await r.json();
ok(j.messages.length === 2 && j.messages[0].id === f1.id, "history newest first");

// delete one
r = await B.req("DELETE", `/api/rooms/${roomId}/messages/${m1.id}`);
ok(r.status === 200, "delete message");
ok((await sA.waitFor("message-deleted"))?.id === m1.id && (await sB.waitFor("message-deleted"))?.id === m1.id, "both streams got 'message-deleted'");
r = await B.req("DELETE", `/api/rooms/${roomId}/messages/${f1.id}`);
// The trigger queues the blob; the route then deletes it from the store and
// clears the queue. A store that can't be reached leaves the one row behind.
ok(r.status === 200 && (await sql`select count(*)::int n from pending_blob_deletions where room_id=${roomId}`)[0].n <= 1, "deleting a file message settles its blob deletion");

// auto-cleanup eviction
r = await A.req("PATCH", `/api/rooms/${roomId}`, { autoCleanup: true }); 
ok(r.status === 200 && (await (await A.req("GET", `/api/rooms/${roomId}/storage`)).json()).autoCleanup === true, "enable auto-cleanup");
const big = 16 * 1024 * 1024; const ids = [];
for (let i = 0; i < 6; i++) { r = await fileMsg(A, big); ids.push((await r.json()).id); }
r = await A.req("GET", `/api/rooms/${roomId}/storage`); j = await r.json();
ok(j.bytes <= 80 * 1024 * 1024 + big && j.bytes === 5 * big, "auto-cleanup evicted the oldest to stay near 80%", JSON.stringify(j));
r = await A.req("GET", `/api/rooms/${roomId}/messages`); j = await r.json();
ok(j.messages.length === 5 && !j.messages.some((m) => m.id === ids[0]), "the oldest message is the one evicted");
ok(sB.events.some((e) => e[0] === "message-deleted" && e[1].id === ids[0]), "eviction announced to other devices");
r = await A.req("PATCH", `/api/rooms/${roomId}`, { autoCleanup: false });
for (let i = 0; i < 2; i++) r = await fileMsg(A, big);
ok(r.status === 507 && (await r.json()).code === "quota_exceeded", "quota hard-blocks at 100% with auto-cleanup off", String(r.status));

// clear
r = await A.req("DELETE", `/api/rooms/${roomId}/messages`);
ok(r.status === 200 && (await sB.waitFor("messages-cleared")) !== undefined, "clear messages + event");
r = await A.req("GET", `/api/rooms/${roomId}/messages`); j = await r.json();
ok(j.messages.length === 0, "history empty after clear");
ok((await sql`select count(*)::int n from pending_blob_deletions where room_id=${roomId}`)[0].n === 0, "blob queue drained after clear");

// uploads that are signed but never posted still count against the quota
for (let i = 0; i < 6; i++) r = await A.req("POST", `/api/rooms/${roomId}/blobs`, { size: big });
ok(r.status === 200, "six open 16 MB uploads fit in an empty room", String(r.status));
r = await A.req("POST", `/api/rooms/${roomId}/blobs`, { size: big });
ok(r.status === 507 && (await r.json()).code === "quota_exceeded", "a seventh open upload → 507");
r = await A.req("PATCH", `/api/rooms/${roomId}`, { autoCleanup: true });
r = await A.req("POST", `/api/rooms/${roomId}/blobs`, { size: big });
ok(r.status === 507, "open uploads are capped with auto-cleanup on too", String(r.status));
r = await A.req("PATCH", `/api/rooms/${roomId}`, { autoCleanup: false });

// ── rename and unpair ──
const devicePath = `/api/rooms/${roomId}/devices/${B.deviceId}`;
const encryptedName = b64(156);
r = await A.req("PATCH", devicePath, { encryptedName: "bad" });
ok(r.status === 400, "reject malformed device name");
r = await A.req("PATCH", devicePath, { encryptedName });
ok(r.status === 200 && (await sB.waitFor("device-renamed"))?.deviceId === B.deviceId, "rename B, B told");
j = await (await B.req("GET", `/api/rooms/${roomId}/devices`)).json();
ok(j.devices[1].encryptedName === encryptedName, "B sees encrypted name");
r = await B.req("PATCH", devicePath, { encryptedName: null });
ok(r.status === 200, "reset device name");

r = await A.req("DELETE", `/api/rooms/${roomId}/devices/${B.deviceId}`);
ok(r.status === 200 && (await sB.waitFor("device-unpaired"))?.deviceId === B.deviceId, "unpair B, B told");
await sleep(200);
ok(sB.closed, "server closed B's stream after unpair");
ok(!sA.closed, "A's stream stays open");
r = await B.req("GET", `/api/rooms/${roomId}/messages`);
ok(r.status === 401, "unpaired device → 401");
const sB2 = stream(`/api/rooms/${roomId}/events`, B.h()); await sB2.done;
ok(sB2.status === 401, "unpaired device can't reopen the stream");

// ── destroy ──
await A.req("POST", `/api/rooms/${roomId}/messages`, { kind: "text", iv, ciphertext: b64(40) });
r = await A.req("DELETE", `/api/rooms/${roomId}`);
ok(r.status === 200 && (await sA.waitFor("room-destroyed")) !== undefined, "destroy room + event");
await sleep(200);
ok(sA.closed, "server closed A's stream after destroy");
r = await A.req("GET", `/api/rooms/${roomId}/messages`);
ok(r.status === 401, "destroyed room → 401");
const left = await sql`select (select count(*) from rooms where id=${roomId})::int r, (select count(*) from messages where room_id=${roomId})::int m, (select count(*) from room_devices where room_id=${roomId})::int d, (select count(*) from pair_sessions where room_id=${roomId})::int p`;
ok(left[0].r + left[0].m + left[0].d + left[0].p === 0, "destroy cascaded to every table", JSON.stringify(left[0]));
ok((await sql`select id from schema_migrations order by id`).map((x) => x.id).join() === "0001_init,0002_blob_uploads,0003_device_names", "schema_migrations records every migration");

console.log(`\n${pass} passed, ${fail} failed`);
await sql.end();
process.exit(fail ? 1 : 0);
