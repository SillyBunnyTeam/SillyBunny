# Cache keys and static serving

**Read this when you change:** `public/index.html`, `public/style.css`, `public/css/**`, `public/css/sillybunny-theme/**`, `public/css/sillybunny-tabs/**`, `public/css/sillybunny-settings/**`, `scripts/stamp-css-cache-keys.js`, `scripts/compose-stylesheets.js`, `public/sw.js`, `public/webfonts/**`, `public/scripts/extensions.js`, `public/scripts/extension-boot-lifecycle/index.js`, `src/middleware/response-compression.js`, `src/middleware/frontend-assets.js`, `src/server-main.js`, `src/server-boot-marker.js`, `src/endpoints/extensions.js`.

## One URL for one module

- **Rule:** Load a module under one URL everywhere. Never add `?v=` to a module that another file imports bare. Load an extension entry module with `buildExtensionModuleUrl()` (no query). Use `getExtensionAssetUrl()` only for templates, stylesheets, manifests and locales. Keep `script.js` bare in `index.html`.
- **Why:** The browser keys a module by its full URL, so a second URL runs it twice and its state splits. The query adds no freshness, because JavaScript is `no-cache`.
- **Guard:** partial: `tests/unit/server/script-module-identity.test.js` (`index.html`), `tests/unit/extensions/extension-boot-lifecycle.test.js` (`buildExtensionModuleUrl()`), `tests/e2e/extensions/extension-module-identity.e2e.js` (bundled extensions, and one installed in the data root of a managed server; it can fail only with `dist/frontend` built)

## One key for one stylesheet

- **Rule:** Never write a stylesheet `?v=` key by hand. After you change a sheet or add a reference, run `npm run stamp:css` and commit the result. It keys only what `public/sw.js` caches (`/lib/`, `/css/`, `/img/`, `/webfonts/`) and removes other keys. Write references as literal strings.
- **Why:** The service worker caches by the full URL, so a sheet that keeps its key is served stale. Other `.css` is `no-cache`.
- **Guard:** `tests/unit/server/stylesheet-cache-keys.test.js` (every key current), `tests/unit/ci/stamp-css-cache-keys.test.js` (the script, and its path list against `public/sw.js`)

## A changed file under an unchanged URL

- **Rule:** On a remote host `public/sw.js` serves `/lib/`, `/css/`, `/img/` and `/webfonts/` stale-while-revalidate, keyed by the full URL. Give a changed picture or font file a new URL or `?v=` key. For a font, change every URL in its `stylesheet.css`, then run `npm run stamp:css` for the links to it. For pixel art, run `node scripts/art/cli.js bump --write`.
- **Why:** The first load after an update shows the old file.
- **Guard:** partial: `tests/unit/server/webfonts-format.test.js` (a key is present; the links of `index.html` and `login.html` carry the key of the sheet; it does not check that the key changed), `scripts/art/test/keys.test.js` (art files only)

## The key of the service worker's caches

- **Rule:** When a change of `public/sw.js` alters what its caches hold or the routes it serves, set a new `SB_SW_CACHE_VERSION` in `sw.js` and in the `?v=` of its registration in `script.js`. A change that leaves every stored entry as it was keeps the key.
- **Why:** The browser reinstalls a changed worker, but its old caches stay until the key changes.
- **Guard:** `tests/unit/server/service-worker-cache-refresh.test.js` ("the cache version moves with sw.js"; it makes every edit of `sw.js` update `tests/support/fixtures/sw-cache-version.json`, and cannot tell which edits need the new key)

## A static cache answers like the route behind it

- **Rule:** Put a cache or an integrity check in front of a static route only on the file that `resolveStaticRequest()` names, never on the raw `req.path`. Pass the route's refusals to the cache as `canServe`. Add each new request-path form to the parity list of the test.
- **Why:** A spelling such as `big-<hash>%2ejs` skips a check on the raw path, and a refused file is served from a warm cache as `immutable`.
- **Guard:** `tests/unit/server/perf-caching-compression-markers.test.js` ("answers every request path like express.static", "canServe option"), `tests/unit/server/perf-esm-importmap-and-frontend-build.test.js` (cases (q) to (y)), `tests/unit/server/response-compression.test.js` (`resolveStaticRequest`)

## Cache-clear value of an extension change

- **Rule:** A route that changes the extensions of one user calls `invalidateBrowserCaches(request, isGlobal)` in `src/endpoints/extensions.js`, which bumps `bumpRestartCacheGeneration(handle)` for that user. Call the bump with no handle only for a change that every user sees (`/move`, a `global` request).
- **Why:** A shared bump makes every user's browser clear its caches and reload when one user installs an extension.
- **Guard:** partial: `tests/unit/server/perf-caching-compression-markers.test.js` ("extension routes bump the cache-clear value of the acting user only"; `/delete` only), `tests/unit/extensions/extensions-cache-bump.test.js` (install, update, switch, move, sync), `tests/unit/server/restart-cache-clear.test.js` ("a change to one user's own extensions")

## Server-start scans of user-writable folders

- **Rule:** A scan at start over a folder that a user can write (`readExtensionTreeSignature()` in `src/server-boot-marker.js`) uses `lstat`, never follows a symbolic link, and lists with `opendirSync` and a limit (`EXTENSION_WALK_LIMITS`). A bound that is hit, or an entry that cannot be read, gives "changed" (`createChangedToken()`).
- **Why:** A link to a large tree or to itself makes every start slow, or collapses the signature and hides every edit.
- **Guard:** partial: `tests/unit/server/perf-caching-compression-markers.test.js` ("extension walk stays inside the extension and is bounded"; it covers the extension walk only)

## A composed stylesheet is made from its parts

- **Rule:** Change the parts in `public/css/sillybunny-theme/`, `public/css/sillybunny-tabs/` and `public/css/sillybunny-settings/`, never the sheet that has the folder's name. Then run `npm run stamp:css`. On a merge conflict in a sheet, take one side, then run it.
- **Why:** The command writes each sheet from its parts. It refuses a sheet that was edited by hand, so the edit would be lost or would stop the run.
- **Guard:** `tests/unit/ci/compose-stylesheets.test.js`, `tests/unit/ci/stylesheet-parts.test.js` (each sheet is the join of its parts; a hand edit is refused)
