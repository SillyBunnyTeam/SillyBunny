/**
 * Constants and pure helpers of the Android smoke. This module needs nothing beyond Node itself,
 * so CI can run `run-smoke.js guard`, `gradle-args` and `apk-check` before the tests package is installed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { EXTENSION_REPO, PLUGIN_REPO, SILLYBUNNY_REPO } from './repos.js';
import { StepError } from './smoke-runner.js';
import { MANIFEST_NAME, RELEASES_INDEX_NAME } from './update-manifest.js';

/** The repository this file belongs to. */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The debug build's application id. */
export const DEFAULT_PACKAGE = 'io.github.sillybunnyteam.sillybunny.debug';
export const MAIN_ACTIVITY = 'io.github.sillybunnyteam.sillybunny.MainActivity';
export const SMOKE_TEST_CLASS = 'io.github.sillybunnyteam.sillybunny.smoke.SmokeUiTest';

/**
 * Guest ports baked into the test APK's fixture URLs. They sit inside the fixture range and below the
 * guest's ephemeral range (DEVICE_EPHEMERAL_MIN in ports.js), so no outgoing connection of the guest can
 * hold one when `adb reverse` binds it; that also keeps them below the app's own server ports
 * (PortPolicy.RANGE 49152-65535). `adb reverse` maps each to its fixture's random host port, so one APK
 * serves every run and every device.
 */
export const GUEST_PORTS = Object.freeze({ git: 28411, llm: 28412, update: 28413 });

/** App-relative paths (run-as starts in the app's data directory). */
export const CHECKOUT_DIR = 'files/SillyBunny';
export const DATA_DIR = `${CHECKOUT_DIR}/data`;
export const BLOCKED_STATUS_FILE = 'files/status/update-blocked.json';
export const SERVER_LOG_FILE = 'files/logs/server.log';

/**
 * The notification PackageReplacedReceiver posts after an update. It must match the app's
 * UpdateNotifications.REPLACED_ID and UpdateNotifications.CHANNEL_ID.
 */
export const UPDATE_REPLACED_NOTIFICATION = Object.freeze({ id: 5801, channel: 'app_updates' });

/**
 * The oldest WebView major that runs the frontend. It must match the app's WebViewVersion.MINIMUM_MAJOR, below
 * which the app shows its version warning (WebScreenTags.VERSION_WARNING) and offers Open in browser.
 */
export const WEBVIEW_MINIMUM_MAJOR = 111;
export const WEB_VERSION_WARNING_TAG = 'web_version_warning';

/**
 * Tags of MainActivity's screens (AppScreens.kt) that the UI tests use. They are run options, so a renamed tag
 * needs no code change.
 */
export const DEFAULT_UI_TAGS = Object.freeze({
    openSettings: 'app_open_settings',
    failedRestart: 'app_failed_restart',
    failedUseNode: 'app_failed_use_node',
    failedShareLogs: 'app_failed_share_logs',
});

/**
 * The fixture URLs as the app sees them (guest 127.0.0.1 and the fixed guest ports).
 * @param {{git: number, llm: number, update: number}} [ports] Guest ports.
 * @returns {{repo: string, extension: string, plugin: string, llmBase: string, updateBase: string, manifest: string, releases: string}} URLs.
 */
export function guestUrls(ports = GUEST_PORTS) {
    const updateBase = `http://127.0.0.1:${ports.update}`;
    return {
        repo: `http://127.0.0.1:${ports.git}/${SILLYBUNNY_REPO}`,
        extension: `http://127.0.0.1:${ports.git}/${EXTENSION_REPO}`,
        plugin: `http://127.0.0.1:${ports.git}/${PLUGIN_REPO}`,
        llmBase: `http://127.0.0.1:${ports.llm}/v1`,
        updateBase,
        manifest: `${updateBase}/${MANIFEST_NAME}`,
        releases: `${updateBase}/${RELEASES_INDEX_NAME}`,
    };
}

/**
 * The Gradle properties of the test APK (the debug build's fixture URL overrides).
 * @param {{git: number, llm: number, update: number}} [ports] Guest ports.
 * @returns {{debugRepoUrl: string, debugUpdateManifestUrl: string, debugReleasesApiUrl: string}} Properties.
 */
export function gradleProperties(ports = GUEST_PORTS) {
    const urls = guestUrls(ports);
    return { debugRepoUrl: urls.repo, debugUpdateManifestUrl: urls.manifest, debugReleasesApiUrl: urls.releases };
}

/**
 * Version and runtime facts of the checkout the APK was built from.
 * @param {string} root Repository root.
 * @returns {{versionCode: number, versionName: string, runtime: {node: string, npm: string, git: string, bash: string, bun: string|null}}} Facts.
 */
export function readRepositoryFacts(root) {
    const properties = {};
    for (const line of fs.readFileSync(path.join(root, 'android', 'app-version.properties'), 'utf8').split(/\r?\n/)) {
        const match = /^\s*([^#=\s]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (match) {
            properties[match[1]] = match[2];
        }
    }
    const versionCode = Number(properties.versionCode);
    if (!Number.isSafeInteger(versionCode) || versionCode <= 0 || !properties.versionName) {
        throw new Error('android/app-version.properties must hold versionCode and versionName.');
    }
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'android', 'runtime.lock'), 'utf8'));
    const termux = name => lock.termux?.packages?.find(item => item.name === name)?.version;
    const runtime = { node: lock.node?.version, npm: lock.npm?.version, git: termux('git'), bash: termux('bash') };
    for (const [name, version] of Object.entries(runtime)) {
        if (typeof version !== 'string' || version === '') {
            throw new Error(`android/runtime.lock has no ${name} version.`);
        }
    }
    // The pinned Bun, or null for a lock that pins none. Step 13 takes the Bun it expects from the APK, not from here.
    return { versionCode, versionName: properties.versionName, runtime: { ...runtime, bun: lock.bun?.version ?? null } };
}

/**
 * Sets one top-level boolean in config.yaml text, keeping everything else byte for byte.
 * @param {string} text config.yaml.
 * @param {string} key Top-level key that already exists.
 * @param {boolean} value Value.
 * @returns {string} New text.
 */
export function setConfigFlag(text, key, value) {
    const pattern = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:[^\\S\\r\\n]*(true|false)[^\\S\\r\\n]*(#.*)?$`, 'm');
    if (!pattern.test(text)) {
        throw new StepError('config-key-missing', `config.yaml has no top-level boolean ${key}`);
    }
    return text.replace(pattern, (line, _old, comment) => `${key}: ${value}${comment ? ` ${comment}` : ''}`);
}

/**
 * Resolves `.git/HEAD` to a commit with the loose ref or `packed-refs`.
 * @param {object} files Contents read from the checkout.
 * @param {string|null} files.head `.git/HEAD`.
 * @param {(ref: string) => string|null} files.looseRef Reads `.git/<ref>`.
 * @param {string|null} files.packedRefs `.git/packed-refs`.
 * @returns {{branch: string|null, commit: string|null}} HEAD.
 */
export function resolveHead({ head, looseRef, packedRefs }) {
    const text = String(head ?? '').trim();
    if (/^[0-9a-f]{40}$/.test(text)) {
        return { branch: null, commit: text };
    }
    const match = /^ref: (refs\/heads\/(\S+))$/.exec(text);
    if (!match) {
        return { branch: null, commit: null };
    }
    const loose = looseRef(match[1]);
    if (loose && /^[0-9a-f]{40}$/.test(loose.trim())) {
        return { branch: match[2], commit: loose.trim() };
    }
    for (const line of String(packedRefs ?? '').split(/\r?\n/)) {
        const packed = /^([0-9a-f]{40}) (\S+)$/.exec(line);
        if (packed && packed[2] === match[1]) {
            return { branch: match[2], commit: packed[1] };
        }
    }
    return { branch: match[2], commit: null };
}

/**
 * The central directory records of a ZIP file (APK): the name and where and how the entry is stored.
 * @param {Buffer} zip File contents.
 * @returns {Array<{name: string, method: number, compressedSize: number, localOffset: number}>} Records.
 */
function zipCentralDirectory(zip) {
    const minimum = Math.max(0, zip.length - 22 - 0xffff);
    let end = -1;
    for (let offset = zip.length - 22; offset >= minimum; offset--) {
        if (zip.readUInt32LE(offset) === 0x06054b50) {
            end = offset;
            break;
        }
    }
    if (end < 0) {
        throw new Error('Not a ZIP file: no end of central directory.');
    }
    const count = zip.readUInt16LE(end + 10);
    let offset = zip.readUInt32LE(end + 16);
    const records = [];
    for (let index = 0; index < count; index++) {
        if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== 0x02014b50) {
            throw new Error('Corrupt ZIP central directory.');
        }
        const nameLength = zip.readUInt16LE(offset + 28);
        const extraLength = zip.readUInt16LE(offset + 30);
        const commentLength = zip.readUInt16LE(offset + 32);
        records.push({
            name: zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'),
            method: zip.readUInt16LE(offset + 10),
            compressedSize: zip.readUInt32LE(offset + 20),
            localOffset: zip.readUInt32LE(offset + 42),
        });
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return records;
}

/**
 * Entry names of a ZIP file (APK) from its central directory.
 * @param {Buffer} zip File contents.
 * @returns {string[]} Names.
 */
export function zipEntryNames(zip) {
    return zipCentralDirectory(zip).map(record => record.name);
}

/**
 * The bytes of one entry of a ZIP file (APK), stored or deflated. The CRC is not checked.
 * @param {Buffer} zip File contents.
 * @param {string} name Entry name.
 * @returns {Buffer|null} Contents, or null when the ZIP has no such entry.
 */
export function zipEntryBytes(zip, name) {
    const record = zipCentralDirectory(zip).find(item => item.name === name);
    if (!record) {
        return null;
    }
    const { localOffset } = record;
    if (localOffset + 30 > zip.length || zip.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new Error(`Corrupt ZIP local header for ${name}.`);
    }
    // The local header's name and extra field can differ in length from the central directory's.
    const start = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const data = zip.subarray(start, start + record.compressedSize);
    if (data.length !== record.compressedSize) {
        throw new Error(`Truncated ZIP entry ${name}.`);
    }
    if (record.method === 0) {
        return Buffer.from(data);
    }
    if (record.method === 8) {
        return zlib.inflateRawSync(data);
    }
    throw new Error(`ZIP entry ${name} uses compression method ${record.method}.`);
}

/**
 * Entries that are a Bun binary or link (step 13): a path segment named bun, bunx, libbun.so,
 * libbunx.so or a `bun-<version>` folder. Names that merely contain "bun" (bundle.js, sillybunny) pass.
 * @param {string[]} names Entry names.
 * @returns {string[]} Bun entries.
 */
export function bunEntries(names) {
    const segment = /^(?:lib)?bunx?(?:\.so|\.exe)?$|^bun-v?\d/i;
    return names.filter(name => name.split('/').some(part => segment.test(part)));
}

/** The asset in which runtime-packaging.gradle.kts describes the bundled runtime. */
export const RUNTIME_MANIFEST_ENTRY = 'assets/runtime-manifest.json';

/**
 * What an APK says about Bun, and whether its parts agree (step 13's APK half).
 *
 * An APK bundles Bun exactly when it holds `lib/<abi>/libbun.so` for each ABI it holds `libnode.so` for, and
 * nothing else that {@link bunEntries} flags; its `assets/runtime-manifest.json` then names `versions.bun` and a
 * `libbun.so` record per ABI. An APK without Bun has no such entry and its manifest names none. This does not
 * ask for Bun: the debug build of the `release` branch's smoke workflow stages none, and a build that bundles it
 * is compared with `runtime.lock` only when one is given.
 * @param {Buffer} zip The APK.
 * @param {object} [options] Options.
 * @param {object|null} [options.lock] Parsed `android/runtime.lock`, to compare a bundled Bun with.
 * @returns {{abis: string[], entries: string[], bundled: boolean, version: string|null, problems: Array<{code: string, detail: string}>}} Inspection.
 */
export function inspectApkBun(zip, { lock = null } = {}) {
    const names = zipEntryNames(zip);
    const abis = [...new Set(names.map(name => /^lib\/([^/]+)\/libnode\.so$/.exec(name)?.[1]).filter(Boolean))].sort();
    const entries = bunEntries(names);
    const bundled = entries.length > 0;
    const problems = [];
    const problem = (code, detail) => problems.push({ code, detail });

    if (bundled) {
        const expected = abis.map(abi => `lib/${abi}/libbun.so`);
        const unexpected = entries.filter(name => !expected.includes(name));
        const missing = expected.filter(name => !entries.includes(name));
        if (unexpected.length > 0 || missing.length > 0) {
            const parts = [
                unexpected.length > 0 ? `unexpected ${unexpected.slice(0, 5).join(', ')}` : null,
                missing.length > 0 ? `missing ${missing.join(', ')}` : null,
            ].filter(Boolean);
            problem('bun-entries', `Bun entries must be exactly ${expected.join(', ') || 'none'}: ${parts.join('; ')}`);
        }
    }

    let manifest = null;
    const bytes = zipEntryBytes(zip, RUNTIME_MANIFEST_ENTRY);
    if (bytes === null) {
        problem('runtime-manifest-missing', `the APK has no ${RUNTIME_MANIFEST_ENTRY}`);
    } else {
        try {
            manifest = JSON.parse(bytes.toString('utf8'));
        } catch {
            manifest = null;
        }
        if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !manifest.versions || typeof manifest.versions !== 'object') {
            manifest = null;
            problem('runtime-manifest-invalid', `${RUNTIME_MANIFEST_ENTRY} is not a JSON object with versions`);
        }
    }

    let version = null;
    if (manifest) {
        const value = manifest.versions.bun;
        const named = value !== undefined && value !== null;
        if (named && (typeof value !== 'string' || value === '')) {
            problem('runtime-manifest-invalid', 'versions.bun is not a version string');
        } else if (named) {
            version = value;
        }
        if (named !== bundled) {
            problem('bun-manifest', bundled
                ? `the APK holds ${entries.join(', ')}, but ${RUNTIME_MANIFEST_ENTRY} names no versions.bun`
                : `${RUNTIME_MANIFEST_ENTRY} names versions.bun ${JSON.stringify(value)}, but the APK holds no libbun.so`);
        }
        if (named && bundled) {
            for (const abi of abis) {
                if (typeof manifest.abis?.[abi]?.natives?.['libbun.so']?.sha256 !== 'string') {
                    problem('bun-manifest', `${RUNTIME_MANIFEST_ENTRY} has no libbun.so record for ${abi}`);
                }
            }
        }
    }

    if (bundled && lock) {
        const pin = lock.bun;
        if (!pin || typeof pin !== 'object') {
            problem('bun-lock', 'the APK bundles Bun, but android/runtime.lock pins none');
        } else {
            if (version !== null && version !== pin.version) {
                problem('bun-lock', `the APK bundles Bun ${version}, but android/runtime.lock pins ${pin.version}`);
            }
            for (const abi of abis) {
                const staged = manifest?.abis?.[abi]?.natives?.['libbun.so']?.sha256;
                const pinned = pin.archives?.[abi]?.binarySha256;
                if (typeof staged === 'string' && staged !== pinned) {
                    problem('bun-lock', `libbun.so of ${abi} has SHA-256 ${staged}, but android/runtime.lock pins ${pinned ?? 'none'}`);
                }
            }
        }
    }

    return { abis, entries, bundled, version, problems };
}

/**
 * Whether a Bun binary of `abi` can run on a kernel with `pageSize` bytes per page. The same rule as
 * `BunSupport.canRun` in the app (android/app/.../runtime/BunSupport.kt): JavaScriptCore of the WebKit that Bun pins
 * defines `CeilingOnPageSize` as 4 KB for `CPU(X86_64)` in `Source/WTF/wtf/PageBlock.h`, and aborts at startup on a
 * larger page. arm64 has a 64 KB ceiling. Change both together.
 * @param {string} abi The ABI of the Bun binary that the app runs.
 * @param {number} pageSize Kernel page size in bytes.
 * @returns {boolean} True when Bun does not abort at startup.
 */
export function bunRunsOn(abi, pageSize) {
    return !(abi === 'x86_64' && pageSize > 4096);
}

/**
 * Whether the error screen offers "Use Node.js" after the restart policy gave up on a server that ran on `runtime`.
 * The same rule as `NodeFallback.isOffered` in the app (android/app/.../app/NodeFallback.kt), for a failure that a
 * start of a known runtime caused. Change both together.
 * @param {'bun'|'node'} runtime The runtime of the server process that was killed (`findServerProcess`).
 * @returns {boolean} True when the button is on the screen.
 */
export function errorScreenOffersNode(runtime) {
    return runtime === 'bun';
}

/**
 * The ABI of the binaries that the installed APK runs: the first of the device's ABIs, in preference order, that the
 * APK holds natives for. Android installs the natives of that ABI.
 * @param {string[]} deviceAbis `ro.product.cpu.abilist`, most preferred first.
 * @param {string[]} apkAbis The ABIs of the APK's `lib/<abi>/` folders.
 * @returns {string|null} The ABI, or null when the APK holds none that the device lists.
 */
export function runningBunAbi(deviceAbis, apkAbis) {
    return deviceAbis.find(abi => apkAbis.includes(abi)) ?? null;
}

/**
 * How a server process shows in `ps -A -o PID,PPID,USER,NAME,ARGS`. Node starts as `libnode.so --no-warnings
 * server.js`. Bun starts through the `bun` link of the app's bin directory (`bun --smol server.js`), and a
 * child that the server starts from its own executable path can show `libbun.so` instead, so both names count.
 * Each pattern needs `server.js` in the arguments too, so `npm`, `git` and `bun install` do not count.
 */
const SERVER_RUNTIMES = Object.freeze([
    ['node', /libnode\.so|(^|\/)node( |$)/],
    ['bun', /libbun\.so|(^|\/)bun( |$)/],
]);

/**
 * The processes of a user that run `server.js` under Node.js or Bun, in `ps` order.
 * @param {Array<{pid: number, user: string, name: string, args: string}>} processes Processes from `parseProcesses`.
 * @param {string} user The app's user.
 * @returns {object[]} The processes with their `runtime` (`node` or `bun`).
 */
export function findServerProcesses(processes, user) {
    const found = [];
    for (const item of processes) {
        if (item.user !== user || !/server\.js/.test(item.args)) {
            continue;
        }
        const text = `${item.name} ${item.args}`;
        const runtime = SERVER_RUNTIMES.find(([, pattern]) => pattern.test(text))?.[0];
        if (runtime) {
            found.push({ ...item, runtime });
        }
    }
    return found;
}

/**
 * The first of the {@link findServerProcesses}: the supervisor when the server runs under one.
 * @param {Array<{pid: number, user: string, name: string, args: string}>} processes Processes from `parseProcesses`.
 * @param {string} user The app's user.
 * @returns {object|null} The process with its `runtime`, or null.
 */
export function findServerProcess(processes, user) {
    return findServerProcesses(processes, user)[0] ?? null;
}
