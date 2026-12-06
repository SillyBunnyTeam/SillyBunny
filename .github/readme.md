<!-- This file mirrors the root README so GitHub renders the correct project homepage copy. -->

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-main-dark.png">
<img src="/screenshots/sillybunny-banner-main-light.png" alt="SillyBunny" width="100%">
</picture>

[![Latest release](https://img.shields.io/github/v/release/SillyBunnyTeam/SillyBunny?label=latest%20release)](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest)
[![Release build](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/release.yml/badge.svg)](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/release.yml)
[![Docker image](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/docker-publish.yml/badge.svg?branch=staging)](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/docker-publish.yml)
<!-- TODO: separate build badges for the Android app and the desktop installers. No workflow builds either of them on a branch today, so a badge would show "no status". They need a small CI change first. -->

**SillyBunny is a free app for AI roleplay and story writing.** You chat with characters, write stories with them, and keep everything on your own device.

> [!NOTE]
> ### AI Disclaimer (Vibe Coding)
> We liberally use LLMs in this project to implement changes to the codebase. People decide the design and the scope of the program, direct the work and test it. You are more than welcome to contribute with AI assistance, as long as you follow our [contribution guide](/docs/CONTRIBUTING.md) and understand your code well enough to explain it in your own words. Code quality matters; not the source.

## Table of Contents

- [About SillyBunny](#about-sillybunny)
- [Features](#features)
- [Installation](#installation)
  - [Windows](#windows)
  - [Linux and macOS](#linux-and-macos)
  - [Android](#android)
  - [Docker](#docker)
  - [First Run](#first-run)
  - [Moving from SillyTavern](#moving-from-sillytavern)
  - [Updating](#updating)
- [Contributing](#contributing)
- [Credits](#credits)
- [Community and Support](#community-and-support)

## About SillyBunny

SillyBunny is an unofficial fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern). If you already use SillyTavern, your characters, chats, presets and extensions work here too.

On top of that, SillyBunny gives you:

- A clean screen that keeps your chat or story in the centre.
- A layout made for both desktop and phones, and an Android app.
- A faster engine, which helps most when you have many characters.
- New features made for modern AI models.

> [!IMPORTANT]
> SillyBunny does not come with an AI model. You connect it to a model of your choice: an online service, or a model that runs on your own computer.

<!-- TODO(copy): screenshots are not ready yet. -->
<!-- SCREENSHOT SLOT: Home, desktop (screenshots/sillybunny-ui-home-desktop.png) -->

<!-- SCREENSHOT SLOT: Roleplay chat, desktop (screenshots/sillybunny-ui-roleplay-desktop.png) -->

<!-- SCREENSHOT SLOT: Conversation mode, desktop (screenshots/sillybunny-ui-conversation-desktop.png) -->

<!-- SCREENSHOT SLOT: settings or Characters panel, desktop (screenshots/sillybunny-ui-settings-desktop.png) -->

<!-- SCREENSHOT SLOT: one row of three phone shots (file names set at capture, Phase 4) -->

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-features-dark.png">
<img src="/screenshots/sillybunny-banner-features-light.png" alt="Features and Project Philosophy" width="100%">
</picture>

## Features

SillyBunny is simple by default and powerful when you need it. Your chat stays in focus, and the many settings stay out of the way until you open them. Our design follows the GNOME interface guidelines.

To read more about our goals, see [docs/PRODUCT.md](/docs/PRODUCT.md).

- **A focused screen** — One top bar leads to everything: your connection, your settings, Home, your characters and search. Nothing else competes with your chat.
- **Home** — A start page with your recent chats and a short list that helps you get started.
- **Built-in assistants** — Reisen and Tewi know how SillyBunny works. Ask them when you are stuck.
- **Two ways to chat** — Roleplay mode is made for long scenes and stories. Conversation mode looks and feels like a messaging app, with reactions, pinned messages and folders.
- **In-chat agents** — Optional helpers that work with each reply. They can keep track of your story, add surprises, or leave notes beside the chat. Many ready-made agents are included.
- **Ready to use** — SillyBunny comes with presets, extensions, themes and sample characters, so you can start at once.
- **Works with SillyTavern** — Bring your SillyTavern data with you, and keep using SillyTavern extensions.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-install-dark.png">
<img src="/screenshots/sillybunny-banner-install-light.png" alt="Installation and Getting Started" width="100%">
</picture>

## Installation

Choose your device below. Each download is on our [latest release](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest) page, under **Assets**. The release page also tells you what is new.

For more options and for help with problems, see the full guide: [docs/INSTALLATION.md](/docs/INSTALLATION.md).

### Windows

1. Open the [latest release](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest).
2. Download `Install-SillyBunny.cmd` and `Install-SillyBunny.ps1` into the same folder.
3. Double-click `Install-SillyBunny.cmd`.
4. Answer the questions, or press Enter to accept each suggestion.

SillyBunny then opens in your browser. To start it again later, run `Start.bat` in your SillyBunny folder.

### Linux and macOS

1. Open the [latest release](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest).
2. Download `install.sh`.
3. Open a terminal in the folder that holds the file.
4. Run this command:

   ```
   bash install.sh
   ```

5. Answer the questions, or press Enter to accept each suggestion.

SillyBunny then opens in your browser. To start it again later, run `./start.sh` in your SillyBunny folder.

### Android

1. Open the [latest release](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest) on your phone.
2. Download `SillyBunny-android-arm64-v8a.apk`.
3. Open the file. If Android asks, allow your browser to install apps.
4. Open **SillyBunny** and follow the setup screen.

> [!NOTE]
> The app needs Android 10 or later, about 1.34 GB of free storage, and an internet connection during setup.

### Docker

If you use Docker, SillyBunny has an image: `ghcr.io/sillybunnyteam/sillybunny`. The steps are in [docs/INSTALLATION.md](/docs/INSTALLATION.md#install-with-docker).

### First Run

1. SillyBunny opens in your browser. If it does not, open `http://127.0.0.1:4444`.
2. A welcome window asks for your name. Your characters use this name for you.
3. You arrive at Home. The getting started list there shows you what to do next, such as connecting an AI model.

### Moving from SillyTavern

You do not need to start again. In SillyBunny, open **Customize > Data & Security** and find **Import & Restore**. You can import your SillyTavern folder, or a backup ZIP that SillyTavern made.

### Updating

SillyBunny checks for updates each time you start it, so you usually do not need to do anything.

To update while SillyBunny is open, go to **Customize > Data & Security**. In **Updates & Restart**, select **Check for Updates**, and then **Update & Restart**.

In the Android app, open **Settings > Updates**.

> [!TIP]
> Make a backup before an update. Open **Customize > Data & Security**, and select **Download Backup** in **Export**.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-contributing-dark.png">
<img src="/screenshots/sillybunny-banner-contributing-light.png" alt="Contributing" width="100%">
</picture>

## Contributing

We welcome help of every size, from a small fix to a new feature. You do not need to be an expert to start.

Our guide explains how to set up, what we look for, and how to send your work: [docs/CONTRIBUTING.md](/docs/CONTRIBUTING.md).

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-credits-dark.png">
<img src="/screenshots/sillybunny-banner-credits-light.png" alt="Credits" width="100%">
</picture>

## Credits

**The SillyBunny team:** Geechan, TheLonelyDevil and voldomero.

**Contributors:** cspiritsong, and Platberlitz in the past.

**Thank you to:**

- **purachina**, who first created SillyBunny.
- **Cohee, Wolfsblvt, RossAscends** and all [SillyTavern contributors](https://github.com/SillyTavern/SillyTavern/graphs/contributors). SillyBunny would not exist without their work.
- **ZUN**, for Reisen and Tewi from the Touhou Project.
- **RivelleDays**, for the Moonlit Echoes chat styles.

**Artwork.** All custom artwork in SillyBunny, including the logo, is AI-generated. It is shared under the [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) licence. Reisen Udongein Inaba and Tewi Inaba are characters from Touhou Project by Team Shanghai Alice. Our artwork of them is unofficial fan work, and SillyBunny is not affiliated with or endorsed by Team Shanghai Alice. For the details, see the [art notice](/assets-src/art/NOTICE.md).

**Emoji.** Conversation emoji are drawn with graphics from [Twemoji](https://github.com/jdecked/twemoji) (© 2014–2021 Twitter, © 2022–present Jason Sofonia and Justine De Caires), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), converted into a font. Emoji names and keywords come from the [Unicode CLDR](https://cldr.unicode.org/) through [Emojibase](https://github.com/milesj/emojibase) (MIT), under the [Unicode License V3](https://www.unicode.org/license.txt).

**Other software.** The About window in the app lists the fonts and libraries that SillyBunny uses.

**Licence.** SillyBunny is free software under the [AGPL-3.0](/LICENSE) licence.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-community-dark.png">
<img src="/screenshots/sillybunny-banner-community-light.png" alt="Community and Support" width="100%">
</picture>

## Community and Support

- **Found a bug, or have an idea?** Tell us in the [issue tracker](https://github.com/SillyBunnyTeam/SillyBunny/issues).
- **Want to talk to us?** Join our Discord: TODO(copy)
- **Does the problem also happen in SillyTavern?** Then it is best to report it to the [SillyTavern project](https://github.com/SillyTavern/SillyTavern/issues).
- **Found a security problem?** Please report it in private. [docs/SECURITY.md](/docs/SECURITY.md) explains how.

<!-- TODO(copy): the Discord invite link is not ready yet. -->

[![Star history chart](https://api.star-history.com/chart?repos=SillyBunnyTeam/SillyBunny&type=date&legend=top-left)](https://www.star-history.com/?repos=SillyBunnyTeam%2FSillyBunny&type=date&legend=top-left)
