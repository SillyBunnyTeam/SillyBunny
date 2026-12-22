---
name: sb-installs
description: Change how SillyBunny installs, starts, updates or chooses its runtime - the launchers (start.sh, Start.bat and their variants), the bootstrap installers, Docker, the self-update and the in-app updater, Bun and Node.js versions, dependencies, lock files and .npmrc. Not for the Android app (sb-android).
---

# Installs, Launchers and Updates

Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. The section of [docs/INSTALLATION.md](../../../docs/INSTALLATION.md) for the behaviour that you change: [the installer](../../../docs/INSTALLATION.md#install-sillybunny-with-an-installer-file), [Docker](../../../docs/INSTALLATION.md#install-with-docker), [a git clone and its launchers](../../../docs/INSTALLATION.md#install-from-a-git-clone), [the runtime](../../../docs/INSTALLATION.md#choosing-the-runtime) or [updates](../../../docs/INSTALLATION.md#updating).
2. [AGENTS.md § Hard rules](../../../AGENTS.md#hard-rules) and [docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules): Bun and Node.js, `.npmrc`, no ZIP install path.
3. For `scripts/bootstrap/`: [AGENTS.md § Repo map](../../../AGENTS.md#repo-map).
4. [docs/SECURITY.md § Scope](../../../docs/SECURITY.md#scope) and [Agent Guidance](../../../docs/SECURITY.md#agent-guidance).
5. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then [Runtimes, launchers and Bun differences](../../../docs/lessons/runtimes-and-launchers.md), above all [Launcher twins](../../../docs/lessons/runtimes-and-launchers.md#launcher-twins), and [Dependencies, lock files and Android packaging](../../../docs/lessons/dependencies-and-android-packaging.md).
6. The ledger entries for the files that you change: search [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md) for each path.
7. For a test: `sb-testing`, and [Testing: server routes, files, processes and platforms](../../../docs/lessons/testing-server-units-and-platforms.md).

## Steps

1. List the platforms, launchers and runtimes that the change reaches (Read 1 and Launcher twins in Read 5).
2. Make the change in each of them, and check it against Read 2, 4 and 5.
3. When the change reaches an APK input, also follow `sb-android`.
4. Test it (Read 7), and start the server in both runtimes, as [docs/CONTRIBUTING.md § Checks Before You Open It](../../../docs/CONTRIBUTING.md#checks-before-you-open-it) says.
5. When the steps or the behaviour in `docs/INSTALLATION.md`, `README.md` or the Lexicon change, follow `sb-documentation`.
6. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish). Report each platform that you did not test.
