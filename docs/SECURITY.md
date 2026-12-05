# SILLYBUNNY SECURITY

We take the security of this project seriously. If you discover any security vulnerabilities or have concerns regarding the security of this repository, please reach out to us immediately. We appreciate your efforts in responsibly disclosing the issue and will make every effort to address it promptly.

<!-- PROPOSED CUT: not needed: repeats the Scope list below; the maintainer wants SECURITY short and to the point (contributor-docs-facts.md § 9, Maintainer direction Q23; layouts.md § 8) -->
SillyBunny is a local-first SillyTavern fork that handles user chats, character cards, presets, extension files, API keys, cookies, and optional remote provider requests. Treat privacy, local file access, and secret handling as security-sensitive even when a bug is not remote-code-execution severity.
<!-- /PROPOSED CUT -->

## Reporting a Vulnerability

To report a security vulnerability, please follow these steps:

1. Go to the **Security** tab of this repository on GitHub.
2. Click on **"Report a vulnerability"**.
3. Provide a clear description of the vulnerability and its potential impact. Be as detailed as possible.
4. If applicable, include steps or a PoC (Proof of Concept) to reproduce the vulnerability.
5. Submit the report.

Once we receive the private report notification, we will promptly investigate and assess the reported vulnerability.

Please do not disclose any potential vulnerabilities in public repositories, issue trackers, or forums until we have had a chance to review and address the issue.

---

## Supported Versions

TODO(copy)
<!-- facts: contributor-docs-facts.md § 9 (Supported versions: none stated); decision-log.md D-D answered: the latest stable release only -->

---

## Scope

This security policy applies to all code and files within this repository, including launcher/update flows, server routes, browser-side code, bundled defaults, bundled extensions, companion and in-chat agent workflows, Docker/runtime helpers, and dependencies actively maintained by us. If you encounter a security issue in a dependency that is not directly maintained by us, please follow responsible disclosure practices and report it to the respective project.

Examples of in-scope issues include, but are not limited to:

- Exposure or mishandling of API keys, cookies, session data, character data, chats, lorebooks, presets, or extension secrets.
- Cross-site scripting, prompt/output HTML injection that escapes existing sanitization expectations, CSRF bypasses, unsafe CORS behavior, or host/trusted-proxy validation bypasses.

<!-- PROPOSED CUT: wrong: no ZIP updater exists (src/endpoints/server-admin.js has no zip or release-asset code; src/server-admin-git.js:5); ZIP extraction remains for backup import, backup creation, CharX, BYAF and image archives (contributor-docs-facts.md § 9, row line 29) -->
- Path traversal, arbitrary file read/write/delete, unsafe ZIP extraction or update behavior, and launcher or dependency-install paths that can execute untrusted code unexpectedly.
<!-- /PROPOSED CUT -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 9 (line 29: the git-only updater; ZIP extraction for backup import, backup creation, CharX, BYAF and image archives); readme-facts.md § B (In-app updater: git only) -->

- Remote request filtering bypasses, SSRF-style provider requests, unsafe proxy handling, or model/provider integrations that leak private local data.
- Security regressions in Bun or Node.js parity paths, Docker startup, Termux launchers, or updater flows.
- Bypasses of the Android APK launch-token gate, which limits the in-app local server to requests carrying the active launch token for that app session.
- Tampering or verification bypasses in `android-update.json`, the app's APK signing-certificate checks, or the release workflow check that rejects a signing certificate differing from earlier releases.
- Integrity or provenance issues in the Android runtime pipeline, including digest-pinned Node.js binaries on GHCR, the checksum-pinned Bun release, pinned Termux packages, and the GHCR input mirror holding copies of them.
- Exposure or mishandling of release signing keys in the `android-signing` environment, or unreviewed changes to `android/` and release workflows protected by `CODEOWNERS`.

TODO(copy)
<!-- facts: contributor-docs-facts.md § 9 (In the code and not in the scope list: account and session authentication, LESSONS.md:616-644, src/middleware/sessionAuth.js; host allow-list and CORS hardening, docs/UPSTREAM-TOUCH-LEDGER.md:3541; the private-request filter's IPv4-mapped fix, LESSONS.md:611; image and file-type denial-of-service guards, LESSONS.md:606-607) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 9 (the card-script sandbox with connect-src 'none', LESSONS.md:601-605) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 9 (installers and release-asset verification: release attestation and SHA256SUMS, release.yml:25-27,92,99-104; the MinGit SHA-256 pin, Install-SillyBunny.ps1:39-42,97-100; install.sh has no checksum step; .npmrc hardening, .npmrc:1-5; pr-auto-manager.yml:7 uses pull_request_target) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 9 (Android app, #918, merged 2026-12-05 per decision-log.md R6-3: the Android bullets already in Scope came with #918: launch token, update manifest and signing-certificate checks, runtime pipeline, signing keys; the facts sheet also lists WebView settings as a topic) -->

While we strive to ensure the security of this project, please note that there may be limitations on resources, response times, and mitigations.

## Trusted Input

TODO(copy)
<!-- facts: contributor-docs-facts.md § 9 (Trusted input: LESSONS.md:643 treats backup ZIPs as trusted input; SECURITY does not say so; text anchor "Backup ZIP trust" in docs/LESSONS.md) -->

---

## Agent Guidance

Agents working on security-sensitive code should preserve existing validation, sanitization, CSRF, host-validation, rate-limit, secret-storage, and private-request-filtering behavior unless the task explicitly changes it. Prefer compatibility-preserving hardening over schema churn, avoid logging secrets or prompt payloads by default, and verify both Bun and Node.js paths when touching backend request, update, or filesystem behavior.

<!-- PROPOSED CUT: not needed: closing thanks; the maintainer wants SECURITY short and to the point (contributor-docs-facts.md § 9, Maintainer direction Q23; layouts.md § 8) -->
Thank you for your help in making this project more secure.
<!-- /PROPOSED CUT -->
