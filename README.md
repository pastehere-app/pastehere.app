# pastehere

[![CI](https://github.com/pastehere-app/pastehere.app/actions/workflows/image.yml/badge.svg?branch=main)](https://github.com/pastehere-app/pastehere.app/actions/workflows/image.yml)
[![Release](https://img.shields.io/github/v/release/pastehere-app/pastehere.app)](https://github.com/pastehere-app/pastehere.app/releases)
[![License: AGPL-3.0](https://img.shields.io/github/license/pastehere-app/pastehere.app)](LICENSE)

An end-to-end encrypted clipboard shared between your devices. Pair a phone
and a laptop with a QR code, and whatever you paste on one shows up on the
other: text, links, files.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="A pastehere room with a link, two files and an image" src="docs/screenshot-light.png">
</picture>

**Try it at [pastehere.app](https://pastehere.app)**, or run your own.

- **Encrypted in the browser.** Text, files and file names. The server only
  stores ciphertext and never has the key. [How it works](docs/crypto.md)
  (not independently audited).
- **No accounts.** A room is a key shared by the devices you paired.
- **Nothing to install.** It runs in the browser and can be added to a
  phone's home screen.
- **Seven languages.** English, French, Spanish, German, Portuguese, Japanese
  and Chinese.

## Native sharing

Use the share icon on a clipboard item to send it to another app. Available
actions depend on your browser and the file type. To receive shares from
other Android apps, build and pair the [Android companion](android/README.md).

## Self-hosting

You need a server with Docker and a domain name pointing at it.

```sh
git clone https://github.com/pastehere-app/pastehere.app.git
cd pastehere.app
selfhost/configure.sh clip.example.com
docker compose up -d
```

Open `https://clip.example.com`. That's it: the database, file storage and
HTTPS certificate are set up for you.

Updating, backups, your own S3 bucket, running behind nginx and every setting:
**[docs/self-hosting.md](docs/self-hosting.md)**.

## Development

Requires [Bun](https://bun.sh) and Postgres. Setup, tests and the code layout
are in [AGENTS.md](AGENTS.md), written for AI coding agents and just as
useful for people.

## Contributing

Bug reports and ideas are welcome as issues; code contributions are not
accepted for now. See [CONTRIBUTING.md](CONTRIBUTING.md), and
[SUPPORT.md](SUPPORT.md) for help with your own instance. Everyone taking part
follows the [code of conduct](CODE_OF_CONDUCT.md).

Security problems: please report them privately, see [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Slah LAYOUNI. [AGPL-3.0](LICENSE): use, modify and host it
freely. If you run a modified version for other people, make your source
available to them and set `SOURCE_URL` so the app links to it.
