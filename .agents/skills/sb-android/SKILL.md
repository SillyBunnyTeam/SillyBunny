---
name: sb-android
description: Change SillyBunny's Android app in android/ - the app code, the bundled Node.js, Bun and Termux runtimes, the Gradle build, APK versions, signing, app updates and the Android smoke test. Use it too when a change elsewhere reaches an APK input, such as scripts/bootstrap/install.sh, or behaviour that only the app has. Not for the phone layout of the web interface (sb-ui).
---

# Android App

Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [docs/INSTALLATION.md § Install on Android](../../../docs/INSTALLATION.md#install-on-android): the behaviour that users see.
2. [docs/CONTRIBUTING.md § Android Development](../../../docs/CONTRIBUTING.md#android-development) and [AGENTS.md § Commands](../../../AGENTS.md#commands): the tools, the debug build and the smoke test.
3. [docs/RELEASE-PROCESS.md § Android APK Versions](../../../docs/RELEASE-PROCESS.md#android-apk-versions): APK inputs, `versionCode`, `android/runtime.lock` and signing.
4. [docs/SECURITY.md § Scope](../../../docs/SECURITY.md#scope): the launch token, app updates, the signing certificate and the runtime pipeline.
5. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then [Dependencies, lock files and Android packaging](../../../docs/lessons/dependencies-and-android-packaging.md).
6. For a test: `sb-testing`, and [Testing: server routes, files, processes and platforms](../../../docs/lessons/testing-server-units-and-platforms.md).

## Steps

1. Check whether the change reaches an APK input (`android/release/inputs-hash.mjs`). If it does, bump `versionCode` in `android/app-version.properties` (Read 3).
2. Check the change against Read 4 and the lessons (Read 5).
3. Build the debug APK and run the smoke test (Read 2).
4. When the behaviour in `docs/INSTALLATION.md` or the Lexicon changes, follow `sb-documentation`.
5. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish). Report it when you had no emulator or device.
