/**
 * Checks run by compose-smoke.sh against the full stack, through Caddy: the
 * app answers, a file uploaded with a signed URL lands in the bundled Garage
 * and comes back byte for byte, and destroying the room removes it.
 *
 * Signed URLs name the public domain (https://DOMAIN/…). There is no DNS or
 * TLS for it here, so each one is sent to BASE with that name in the Host
 * header, which is what the signature covers.
 */
import { request } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";

const BASE = process.env.BASE;
const DOMAIN = process.env.DOMAIN;
let pass = 0, fail = 0;
const ok = (c, name, extra = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${name}${c ? "" : "  " + extra}`); };
const b64 = (n) => randomBytes(n).toString("base64");

/** HTTP to Caddy with Host set to the public domain. */
function send(method, url, { headers = {}, body } = {}) {
  const u = new URL(url);
  const base = new URL(BASE);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: base.hostname, port: base.port, method, path: u.pathname + u.search, headers: { host: DOMAIN, ...headers, ...(body ? { "content-length": body.length } : {}) } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
const json = (r) => JSON.parse(r.body.toString());

const roomId = randomUUID(), deviceId = randomUUID(), token = b64(32);
const auth = { "x-device-id": deviceId, "x-room-token": token, "content-type": "application/json" };
const api = (method, path, body) => send(method, BASE + path, { headers: auth, body: body ? Buffer.from(JSON.stringify(body)) : undefined });

let r = await send("GET", BASE + "/api/health");
ok(r.status === 200, "health through Caddy", String(r.status));

r = await send("GET", BASE + "/");
const csp = r.headers["content-security-policy"] ?? "";
ok(r.status === 200 && csp.includes(`connect-src 'self' https://${DOMAIN}`), "home page, CSP allows the store on the site's own domain", `${r.status} ${csp.match(/connect-src[^;]*/)?.[0]}`);

r = await send("POST", BASE + "/api/rooms", { headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ roomId, device: { deviceId, deviceType: "computer", publicKey: b64(32), ephemeralPubkey: b64(32), wrapIv: b64(12), wrappedRoomKey: b64(48), authToken: token } })) });
ok(r.status === 200, "create room", String(r.status));

const data = randomBytes(3 * 1024 * 1024 + 7);
r = await api("POST", `/api/rooms/${roomId}/blobs`, { size: data.length });
const up = json(r);
ok(r.status === 200 && up.upload_url.startsWith(`https://${DOMAIN}/pastehere-files/${roomId}/`), "upload URL points at the site's own domain", `${r.status} ${up.upload_url}`);

r = await send("PUT", up.upload_url, { body: data });
ok(r.status === 200, "3 MB upload through Caddy into Garage", `${r.status} ${r.body.toString().slice(0, 200)}`);

// A small body: Garage rejects a bad signature as soon as it has the headers
// and closes the connection, so with a large body Caddy may still be sending
// and answer 502 instead of passing Garage's 403 on. Refused either way, but
// only the small body makes the status certain.
r = await send("PUT", up.upload_url.replace("X-Amz-Signature=", "X-Amz-Signature=0"), { body: randomBytes(16) });
ok(r.status === 403, "upload with a broken signature refused", String(r.status));

r = await send("GET", `${BASE}/pastehere-files/${up.blob_ref}`);
ok(r.status === 403, "unsigned download refused", String(r.status));

r = await api("POST", `/api/rooms/${roomId}/messages`, { kind: "file", iv: b64(12), blob_ref: up.blob_ref, blob_size: data.length, filename_iv: b64(12), filename_ct: b64(24) });
ok(r.status === 200, "file message stored", String(r.status));

r = await api("GET", `/api/rooms/${roomId}/blobs/${up.blob_ref.split("/")[1]}`);
const dlUrl = json(r).url;
r = await send("GET", dlUrl);
ok(r.status === 200 && r.body.equals(data), "download returns the exact bytes", `${r.status} ${r.body.length}`);

r = await api("DELETE", `/api/rooms/${roomId}`);
ok(r.status === 200, "destroy room", String(r.status));
r = await send("GET", dlUrl);
ok(r.status === 404, "file gone from Garage after destroy", String(r.status));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
