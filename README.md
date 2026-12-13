# pastehere

An end-to-end encrypted clipboard shared between your devices. Open a room on
one device, pair another by scanning a QR code or typing a 9-digit code, and
whatever you paste or drop in the room appears on all of them: text, links,
files.

- **Encrypted in the browser.** Text, files and file names are encrypted with
  AES-256-GCM before they leave the device. The server stores ciphertext and
  never has the key.
- **No accounts.** A room is a key shared by the devices you paired.
- **Runs in a browser.** Nothing to install; it can be added to a phone's home
  screen.
- **Seven languages.** English, French, Spanish, German, Portuguese, Japanese
  and Chinese.

A hosted version runs at [pastehere.app](https://pastehere.app). This
repository is the app itself, which you can run on your own server.

How the encryption and pairing work, and what they do not protect against, is
written up in [docs/crypto.md](docs/crypto.md). The implementation has not been
independently audited.

## Self-hosting

You need:

- a server with Docker and ports 80 and 443 open,
- a domain name pointing at it (browsers only allow the encryption APIs over
  HTTPS),
- an S3-compatible bucket for files: Cloudflare R2, Backblaze B2, AWS S3, or
  your own MinIO or Garage. The bucket's endpoint must be reachable from your
  users' browsers, because files go directly between the browser and the
  bucket.

### 1. Configure

Clone the repository and create a `.env` file next to `compose.yml`:

```sh
DOMAIN=clip.example.com
POSTGRES_PASSWORD=<long random string of letters and digits>

S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_REGION=auto
S3_ACCESS_KEY_ID=<key id>
S3_SECRET_ACCESS_KEY=<secret>
S3_BUCKET=<bucket name>
```

`openssl rand -hex 24` makes a suitable database password. Use only letters
and digits: the password becomes part of a connection URL.

`S3_REGION` is `auto` for R2; other stores want their real region (for example
`us-east-1`, or `garage` for Garage).

### 2. Allow your domain on the bucket

Browsers upload and download through presigned URLs, so the bucket needs a
CORS rule for your site. Set this in your storage provider's dashboard:

```json
[
  {
    "AllowedOrigins": ["https://clip.example.com"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

Without it, text works and file uploads fail.

### 3. Start

```sh
docker compose up -d
```

This pulls the app image (`ghcr.io/pastehere-app/pastehere.app`), starts Postgres,
and starts Caddy, which obtains an HTTPS certificate for your domain. The
database schema is created on first start. Open `https://<your domain>`.

To update:

```sh
git pull
docker compose pull
docker compose up -d
```

Schema changes are applied automatically on start.

To build the image yourself instead, replace the `image:` line of the `app`
service in `compose.yml` with `build: .` and run `docker compose up -d --build`.
Building needs about 2 GB of memory.

### Things to know

- **One app container.** Live updates and rate limits are kept in the app's
  memory, so run a single instance of it. Do not put several replicas behind a
  load balancer.
- **Keep the app behind the proxy.** The rate limiter trusts the `X-Real-IP`
  header that Caddy sets. If you use your own reverse proxy, make it overwrite
  that header and do not expose port 3000 directly.
- **Back up the database volume** (`db`) and your bucket. They hold only
  ciphertext, but losing them loses the rooms.
- **Limits.** A file can be up to 15 MB and a room up to 100 MB.
- **What a self-hosted instance shows.** The home screen and rooms, nothing
  else, and it asks search engines not to index it.

### Settings

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres 13 or newer. Set for you by `compose.yml`. |
| `SITE_URL` | Public URL of the instance. Set for you by `compose.yml`. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` | The file store. |
| `SOURCE_URL` | Only if you run modified code: where your users can get it. The room panel links to it. |

## Development

Requires [Bun](https://bun.sh) and a Postgres database.

```sh
bun install
cp .env.example .env.local   # fill in DATABASE_URL and the S3_* values
bun run dev
```

Then open `http://localhost:3000`. For files to work locally, add
`http://localhost:3000` to the bucket's CORS rule.

```sh
bun run typecheck
bun test
```

`scripts/e2e/` holds end-to-end checks that run against a started server and a
throwaway database.

To test on a phone you need HTTPS and a tunnel that passes server-sent events
through. Cloudflare quick tunnels (`trycloudflare.com`) do not, so live updates
will not arrive through one; a named tunnel on your own hostname works. Add the
hostname to `DEV_ALLOWED_ORIGINS` in `.env.local`.

### Layout

| Path | What is there |
|---|---|
| `app/` | Pages and API routes (Next.js App Router) |
| `components/` | UI |
| `lib/crypto/` | Encryption, key storage, the CPace pairing handshake |
| `lib/db/` | Postgres client and migrations |
| `lib/events.ts`, `lib/sse.ts` | Live updates over server-sent events |
| `instance/` | Hooks for adding navigation, a footer or analytics to a deployment; empty by default |
| `messages/` | Translations |

## Contributing

Bug reports and ideas are welcome as issues. Code contributions are not
accepted for now; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Slah LAYOUNI

[AGPL-3.0](LICENSE). You can use, modify and host it. If you run a modified
version for other people, you must make your modified source available to them;
set `SOURCE_URL` so the app links to it.
