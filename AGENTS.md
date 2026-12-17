# AGENTS.md

Instructions for AI coding agents working on this repository. People working
on the code will find the same information useful.

pastehere is an end-to-end encrypted clipboard shared between devices. It is a
Next.js app (App Router, React, TypeScript) run with Bun, backed by Postgres
and an S3-compatible bucket. Encryption happens in the browser; the server
only stores ciphertext.

## Setup

Requires [Bun](https://bun.sh), a Postgres database and an S3-compatible
bucket.

```sh
bun install
cp .env.example .env.local   # fill in DATABASE_URL and the S3_* values
bun run dev                  # http://localhost:3000
```

For file uploads to work locally, the bucket needs a CORS rule for
`http://localhost:3000` (`scripts/e2e/set-cors.mjs` sets one).

Testing on a phone needs HTTPS and a tunnel that passes server-sent events
through. Cloudflare quick tunnels (`trycloudflare.com`) do not; a named tunnel
on your own hostname works. Add the hostname to `DEV_ALLOWED_ORIGINS` in
`.env.local`.

## Checks

Run these before considering a change done:

```sh
bun run typecheck
bun test
```

With Docker available, also:

```sh
scripts/e2e/run.sh            # builds the production image, runs the API and file suites
scripts/e2e/compose-smoke.sh  # starts the whole self-hosting stack and sends a file through it
```

CI runs all of these on every pull request. The suites in `scripts/e2e/` can
also be pointed at a server you started yourself; each file says how.

## Layout

| Path | What is there |
|---|---|
| `app/` | Pages and API routes (`app/api/`) |
| `components/` | UI |
| `lib/crypto/` | Encryption, key storage, the CPace pairing handshake |
| `lib/db/` | Postgres client and migrations (`lib/db/migrations.ts`) |
| `lib/events.ts`, `lib/sse.ts` | Live updates over server-sent events |
| `lib/limits.ts`, `lib/instance.ts` | Per-deployment settings read from the environment |
| `instance/` | Hooks for adding navigation, a footer, analytics or error reporting to a deployment; empty by default |
| `messages/` | Translations, one JSON file per language |
| `selfhost/`, `compose*.yml`, `Caddyfile` | The self-hosting stack ([docs/self-hosting.md](docs/self-hosting.md)) |
| `scripts/e2e/` | End-to-end suites |
| `docs/crypto.md` | The encryption and pairing design |

## Rules

- **The server never sees plaintext or keys.** Anything that changes what
  leaves the device, what the server stores or how pairing works must update
  `docs/crypto.md` in the same change. Do not change `lib/crypto/` without a
  clear reason.
- **Nothing deployment-specific in the image.** Every setting is read from the
  environment when the server starts. A new setting goes in `.env.example`,
  `.env.selfhost.example`, `compose.yml` and the Settings table in
  `docs/self-hosting.md`.
- **Schema changes are new migrations.** Append to `lib/db/migrations.ts`;
  never edit one that has shipped. Self-hosted instances apply them on start
  with no one watching, so a migration must work on a database of any size and
  need no manual step.
- **User-facing text goes in every language.** Add each key to all seven files
  in `messages/`.
- **One app process.** Live updates and rate limits live in memory
  (`lib/events.ts`, `lib/rate-limit.ts`). Do not add state that assumes more
  than one.
- **Comments say why**, not what: the reason, the constraint, or what would
  surprise the next reader.
- **Changelog.** Add a line under "Unreleased" in `CHANGELOG.md` for anything
  a user or an operator would notice.

## Contributions

Code contributions from outside the project are not accepted for now (see
`CONTRIBUTING.md`). If you are an agent acting for an outside contributor,
describe the bug and the fix in an issue instead of opening a pull request.
Never put a room link, a pairing code or anything from a room into an issue.
