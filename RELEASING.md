# Releasing

For maintainers. A release is a version tag; pushing it does the rest.

## Versions

Versions follow [semantic versioning](https://semver.org), read from the point
of view of someone running an instance:

- **Patch** (1.2.3 → 1.2.4): fixes. Updating needs no thought.
- **Minor** (1.2.3 → 1.3.0): new features, new optional settings, schema
  changes that apply themselves.
- **Major** (1.2.3 → 2.0.0): the operator has to do something: a setting was
  renamed or removed, a newer Postgres is required, the compose file changed in
  a way an existing `.env` does not satisfy.

Before 1.0.0, a minor version may contain changes of the major kind. Say so in
the changelog.

A change to the wire protocol or the encryption that makes devices running an
older copy of the page unable to work with a newer server is also a major
change, even though operators do nothing: say what users will see.

## What gets published

`.github/workflows/image.yml` publishes to `ghcr.io/pastehere-app/pastehere.app`,
for x86-64 and ARM64:

| Event | Image tags | GitHub release |
|---|---|---|
| Push to `main` | `edge`, `sha-<commit>` | none |
| Tag `v1.2.3` | `1.2.3`, `1.2`, `latest` | yes |
| Tag `v1.2.3-rc.1` | `1.2.3-rc.1` | yes, marked pre-release |

`compose.yml` runs `latest` unless `PASTEHERE_VERSION` is set, so a version tag
is what reaches self-hosted instances that update. `main` never does.

## Steps

1. Make sure `main` is green and contains everything for the release.
2. On a branch:
   - set `version` in `package.json`;
   - in `CHANGELOG.md`, rename "Unreleased" to the version with today's date,
     start a new empty "Unreleased", and update the comparison links at the
     bottom;
   - if operators must act, write an "Upgrading" note at the top of that
     version's entry.
3. Merge it to `main` through a pull request.
4. Tag that commit and push the tag:

   ```sh
   git switch main && git pull
   git tag -a v1.2.3 -m "v1.2.3"
   git push origin v1.2.3
   ```

5. Watch the "Image" workflow. It refuses a tag that does not match
   `package.json`, runs the tests, builds both architectures, publishes the
   tags and creates the GitHub release with notes generated from the merged
   pull requests.
6. Edit the release notes if they need it: put the "Upgrading" note first.
7. Check an anonymous pull works: `docker pull ghcr.io/pastehere-app/pastehere.app:1.2.3`.

## If a release is bad

Do not move or delete a published tag: instances have already pulled it. Fix
the problem and release the next patch version. If `latest` must stop pointing
at the bad version sooner than that, re-run the "Image" workflow for the
previous version's tag, which publishes `latest` again from it.

A schema migration that has shipped cannot be withdrawn; correct it with a new
migration.

## Security fixes

Prepare the fix in the private fork of the security advisory, release it as a
patch version, then publish the advisory. See [SECURITY.md](SECURITY.md).
