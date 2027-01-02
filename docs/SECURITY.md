# SillyBunny Security Policy

We take this project's security seriously. If you discover any security vulnerabilities or have concerns regarding this repository's security, please reach out to us immediately. We appreciate your efforts in responsibly disclosing the issue and will make every effort to address it promptly.

## Table of Contents

- [Our Commitment](#our-commitment)
- [Reporting a Vulnerability](#reporting-a-vulnerability)
- [Supported Versions](#supported-versions)
- [Scope](#scope)
- [Trusted Input](#trusted-input)
- [Agent Guidance](#agent-guidance)

---

## Our Commitment

We designed SillyBunny to run on your own machine and hold private data, such as chats, character cards, settings, and API keys. We treat protecting that data as a requirement of every change to the project.

We do not add a larger feature until we have reviewed its security implications. A feature that we cannot make safe is out of scope for the project, even when it is useful or often requested. This applies most to features that open the application or its data to other programs and services.

---

## Reporting a Vulnerability

We accept reports for the `staging` and `release` branches.

To report a security vulnerability, please follow these steps:

1. Go to this repository's **Security** tab on GitHub.
2. Click on **"Report a vulnerability"**.
3. Provide a clear description of the vulnerability and its potential impact. Be as detailed as possible.
4. If applicable, include steps or a PoC (Proof of Concept) to reproduce the vulnerability.
5. Submit the report.

Once we receive the private report notification, we will promptly investigate and assess the reported vulnerability.

Please do not disclose any potential vulnerabilities in public repositories, issue trackers, or forums until we have had a chance to review and address the issue.

---

## Supported Versions

Only the latest stable release receives security fixes. Before you report a vulnerability, please update to the latest release and check that the issue is still present. Older versions are unsupported.

---

## Scope

This security policy applies to all code and files within this repository, including launcher/update flows, server routes, browser-side code, bundled defaults, bundled extensions, Docker/runtime helpers, and dependencies that we actively maintain. If you encounter a security issue in a dependency that we do not directly maintain, please follow responsible disclosure practices and report it to the respective project.

Examples of in-scope issues include, but are not limited to:

- Exposure or mishandling of API keys, cookies, session data, character data, chats, lorebooks, presets, or extension secrets.
- Cross-site scripting, prompt/output HTML injection that escapes existing sanitisation expectations, CSRF bypasses, unsafe CORS behaviour, or host/trusted-proxy validation bypasses.
- Path traversal, arbitrary file read/write/delete, unsafe extraction of imported archives (backups, CharX, BYAF, and image archives), and launcher or dependency-install paths that can execute untrusted code unexpectedly.
- Bypasses of account or session authentication, login and password rate limits, or admin-only routes.
- Escapes from the card-script sandbox, including network access from a card script, or a card script that runs without the user's confirmation.
- Remote request filtering bypasses, SSRF-style provider requests, unsafe proxy handling, or model/provider integrations that leak private local data.
- Crafted requests, images, or archives that stop or hang the server.
- Security regressions in Bun or Node.js parity paths, Docker startup, Termux launchers, or updater flows.
- Tampering or verification bypasses in the installers or release assets, including the `SHA256SUMS` file, a release's build provenance attestation, and the Windows installer's checksum-pinned Git download.
- Bypasses of the Android APK launch-token gate, which limits the in-app local server to requests carrying the active launch token for that app session.
- Tampering or verification bypasses in `android-update.json`, the app's APK signing-certificate checks, or the release workflow check that rejects a signing certificate differing from earlier releases.
- Integrity or provenance issues in the Android runtime pipeline, including digest-pinned Node.js binaries on GHCR, the checksum-pinned Bun release, pinned Termux packages, and the GHCR input mirror holding copies of them.
- Exposure or mishandling of release signing keys in the `android-signing` environment, or unreviewed changes to `android/` and release workflows protected by `CODEOWNERS`.

The tabs of one browser instance inherently share one sign-in. A page can only save to the account that it was loaded for. When another account signs in, the old tab will stop saving. This needs CSRF protection. With `disableCsrfProtection` enabled, an old tab can save into the account that signed in since.

While we strive to ensure the security of this project, please note that there may be limitations on response times and mitigations due to our team's small scope.

## Trusted Input

Some input runs as part of SillyBunny, with its access to your data, and we do not treat it as hostile:

- Third-party extensions and server plugins. Server plugins are off by default, and we are not responsible for any damage that installing a third-party extension causes.
- Backup archives. An import restores every file of the account, including its extensions, settings, and saved API keys. Be mindful of these as they contain sensitive data.

Install or import these only from a source that you trust. A report that depends on the user installing a malicious extension, server plugin, or backup archive is outside the scope of this policy.

---

## Agent Guidance

Agents working on security-sensitive code should preserve existing validation, sanitisation, CSRF, host-validation, rate-limit, secret-storage, and private-request-filtering behaviour unless the task explicitly changes it. Prefer compatibility-preserving hardening over schema churn, avoid logging secrets or prompt payloads by default, and verify both Bun and Node.js paths when touching backend request, update, or filesystem behaviour.
