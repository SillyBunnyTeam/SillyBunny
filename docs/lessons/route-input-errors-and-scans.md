# Server routes: input, paths, errors, limits and scans

**Read this when you change:** `src/endpoints/**`, `src/route-errors.js`, `src/server-main.js`, `src/middleware/validateFileName.js`, `src/util.js` (`isPathUnderParent`), `src/conversation-*.js`, `src/endpoints/data-maid.js`, `src/external-media-import.js`, `tests/support/util/hostile-file-names-routes.js`.

## A request field is checked before it is used

- **Rule:** Check the type of every body, query and form field before it reaches `sanitize()`, `path.join()`, `String()`, a template literal, `Number()` or `===`, and answer 400 for the wrong type. A JSON body or an `a[b]=c` query can send an object with no working `toString`. Use `Object.hasOwn(table, key)` for a lookup by request value.
- **Why:** The route throws outside its `try` and answers a bare 500, or a list becomes a path.
- **Guard:** partial: `tests/unit/server/route-guards-scenarios.test.js`, `tests/unit/server/character-route-inputs.test.js`, `tests/unit/server/users-request-fields.test.js` test each route. No test finds a new route.

## A name that sanitizes to nothing

- **Rule:** Reject an empty result of `sanitize()`: `.`, `..` and Windows device names (`CON`) become an empty name. Build a character file name with `getPngName()` and `resolveCharacterAvatarPath()`. Name a CHARX or BYAF asset folder after the card file name when the sanitized card name is empty (`getCardAssetFolder()`). Answer 400 and write nothing.
- **Why:** An empty name makes the parent folder the target, and a cut name loses its extension.
- **Guard:** `tests/unit/server/hostile-file-names-characters.test.js`, `tests/unit/server/route-guards-scenarios.test.js`, `tests/unit/data/character-archive-assets.test.js`

## A path stays inside its folder

- **Rule:** Test containment with `isPathUnderParent()` from `src/util.js` (a `path.relative` check), never a string prefix. A new route that takes a name or path adds a row to `ROUTE_TABLE` in `tests/support/util/hostile-file-names-routes.js`. Account purge and backup also need `isUserRootInsideDataRoot()`.
- **Why:** A prefix test accepts a sibling folder whose name starts with the same text, such as `files-old`.
- **Guard:** partial: `tests/unit/server/route-guards-scenarios.test.js`, `tests/unit/server/users-folder-guards.test.js`, `tests/unit/server/hostile-file-names-coverage.test.js` (each mounted route has a row or a reviewed entry; its `NOT_COVERED_YET` list names the routes with no row; plugin routes are not seen).

## An archive entry name is checked before anything is written

- **Rule:** Before a ZIP import writes, refuse an entry name that sanitize-filename would change: a NUL or control character, `:`, a device name, a trailing dot or space (`hasPortableNames()`). Write backup names through `getZipEntryName()`.
- **Why:** A NUL byte makes `createWriteStream()` throw in a callback no route reaches, and a bad name makes the restore refuse the archive.
- **Guard:** `tests/unit/data/users-backup-zip-failures.test.js`, `tests/unit/server/zip-native-deflate.test.js`, `tests/unit/data/users-backup-restore-names.test.js`

## Ids from a request that become paths

- **Rule:** Test an id with `isConversationId()` or `isChatId()`, which accept only strings. Build every path with `getConversationDirectory()`, `getChatFilePath()` or `getCharactersJsonPath()`. Add each new route to the hostile-id lists of the route test.
- **Why:** A JSON body can carry an object whose `toString` returns a valid id, and a link inside `conversations/` can lead out of it.
- **Guard:** partial: `tests/unit/conversation/conversation-paths.test.js` (refuses lists, links), `tests/unit/conversation/conversation-routes.test.js` (`HOSTILE_IDS`). A route that is not in that list has no test.

## An async handler's rejection needs an answer

- **Rule:** Express 4 ignores a returned promise. `forwardAsyncRouteErrors()` sends a rejection of a handler that the server's copy of Express runs to `next()`. Mount `handleRouteError()` after every route, plugin routes included. Code with no route on the stack (stream, readline and timer callbacks, a router made from another Express copy) needs its own `catch`.
- **Why:** One uncaught throw ends the server.
- **Guard:** partial: `tests/unit/server/route-errors.test.js` (a real Express app that calls `forwardAsyncRouteErrors()` itself), `tests/unit/server/server-main-route-order.test.js` (the handler is the last layer of the app; plugin routes are not mounted there), `tests/unit/server/shutdown.test.js` (a crash exits with a non-zero code).

## A stream or readline error needs its own handler

- **Rule:** Listen for `error` on every stream and on `readline`, which re-emits input errors. Use `pipeline()`, not `pipe()`. In a `catch`, answer only when nothing was sent. Give every stream that you hand to `archiver` its own `error` listener, and abort the archive and destroy the response while an entry is in flight.
- **Why:** An `error` event with no listener throws outside every route, and the request never gets an answer.
- **Guard:** `tests/unit/server/route-guards-scenarios.test.js`, `tests/unit/server/prebuilt-lib-and-backup-zip.test.js` (a backup that fails midway). A new stream has no test.

## A route that reads untrusted input has a ceiling

- **Rule:** Give each route that reads or fetches untrusted input a ceiling on bytes and on time, as the existing ones do: the import budget and download cap of `src/external-media-import.js`, the ZIP32 limits of a backup in `src/user-backup-files.js` and `src/users.js`, `MAX_ACCEPT_ENCODING_LENGTH`, and `MAX_SAFE_COVER_DIMENSION`.
- **Why:** One request holds the single server thread or fills memory, and the server stops.
- **Guard:** none: each ceiling has its own test, and nothing checks that a new route has one.

## A pattern that scans untrusted text is linear

- **Rule:** A regex or parser that runs on request data, above all before authentication (`parseAcceptEncoding()`), must read each character in one way. Do not let two parts of a pattern split a run of digits. Make an open-ended class exclude the character that starts the next candidate (`[`, `<`, `(` in `extractExternalMediaSpans()`).
- **Why:** A 16 KiB header or a 0.2 MB card field holds the server thread for seconds.
- **Guard:** partial: `tests/unit/server/response-compression-zstd-negotiation.test.js`, `tests/unit/data/external-media-import.test.js`. A new pattern has no guard.

## Patterns over long text

- **Rule:** Run no regular expression with an unbounded scan over request text or message text. Check base64 with `isBase64Text()`, a loop. Strip tags with `/<[^<>]*>/g`, never `/<[^>]*>/g`.
- **Why:** A picture of several MiB overflowed the stack of a regular expression and answered 500. A message of many `<` took seconds for each list.
- **Guard:** `tests/unit/conversation/conversation-routes.test.js` (`upload checks a picture of several MiB…`), `tests/unit/conversation/sillybunny-conversation-tag-strip.test.js` (four strippers).

## Untrusted text in a log line

- **Rule:** Quote a URL, a host error text or a card name in a log line with `quoteForLog()`, which escapes C0 and C1 controls, DEL and direction marks. `src/external-media-import.js` and `src/endpoints/sillybunny-managed-content.js` each hold a copy.
- **Why:** A control character in a name rewrites the terminal or hides a log line.
- **Guard:** partial: `tests/unit/data/external-media-import.test.js` (the external media copy only)

## A scan that offers deletion fails closed

- **Rule:** A scan that allows deletion (Data Maid) treats only `ENOENT` as empty, through `readDirectoryOrEmpty()` and `readTextFileOrNull()`. Any other read error, or invalid JSON in `settings.json` or a group file, rejects the report so `POST /report` answers 500 and revokes that user's earlier token.
- **Why:** An unreadable or corrupt source hides references, and a surviving token can still delete files after a failed rescan.
- **Guard:** `tests/unit/data/secrets-encryption-and-data-maid-scan.test.js`

## A path that a feature stores is known to Data Maid

- **Rule:** When a feature stores a path to an image or file in settings, a chat or a group, add that place to the Data Maid reference scan in `src/endpoints/data-maid.js` (for Conversation Mode: `collectConversationModeReferences()`), and list its thumbnail folders.
- **Why:** Data Maid offers a file that is in use for deletion as loose.
- **Guard:** `tests/unit/data/data-maid-precise-reference.test.js` (image generation references), `tests/unit/data/data-maid-external-media.test.js` (external media), `tests/unit/data/data-maid-conversations.test.js` (Conversation Mode references, old settings store included).

## Uploads that a new chat store names

- **Rule:** Data Maid reads only the roleplay chat folders. A store that names uploads must feed `#parseAllChats()`. A scan that lists loose files passes `{ strict: true }`.
- **Why:** The uploads of the new chats show as loose files. A swallowed read error also makes every roleplay upload loose.
- **Guard:** `tests/unit/data/data-maid-conversations.test.js` (named files stay; loose ones are listed; an unreadable chat rejects the report).

## Stripping an extension can re-expose dot segments

- **Rule:** Re-sanitise a name after stripping an extension such as `.png`, and check direct-child containment with `path.dirname(resolved) === path.resolve(root)` whenever the parent directory itself must be rejected.
- **Why:** `sanitize('...png')` keeps `...png`, so dropping `.png` yields `..` and `isPathUnderParent()` also accepts the parent directory itself for `.`.
- **Guard:** `tests/unit/server/security-path-and-auth-limits.test.js`, `tests/unit/server/hostile-file-names-characters.test.js`, `tests/unit/server/hostile-file-names-chats.test.js`

## A string reply sets its content type

- **Rule:** Send a string body that holds a file name or an error message with `response.type('text/plain').send(...)`. An object or an array needs no call, because `send()` sends it as JSON already.
- **Why:** Express sends a string as `text/html` by default, so reflected text renders as HTML while global CSP stays off.
- **Guard:** `tests/unit/server/security-server-hardening.test.js`, `tests/unit/server/security-path-and-auth-limits.test.js`
