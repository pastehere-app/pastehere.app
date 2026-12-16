# instance/

The places where one particular deployment can add things around the app.
Everything here is a no-op by default: the app runs complete without it.

| File | What it lets a deployment add |
|---|---|
| `nav.ts` | Links in the top bar, a "learn more" link on the home screen, and the list of sections it serves in English only |
| `topbar.tsx` | Something in the top bar, before the language picker, rendered on the server |
| `home-footer.tsx` | A footer under the home screen |
| `extras.tsx` | Anything rendered on every page (analytics, structured data) |
| `indexing.ts` | Permission for search engines to index the site |
| `messages.ts` | Extra translated strings, merged over `messages/<locale>.json` |
| `errors.ts` | Error reporting on the server: set-up when it starts, and every error a request throws |

A deployment that wants any of this replaces the file at build time. Nothing
else in the app needs to change.
