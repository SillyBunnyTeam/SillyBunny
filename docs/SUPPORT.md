# SILLYBUNNY SUPPORT

This document explains where to get help with SillyBunny, and how to report a problem or suggest a feature.

## Table of Contents

- [Help in the App](#help-in-the-app)
- [Installation and Update Problems](#installation-and-update-problems)
- [Report a Bug](#report-a-bug)
- [Request a Feature](#request-a-feature)
- [Problems That Also Happen in SillyTavern](#problems-that-also-happen-in-sillytavern)
- [Security Problems](#security-problems)
- [Community](#community)
- [What We Cannot Help With](#what-we-cannot-help-with)

---

## Help in the App

SillyBunny has its own help, so start there:

- **Help handbook** — Press F1, or open the Main Menu on the Home screen and select **Help**.
- **Getting started list** — The Home screen shows how to connect a model and start your first chat.
- **Assistants** — Reisen and Tewi are on the Home screen. They know how SillyBunny works, so you can ask them a question in a chat. You need a connected model to talk to them.
- **Keyboard shortcuts** — Open the Main Menu and select **Keyboard Shortcuts**.

---

## Installation and Update Problems

Read the [Troubleshooting](INSTALLATION.md#troubleshooting) section of the installation guide first. It lists the messages that the installer, the launchers and the Android app show, and what to do about each one.

---

## Report a Bug

Open a [bug report](https://github.com/SillyBunnyTeam/SillyBunny/issues/new/choose) in the issue tracker. Before you send it:

1. Search the [existing issues](https://github.com/SillyBunnyTeam/SillyBunny/issues?q=is%3Aissue). Somebody may have reported the problem already.
2. Update SillyBunny to the latest release, and check that the problem is still there.
3. Disable your third-party extensions, and check again. If the problem is gone, report it to the author of the extension.
4. Copy the debug information. On the Home screen, open the Main Menu and select **About SillyBunny**, then **Troubleshooting**. Select **Copy**, and paste the text into the report.

In the report, give the steps that cause the problem, what you expected, and what happened. Add logs or screenshots when you have them, and remove API keys and personal information first. Please write in English.

---

## Request a Feature

Open a [feature request](https://github.com/SillyBunnyTeam/SillyBunny/issues/new/choose) in the issue tracker. Say what you would like SillyBunny to do, and what problem it solves.

We look into requests that fit the goals of the project, which [PRODUCT.md](PRODUCT.md#project-goals) describes. We cannot promise that we will implement a request, but we will seriously consider it.

If you want to build the feature yourself, read [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Problems That Also Happen in SillyTavern

SillyBunny is a fork of SillyTavern. If the same problem happens in SillyTavern, it is best to report it to the [SillyTavern project](https://github.com/SillyTavern/SillyTavern/issues). We receive the fix with a later sync.

---

## Security Problems

Do not report a security problem in a public issue. Report it in private, as [SECURITY.md](SECURITY.md#reporting-a-vulnerability) explains.

---

## Community

Join our Discord to talk to us and to other SillyBunny users: TODO(copy)

<!-- TODO(copy): the Discord invite link is not ready yet. -->

---

## What We Cannot Help With

- **Other programs** — We cannot help with reverse proxies, third-party servers, or other forks of SillyTavern.
- **Third-party extensions** — Ask the author of the extension.
- **Termux** — Termux is unsupported. On Android, use the SillyBunny app. See [Termux (Unsupported)](INSTALLATION.md#termux-unsupported).
- **ZIP installs** — From v2.0.0, SillyBunny supports only an install made with the installer, with `git clone`, or with Docker. The installer can copy the data of an old ZIP install; see [Troubleshooting](INSTALLATION.md#troubleshooting).
