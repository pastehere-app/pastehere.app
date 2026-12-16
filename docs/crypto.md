# Cryptography

How pastehere encrypts content, pairs devices and authorizes requests. This
describes the code as it is; file references point at the implementation.

The design assumes the server is an **untrusted relay**: it stores and forwards
bytes and may read, drop, replay or forge anything it handles. It must never be
able to read content or obtain a room key.

The implementation has not been independently audited.

## 1. Entities

- **Room**: identified by a public `roomId` (UUID, visible in the URL). Has
  exactly one secret `roomKey`.
- **Device**: one browser profile. Holds a device identity and, for each room it
  belongs to, the `roomKey` and an `authToken`.
- **Pairing session**: a short-lived server record through which an existing
  device hands the `roomKey` to a new one.
- **Server**: stores ciphertext and membership, relays pairing messages and
  live events.

## 2. Keys and secrets

| Name | What it is | Lifetime | Where it lives |
|---|---|---|---|
| `roomKey` | 32 random bytes, used as an AES-256-GCM key | Until the room is destroyed | IndexedDB on each member device, encrypted under that device's KEK |
| Device KEK | Non-extractable AES-256-GCM `CryptoKey` | Life of the browser profile | IndexedDB (as a `CryptoKey` object, not bytes) |
| Device identity | UUID `deviceId` and an X25519 key pair | Life of the browser profile | IndexedDB; the private key is encrypted under the KEK |
| `authToken` | 32 random bytes, one per device per room | Until the device is unpaired | IndexedDB on the device, and on the server |
| Pairing code | 3-digit locator and 6-digit secret | 90 seconds, one use | On screen; only the locator reaches the server |
| Transport keys | `macKey` and `encKey` from the pairing handshake | One pairing session | Memory only, on the two pairing devices |

`roomKey` is generated as raw bytes because it has to be exported during
pairing. At rest it is encrypted under the device KEK, and for every use it is
imported as a non-extractable `CryptoKey` (`lib/crypto/roomkey.ts`).

## 3. Room creation

The first device generates `roomId`, `roomKey` and its own `authToken` locally,
stores the key and token, and registers the room:

```
POST /api/rooms { roomId, device: { deviceId, deviceType, publicKey,
                                    ephemeralPubkey, wrapIv, wrappedRoomKey,
                                    authToken } }
```

The server learns the `roomId`, the device's public key and the `authToken`.
`wrappedRoomKey` is the room key wrapped to the creator's own X25519 public key
(ephemeral-static ECDH, HKDF-SHA-256, AES-256-GCM; `lib/crypto/wrap.ts`). The
server cannot unwrap it, and nothing reads it back today; pairing does not use
it.

## 4. Content encryption

Everything is encrypted on the device with AES-256-GCM under `roomKey`
(`lib/crypto/aes.ts`, `lib/crypto/file.ts`):

- **IV**: 96 random bits, fresh for every encryption.
- **Associated data**: the UTF-8 `roomId`, so ciphertext cannot be replayed into
  another room.
- **Text**: one ciphertext per message, stored in the database.
- **Files**: the bytes are one ciphertext, uploaded to the blob store through a
  short-lived presigned URL. The name and MIME type are a second ciphertext
  (JSON `{ name, mime }`, its own IV) stored with the message.

Files are encrypted in one piece, so a file is held in memory while it is
encrypted or decrypted. The server caps a file at 16 MB of ciphertext and a
room at 100 MB.

### Native sharing

The outgoing share button passes plaintext to the operating system via the
Web Share API. For files the browser fetches ciphertext and decrypts it
locally first. If another tap is needed, the card keeps the prepared file in
memory for up to a minute. The selected destination can read and retain the
shared content. Room keys and authentication tokens are never attached.

Incoming Android shares use a separately paired WebView. A manifest share
target could send plaintext to the server if a service worker failed to
intercept the request. Instead, the Android activity receives the intent
locally and exposes a message listener only to the configured HTTPS origin's
main frame. As with the browser client, the code served by that origin must
be trusted. The preview requests text and file names. On confirmation, the
client reads file bytes in chunks and uses the existing encryption and
upload paths. No share payload is placed in a navigation URL or staged in
a server endpoint. The receiver does not persist a pending queue.

## 5. Pairing

Pairing moves `roomKey` from a member device **A** to a new device **B** using
**CPace**, a balanced PAKE, over ristretto255 with SHA-512
(draft-irtf-cfrg-cpace; `lib/crypto/pake.ts`, `lib/pairing.ts`). The byte-level
construction is checked against the CFRG test vector in
`lib/crypto/pake.test.ts`.

### 5.1 The code

The user sees nine digits, `LLL SSS SSS`:

- **Locator** (3 digits): assigned by the server. It is a ticket number for
  finding the session and carries no information about the secret.
- **Secret** (6 digits): generated on A. It is the CPace password and is never
  sent to the server in any form.

The QR code encodes `https://<host>/#pair=<code>`. The code sits in the URL
fragment, which browsers do not send, and is removed from the address bar as
soon as it is read.

### 5.2 Handshake

```
A (member)                          server                         B (new device)

secret = 6 random digits
sid    = 16 random bytes
g  = map(SHA-512(lv(DSI) ‖ lv(secret) ‖ lv(ZPAD) ‖ lv(CI) ‖ lv(sid)))
Ya = g · yA
POST /api/pair/init { roomId, sid, msgA = Ya }      (authenticated as A)
                       ← { locator, ttl = 90 }
show locator ‖ secret

                                                    GET /api/pair/status?locator
                                                       ← { sid, msgA = Ya }
                                                    g  = (same derivation)
                                                    Yb = g · yB
                                                    K  = Ya · yB
                                                    ISK = SHA-512(lv(DSI_ISK) ‖ lv(sid) ‖ lv(K)
                                                                  ‖ lv(Ya) ‖ lv("") ‖ lv(Yb) ‖ lv(""))
                                                    macKey, encKey = HKDF-SHA-256(ISK)
                                                    confirmB = HMAC-SHA-256(macKey, "pastehere-confirm-responder")
                                                    POST /api/pair/claim { locator, deviceId,
                                                                           msgB = Yb, confirmB }
      ← "claimed" event { msgB, confirmB }
K, ISK, macKey, encKey = (same derivation)
VERIFY confirmB, constant time. On mismatch: abort, send nothing.
tokenB = 32 random bytes
box    = AES-256-GCM(encKey, iv, roomKey ‖ tokenB, aad = sid)
confirmA = HMAC-SHA-256(macKey, "pastehere-confirm-initiator")
POST /api/pair/finalize { locator, box, boxIv, confirmA, authToken = tokenB }
                                                                  (authenticated as A)
                                                       "finalized" event { box, boxIv, confirmA } →
                                                    VERIFY confirmA, constant time. On mismatch: abort.
                                                    roomKey ‖ tokenB = open(box)
                                                    store both
```

Constants: `DSI = "CPaceRistretto255"`, `DSI_ISK = "CPaceRistretto255_ISK"`,
`CI = "pastehere-pair-v1"`. `ZPAD` pads the password prefix to a SHA-512 block.
HKDF uses the info strings `pastehere-pake-mac-v1` and `pastehere-pake-enc-v1`.

Both devices receive the other side's messages over a server-sent event stream
keyed by the random `sid` (`/api/pair/events`), with polling of
`/api/pair/status` as a fallback.

### 5.3 What this gives

- Both sides derive the same keys only if they used the same secret. A wrong
  secret, or a relay that substitutes `Ya` or `Yb`, yields different keys; the
  confirmation check then fails and `roomKey` is never sent.
- The transcript the server holds (`sid`, `Ya`, `Yb`, the confirmations, the
  box) does not allow guessing the secret offline.
- **One online guess per session.** A claim succeeds only on an unclaimed,
  unexpired session, and a wrong guess still consumes it. With a 6-digit secret
  that is a one-in-a-million chance per code shown.
- Each new pairing uses a fresh random device UUID. IndexedDB stores it with
  the room token. Older token-only records use the original profile UUID.
  After credentials are lost, pairing adds a separate membership. The previous
  entry retains access until a member removes it from the device list.
- When switching to the current room, the client verifies its existing membership
  with the device list endpoint and reopens the room without claiming the session.
- Finalization stores the box and registers the device atomically. If the
  device already belongs to the room, the server returns 409, keeps the
  existing token and leaves the new session without a box.
- Sessions expire after 90 seconds. `init` and `finalize` require the caller to
  be an authenticated member of the room; `finalize` must come from the device
  that started the session and works once.
- Pairing endpoints are rate-limited per IP address (for example 5 claims per
  minute).

## 6. Request authorization

`roomId` is public, so it is not a credential. Each device has an `authToken`
per room and sends it on every room request (`lib/auth.ts`):

```
x-device-id:  <deviceId>
x-room-token: <base64(authToken)>
```

The server looks up `(roomId, deviceId)` and compares the token in constant
time. The only unauthenticated calls are creating a room, claiming a pairing
session, and reading a session's public state or its event stream.

- **At room creation** the creator generates its own token.
- **At pairing** A generates B's token, sends it to B inside the sealed box and
  to the server in the `finalize` request.

The token is not key material. Someone who obtains it can read ciphertext,
delete content, unpair devices or destroy the room, but cannot decrypt
anything. The server stores tokens as-is, so a copy of the database grants the
same.

The server sets a message's sender to the authenticated device; clients cannot
choose it.

## 7. Live events

Members hold a server-sent event stream per room
(`/api/rooms/[roomId]/events`), which requires the same headers as any other
room request. Events are produced only by the server.

Events that would remove local keys (`room-destroyed`, or `device-unpaired`
naming this device) are treated as hints: the client first makes an
authenticated request and evicts the room only if the server answers that the
room is gone (410) or that the device is no longer a member (401).

## 8. Device names

Any member can rename a device within the room. The browser pads the UTF-8
name with zeros to 128 bytes and encrypts it with the room key using AES-GCM,
a fresh 12-byte IV and `device-name:<roomId>:<deviceId>` as additional
authenticated data. The server stores the base64-encoded IV, ciphertext and
16-byte tag together on the membership row. Clearing the name sets it to
null. The server can see whether a name is set and when it changes.

A `device-renamed` event carries only the device ID. Members fetch the updated
list and decrypt names locally. Names are editable labels, never proof of
identity. Missing or unreadable names fall back to the default device label.

## 9. What the server sees

It can see:

- which rooms exist, and each room's devices (ID, type, when added, and the
  creator's public key),
- whether each device has a name, and when a name changes,
- message count, ciphertext sizes and timestamps, and which device sent what,
- client IP addresses, as any web server does,
- every `authToken`.

It cannot see:

- message text, file contents, file names or types, device names,
- `roomKey`,
- the secret part of a pairing code.

## 10. Threat model

Protected against:

- the server, or anyone with a copy of its database or blob store, reading
  content;
- a network attacker reading or altering content;
- a passive or active relay during pairing obtaining the room key;
- guessing a pairing code, online or offline.

Not protected against:

- **A compromised device.** The room key is on it.
- **A server that serves modified JavaScript.** The browser runs whatever code
  the server sends, so a malicious or compromised server can ship code that
  leaks keys. This is inherent to encryption in a web page; self-hosting moves
  that trust to your own server.
- **Metadata.** See section 9.
- **Availability.** The server, or anyone holding an `authToken`, can delete
  content.

There is no forward secrecy and no key rotation: `roomKey` is fixed for the
life of a room. Unpairing a device revokes its `authToken`, so it can no longer
fetch anything, but it still knows the key. To cut off a device that may have
kept the key, destroy the room and create a new one.

There is no recovery. A room lives as long as at least one device holds its
key; the server cannot restore it.
