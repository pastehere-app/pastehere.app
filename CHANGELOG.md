# Changelog

What changed in each release, for people who run or use pastehere. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions
follow [semantic versioning](https://semver.org) as described in
[RELEASING.md](RELEASING.md).

## [Unreleased]

### Added

- Share clipboard items through the system share sheet in supported browsers.
  An optional Android companion can receive text, links and files from other
  apps.
- `instance/errors.ts`, a hook for sending server errors to an error tracker.
  Empty by default.

### Fixed

- Devices that lost local credentials can pair again as a new entry. Remove
  the old entry from the device list to revoke its access.
- Scanning a pairing code for the current room reopens it.
- Pairing a device already in the room now returns a conflict instead of a
  server error and leaves its existing access intact.

## [0.2.0] - 2026-12-16

The database schema updates itself on start (one new column); nothing else to
do. Devices still running the previous version of the page keep working and
show the default labels.

### Added

- Rename paired devices in the room’s Devices list. Names are encrypted like
  everything else and appear on clipboard items across the room. Clear a name
  to restore the default label. See
  [docs/crypto.md](docs/crypto.md#8-device-names).

## [0.1.1] - 2026-12-14

Nothing changes for a running instance; updating is optional.

### Added

- `instance/topbar.tsx`, a hook for adding something to the top bar of a
  deployment. Empty by default.

### Changed

- The self-hosting guide moved from the README to
  [docs/self-hosting.md](docs/self-hosting.md), and the README is shorter.
  Setup and conventions for working on the code are in [AGENTS.md](AGENTS.md).

## [0.1.0] - 2026-12-14

First public version.

### The app

- A clipboard shared between your devices: text, links and files, up to
  15 MB per file and 100 MB per room by default.
- End-to-end encrypted in the browser with AES-256-GCM, file names included.
  The server stores ciphertext only. How it works, and what it does not
  protect against, is in [docs/crypto.md](docs/crypto.md); it has not been
  independently audited.
- No accounts: devices join a room by scanning a QR code or typing a 9-digit
  code. The room key moves between them through a CPace key exchange; the
  secret part of the code never reaches the server.
- Live updates between devices, installable as a web app, in English, French,
  Spanish, German, Portuguese, Japanese and Chinese.

### Self-hosting

- `selfhost/configure.sh <domain>` followed by `docker compose up -d` runs a
  complete instance: the app, Postgres, [Garage](https://garagehq.deuxfleurs.fr)
  for files and Caddy for HTTPS. See [Self-hosting](README.md#self-hosting).
- `compose.external-s3.yml` keeps files in an existing bucket (Cloudflare R2,
  Backblaze B2, AWS S3); `compose.behind-proxy.yml` hands HTTPS to a reverse
  proxy the server already has.
- Images for x86-64 and ARM64 at `ghcr.io/pastehere-app/pastehere.app`: `0.1.0`
  and `0.1` for this version, `latest` for the newest release, `edge` for the
  current `main`.
- Settings for size limits (`MAX_FILE_MB`, `MAX_ROOM_MB`), the rate limiter's
  address header behind a CDN (`CLIENT_IP_HEADER`) and the version to run
  (`PASTEHERE_VERSION`).
- `GET /api/health` for healthchecks and monitoring.
- Schema migrations apply on start. Uploads never used in a message, and rooms
  whose every device was unpaired, are removed in the background.

[Unreleased]: https://github.com/pastehere-app/pastehere.app/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/pastehere-app/pastehere.app/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/pastehere-app/pastehere.app/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/pastehere-app/pastehere.app/releases/tag/v0.1.0
