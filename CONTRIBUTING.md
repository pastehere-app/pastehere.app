# Contributing

Thanks for your interest in pastehere.

## Ways to help

- **Report a bug.** Use the
  [bug report form](https://github.com/pastehere-app/pastehere.app/issues/new?template=bug_report.yml).
  Say what you did, what you expected, what happened instead, and your browser
  and device. If you know where the fault is in the code, say so: that helps as
  much as a patch.
- **Suggest something.** Use the
  [idea form](https://github.com/pastehere-app/pastehere.app/issues/new?template=feature_request.yml).
  Describe the situation you were in, not only the feature you have in mind.
- **Report a problem running your own instance.** Use the
  [self-hosting form](https://github.com/pastehere-app/pastehere.app/issues/new?template=self_hosting.yml)
  after checking [Troubleshooting](README.md#troubleshooting) in the README.
- **Fix a translation.** The texts are in `messages/<language>.json`. Open an
  issue with the current wording, the better wording and where it appears.

Search the [existing issues](https://github.com/pastehere-app/pastehere.app/issues?q=is%3Aissue)
first; a comment on an open one is better than a duplicate.

Security problems are the exception to all of this: report them privately, as
described in [SECURITY.md](SECURITY.md). Never put a room link, a pairing code
or anything from a room into an issue.

## Pull requests

Code contributions are not accepted for now, so pull requests from outside the
project will be closed without review. If you have found a bug and know the
fix, describe it in an issue instead; that helps just as much.

You are free to fork, change and run the code under the terms of the
[license](LICENSE).

## Working on the code

The rest of this page is for maintainers, and for anyone working on a fork.

### Setup

See [Development](README.md#development) in the README. In short: Bun, a
Postgres database, an S3-compatible bucket, then `bun install` and
`bun run dev`.

### Before pushing

```sh
bun run typecheck
bun test
scripts/e2e/run.sh    # needs Docker; builds the image and runs both suites
```

CI runs the same three on every pull request, and nothing is published from
`main` unless they pass.

### Conventions

- **Comments say why.** What the code does is in the code. A comment is for
  the reason, the constraint or the thing that would surprise the next reader.
- **Nothing deployment-specific in the image.** Every setting is read from the
  environment when the server starts (`lib/instance.ts`, `lib/limits.ts`), so
  one image serves any instance. A new setting goes in `.env.example`,
  `.env.selfhost.example`, `compose.yml` and the Settings table in the README.
- **Schema changes are new migrations.** Append to `lib/db/migrations.ts`;
  never edit one that has shipped. Self-hosted instances apply them on start,
  with no one watching, so a migration must work on a database of any size and
  must not need a manual step.
- **The server never sees plaintext or keys.** Anything that changes what
  leaves the device, what the server stores or how pairing works needs
  `docs/crypto.md` updated in the same change.
- **User-facing text goes in every language.** Add the key to all seven files
  in `messages/`.
- **One app process.** Live updates and rate limits live in memory
  (`lib/events.ts`, `lib/rate-limit.ts`). Do not add state that assumes more
  than one.

### Pull requests (maintainers)

- Branch from `main`; one topic per pull request.
- Describe what changed and how it was checked, including what was not checked.
- Label it: `bug`, `enhancement`, `security`, `self-hosting`, `breaking` or
  `dependencies`. The labels group the generated release notes
  (`.github/release.yml`); `skip-changelog` leaves it out.
- Add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) for anything a
  user or an operator would notice.

Releases are described in [RELEASING.md](RELEASING.md).
