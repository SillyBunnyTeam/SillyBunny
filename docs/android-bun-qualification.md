# Android Optional Bun Runtime Qualification Report (`APK-10b`)

**Date:** 2026-12-01  
**Candidate Release:** `oven-sh/bun` `bun-v1.4.5` (published `2026-11-19T08:47:28Z`)  
**Target ABIs:** `arm64-v8a` (primary mobile devices) and `x86_64` (Android emulator smoke)

---

## 1. Phase 1 Qualification Gate Results

Both Android `SIGSYS` seccomp blockers from the earlier `bun-v1.4.3` spike (`oven-sh/bun#30766` `close_range` and `oven-sh/bun#39060` `openat2`/`fchmodat2`) are closed/completed, and `bun-v1.4.5` ships official first-party Android archives with SHA-256 checksums in `SHASUMS256.txt`.

### 1.1 Verified Artifacts & Binary ELF Audit

Verified live via `python3 -I -B android/runtime/fetch-bun.py --fetch-release 1.4.5 --abi arm64-v8a --abi x86_64` and `readelf -h -lW -dW -n`:

| Check | `arm64-v8a` (`bun-linux-aarch64-android.zip`) | `x86_64` (`bun-linux-x64-android.zip`) | Result |
|---|---|---|---|
| Archive SHA-256 (`SHASUMS256.txt`) | `587471d26c8cc685debc5655cd5bf6d95d052a3b4a4956bdc922f8c6f1779396` | `73e963d3e332ac261ef3fad48735bc1b0b7e719142e4484ff7fc0f377412c281` | **PASS** |
| Archive size (DEFLATE) | 48,952,305 bytes (~46.7 MiB) | 51,286,933 bytes (~48.9 MiB) | **PASS** |
| Extracted `libbun.so` SHA-256 | `1a0f8ebfc8c348bc3b9b00b515fd2247f9974dcf21b4337fbcd214fef595864e` | `d00d4879b4547ba5dc9d105d3b11d21759d26c73d65c50978ef709f5c6ec0feb` | **PASS** |
| Extracted size | 112,897,128 bytes (~107.7 MiB) | 118,401,376 bytes (~112.9 MiB) | **PASS** |
| ELF class / machine / PIE | `ELF64`, `EM_AARCH64`, `ET_DYN` + `DF_1_PIE` | `ELF64`, `EM_X86_64`, `ET_DYN` + `DF_1_PIE` | **PASS** |
| Interpreter (`PT_INTERP`) | `/system/bin/linker64` | `/system/bin/linker64` | **PASS** |
| `PT_LOAD` 16 KB alignment | Seg 0: `0x4000`, Seg 1: `0x10000` (aligned offsets) | Seg 0: `0x4000`, Seg 1: `0x4000` (aligned offsets) | **PASS** |
| `PT_GNU_STACK` / `DT_TEXTREL` | Non-executable (`RW`), no `DT_TEXTREL` | Non-executable (`RW`), no `DT_TEXTREL` | **PASS** |
| `DT_NEEDED` | `libc.so`, `libm.so`, `libdl.so` (pure Bionic) | `libc.so`, `libm.so`, `libdl.so` (pure Bionic) | **PASS** |
| Android `NT_VERSION` | API 28 (`r27c`, `<= minSdk 29`) | API 28 (`r27c`, `<= minSdk 29`) | **PASS** |
| `PT_GNU_RELRO` | Absent (`.data.rel.ro` mapped in RW segment) | Absent (`.data.rel.ro` mapped in RW segment) | **NOTE** |

### 1.2 APK Size Impact
- Adding `libbun.so` (`arm64-v8a`) adds **~46.7 MiB** compressed to the APK (bringing a full `arm64-v8a` APK from ~70 MiB to ~117 MiB, well under `MAX_APK_BYTES = 300 MiB` in `android/release/manifest-rules.mjs`).
- Because Bun staging is opt-in (`android/runtime/bun-out/`), default Node-only builds remain untouched with **0 bytes** added.

### 1.3 Supply-Chain Policy Parity — Hybrid Mode Architecture
SillyBunny's Android APK enforces strict `.npmrc` supply-chain rules (`min-release-age=7`, `ignore-scripts=true`, `allow-git=none`, `allow-file=none`) via the bundled, pinned `npm` (`11.20.0`). Rather than relying on `bun install` parity or risking `bun.lock` drift, the Android APK runs in **Hybrid Mode**:
- **Dependency installs (`install.sh`, `start.sh`, and in-app `src/endpoints/server-admin.js` updates):** Always stay on bundled `npm ci --no-audit --no-fund --omit=dev` whenever `SILLYBUNNY_ANDROID_APP=1`, preserving 100% `.npmrc` policy enforcement and avoiding dependency re-installs when toggling engines.
- **Server execution (`start.sh`):** When the user enables **Use Bun runtime (experimental)** in Android Settings (and `libbun.so` is bundled), `ProcessEnvironment` sets `SILLYBUNNY_USE_BUN=1`, `SILLYBUNNY_BUN_SMOL=1`, `BUN_TMPDIR`, and `BUN_INSTALL_CACHE_DIR`, launching `bun --smol server.js`.
- **Node.js remains the default:** `AppSettings.runtimeEngine` defaults to `NODE` and automatically falls back to `SILLYBUNNY_USE_NODE=1` on Node-only APKs.

### 1.4 Licensing & Public Release Gate
- Bun itself is MIT-licensed, and statically links **WebKit / JavaScriptCore** (LGPL-2.1 / BSD-2-Clause) along with BoringSSL, mimalloc, zlib, and Zig runtime components.
- For **local / experimental debug builds**, developers can stage `bun-v1.4.5` via `android/runtime/fetch-bun.py` (or `android/runtime/fetch-prebuilt.sh --with-bun 1.4.5`) and test on device immediately.
- For **official public GitHub Release APKs**, `android/runtime.lock` keeps `"bun": null` until `android/runtime/notices.py` and the corresponding-source bundle (`SillyBunny-android-sources.tar.zst`) include Bun + WebKit/JavaScriptCore notices and LGPL-2.1 compliance artifacts, and real-device benchmarks confirm acceptable cold-start time, RSS memory (`--smol`), and idle CPU/battery (`oven-sh/bun#26415`) on `arm64-v8a` Android hardware.

---

## 2. Building and Testing an Opt-In Bun Debug APK

```bash
# 1. Stage Termux + Node + npm + Bun v1.4.5 for arm64-v8a:
bash android/runtime/fetch-prebuilt.sh --abi arm64-v8a --with-bun 1.4.5

# (Or stage Bun standalone into android/runtime/bun-out:)
python3 -I -B android/runtime/fetch-bun.py --fetch-release 1.4.5 --abi arm64-v8a

# 2. Build the debug APK (RuntimePackagingPlugin automatically detects android/runtime/bun-out):
(cd android && ./gradlew :app:assembleDebug)

# 3. Install on a USB-connected Android device, open Android Settings -> Runtime,
#    toggle "Use Bun runtime (experimental)", and tap "Restart server".
```
