# Accounts, security boundaries and credentials

**Read this when you change:** `src/middleware/sessionAuth.js`, `src/middleware/basicAuth.js`, `src/middleware/whitelist.js`, `src/express-common.js`, `src/users.js`, `src/endpoints/users-*.js`, `src/private-request-filter.js`, `public/scripts/card-script-runtime.js`, `public/scripts/card-script-sandbox/**`, `public/scripts/secrets.js`, `public/scripts/csrf-token-refresh.js`, `public/scripts/sillybunny-signed-out.js`, `public/scripts/sillybunny-tabs/importer-ui.js`, `public/scripts/sillybunny-welcome.js`, `public/script.js` (`checkOpenRouterAuth()`).

## A client address comes from getIpAddress()

- **Rule:** Key a limiter or an access log on `getIpAddress(request, PREFER_REAL_IP_HEADER)` from `src/express-common.js`, never on `X-Forwarded-For` or `request.ip`. A forwarded address counts only from a trusted hop listed in `forwardedHeaders.trustedProxies`. The IP whitelist rejects a request when any `X-Forwarded-For` entry that is not a trusted hop is unlisted (`getClaimedForwardedIp()`).
- **Why:** A client names itself a trusted address, or counts its failed logins against another address.
- **Guard:** partial: `tests/unit/server/forwarded-client-address.test.js` (the limit key of basic auth, login, recover steps 1 and 2 and reset steps 1 and 2; `getIpAddress()`; whitelisted proxies that are not trusted). The access log has no test.

## A password check counts attempts before it compares

- **Rule:** A route that compares an account password calls `checkAccountPassword()` in `src/endpoints/users-private.js`. It counts the attempt per account (`rateLimiting.accountsLoginMaxAttempts`) before it compares, and a correct password clears the count. `/reset-step2` also checks the reset code limit first.
- **Why:** After the limit, a guesser learns the right password from the first different answer.
- **Guard:** `tests/unit/server/users-password-attempts.test.js` (the three routes share one count; a right password gets 429), `tests/unit/server/password-compare-sites.test.js` (lists the files that compare a hash; it reads source text, so a rewritten comparison escapes it).

## Changing who may use an admin-only route

- **Rule:** When you change who may use `/import-sillytavern/folder` or `/extensions` (`requireAdminMiddleware`), change both client checks: `updateFolderImportVisibility()` in `public/scripts/sillybunny-tabs/importer-ui.js` and `canImportFolder` in `openWelcomeDialog()` in `public/scripts/sillybunny-welcome.js`.
- **Why:** A member sees the control, fills in a path and reads `Forbidden`.
- **Guard:** partial: `tests/e2e/data/folder-import-visibility.e2e.js` (the Data & Security card for an admin, a member and a single user, in a normal run; not the Welcome dialog), `tests/e2e/home/welcome-startup.e2e.js` (e2e; both read, not run)

## A new CSRF token for an open page

- **Rule:** Take a CSRF token only through `refreshCsrfToken()`, which gives null when another account is signed in. On the server, sign an account in only through `setSessionUser()`, which drops the earlier token.
- **Why:** The tabs of a browser share one session, and the login page opens for a signed-in account, too. With a token that stays good, an old tab saves into the other account.
- **Guard:** `tests/e2e/dialogs/signed-out-account.e2e.js` (two accounts and an old tab); `tests/unit/server/user-sessions.test.js`; `tests/unit/server/csrf-token-refresh.test.js`. With CSRF protection off there is no guard.

## A save that the server refuses because of the account

- **Rule:** Send a save that runs by itself, or that an editor holds, through `fetchSave()` (`public/scripts/csrf-token-refresh.js`), and build its request in the function that you pass. A save that must not wait asks `noteRefusedSave()` before it shows a message. A new way to sign in calls `announceSignIn()`.
- **Why:** After a sign-out the server answers 403. A save that takes this as a failure drops what the user changed until the next edit, and each one blames the connection. Most routes write whatever they get, so a save that still waits after the sign-in can replace what the user changed elsewhere meanwhile. Only the settings and the chats refuse an old state.
- **Guard:** partial: `tests/unit/server/csrf-token-refresh.test.js` (`fetchSave()`), `tests/e2e/dialogs/signed-out-account.e2e.js` (no save over a later change in the same browser). Nothing finds a new save that uses `fetch()`, and a sign-in on another device cannot be heard.

## Card script isolation

- **Rule:** Keep the card script iframe at `sandbox="allow-scripts"`, never with `allow-same-origin`. Keep `connect-src 'none'` in `CARD_SCRIPT_SANDBOX_CSP`, and add no remote source to it. Do not check `event.origin` in `handleSandboxMessage()`: the frame's origin is opaque. Check `event.source`, the schema, the nonce, the message ID and the rate limit, then the command allowlist.
- **Why:** A card script that reaches the network or the parent page sends chats and keys away.
- **Guard:** `tests/unit/extensions/card-script-sandbox-wrapper.test.js` (each directive of the CSP, `connect-src 'none'` included), `tests/unit/extensions/card-script-runtime.test.js` (the `sandbox` attribute; a valid message with no `origin` runs; bad messages do not).

## Code that runs from imported content

- **Rule:** `confirmCardScriptExecution()` gates card scripts only. A new feature that runs code from a card or an import needs its own user confirmation, stored on this device and not in account settings.
- **Why:** Imported content runs with the user's access, and the user never agreed to it.
- **Guard:** partial: `tests/unit/extensions/card-script-runtime.test.js` (the consent click: asked until a device holds it, a refusal runs nothing, the answer goes to this device's storage only, blocked storage still runs the click). `tests/e2e/extensions/card-script-sandbox.e2e.js` skips it. A new feature has no test.

## Private request filter ranges

- **Rule:** Keep `100.64.0.0/10` out of the ranges in `src/private-request-filter.js`. Run an address through `unmapIpv4Address()` before any range or whitelist check.
- **Why:** A range for `100.64.0.0/10` blocks backends that users reach over Tailscale, and `::ffff:127.0.0.1` reaches the server's own host.
- **Guard:** `tests/unit/server/private-request-filter.test.js` (mapped and unspecified forms are blocked; `100.64.0.0/10` stays open).

## Profiles that bind a saved secret

- **Rule:** A Custom endpoint profile with a `secretId` stores no plaintext key, and its requests send `secret_id`. Applying a profile on load never writes or rotates a secret (`writeKey: false`).
- **Why:** A key lands in preset files, or a request uses the key of another profile.
- **Guard:** partial: `tests/unit/connections/openai-preset-utils.test.js` (`strips Custom endpoint plaintext keys when a secret id is bound`). No test covers `secret_id` in requests.

## Profile values that can hold a token

- **Rule:** Fill a stored Custom endpoint profile with live Additional Parameters (`custom_include_headers`, `custom_include_body`, `custom_exclude_body`) only for the selected profile. Never fill the other profiles.
- **Why:** The live headers can hold the token of one provider, and a copy sends it to another provider when that profile is selected.
- **Guard:** partial: `tests/unit/connections/openai-custom-endpoint-credentials.test.js` (load fill: the selected profile gets the live values, no other profile gets a copy, the saved profile holds no `LIVE-A`); a new copy path is not found.

## OpenRouter sign-in needs account storage

- **Rule:** Call `checkOpenRouterAuth()` only after `getSettings()` in `public/script.js`, because `getSettings()` calls `accountStorage.init()`.
- **Why:** Before that call, `accountStorage` holds no PKCE code verifier, and the key exchange never happens.
- **Guard:** `tests/unit/connections/tokenizer-cache-and-boot-waterfall.test.js` (runs the real `firstLoadInit()` and checks that `checkOpenRouterAuth()` starts after `getSettings()` ends), `tests/unit/connections/openrouter-oauth-return.test.js` (the exchange itself).
