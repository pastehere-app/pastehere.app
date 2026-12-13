// Server-only value, read when the server starts. Client components get it
// through lib/instance-context.tsx.
//
// Where the source code of the running version can be found; the room panel
// links to it. The license (AGPL-3.0) requires an instance that runs modified
// code to offer that code to its users, so a fork sets SOURCE_URL to its own
// repository.
export const sourceUrl =
  process.env.SOURCE_URL || "https://github.com/pastehere-app/pastehere.app";
