# SillyBunny Installation Guide

Welcome! This document explains in greater detail how to install, start and update SillyBunny. It also lists every launcher and each platform's runtime options.

## Table of Contents

- [Application Requirements](#application-requirements)
- [Install SillyBunny with an installer file](#install-sillybunny-with-an-installer-file)
- [Install with Docker](#install-with-docker)
- [Install on Android](#install-on-android)
- [Install from a Git Clone](#install-from-a-git-clone)
- [Choosing the Runtime](#choosing-the-runtime)
- [Low-memory Mode](#low-memory-mode)
- [Updating](#updating)
- [The Staging Branch](#the-staging-branch)
- [Moving from SillyTavern](#moving-from-sillytavern)
- [Termux (Unsupported)](#termux-unsupported)
- [Troubleshooting](#troubleshooting)

## Glossary

- **Installer** — a script file that downloads SillyBunny, prepares it for updates, and then starts it.
- **Launcher** — a startup script in the install folder that starts SillyBunny. By default, it checks for updates first.
- **Runtime** — the program that runs the server. SillyBunny runs on Bun or on Node.js.

---

## Application Requirements

You need the following to install SillyBunny. Most dependencies are automatically installed when using our installer files or launchers:

- **Git** — Every install except Docker and the Android app needs Git, because updates are reliant on it. The installer and the launchers automatically install Git when it is missing.
- **Bun** — Version 1.4.5 or later. The launchers automatically install Bun when it is missing.
- **Node.js** — Version 22.13 or later, with npm. You need it when you choose Node.js, and on macOS, where it is the default. On macOS, Termux and Linux the launchers automatically install it when it is missing. On Windows, you will have to install it yourself from [https://nodejs.org/](https://nodejs.org/). Please note that Node.js versions older than 22.13 turn off the character cache and the conversation index features.
- **Internet** — The first start downloads packages from npm. The installer and the Android app also download directly from GitHub.
- **Docker** — For the Docker install only: Docker with the `docker compose` command.
- **Android** — Android 10 or later on a 64-bit ARM device (`arm64-v8a`), and about 1.34 GB of free storage.
- **Browser** — Safari and iOS Safari 16.4 or later, and the current releases of Chromium and Firefox browsers.

---

## Install SillyBunny with an installer file

The installer downloads SillyBunny, sets up git for updates, and starts SillyBunny. We recommend that you download the installer from the release page. The release page also shows what is new in that release. This is our recommended installation method.

### Windows

1. Open the [latest release](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest).
2. Under **Assets**, download `Install-SillyBunny.cmd` and `Install-SillyBunny.ps1` into the same folder. Do not use the folder that you want to install into.
3. Double-click `Install-SillyBunny.cmd`.
4. Answer the setup wizard's questions, or press Enter to accept each default.
5. Press Enter when the wizard asks you to begin.
6. Wait. The installer prints `[SillyBunny] Downloading SillyBunny (release) into` and the install folder. The default folder is `%USERPROFILE%\SillyBunny`.
7. Wait until the console prints a line that starts with `Go to:`. SillyBunny opens your browser. If it does not, open the address in that line.

To start SillyBunny again, run `Start.bat` in the install folder.

If Git is missing, the installer installs it with winget, Chocolatey or Scoop. If none of them exists, the installer downloads a portable Git (MinGit 2.56.0) and checks its SHA-256 checksum.

### Linux and macOS

1. Open the [latest release](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest).
2. Under **Assets**, download `Install-SillyBunny.sh`.
3. Open a terminal in the folder that holds the file.
4. Run `bash Install-SillyBunny.sh`.
5. Answer the setup wizard's questions, or press Enter to accept each default.
6. Wait. The installer prints `[SillyBunny] Downloading SillyBunny (release) into` and the install folder. The default folder is `~/SillyBunny`.
7. Wait until the terminal prints a line that starts with `Go to:`. SillyBunny opens your browser. If it does not, open the address in that line.

To start SillyBunny again, run `./start.sh` in the install folder.

If Git is missing, the installer installs it. On Linux, it uses `apt-get`, `dnf`, `yum`, `pacman`, `zypper` or `apk`, and needs root access or `sudo`. On macOS, it opens the Command Line Tools installer. When that installer finishes, run the SillyBunny installer again.

The installer also detects Termux. See [Termux (Unsupported)](#termux-unsupported).

### Install from the Command Line

If you cannot download the files, one command can download and run the installer.

On Windows, run this command in PowerShell. The setup wizard runs as in the steps above.

```
irm https://github.com/SillyBunnyTeam/SillyBunny/releases/latest/download/Install-SillyBunny.ps1 | iex
```

On Linux and macOS, run this command in a terminal. An installer that runs through a pipe does not ask questions. It uses the defaults.

```
curl -fsSL https://github.com/SillyBunnyTeam/SillyBunny/releases/latest/download/Install-SillyBunny.sh | bash
```

### Installer Options

The setup wizard asks for the install folder, the runtime and whether to start SillyBunny. It also asks for an older SillyBunny folder to copy data from - this step is optional. On macOS, it does not ask for the runtime. On Windows ARM64, Linux ARM and Termux, accepting the wizard defaults starts with Bun on that first launch, while later launcher starts default to Node.js when Node.js is installed (and always on Termux).

After the install, you can change the branch or update SillyBunny in the app. See [Updating](#updating) and [The Staging Branch](#the-staging-branch).

You only need the options below when you run the installer from the command line. The wizard does not run when you give an option. On Linux, macOS and Termux, it also does not run when the installer runs through a pipe.

| Linux, macOS, Termux | Windows | What it does |
|----------------------|---------|--------------|
| `--dir <path>` | `-Dir` | Sets the install folder. The default is `~/SillyBunny` (`%USERPROFILE%\SillyBunny` on Windows). The folder must be empty or not exist. |
| `--ref <branch-or-tag>` | `-Ref` | Sets the branch or tag to install. The default is `release`. A tag turns automatic updates off. The installer ignores this option for an existing install. |
| `--repo <url-or-path>` | `-Repo` | Sets the repository to download from. The default is the official repository. |
| `--migrate-from <path>` | `-MigrateFrom` | Copies data from an old ZIP install of SillyBunny. See below. |
| `--use-bun` | `-Runtime bun` | Starts SillyBunny with Bun. This applies to the start that the installer makes. |
| `--use-node` | `-Runtime node` | Starts SillyBunny with Node.js. This applies to the start that the installer makes. |
| `--no-start` | `-NoStart` | Installs only. SillyBunny does not start. |
| `-h`, `--help` | none | Prints the options. |

Give the options after the file name:

```
bash Install-SillyBunny.sh --no-start --use-node
```

```
Install-SillyBunny.cmd -Dir "D:\SillyBunny" -NoStart
```

To pass options through a pipe, use `bash -s --`:

```
curl -fsSL https://github.com/SillyBunnyTeam/SillyBunny/releases/latest/download/Install-SillyBunny.sh | bash -s -- --no-start --use-node
```

`--migrate-from` exists only for backwards compatibility with old ZIP installs of SillyBunny. It copies `config.yaml`, the data folder, `secrets.json`, `certs`, and your plugins and extensions. It does not change the old folder. It does not read SillyTavern folders. See [Moving from SillyTavern](#moving-from-sillytavern) instead.

If the install folder already holds SillyBunny, the installer updates it instead of installing again.

## Install with Docker

The image `ghcr.io/sillybunnyteam/sillybunny` has builds for `linux/amd64` and `linux/arm64`. The container always runs Bun. It listens on port 4444.

Publishing a stable release creates the tags `X.Y.Z`, `X.Y`, `X` and `latest`. Publishing a release candidate creates only the tag `X.Y.Z-rc.N`. A push to the `staging` branch updates the tag `staging`. A push that changes only documents, tests or workflows does not.

1. Clone the repository to get the compose file:

   ```
   git clone https://github.com/SillyBunnyTeam/SillyBunny.git
   cd SillyBunny
   ```

2. Download the published image:

   ```
   docker compose --project-directory . -f docker/docker-compose.yml pull
   ```

3. Start the container:

   ```
   docker compose --project-directory . -f docker/docker-compose.yml up -d
   ```

4. Open `http://localhost:4444`. Run `docker logs sillybunny` to see the line `SillyBunny is listening on`.

To build the image from your checkout instead, replace steps 2 and 3 with this command:

```
docker compose --project-directory . -f docker/docker-compose.yml up --build
```

The compose file stores your files in four folders of the checkout: `docker/config`, `docker/data`, `docker/plugins` and `docker/extensions`. On first start, the container copies the default `config.yaml` into `docker/config`.

Set `PUID` and `PGID` in the environment to your host user and group IDs. The default for both is 1000. The container changes the mounted folders' owner to match.

The in-app updater does not work in Docker. To update, pull the new image and start the container again:

```
docker compose --project-directory . -f docker/docker-compose.yml pull
docker compose --project-directory . -f docker/docker-compose.yml up -d
```

To use the low-memory mode, see [Low-memory Mode](#low-memory-mode).

## Install on Android

Our signed Android APK is the supported way to run SillyBunny on Android. It needs Android 10 or later and a 64-bit ARM device.

### Install the App

1. Download the APK: [`SillyBunny-android-arm64-v8a.apk`](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest/download/SillyBunny-android-arm64-v8a.apk).
2. Open the downloaded file. If Android asks, allow your browser or file manager to install unknown apps.
3. Confirm the install.
4. Open **SillyBunny**. The first screen's title is **Set up SillyBunny**.
5. Review the permission cards, and allow what you need:
   - **Notifications** — shows setup progress and the server status. Android 13 and later ask for this permission.
   - **Background use** — stops Android from pausing the local server when you switch apps.
   - **Local network** — optional. You need it only to connect to an LLM server on your Wi-Fi network. Android 17 and later have this permission.
6. If the app offers a runtime choice, choose **Bun (Recommended)** or **Node.js**.
7. Stay connected to the internet. The app downloads SillyBunny and its npm packages, and it needs about 1.34 GB of free storage. The app shows **Not enough free storage** when there is less.
8. Wait until the app shows **Setup complete! Starting SillyBunny...**. SillyBunny then opens inside the app.

### Runtime

The APK bundles Node.js, npm and Bun. Bun is the default runtime for performance reasons. To change the runtime, open **Settings > Runtime** and use the **Use Bun runtime** switch. The switch appears only when Bun can run on your device. After a change, the app installs the packages again when the server restarts.

If the server fails to start with Bun, the error screen shows **Use Node.js**. Select it to switch to Node.js and start again.

### Data and Recovery

- **Files location** — The app keeps the install folder and `data` in its private storage. A file manager that supports Android document providers shows a **SillyBunny** root with `data` and `config.yaml`.
- **Backup** — Open **Customize > Data & Security**. In **Export**, select **Download Backup**. Android does not back up this storage, and does not copy it to a new device.
- **Uninstall** — Uninstalling the app deletes its private storage. Download a backup first.
- **Repair** — If an install or update breaks SillyBunny, open **Settings > Maintenance > Repair installation…**. Repair moves the current install aside, downloads a fresh copy, and copies your data, settings, extensions and plugins into it. Repair deletes nothing. The old folder stays under **Leftover folders** until you delete it.

### Updates

- **SillyBunny** — **Settings > Updates > Auto-update SillyBunny** is on by default. The app pulls updates when the server starts. The changes apply after a restart.
- **The app** — Open **Settings > Updates > Check for app updates**. If Android asks, allow SillyBunny to install unknown apps.
- **An update that needs a newer app** — The SillyBunny update waits, and the app shows **App update required**. Update the app first.

## Install from a Git Clone

You may also choose to manually install SillyBunny using `git`. Our installer files automatically handle git installation and set up this procedure for you. To manually install using git:

1. Clone the repository. The default branch is `release`.

   ```
   git clone https://github.com/SillyBunnyTeam/SillyBunny.git
   cd SillyBunny
   ```

2. Run the launcher for your system. See the table below.
3. Wait. The launcher installs the packages, and prints `Installing Bun packages...` or `Installing packages via npm (Node.js mode)...`. On Linux, macOS and Termux, it then prints `Entering SillyBunny...` (`Start-Node.bat` prints `Entering SillyBunny (Node.js mode)...`).
4. Open the address in the line that starts with `Go to:`. The default port is 4444.

| Platform | Default | Force Node.js | Force Bun |
|----------|---------|---------------|-----------|
| Windows | `.\Start.bat` | `.\Start-Node.bat` | `.\Start-Bun.bat` |
| macOS (Terminal) | `./Start.command` | `./Start-Node.command` | `./Start-Bun.command` |
| macOS (Finder) | Double-click `Start.command` | Double-click `Start-Node.command` | Double-click `Start-Bun.command` |
| Linux and WSL | `./start.sh` | `./start-node.sh` | `./start-bun.sh` |

The launchers pass other arguments to the server. For example, `./start.sh --port 4445` starts the server on port 4445. For Termux, see [Termux (Unsupported)](#termux-unsupported). To set up a checkout for development, see [CONTRIBUTING.md](CONTRIBUTING.md#developer-environment-setup).

---

## Choosing the Runtime

The default launcher picks a suitable runtime for your platform. Bun has been reported to use a lot of CPU time while idle on macOS and on ARM devices, so those platforms use Node.js when they can.

| Platform | Default runtime |
|----------|-----------------|
| Windows x64 | Bun |
| Windows ARM64 | Node.js when Node.js and npm are installed. Otherwise Bun. |
| Linux x64 | Bun |
| Linux ARM (`aarch64`, `arm64`, `armv7l`, `armv8l`) | Node.js when `node` is on your path. Otherwise Bun. |
| macOS, every CPU | Node.js |
| Termux | Node.js |
| Docker | Bun only |
| Android app | Bun when it can run. Otherwise Node.js. |

To force a runtime, use a launcher from the table in [Install from a Git Clone](#install-from-a-git-clone). Or set one of these variables to `1`, `true`, `yes` or `on`:

- **`SILLYBUNNY_USE_NODE`** — Starts with Node.js. It wins when both variables are set.
- **`SILLYBUNNY_USE_BUN`** — Starts with Bun.

```
SILLYBUNNY_USE_NODE=1 ./start.sh
```

On Windows, set the variable first:

```
set SILLYBUNNY_USE_NODE=1
Start.bat
```

`Start-Node.bat` does not check for updates. To update and use Node.js, run `Start.bat` with `SILLYBUNNY_USE_NODE=1`.

If you manage Bun yourself, you can start the server without a launcher. `bun run start` does not install packages. On a new checkout, run `bun install` and `bun run init` once first. These `package.json` scripts start the server:

```
bun run start          # Bun
bun run start:node     # Node.js
bun run start:mobile   # Bun with --smol, for low memory
bun run start:global   # Bun, with data and config outside the checkout
```

`start:global` also has a Node.js form, `bun run start:global:node`.

## Low-memory Mode

Set `SILLYBUNNY_BUN_SMOL` to `1`, `true`, `yes` or `on` to start Bun with `--smol`. Bun then uses less memory and collects garbage more often. This is the same mode as `bun run start:mobile`.

```
SILLYBUNNY_BUN_SMOL=1 ./start-bun.sh
```

On Windows, set the variable first:

```
set SILLYBUNNY_BUN_SMOL=1
Start-Bun.bat
```

`start-bun.sh` and `Start-Bun.bat` do not set the variable. They keep the value that you set. In Docker, uncomment the line `- SILLYBUNNY_BUN_SMOL=1` in `docker/docker-compose.yml`. The Android app sets the variable when it runs Bun.

`--smol` is a Bun flag. When Node.js is the runtime, `start.sh` and `Start.bat` print a notice and ignore the variable; `Start-Node.bat` ignores it silently.

---

## Updating

An install made with the installer or with `git clone` updates itself. A launcher checks for a new version at each start, and you can also update in the app. Docker and the Android app update in another way. See [Install with Docker](#install-with-docker) and [Updates](#updates) in the Android section.

### Update in the App

1. Open **Customize > Data & Security**.
2. In **Export**, select **Download Backup**. Make a backup before each update.
3. In **Updates & Restart**, select **Check for Updates**.
4. Select **Update & Restart**. SillyBunny updates and then restarts.

Only admin accounts can update. If you changed any of SillyBunny's local files, the update stops unless **Auto-Stash Local Changes Before Pulling** is on.

### Update at Start

A launcher automatically checks for new SillyBunny updates at each start. It updates only when all of these are true:

- The installer or `git clone` made the install.
- The installed branch follows a branch of the repository. The installer sets this up.
- You changed no local SillyBunny files. A changed `bun.lock` alone does not count, because the launcher restores it.
- The update only adds new commits (a fast-forward).

The launcher prints `Checking for updates on` and the branch's name. Then it prints either `SillyBunny is already up to date.` or `Updated SillyBunny from` and two commit IDs. The launcher then installs any changed packages.

### Update from the Command Line

Use these options only when the app and the automatic check do not fit your setup.

| What you want | Linux, macOS, Termux | Windows |
|---------------|----------------------|---------|
| Update at each start (default) | `./start.sh` | `Start.bat` |
| Update, and stop if the update fails | `./start.sh --self-update` | not available |
| Update only, and do not start | `./start.sh --self-update-only` | `git pull --ff-only` |
| Skip the check for one start | `./start.sh --skip-self-update` | not available |
| Turn the check off | `SILLYBUNNY_AUTO_UPDATE=0 ./start.sh` | `set SILLYBUNNY_AUTO_UPDATE=0`, then `Start.bat` |

On macOS, the `.command` files accept the same options. On Linux, macOS and Termux, `SILLYBUNNY_AUTO_UPDATE=0 ./start.sh` applies to one start; in Windows Command Prompt, `set SILLYBUNNY_AUTO_UPDATE=0` lasts for that terminal window. To keep auto-updates off permanently, set the variable in your system environment.

You can also run the installer again. It updates the existing install.

## The Staging Branch

The `staging` branch gets rapid changes before the `release` branch, and we intend it for development and testing. We consider it less stable, and it may include breaking changes. Use it at your own risk; it is not intended for production use.

To switch to `staging` in the app:

1. Open **Customize > Data & Security**.
2. In **App Status**, choose `staging` in the **Branch** list. SillyBunny switches the branch and then restarts.

To go back, choose `release` in the same list. Updates then follow the branch that you chose.

You can also choose `staging` in these places:

- **New install** — Give the installer the option `--ref staging` (`-Ref staging` on Windows).
- **Docker** — Use the image tag `staging`.
- **git** — In the install folder, run `git fetch origin staging`, and then `git switch --track origin/staging`. If you already have a local `staging` branch, run `git switch staging` instead. To go back, run `git switch release`.

## Moving from SillyTavern

SillyBunny directly reads SillyTavern's data structure. You can import it from inside SillyBunny.

1. Install SillyBunny and start it.
2. Open **Customize > Data & Security**, and find **Import & Restore**.
3. Do one of these:
   - Enter your SillyTavern folder's path in **Import From Folder Path**, and select **Import Folder**. The path can name the SillyTavern folder, its `data` folder, or one user folder. The path must exist on the machine that runs the server. Only admin accounts can use this.
   - Select **Import Backup ZIP**, and choose the backup ZIP that SillyTavern exports. In Docker, use this method.
4. Confirm the dialog. SillyBunny replaces files with the same name.
5. Wait. The page reloads when the import finishes.

**Sync Extensions** copies only your third-party extensions and shows a report.

If the `data` folder holds several users and none is `default-user`, point to the exact user folder.

---

## Termux (Unsupported)

We do not officially support Termux. The Android app is the supported way to run SillyBunny on Android. The Termux scripts still work as a fallback for older or unsupported Android devices, but we cannot guarantee proper support.

1. Run `pkg update && pkg upgrade -y`.
2. Run `pkg install -y git curl`.
3. Clone the repository into your Termux home folder:

   ```
   git clone https://github.com/SillyBunnyTeam/SillyBunny.git
   cd SillyBunny
   ```

4. Run `bash start-termux-node.sh`.

Keep the folder in your Termux home, for example `~/SillyBunny`. The launcher stops when the folder is in `/storage` or `/sdcard`, because Android shared storage blocks the links that npm and Bun need. Run `termux-setup-storage` only to give SillyBunny access to shared files.

- **`bash start.sh`** — Uses Node.js by default.
- **`bash start-termux-node.sh`** — Forces Node.js.
- **`bash start-termux-bun.sh`** — Forces Bun. On first run, it installs glibc support and `bun-termux`.

Bun on Termux runs through glibc. The launcher installs it with `glibc-repo` and `glibc-runner`. If the launcher says that these packages are unavailable, run this command to see the cause:

```
pkg update && pkg install -y glibc-repo && pkg install -y glibc-runner
```

If your glibc is not in `$PREFIX/glibc`, set `GLIBC_ROOT` to its folder. Node.js needs none of this, so `bash start-termux-node.sh` always works as a fallback.

## Troubleshooting

- **The installer says the folder is not empty** — The install folder must be empty or not exist. Choose another folder with `--dir` (`-Dir` on Windows). If the message names an old ZIP install, add `--migrate-from` with the old folder. If the message says that the folder holds the installer, install into a subfolder.
- **The installer warns that the folder is inside OneDrive** — Syncing can lock or corrupt files while SillyBunny runs. Install in a folder outside OneDrive.
- **A launcher says that the folder is not a Git checkout** — This is an old ZIP install, and it cannot update. Install again with the installer into a new folder. Use `--migrate-from` (`-MigrateFrom` on Windows) to copy your data.
- **The update says that the working tree is not clean** — Local changes block the update. Commit, stash or remove them, and start again.
- **The update says that a detached HEAD cannot be updated** — You installed a tag. Run `git -C <install folder> checkout release` to follow the stable releases.
- **macOS opens an installer window when you start** — Git is missing. Finish the Command Line Tools installer, then run the launcher again.
- **Bun uses a lot of CPU time while SillyBunny is idle** — Use the Node.js launcher. See [Choosing the Runtime](#choosing-the-runtime).
- **Docker creates files that you cannot edit on the host** — Set `PUID` and `PGID` to your host user and group IDs. The default for both is 1000.
- **The Android app shows Not enough free storage** — Free the amount that the message shows, and try again.
