# SILLYBUNNY SUPPORT

Welcome! If you're confused about something in SillyBunny, want to understand how to report a problem or suggest a feature, or want to understand how something works, please refer to this document.

## Table of Contents

- [Application Help](#application-help)
- [Technical Documentation](#technical-documentation)
- [Installation and Update Problems](#installation-and-update-problems)
- [Report a Bug](#report-a-bug)
- [Request a Feature](#request-a-feature)
- [Problems That Also Happen in SillyTavern](#problems-that-also-happen-in-sillytavern)
- [Security Problems](#security-problems)
- [Community](#community)
- [What We Cannot Help With](#what-we-cannot-help-with)

---

## Application Help

SillyBunny comes bundled with some features to help explain how things work. Refer to the in-app documentation first if you're unsure where to start.

- **Getting started list** — We provide a quick start guide on SillyBunny's Home screen that shows you how to connect a model and get started with the bare minimum for chatting.
- **Help handbook** — SillyBunny has a detailed Help handbook included. Press F1, or open the hamburger menu on the Home screen and select **Help** to access it. We document all our new features and the UI flow here; it is a good place to start.
- **Assistants** — If you need more specialised help beyond what's included, you can refer to our two built-in assistants: Reisen and Tewi, accessed through the Home screen. They understand how SillyBunny works through their built-in lorebook, so you can ask them more personalised questions about the program. You will need to connect a model first to talk to them.
- **Keyboard shortcuts** — SillyBunny can be navigated purely with the keyboard. Open the hamburger menu on the Home screen and select **Keyboard Shortcuts** for more details.

---

## Technical Documentation

If you'd like a technical explanation of SillyBunny's design, read our [DeepWiki page](https://deepwiki.com/SillyBunnyTeam/SillyBunny). It covers SillyBunny's architecture, subsystems and code in detail, for developers and anyone curious about what happens under the hood.

Disclaimer: the wiki is AI-generated and automated from a recent release's code and documents, so the usual disclaimers about AI-generated documentation apply here. Still, you may find it useful for educational purposes.

---

## Installation and Update Problems

Read the [Troubleshooting](INSTALLATION.md#troubleshooting) section of our installation guide first. It lists each installer's message output, and how to parse and troubleshoot each one.

---

## Report a Bug

If you find a bug or problem within SillyBunny, please feel free to open a [bug report](https://github.com/SillyBunnyTeam/SillyBunny/issues/new/choose) in the issue tracker. Before you send a bug report:

1. Search the [existing issues](https://github.com/SillyBunnyTeam/SillyBunny/issues?q=is%3Aissue). Somebody may have reported the problem already.
2. Update SillyBunny to the latest release, and check that the problem is still there.
3. Disable your third-party extensions, and check again. If the problem is gone, report it to the author of the extension.
4. Copy SillyBunny's debug information. On the Home screen, open the hamburger menu and select **About SillyBunny**, then **Troubleshooting**. Select **Copy**, and paste the text into the report.

In your report, please give each individual step to replicate the problem, the behaviour you expected, and what actually happened. Add logs or screenshots if possible, as they will help us further narrow down an issue. Write your post in English. **Please be mindful to remove API keys and any sensitive personal information first.**

---

## Request a Feature

Do you have something you'd like to be added or changed in SillyBunny? We'd love to hear it. Open a [feature request](https://github.com/SillyBunnyTeam/SillyBunny/issues/new/choose) in the issue tracker. Say what you would like SillyBunny to do, and what problem it solves.

We look into requests that fit the goals of the project, which [PRODUCT.md](PRODUCT.md#project-goals) describes. We cannot promise that we will implement a request, but we will seriously consider it.

If you want to help build the feature yourself, read [CONTRIBUTING.md](CONTRIBUTING.md) and submit a pull request in our repository. We will review it when we can.

---

## Problems That Also Happen in SillyTavern

SillyBunny is a fork of SillyTavern. If you encounter a problem that also happens in SillyTavern, it is best to report it to the [SillyTavern project](https://github.com/SillyTavern/SillyTavern/issues). Because SillyBunny is synced with upstream SillyTavern, we will receive the fix with a later sync, and both projects will benefit as a result. If there is a feature request or bug report that goes unresolved for an extended period of time upstream, we will consider implementing it directly in SillyBunny.

---

## Security Problems

Do not report a security problem in a public issue. Report it in private, as [SECURITY.md](SECURITY.md#reporting-a-vulnerability) explains.

---

## Community

- **GitHub Discussions** — Ask a question in the [Q&A](https://github.com/SillyBunnyTeam/SillyBunny/discussions/categories/q-a) category of our [Discussions](https://github.com/SillyBunnyTeam/SillyBunny/discussions). The other categories are open for ideas, showing your work, and general talk.
- **Discord** — Join our Discord to talk to us and to other SillyBunny users! TODO(copy)

<!-- TODO(copy): the Discord invite link is not ready yet. -->

---

## What We Cannot Help With

- **Other programs** — We cannot help with reverse proxies, third-party servers, or other forks of SillyTavern.
- **Third-party extensions** — Ask the author of the extension directly. However, if you'd like to see a port of a SillyTavern extension that doesn't work in SillyBunny, please let us know and we will consider porting it.
- **Termux** — Termux is unsupported. On Android, use the SillyBunny app. See [Termux (Unsupported)](INSTALLATION.md#termux-unsupported).
- **ZIP installs** — From v2.0.0, SillyBunny supports only installs made with the installer, with `git clone`, with Docker, or with the Android app. The installer can copy the data of an old ZIP install; see [Troubleshooting](INSTALLATION.md#troubleshooting).
