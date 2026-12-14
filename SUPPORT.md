# Getting help

## Running your own instance

1. Read [docs/self-hosting.md](docs/self-hosting.md), in particular
   [Troubleshooting](docs/self-hosting.md#troubleshooting).
2. Look at the logs: `docker compose logs app` and `docker compose logs caddy`.
3. Search the [issues](https://github.com/pastehere-app/pastehere.app/issues?q=is%3Aissue),
   open and closed.
4. If that did not settle it, open a
   [self-hosting issue](https://github.com/pastehere-app/pastehere.app/issues/new?template=self_hosting.yml).

Help is given by volunteers when they have time. There is no guaranteed
response time and no paid support.

## Using pastehere.app

For a problem with the hosted version at [pastehere.app](https://pastehere.app),
open a [bug report](https://github.com/pastehere-app/pastehere.app/issues/new?template=bug_report.yml).

Nobody can recover the contents of a room for you. The server only holds
ciphertext, and the key exists only on the devices you paired. If every device
of a room has lost its key, the room is gone.

## Security problems

Do not open an issue. See [SECURITY.md](SECURITY.md).
