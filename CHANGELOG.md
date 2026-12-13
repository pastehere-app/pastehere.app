# Changelog

What changed in each release, for people who run or use pastehere. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions
follow [semantic versioning](https://semver.org) as described in
[RELEASING.md](RELEASING.md).

## [Unreleased]

### Added

- The self-hosting stack includes a file store: [Garage](https://garagehq.deuxfleurs.fr),
  set up automatically and served through the site's own domain, so no
  external bucket, CORS rule or second DNS name is needed.
  `compose.external-s3.yml` keeps files in an external bucket instead.
- `selfhost/configure.sh <domain>` writes a complete `.env` with generated
  secrets.
- `S3_PUBLIC_ENDPOINT`, for a store the server reaches at a different address
  than browsers do.
- `MAX_FILE_MB` and `MAX_ROOM_MB` set the size limits per instance.
- `CLIENT_IP_HEADER` names the header the rate limiter reads the visitor's
  address from, for instances behind a CDN.
- `GET /api/health` reports whether the app can reach its database. The
  container healthcheck uses it.
- `compose.behind-proxy.yml` hands HTTPS to a reverse proxy the server
  already has; Caddy then serves plain HTTP on the loopback interface.
- `PASTEHERE_VERSION` in `.env` pins the image version `compose.yml` runs.
- Images are published for ARM64 as well as x86-64.
- Backup, update, reverse proxy and troubleshooting sections in the README.

### Changed

- **Existing instances:** `compose.yml` now runs the bundled Garage by default.
  To keep using your bucket, add `COMPOSE_FILE=compose.yml:compose.external-s3.yml`
  to `.env` before updating.
- The image tag `latest` is now the newest release. The current `main` branch
  is published as `edge`.
- Rooms whose every device was unpaired are removed by the server, with their
  files, within a few minutes. Before, they stayed until
  `scripts/cleanup-orphaned-rooms.ts` was run by hand.
- In production the server exits when it cannot reach or migrate its database
  after a minute of trying, so the container restarts instead of serving
  errors.

### Fixed

- The 100 MB room quota is enforced for files. Uploads are reserved against
  the quota when their URL is issued, a file message must claim a reserved
  upload at its signed size, and uploads never claimed are deleted.
- Repository and image links point at `pastehere-app/pastehere.app`.
- `bun test` ran only part of the suite.

## [0.1.0]

First public version.

[Unreleased]: https://github.com/pastehere-app/pastehere.app/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/pastehere-app/pastehere.app/releases/tag/v0.1.0
