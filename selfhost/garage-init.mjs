/**
 * Prepares the bundled Garage file store, through its admin API, so the app
 * can use it: gives the single node its storage role, imports the app's access
 * key and creates the bucket the key may use. Run by the `garage-init` service
 * in compose.yml before the app starts, on every start; each step is skipped
 * when already done, so it is safe to run again.
 *
 * Plain Node with no dependencies: it runs in the app's own image.
 *
 * Environment:
 *   GARAGE_ADMIN_URL      admin API, e.g. http://garage:3903
 *   GARAGE_ADMIN_TOKEN    the token Garage was started with
 *   S3_ACCESS_KEY_ID      GK followed by 24 hex digits
 *   S3_SECRET_ACCESS_KEY  64 hex digits
 *   S3_BUCKET             bucket name
 *   GARAGE_CAPACITY_GB    capacity announced for the node (default 100). With
 *                         one node it only has to be non-zero; it does not
 *                         limit what can be stored.
 */
const admin = process.env.GARAGE_ADMIN_URL ?? "http://garage:3903";
const token = need("GARAGE_ADMIN_TOKEN");
const keyId = need("S3_ACCESS_KEY_ID");
const secret = need("S3_SECRET_ACCESS_KEY");
const bucket = need("S3_BUCKET");
const capacityGb = Number(process.env.GARAGE_CAPACITY_GB || 100);

function need(name) {
  const v = process.env[name];
  if (!v) fail(`${name} is not set`);
  return v;
}

function fail(message) {
  console.error(`garage-init: ${message}`);
  process.exit(1);
}

if (!/^GK[0-9a-f]{24}$/.test(keyId)) {
  fail("S3_ACCESS_KEY_ID must be GK followed by 24 lowercase hex digits for the bundled store; selfhost/configure.sh makes one");
}
if (!/^[0-9a-f]{64}$/.test(secret)) {
  fail("S3_SECRET_ACCESS_KEY must be 64 lowercase hex digits for the bundled store; selfhost/configure.sh makes one");
}
if (!Number.isFinite(capacityGb) || capacityGb <= 0) fail("GARAGE_CAPACITY_GB must be a positive number");

/** Calls an admin endpoint. Returns null for a 404, throws for other errors. */
async function api(endpoint, { query, body } = {}) {
  const url = new URL(`/v2/${endpoint}`, admin);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 404) return null;
  const text = await res.text();
  if (!res.ok) throw new Error(`${endpoint}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

// Garage may still be starting.
const deadline = Date.now() + 60_000;
let status;
for (;;) {
  try {
    status = await api("GetClusterStatus");
    break;
  } catch (e) {
    if (Date.now() > deadline) fail(`Garage did not answer at ${admin}: ${e.message}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// 1. Storage role for the node. A new node has none, and stores nothing until
// it gets one.
if (status.nodes.length !== 1) {
  fail(`expected one Garage node, found ${status.nodes.length}; a multi-node cluster is set up by hand`);
}
const node = status.nodes[0];
if (!node.role) {
  const layout = await api("GetClusterLayout");
  if (!layout.stagedRoleChanges.some((c) => c.id === node.id)) {
    await api("UpdateClusterLayout", {
      body: {
        roles: [{ id: node.id, zone: "local", capacity: Math.round(capacityGb * 1e9), tags: [] }],
      },
    });
  }
  await api("ApplyClusterLayout", { body: { version: layout.version + 1 } });
  console.log("garage-init: node layout applied");
}

// 2. The app's access key.
if (!(await api("GetKeyInfo", { query: { id: keyId } }))) {
  await api("ImportKey", {
    body: { accessKeyId: keyId, secretAccessKey: secret, name: "pastehere" },
  });
  console.log("garage-init: access key imported");
}

// 3. The bucket, and the key's access to it.
let info = await api("GetBucketInfo", { query: { globalAlias: bucket } });
if (!info) {
  info = await api("CreateBucket", { body: { globalAlias: bucket } });
  console.log(`garage-init: bucket ${bucket} created`);
}
await api("AllowBucketKey", {
  body: {
    bucketId: info.id,
    accessKeyId: keyId,
    permissions: { read: true, write: true, owner: true },
  },
});

console.log("garage-init: ready");
