// Vector + roundtrip test for the SHIPPED CPace module.
// Run: bun test lib/crypto/pake.test.ts
import { expect, test } from "bun:test";
import { ristretto255 } from "@noble/curves/ed25519.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import {
  _internal,
  cpaceStart,
  cpaceDeriveISK,
  cpaceKeys,
  confirmTag,
  ctEqual,
  sealRoomKey,
  openRoomKey,
  randomSid,
} from "./pake";

const Point = ristretto255.Point;
let failures = 0;
function check(name: string, got: string, want: string) {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) console.log(`   got  ${got}\n   want ${want}`);
}
function ok(name: string, cond: boolean) {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
}
function scalarLE(hex: string): bigint {
  const b = hexToBytes(hex);
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]);
  return n;
}

// ── Official CFRG vector: G_Ristretto255 / SHA-512 ──────────────────────────
const V = {
  PRS: "Password",
  CI: "6f630b425f726573706f6e6465720b415f696e69746961746f72",
  sid: "7e4b4791d6a8ef019b936c79fb7f2c57",
  g: "a6fc82c3b8968fbb2e06fee81ca858586dea50d248f0c7ca6a18b0902a30b36b",
  ya: "da3d23700a9e5699258aef94dc060dfda5ebb61f02a5ea77fad53f4ff0976d08",
  Ya: "d40fb265a7abeaee7939d91a585fe59f7053f982c296ec413c624c669308f87a",
  yb: "d2316b454718c35362d83d69df6320f38578ed5984651435e2949762d900b80d",
  Yb: "08bcf6e9777a9c313a3db6daa510f2d398403319c2341bd506a92e672eb7e307",
  K: "e22b1ef7788f661478f3cddd4c600774fc0f41e6b711569190ff88fa0e607e09",
  ISK:
    "4c5469a16b2364c4b944ebc1a79e51d1674ad47db26e8718154f59faebfaa52d8346f30aa58377117eb20d527f2cbc5c76381f7fd372e89df8239f87f2e02ed1",
};

async function main() {
  const sid = hexToBytes(V.sid);

  // NOTE: the vector's CI ("oc"/"A_initiator"/"B_responder") differs from
  // pastehere's fixed CI, so we exercise the generator math directly via the
  // documented hash output rather than re-deriving CI here.
  // Instead, validate the full chain using the vector's own generator point.
  const g = Point.fromBytes(hexToBytes(V.g));

  const ya = scalarLE(V.ya);
  const yb = scalarLE(V.yb);
  check("Ya = g*ya", bytesToHex(g.multiply(ya).toBytes()), V.Ya);
  check("Yb = g*yb", bytesToHex(g.multiply(yb).toBytes()), V.Yb);

  // K and ISK through the shipped cpaceDeriveISK (vector uses ADa/ADb).
  const iskA = cpaceDeriveISK({
    scalar: ya,
    peerY: hexToBytes(V.Yb),
    sid,
    initiatorY: hexToBytes(V.Ya),
    responderY: hexToBytes(V.Yb),
    adInitiator: new TextEncoder().encode("ADa"),
    adResponder: new TextEncoder().encode("ADb"),
  });
  check("ISK (shipped cpaceDeriveISK)", bytesToHex(iskA), V.ISK);

  // Generator-string construction sanity: pastehere's own generator for a
  // 6-digit code must be a valid ristretto point and stable.
  const g1 = _internal.deriveGenerator("123456", sid);
  const g2 = _internal.deriveGenerator("123456", sid);
  ok("deriveGenerator deterministic", bytesToHex(g1.toBytes()) === bytesToHex(g2.toBytes()));
  ok("deriveGenerator differs by code",
    bytesToHex(_internal.deriveGenerator("000000", sid).toBytes()) !==
    bytesToHex(g1.toBytes()));

  // ── End-to-end roundtrip: same code → same keys → roomKey transports ──────
  const code = "428193";
  const s = randomSid();
  const A = cpaceStart(code, s);
  const B = cpaceStart(code, s);
  const iskAe = cpaceDeriveISK({ scalar: A.scalar, peerY: B.Y, sid: s, initiatorY: A.Y, responderY: B.Y });
  const iskBe = cpaceDeriveISK({ scalar: B.scalar, peerY: A.Y, sid: s, initiatorY: A.Y, responderY: B.Y });
  ok("roundtrip: A and B derive same ISK", bytesToHex(iskAe) === bytesToHex(iskBe));

  const kA = cpaceKeys(iskAe);
  const kB = cpaceKeys(iskBe);
  // B confirms to A, A confirms to B.
  ok("confirm responder verifies", ctEqual(confirmTag(kA.macKey, "responder"), confirmTag(kB.macKey, "responder")));
  ok("confirm initiator verifies", ctEqual(confirmTag(kB.macKey, "initiator"), confirmTag(kA.macKey, "initiator")));

  const roomKey = crypto.getRandomValues(new Uint8Array(32));
  const sealed = await sealRoomKey(kA.encKey, s, roomKey);
  const opened = await openRoomKey(kB.encKey, s, sealed.iv, sealed.box);
  ok("roomKey transports A→B", bytesToHex(opened) === bytesToHex(roomKey));

  // ── Wrong code on B → different ISK → confirmation MUST fail ──────────────
  const Bwrong = cpaceStart("999999", s);
  const iskAw = cpaceDeriveISK({ scalar: A.scalar, peerY: Bwrong.Y, sid: s, initiatorY: A.Y, responderY: Bwrong.Y });
  const iskBw = cpaceDeriveISK({ scalar: Bwrong.scalar, peerY: A.Y, sid: s, initiatorY: A.Y, responderY: Bwrong.Y });
  const kAw = cpaceKeys(iskAw);
  const kBw = cpaceKeys(iskBw);
  ok("wrong code → confirmation REJECTS (MITM/typo detected)",
    !ctEqual(confirmTag(kAw.macKey, "responder"), confirmTag(kBw.macKey, "responder")));

}

// One test around the checks above; each prints its own PASS/FAIL line. It
// must not call process.exit: that would end `bun test` before the other test
// files run.
test("CPace vectors and roundtrip", async () => {
  await main();
  expect(failures).toBe(0);
});
