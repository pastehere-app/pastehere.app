<!--
Code contributions from outside the project are not accepted for now, so such
a pull request will be closed without review. Please open an issue instead:
https://github.com/pastehere-app/pastehere.app/issues

See CONTRIBUTING.md for details. The rest of this template is for maintainers.
-->

## What changed and why

## How it was checked

<!-- What you ran, and what you did not check. -->

- [ ] `bun run typecheck` and `bun test`
- [ ] `scripts/e2e/run.sh`
- [ ] Tried in a browser, on the devices this touches

## Checklist

- [ ] A line under "Unreleased" in `CHANGELOG.md`, if a user or an operator would notice
- [ ] New settings are in `.env.example`, `.env.selfhost.example`, `compose.yml` and docs/self-hosting.md
- [ ] New text is in all seven `messages/*.json`
- [ ] `docs/crypto.md` is updated, if this changes what leaves a device or what the server stores
- [ ] Labelled for the release notes (`bug`, `enhancement`, `security`, `self-hosting`, `breaking`, `dependencies`)
