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
  after checking [Troubleshooting](docs/self-hosting.md#troubleshooting).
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

Setup, checks, the code layout and the rules every change follows are in
[AGENTS.md](AGENTS.md). It is written for AI coding agents and applies the
same way to people.

### Pull requests (maintainers)

- Branch from `main`; one topic per pull request.
- Describe what changed and how it was checked, including what was not checked.
- Label it: `bug`, `enhancement`, `security`, `self-hosting`, `breaking` or
  `dependencies`. The labels group the generated release notes
  (`.github/release.yml`); `skip-changelog` leaves it out.
- Add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) for anything a
  user or an operator would notice.

Releases are described in [RELEASING.md](RELEASING.md).
