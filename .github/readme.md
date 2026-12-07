<!-- This file mirrors the root README so GitHub renders the correct project homepage copy. -->

<h1 id="about-sillybunny">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-main-dark.png">
<img src="/screenshots/sillybunny-banner-main-light.png" alt="SillyBunny" width="100%">
</picture>
</h1>

[![Latest release](https://img.shields.io/github/v/release/SillyBunnyTeam/SillyBunny?label=latest%20release)](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest)
[![Release build](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/release.yml/badge.svg)](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/release.yml)
[![Docker image](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/docker-publish.yml/badge.svg?branch=staging)](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/docker-publish.yml)
[![Android build](https://img.shields.io/github/actions/workflow/status/SillyBunnyTeam/SillyBunny/android-build.yml?branch=staging&label=Android%20build)](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/android-build.yml)
[![Installers](https://img.shields.io/github/actions/workflow/status/SillyBunnyTeam/SillyBunny/bootstrap-smoke.yml?branch=staging&event=push&label=installers)](https://github.com/SillyBunnyTeam/SillyBunny/actions/workflows/bootstrap-smoke.yml)

**SillyBunny is a free and open-source application for character-based AI roleplay and story writing with a libadwaita design language.**

It is an unofficial fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern), designed for new users and power users alike, with human interface guidelines, performance and security enhancements, and modern agentic features at the forefront.

> [!NOTE]
> ### AI Disclaimer (Vibe Coding)
> Understand that we liberally use LLMs in this project to implement changes to the codebase. Humans thoroughly decide the design, engineering, and the scope of the program, and direct and test the work. You are more than welcome to contribute, with or without AI assistance, as long as you follow our [contribution guide](/docs/CONTRIBUTING.md) and understand your code well enough to explain it in your own words. Code quality matters; not the source.

> [!IMPORTANT]
> SillyBunny does not come included with an AI model. You are required to connect a model of your choice: either through an online API, or a local model that runs on your computer.

<p align="center">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-roleplay-desktop-dark.webp">
<img src="/screenshots/sillybunny-ui-roleplay-desktop-light.webp" alt="A Roleplay chat with the assistant Reisen in SillyBunny, in a desktop browser" width="100%">
</picture>
<br>
<sub>A Roleplay chat with Reisen, one of the built-in assistants.</sub>
</p>

---

## Table of Contents

- [About SillyBunny](#about-sillybunny)
- [Features](#features)
  - [UI/UX](#uiux)
  - [Performance](#performance)
  - [Security](#security)
  - [Additions](#additions)
  - [Compatibility](#compatibility)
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
- [Star History](#star-history)

<h2 id="features">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-features-dark.png">
<img src="/screenshots/sillybunny-banner-features-light.png" alt="Features and Project Philosophy" width="100%">
</picture>
</h2>

SillyBunny is intuitive by default and powerful when you need it. Your chat stays in focus, and its many settings stay out of the way until you explicitly open them. Our design takes direct inspiration from the GNOME interface guidelines and libadwaita styling, while keeping user customisation as a first-class feature.

### UI/UX

- **A focused user experience** — Distractions are kept to a minimum with a simple top-bar design, consistent menus, and no overlapping windows or nested menu spiralling. The main focus always remains on your current roleplay or story, and the UX is designed with this in mind.
- **Redesigned UI/UX** — SillyBunny has its own design language. It keeps the UI consistent so that you build muscle memory, supports people who are sensitive to motion or have impaired vision, and offers an opinionated yet curated default experience. A global search in the top bar finds any setting, character, lorebook entry, persona or agent in one place.
- **Dedicated mobile experience** — The mobile UI has just as much attention and care put into it as desktop, with its own dedicated, touch-friendly UX, tailor-made for modern phones and tablets.
- **Home screen** — An improved Home screen provides a quick start guide, a help handbook, recommended extensions, recent chats, and more!
- **Built-in assistants** — Assistants Reisen and Tewi are bundled with the program, and understand how SillyBunny works through a detailed lorebook. Ask them when you're stuck or curious about something!

<table>
<tr>
<td width="77.5%" align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-home-desktop-dark.webp">
<img src="/screenshots/sillybunny-ui-home-desktop-light.webp" alt="The SillyBunny Home screen in a desktop browser" width="100%">
</picture>
<br>
<sub>The Home screen.</sub>
</td>
<td width="22.5%" align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-roleplay-mobile-dark.webp">
<img src="/screenshots/sillybunny-ui-roleplay-mobile-light.webp" alt="A Roleplay chat in SillyBunny on a phone" width="100%">
</picture>
<br>
<sub>The same chat on a phone.</sub>
</td>
</tr>
</table>

<details>
<summary>More screenshots: settings, characters, the editors and the phone layout</summary>
<br>
<table>
<tr>
<td width="50%" align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-settings-desktop-dark.webp">
<img src="/screenshots/sillybunny-ui-settings-desktop-light.webp" alt="The Interface page of the SillyBunny settings" width="100%">
</picture>
<br>
<sub>The Interface page of the settings.</sub>
</td>
<td width="50%" align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-characters-desktop-dark.webp">
<img src="/screenshots/sillybunny-ui-characters-desktop-light.webp" alt="The Characters window with the bundled characters" width="100%">
</picture>
<br>
<sub>The Characters window.</sub>
</td>
</tr>
<tr>
<td width="50%" align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-character-editor-desktop-dark.webp">
<img src="/screenshots/sillybunny-ui-character-editor-desktop-light.webp" alt="The character editor, open on the assistant Reisen" width="100%">
</picture>
<br>
<sub>The character editor.</sub>
</td>
<td width="50%" align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-prompt-editor-desktop-dark.webp">
<img src="/screenshots/sillybunny-ui-prompt-editor-desktop-light.webp" alt="The prompt editor with the prompt order of the default preset" width="100%">
</picture>
<br>
<sub>The prompt editor.</sub>
</td>
</tr>
</table>
<table align="center">
<tr>
<td align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-home-mobile-dark.webp">
<img src="/screenshots/sillybunny-ui-home-mobile-light.webp" alt="The SillyBunny Home screen on a phone" width="220">
</picture>
<br>
<sub>Home on a phone.</sub>
</td>
<td align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-conversation-mobile-dark.webp">
<img src="/screenshots/sillybunny-ui-conversation-mobile-light.webp" alt="Conversation mode in SillyBunny on a phone" width="220">
</picture>
<br>
<sub>Conversation mode on a phone.</sub>
</td>
</tr>
</table>
</details>

### Performance

- **Performance through Bun** — Bun is used as the default runtime for most supported platforms (SillyTavern + Bun = SillyBunny!). Bun is well regarded for its higher performance ceiling compared to Node.js, while retaining almost full backwards compatibility.
- **Database optimisation** — SillyBunny has been optimised in many ways to ensure better performance with larger character and chat libraries. A local SQLite index keeps track of your characters and conversations, so lists load without reading every file again. Chats are saved, loaded and searched with fewer disk operations. Long lists are built in batches, phones receive smaller thumbnails, and the heavier parts of the program load only when they are first needed.

### Security

- **Sandboxed card scripts** — Scripts inside character cards run in a sandbox with no network access, and only after you confirm them.
- **Verified releases** — Every release comes with checksums and a build provenance attestation. The Android app only accepts updates that are signed with the same certificate.
- **Security before features** — We review the security implications of every larger feature before we add it. See [docs/SECURITY.md](/docs/SECURITY.md) for our full policy.

### Additions

- **Android app** — SillyBunny has its own Android application that runs everything on your phone, with its own setup, repair and update screens. Say goodbye to Termux and terminal commands!
- **Easy install and updates** — We provide installer files for Windows, Linux and macOS. The installer files automatically set up git and the correct environment without you needing to fumble with it yourself. SillyBunny automatically checks for updates each time it starts, and you can update or switch branches from inside the app.
- **Extra chat modes** — Roleplay mode is inherited from upstream SillyTavern, and is made for long scenes and stories. Conversation mode looks and feels like a messaging app, with reactions, pinned messages and folders. There will be more to come in the future.
- **In-chat agents** — Parallel tasks that can run with a separate model, defined with prompting. Consider them as extra models that can affect the main LLM output directly before, after, or alongside the main response. We include many ready-to-go templates to give you some ideas. For instance: you can proofread an output for slop *after* the main model has written it.
- **Ready to use** — SillyBunny comes with presets, extensions, themes and sample characters, so you can start with minimal configuration.

<table>
<tr>
<td width="50%" align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-conversation-desktop-dark.webp">
<img src="/screenshots/sillybunny-ui-conversation-desktop-light.webp" alt="Conversation mode in SillyBunny, with a thread open and a reaction on a message" width="100%">
</picture>
<br>
<sub>Conversation mode, with reactions.</sub>
</td>
<td width="50%" align="center" valign="top">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-ui-agents-desktop-dark.webp">
<img src="/screenshots/sillybunny-ui-agents-desktop-light.webp" alt="The in-chat agents list with five agents, three of them switched on" width="100%">
</picture>
<br>
<sub>In-chat agents made from the bundled templates.</sub>
</td>
</tr>
</table>

### Compatibility

- **Compatible with SillyTavern** — SillyBunny strives to be backwards compatible with SillyTavern where possible. You can import your SillyTavern data directly into SillyBunny with minimal hassle. Extensions, prompts, characters, and such remain largely compliant with upstream, outside of major UI work.
- **Upstream fast-forwarding** — We check upstream SillyTavern's open pull requests and merge the ones that we deem important, useful, or critical ahead of time. We also like to experiment more and implement new features at a faster pace compared to SillyTavern, so you can expect more experimental or ambitious ideas here.

...and much more to come!

To read more about our goals in detail, see [docs/PRODUCT.md](/docs/PRODUCT.md).

<h2 id="installation">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-install-dark.png">
<img src="/screenshots/sillybunny-banner-install-light.png" alt="Installation and Getting Started" width="100%">
</picture>
</h2>

Choose your device below. Each download is available on our [latest release](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest) page, under **Assets**. A changelog is also provided with each new release.

For more installation options, flags, and for help with problems, see our full installation guide: [docs/INSTALLATION.md](/docs/INSTALLATION.md).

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
> The APK needs Android 10 or later, about 1.34 GB of free storage, and an internet connection during setup. For unsupported devices, please read the Termux section in [docs/INSTALLATION.md](/docs/INSTALLATION.md#termux-unsupported).

### Docker

If you use Docker, SillyBunny has an official image available: `ghcr.io/sillybunnyteam/sillybunny`. Installation steps are in [docs/INSTALLATION.md](/docs/INSTALLATION.md#install-with-docker).

### First Run

1. SillyBunny runs and opens in your browser. If it does not, open `http://127.0.0.1:4444`.
2. A welcome window asks for your Persona name. Your characters use this name to refer to you.
3. You arrive at SillyBunny's Home screen. The getting started list there shows you how to connect a model and get your first chat started.

### Moving from SillyTavern

SillyBunny fully supports SillyTavern backups and data transfers. In SillyBunny, open **Customize > Data & Security** and find **Import & Restore**. You can import your SillyTavern folder directly through a path, or import a SillyTavern backup ZIP.

### Updating

SillyBunny automatically checks for updates each time you start it, so you usually do not need to do anything.

To update while SillyBunny is open, go to **Customize > Data & Security**. In **Updates & Restart**, select **Check for Updates**, and then **Update & Restart**.

In the Android app, open **Settings > Updates**.

> [!TIP]
> Make a backup before an update. Open **Customize > Data & Security**, and select **Download Backup** in **Export**.

<h2 id="contributing">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-contributing-dark.png">
<img src="/screenshots/sillybunny-banner-contributing-light.png" alt="Contributing" width="100%">
</picture>
</h2>

We welcome contributions of every size, from a small fix to a new feature. You do not need to be an expert to start - we are happy to look into features and fixes that align with our project philosophy. If you can't program, we are also very happy to accept translation and documentation work!

Please refer to our contributing guide on how to set up a developer environment, what we look for, and how to publish your work: [docs/CONTRIBUTING.md](/docs/CONTRIBUTING.md).

<h2 id="credits">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-credits-dark.png">
<img src="/screenshots/sillybunny-banner-credits-light.png" alt="Credits" width="100%">
</picture>
</h2>

**The SillyBunny team:** Geechan, TheLonelyDevil and voldomero.

**Contributors:** cspiritsong.

**Thank you to:**

- **purachina**, who first created SillyBunny and contributed to the initial parts of the program, alongside providing a lot of the in-chat agent templates.
- **Cohee, Wolfsblvt, RossAscends** and all [SillyTavern contributors](https://github.com/SillyTavern/SillyTavern/graphs/contributors). SillyBunny would not exist without their work.
- **ZUN and Team Shanghai Alice**, for Reisen and Tewi from the Touhou Project.
- **RivelleDays**, for the Moonlit Echoes chat styles.

**Artwork.** All custom artwork in SillyBunny, including the logo, is AI-generated. It is shared under the [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) licence. Reisen Udongein Inaba and Tewi Inaba are characters from Touhou Project by Team Shanghai Alice. Our artwork of them is unofficial fan work, and SillyBunny is not affiliated with or endorsed by Team Shanghai Alice. For the details, see the [art notice](/assets-src/art/NOTICE.md).

**Emoji.** Conversation emoji are drawn with graphics from [Twemoji](https://github.com/jdecked/twemoji) (© 2014–2021 Twitter, © 2022–present Jason Sofonia and Justine De Caires), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), converted into a font. Emoji names and keywords come from the [Unicode CLDR](https://cldr.unicode.org/) through [Emojibase](https://github.com/milesj/emojibase) (MIT), under the [Unicode License V3](https://www.unicode.org/license.txt).

**Other software.** The About window in the app lists the fonts and libraries that SillyBunny uses.

**Licence.** SillyBunny is free software under the [AGPL-3.0](/LICENSE) licence. It comes with NO warranty, to the extent permitted by law. You are free to fork this project as long as you retain this licence and its terms in full.

<h2 id="community-and-support">
<picture>
<source media="(prefers-color-scheme: dark)" srcset="/screenshots/sillybunny-banner-community-dark.png">
<img src="/screenshots/sillybunny-banner-community-light.png" alt="Community and Support" width="100%">
</picture>
</h2>

- **Found a bug, or have a feature request?** Tell us in the [issue tracker](https://github.com/SillyBunnyTeam/SillyBunny/issues).
- **Have a question?** Ask it in our [Discussions](https://github.com/SillyBunnyTeam/SillyBunny/discussions).
- **Want to talk to us or the SillyBunny community?** Join our Discord: TODO(copy)
- **Does the problem also happen in SillyTavern?** Then it is best to report it directly upstream to the [SillyTavern project](https://github.com/SillyTavern/SillyTavern/issues).
- **Found a security problem?** Please report it in private. [docs/SECURITY.md](/docs/SECURITY.md) explains how.

For more ways to get help, see our support guide: [docs/SUPPORT.md](/docs/SUPPORT.md).

<!-- TODO(copy): the Discord invite link is not ready yet. -->

---

## Star History

<a href="https://www.star-history.com/?repos=sillybunnyteam%2Fsillybunny&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=sillybunnyteam/sillybunny&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=sillybunnyteam/sillybunny&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=sillybunnyteam/sillybunny&type=date&legend=top-left" />
 </picture>
</a>
