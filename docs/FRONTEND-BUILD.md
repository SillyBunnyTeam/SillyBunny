# SILLYBUNNY FRONTEND BUILD

The frontend build turns the files in `public/` into minified files with hashed names in `dist/frontend/`, which the browser can cache for a year. You do not need it to contribute. Docker images contain a build, and git installs fetch the build of a release when `gh` can verify it. The server uses `public/` when it has no valid build.

This document is for people who change the build, the asset server or the performance budgets.

## Table of Contents

- [How the Server Chooses](#how-the-server-chooses)
- [Build](#build)
- [Verify](#verify)
- [Stylesheet Cache Keys](#stylesheet-cache-keys)
- [Measure](#measure)
- [Turn Off](#turn-off)

---

## How the Server Chooses

The server serves `dist/frontend/` only when all of these are true:

- `performance.frontendBuild.enabled` is not turned off (see below).
- The environment variable `SB_DEV` is not `1`, `true` or `yes`.
- `dist/frontend/asset-manifest.json` exists, and its `inputsHash` equals the hash of the current inputs: every buildable file in `public/`, `webpack.config.js`, `package.json`, `package-lock.json`, `bun.lock` and `scripts/build-frontend-assets.js`.
- Every hashed file in the manifest has the content that its name states.

If one of these is false, the server serves the plain files from `public/`. Any edit to a file in `public/` makes the build stale. The server then prints this warning once: "Frontend asset manifest inputsHash mismatch; falling back to raw public/ assets."

The server decides on the first request, and it keeps the answer until it restarts. Restart the server after you build.

### The setting

`performance.frontendBuild.enabled` is in `config.yaml` in the repository root. The server creates this file from `default/config.yaml` and adds missing keys at start. The default is `auto`.

- **`false`, `0`, `off`, `no`** — never use the build.
- **`auto`, `true`, `1`, `on`, `yes`** — use the build when the conditions above are true. The code treats `auto` and `true` in the same way.

To override the setting for one run, set the environment variable before the start command:

```
SILLYTAVERN_PERFORMANCE_FRONTENDBUILD_ENABLED=false npm run start:node
```

```
SILLYTAVERN_PERFORMANCE_FRONTENDBUILD_ENABLED=false bun run start
```

`SB_DEV=1` always turns the build off, and it wins over the setting. The end-to-end coverage runs use it.

`performance.frontendBuild.immutableMaxAge` sets the cache time of hashed files in seconds. The default is `31536000` (one year).

---

## Build

Run this command in the repository root:

```
npm run build:frontend
```

The command runs `node scripts/build-frontend-assets.js`. It deletes `dist/frontend/` and writes it again. `dist/` is in `.gitignore`. Never commit it.

The build does these things:

- It builds `lib.js` with webpack from the installed packages.
- It minifies JavaScript with `terser`, except files that are minified already. `terser` is a development dependency. Without it, the build prints a warning and keeps the JavaScript unminified.
- It inlines the `@import` rules of each stylesheet, and it minifies the CSS.
- It names each JavaScript, CSS, font, image, audio and WebAssembly file `name-<hash>.ext`. The hash is the first 12 hexadecimal digits of the SHA-256 of the file.
- It writes `asset-manifest.json`, with the hashes and an import map, and `.inputs-stamp.json`, a stamp that is valid only on the machine that built it.

The build does not include user data, such as `chats/` or `characters/`, or the file `css/user.css`. It includes only the third-party extensions `BunnyPresetTools` and `ChatCompletionTabs`. The server serves other third-party extensions from `public/`.

These options exist:

- **`--require-terser`** — fail when `terser` cannot load. Docker and release builds use it.
- **`--tarball <file>`** — also write a deterministic `.tar.gz` of `dist/frontend/`.
- **`--dist <directory>`** — write to another directory.
- **`SOURCE_DATE_EPOCH`** — an environment variable that sets the `generatedAt` time in the manifest. The release build sets it to the commit time.

### Where builds come from

- **Docker.** The `Dockerfile` runs the build with `--require-terser`. If the build fails, it removes `dist/frontend/`, prints one line, and the image serves `public/`.
- **Release.** The release workflow builds `sillybunny-frontend-assets.tar.gz` and attaches it to the release. The installer and the updater run `scripts/seed-release-assets.js`, which verifies the tarball with `gh attestation verify` and unpacks it into `dist/frontend/`. When `gh` is missing or the verification fails, the script leaves `dist/` unchanged.
- **Pull request.** The check `✅ Check Frontend Assets` runs `npm run check:frontend-budgets`, and then `npm run build:frontend`.

---

## Verify

Start the server, and then check that the page uses the build:

```
curl http://127.0.0.1:4444/ | grep frontend-assets
```

The default port is `4444`. Check the cache header of a hashed file. Replace the file name with one from `dist/frontend/`:

```
curl -I http://127.0.0.1:4444/frontend-assets/style-0123456789ab.css
```

The server sets these cache headers:

| Files | `Cache-Control` |
|---|---|
| Hashed files under `/frontend-assets/` | `public, max-age=31536000, immutable` |
| Unhashed files under `/frontend-assets/` | `no-cache` |
| `.js`, `.mjs`, `.css`, `.html`, `.json` and `.map` files from `public/` | `no-cache` |
| Other files from `public/` | `public, max-age=3600` |

The `max-age` of hashed files follows `performance.frontendBuild.immutableMaxAge`. The server does not send a hashed file whose content differs from its name. It then serves `public/` and prints a warning.

A browser without import map support gets the plain `public/` page: the page reloads once with `?sbRawFrontend=1`.

---

## Stylesheet Cache Keys

The service worker caches the files under `public/css/`, `public/lib/`, `public/img/` and `public/webfonts/`. A link to a cached stylesheet carries a `?v=` key, so a changed sheet gets a new URL and the cache does not serve the old one. The key is the first 10 hex digits of the SHA-256 of the sheet's text.

- After you change a stylesheet, run `npm run stamp:css`. It writes the key into every reference to the sheet, in HTML, CSS `@import` lines and JavaScript.
- `npm run stamp:css -- --check` changes nothing and lists each stale, missing or unneeded key.
- `tests/unit/server/stylesheet-cache-keys.test.js` fails when a key is stale.
- Do not write or merge a key by hand. On a merge conflict in a keyed line, take one side, then run `npm run stamp:css`.

### Composed Stylesheets

`css/sillybunny-theme.css`, `css/sillybunny-tabs.css` and `css/sillybunny-settings.css` are generated. Each is the join of the numbered parts (`NNN-name.css`) in the folder with the sheet's name, such as `css/sillybunny-tabs/`, in number order, with a marker comment before each part and a generated header.

- Edit a part, then run `npm run stamp:css`. It writes the sheets, then the keys, which hash the composed text.
- The command refuses a sheet that was edited by hand, and names the part. Make the change in the part, restore the sheet with `git checkout -- public/<sheet>`, and run the command again.
- On a merge conflict in a sheet, take one side, then run `npm run stamp:css`. Resolve a conflict in a part as in any other file.
- The page links the composed sheet, so the number of requests does not change. The build and the inputs hash leave the part folders out (`EXCLUDED_PUBLIC_DIRECTORIES` in `src/frontend-assets.js`). The design-rule audit scans the parts and not the composed sheets.
- A rule of equal specificity wins by coming later, and the parts keep their order in the sheet. Number a new part so that its rules come where their ties need them.
- `css/sillybunny-settings.css` loads with the first open of the settings page, from a placeholder `<link>` after the tabs sheet in `public/index.html` (`SB_SETTINGS_STYLESHEET` in `public/scripts/sillybunny-tabs.js`). It is not a blocking stylesheet, and the check `npm run check:frontend-budgets` does not count it.

---

## Measure

Run the performance measurement against a running server:

```
npm run perf:frontend
```

The script needs Playwright. Run `npm ci --prefix tests` first. It measures two profiles by default: `mobile` (Pixel 5) and `desktop` (1366 by 900). It prints the result as JSON and saves it in `output/performance/`. These environment variables change its behaviour:

- **`SILLYBUNNY_PERF_URL`** — the server address. The default is `http://127.0.0.1:4444`.
- **`SILLYBUNNY_PERF_PROFILES`** — a comma-separated list of profiles, for example `mobile`.
- **`SILLYBUNNY_PERF_OUTPUT`** — the path of the result file.

Run the static budget check without a server:

```
npm run check:frontend-budgets
```

It counts and sizes the stylesheets and startup scripts that `public/index.html` loads, three large extension files, and the `will-change` and `backdrop-filter` rules in `public/css/sillybunny-*.css`. The limits are in `FRONTEND_BUDGETS` in `scripts/check-frontend-budgets.js`. Lower a limit when cleanup allows it. Never raise a limit without a review note that explains the regression.

---

## Turn Off

Set `performance.frontendBuild.enabled` to `false`, or set `SB_DEV=1`, and restart the server. You can also delete `dist/frontend/`. The build only reads `public/` and writes `dist/frontend/`. It does not change user data or extension data.
