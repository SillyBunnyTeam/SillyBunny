# SILLYBUNNY INSTALLATION

## Requirements

TODO(copy)
<!-- facts: readme-facts.md § B (Runtime floors: Bun, Node.js; git); contributor-docs-facts.md § 1 (the "≥ 22.13 … matching CI behaviour" claim is stale) -->

---

## Install with the Installer

### Windows

TODO(copy)
<!-- facts: readme-facts.md § B (Bootstrap installer, Windows: Install-SillyBunny.ps1 and .cmd; installers are release assets from v2.0.0 on) -->

### Linux and macOS

TODO(copy)
<!-- facts: readme-facts.md § B (Bootstrap installer, Linux, macOS, Termux: install.sh) -->

### Installer Options

TODO(copy)
<!-- facts: readme-facts.md § B (install.sh options --migrate-from, --use-bun / --use-node, --no-start; wizard when run with no arguments) -->

## Install with Docker

TODO(copy)
<!-- facts: readme-facts.md § B (Container image: ghcr.io/sillybunnyteam/sillybunny, tags, port 4444, docker/docker-compose.yml). The Docker row of the launcher table is under "Install from a Git Clone". -->

## Install on Android

<!-- MOVED FROM README.md (The Android APK is the recommended way…) -->
The Android APK is the recommended way to run SillyBunny on 64-bit Android 10 and later. Installation instructions are below:

1. Download the latest stable APK from GitHub Releases: [`SillyBunny-android-arm64-v8a.apk`](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest/download/SillyBunny-android-arm64-v8a.apk)
2. Open the downloaded APK and choose **Package Installer** if prompted. Allow installing unknown apps if Android asks, then confirm installing the app.
   - On some devices (such as Play Protect prompts), you may also see an extra scan warning; choose **Install without scanning** to proceed.
   - On devices that require Android developer verification for sideloaded apps, follow the system prompt to finish installation.
3. Open **SillyBunny**, review the permission prompts, and continue:
   - **Notifications:** shows setup progress and keeps the local server status visible.
   - **Background use:** keeps Android from pausing/killing the local server when you switch apps.
   - **Local network access (optional, Android 17+):** only needed if you connect to a local LLM server (Ollama/KCPP/LCPP/LM Studio, etc.) on your Wi-Fi network.
4. Stay connected to the internet while first-run setup runs. SillyBunny automatically downloads itself and its npm packages (about 180 to 190 MB total) and checks for at least 1.34 GB of free storage.
5. Once setup finishes, the local server starts automatically and SillyBunny opens inside the app. From there, using it works the same as on desktop.

**Data and recovery:**

- SillyBunny keeps its install and `data/` inside the app's private storage.
- Please back up your data through SillyBunny's built-in backup download, or browse `data/` in your file manager (Android Files app).
- If an update or install breaks, open **Settings > Repair installation** inside the app. Repair sidelines your current install, downloads a fresh copy, and migrates your data without deleting the previous folder (it stays under **Leftover folders** until you delete it).
- Uninstalling the app wipes private app storage unless you choose Android's keep-data option when prompted. Please export a backup before uninstalling.

<!-- MOVED FROM README.md (Runtime notes: - The APK bundles Node.js and npm…) -->
**Runtime notes:**

- The APK bundles both Bun and Node.js. Bun is the default runtime; you can choose Node.js during first-run setup, or switch later with **Settings > Use Bun runtime** inside the app.

<!-- MOVED FROM README.md (- Termux stays documented and supported below…) -->
<!-- PROPOSED CUT: wrong after Q8: Termux is an unsupported fallback and the APK gets full support (readme-facts.md § B, row Termux; decision-log.md Q8) -->
- Termux stays documented and supported below for Android 9 and older, 32-bit-only phones, and terminal/power-user setups.
<!-- /PROPOSED CUT -->

TODO(copy)
<!-- facts: readme-facts.md § B (Android APK: asset names, minSdk 29; wording from #918); readme-facts.md § F (APK Node.js version unverified); decision-log.md Q8 -->

## Install from a Git Clone

<!-- MOVED FROM README.md ([Grab the latest release here.]…) -->
<!-- PROPOSED CUT: wrong until v2.0.0 ships: v1.8.4 has no assets; installers attach from v2.0.0 on (readme-facts.md § A, row "Grab the latest release here") -->
[Grab the latest release here.](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest)
<!-- /PROPOSED CUT -->

<!-- MOVED FROM README.md (Or run:…) -->
Or run:

```bash
git clone https://github.com/SillyBunnyTeam/SillyBunny.git
cd SillyBunny
```

Then, run the appropriate launcher for your OS, which automatically installs all dependencies, checks for updates, and starts a server instance. You can also open `http://127.0.0.1:4444` manually in your browser. The default launchers choose the recommended runtime automatically; use a runtime-specific launcher if you want to force Node.js or Bun.

<!-- MOVED FROM README.md (| Platform | Default / auto | Force Node.js | Force Bun |…) -->
<!-- facts: readme-facts.md § B (Termux: unsupported fallback, Q8; Docker row: see Install with Docker) -->
| Platform | Default / auto | Force Node.js | Force Bun |
|----------|----------------|---------------|-----------|
| Windows | `.\Start.bat` | `.\Start-Node.bat` | `.\Start-Bun.bat` |
| macOS (Terminal) | `./Start.command` | `./Start-Node.command` | `./Start-Bun.command` |
| macOS (Finder) | Double-click `Start.command` | Double-click `Start-Node.command` | Double-click `Start-Bun.command` |
| Linux / WSL | `./start.sh` | `./start-node.sh` | `./start-bun.sh` |
| Android (Termux) | `bash start.sh` | `bash start-termux-node.sh` | `bash start-termux-bun.sh` |
| Docker | `docker compose --project-directory . -f docker/docker-compose.yml up --build` | N/A | N/A |

---

## Choosing the Runtime

<!-- MOVED FROM README.md (If you already manage your own Bun install…) -->
If you already manage your own Bun install, run via `bun run start`. Other launch variants:

```bash
bun run start:mobile   # lower-memory (--smol)
bun run start:global   # SillyBunny-owned data paths
bun run start:no-csrf  # disable CSRF (local dev)
```

<!-- MOVED FROM README.md (Termux, macOS, and ARM hosts run on Node.js by default…) -->
<!-- PROPOSED CUT: wrong: ./start-bun.sh sets no --smol flag (readme-facts.md § A, row "./start-bun.sh … --smol", start-bun.sh:4-7); partly wrong: ARM defaults to Node.js only if Node.js exists (readme-facts.md § A, row "Termux, macOS and ARM") -->
Termux, macOS, and ARM hosts run on Node.js by default due to compatibility issues with Bun. Use `./start-bun.sh` (Termux: `bash start-termux-bun.sh`) to get Bun together with `--smol`. The launcher warns when the flag is set while Node.js is selected.
<!-- /PROPOSED CUT -->

TODO(copy)
<!-- facts: readme-facts.md § B (Launchers; Runtime floors); readme-facts.md § A (Termux and macOS default to Node.js; ARM only if Node.js exists, start.sh:86-103) -->

## Low-memory Mode

<!-- MOVED FROM README.md (If you launch through a script rather than `bun run`…) -->
If you launch through a script rather than `bun run` — pm2, systemd, Docker, or Termux — set `SILLYBUNNY_BUN_SMOL=1` to get the same low-memory mode as `start:mobile`:

```bash
SILLYBUNNY_BUN_SMOL=1 ./start.sh
```

For Docker, set it under `environment:` in `docker/docker-compose.yml`.

`--smol` is a Bun flag, so it does nothing in Node.js mode.

TODO(copy)
<!-- facts: readme-facts.md § A (SILLYBUNNY_BUN_SMOL verified; start-bun.sh sets no smol flag) -->

---

## Updating

<!-- MOVED FROM README.md (Git checkouts can update through a launcher or through SillyBunny itself…) -->
Git checkouts can update through a launcher or through SillyBunny itself.
<!-- PROPOSED CUT: wrong: no ZIP updater exists; ZIP installs are unsupported (readme-facts.md § A, row "ZIP updater under Customize > Server", server-admin.js:1121-1123) -->
ZIP/release folders do not use launcher auto-updates, but they can update through the release ZIP updater under Customize > Server.
<!-- /PROPOSED CUT -->

<!-- MOVED FROM README.md (| What you want | Command |…) -->
<!-- PROPOSED CUT: wrong: no ZIP updater exists; the in-app updater answers 400 for non-git installs (readme-facts.md § A, rows "ZIP updater under Customize > Server" and "In-app updater (git)", server-admin.js:1121-1123) -->
| Update from the running app (Git or ZIP installation) | Open Customize > Server and use the built-in updater |
<!-- /PROPOSED CUT -->

| What you want | Command |
|---------------|---------|
| Normal launch (auto-checks for updates) | `./start.sh` |
| Force update then launch | `./start.sh --self-update` |
| Update only, don't start | `./start.sh --self-update-only` |
| Skip update check once | `./start.sh --skip-self-update` |
| Disable auto-update permanently | `SILLYBUNNY_AUTO_UPDATE=0 ./start.sh` |

TODO(copy)
<!-- facts: readme-facts.md § A (In-app updater, git only: server-admin.js:1111-1136; launcher flags verified, start.sh:301-321,335) -->

## The Staging Branch

<!-- MOVED FROM README.md (The `staging` branch is updated more frequently…) -->
The `staging` branch is updated more frequently than the `release` branch and contains work that may not yet be ready for production. It can be less stable and may include breaking changes, so use it at your own risk.

From an existing Git checkout, run:

```bash
git fetch origin staging
git switch --track origin/staging
```

If you already have a local `staging` branch, run `git switch staging` instead. The launcher can update the staging branch automatically after it has an upstream configured, but it still requires a clean working tree.

## Moving from SillyTavern

TODO(copy)
<!-- facts: readme-facts.md § B (install.sh --migrate-from); readme-facts.md § B (First run: welcome dialog) -->

---

## Termux (Unsupported)

<!-- facts: readme-facts.md § B (Termux: works, but decision Q8 makes it an unsupported fallback; the APK is the supported Android path) -->

<!-- MOVED FROM README.md (pkg update && pkg upgrade -y…) -->
<!-- PROPOSED CUT: stale: the `unzip` package is not needed; the installer clones with git (readme-facts.md § A, row "Termux setup lists unzip", install.sh:380) -->
```bash
pkg update && pkg upgrade -y
pkg install -y git curl unzip
git clone https://github.com/SillyBunnyTeam/SillyBunny.git
cd SillyBunny
bash start-termux-node.sh
```
<!-- /PROPOSED CUT -->

TODO(copy)
<!-- facts: readme-facts.md § A (Termux setup; installer clones with git, install.sh:380); readme-facts.md § B (Termux, start.sh:323-328 refuses shared storage) -->

<!-- MOVED FROM README.md (- `bash start.sh` defaults to Node.js + npm…) -->
- `bash start.sh` defaults to Node.js + npm on native Termux and ARM devices when Node.js is available
- To force Node.js explicitly: `bash start-termux-node.sh`
- To force Bun explicitly: `bash start-termux-bun.sh` (this installs glibc and bootstraps `bun-termux` automatically on first run)
- Keep the repo inside Termux home (for example `~/SillyBunny`), not `~/storage/shared` or `/storage/emulated/0`; Android shared storage blocks the `node_modules` links Bun and npm need
- Run `termux-setup-storage` once only to grant SillyBunny access to shared files; do not clone the repo into shared storage

Bun on Termux runs through glibc, which the launcher installs via `glibc-repo` and `glibc-runner`. If `start-termux-bun.sh` reports that those packages are unavailable, run `pkg update && pkg install -y glibc-repo && pkg install -y glibc-runner` to see the underlying error. Set `GLIBC_ROOT` if your glibc lives outside `$PREFIX/glibc`. Node.js needs none of this, so `bash start-termux-node.sh` always works as a fallback.

## Troubleshooting

<!-- MOVED FROM README.md (- If the launcher window closes too fast…) -->
- If the launcher window closes too fast, run `./Start.command` from Terminal to keep output visible
- Finder launch: double-click a `Start*.command` file (right-click > Open if Gatekeeper warns)
- If Git is missing, the launcher triggers `xcode-select --install` automatically

<!-- MOVED FROM README.md (- Quarantine metadata from ZIP downloads…) -->
<!-- PROPOSED CUT: stale: ZIP installs are unsupported (readme-facts.md § A, rows "ZIP quarantine and chmod notes", AGENTS.md:34) -->
- Quarantine metadata from ZIP downloads: `xattr -dr com.apple.quarantine /path/to/SillyBunny`
- Stripped permissions from unzip: `chmod +x Start*.command start*.sh scripts/*.sh`
<!-- /PROPOSED CUT -->

TODO(copy)
<!-- facts: readme-facts.md § A (macOS notes: Gatekeeper and xcode-select lines verified; ZIP lines stale) -->
