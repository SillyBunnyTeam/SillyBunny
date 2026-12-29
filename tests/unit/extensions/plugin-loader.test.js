import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDirs = [];

function createPluginsDirectory() {
    const pluginsPath = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-plugin-loader-'));
    tempDirs.push(pluginsPath);
    return pluginsPath;
}

async function importPluginLoader(config, { commandExists = false, gitFactory = null } = {}) {
    jest.resetModules();

    const effectiveConfig = {
        enableServerPluginsAutoUpdate: false,
        ...config,
    };

    await jest.unstable_mockModule('../../../src/util.js', () => ({
        color: {
            blue: value => value,
            cyan: value => value,
            green: value => value,
            red: value => value,
            yellow: value => value,
        },
        getConfig: jest.fn(() => effectiveConfig),
        getConfigValue: jest.fn((key, defaultValue) => Object.prototype.hasOwnProperty.call(effectiveConfig, key) ? effectiveConfig[key] : defaultValue),
    }));

    await jest.unstable_mockModule('command-exists', () => ({
        sync: jest.fn(() => commandExists),
    }));

    const defaultGitFactory = jest.fn(() => ({
        checkIsRepo: jest.fn(async () => false),
    }));
    await jest.unstable_mockModule('simple-git', () => ({
        CheckRepoActions: {
            IS_REPO_ROOT: 'IS_REPO_ROOT',
        },
        simpleGit: gitFactory || defaultGitFactory,
    }));

    return await import('../../../src/plugin-loader.js');
}

function createApp() {
    return { use: jest.fn() };
}

afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();

    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('plugin loader diagnostics', () => {
    test('warns when a singular server plugin config key leaves installed plugins disabled', async () => {
        const pluginsPath = createPluginsDirectory();
        fs.mkdirSync(path.join(pluginsPath, 'similharity'));
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { loadPlugins } = await importPluginLoader({
            enableserverplugin: true,
            enableServerPlugins: false,
        });

        await loadPlugins(createApp(), pluginsPath);

        const warnings = warnSpy.mock.calls.flat().join('\n');
        expect(warnings).toContain('Config key \'enableserverplugin\' is ignored');
        expect(warnings).toContain('Did you mean \'enableServerPlugins\'');
        expect(warnings).toContain('Server plugins are installed');
        expect(warnings).toContain('enableServerPlugins: true');
    });

    test('prints an install hint when a plugin package dependency is missing', async () => {
        const pluginsPath = createPluginsDirectory();
        const pluginPath = path.join(pluginsPath, 'similharity');
        fs.mkdirSync(pluginPath);
        fs.writeFileSync(path.join(pluginPath, 'package.json'), JSON.stringify({
            type: 'module',
            main: 'index.mjs',
        }));
        fs.writeFileSync(path.join(pluginPath, 'index.mjs'), 'import \'@lancedb/lancedb\';\n');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const { loadPlugins } = await importPluginLoader({
            enableServerPlugins: true,
        });

        await loadPlugins(createApp(), pluginsPath);

        const errors = errorSpy.mock.calls.flat().join('\n');
        expect(errors).toContain('Server plugin dependency \'@lancedb/lancedb\' was not found');
        expect(errors).toContain(`cd "${pluginPath}" && npm install`);
        expect(errors).toContain('bun install');
        expect(errors).toContain('node_modules is busy');
    });

    test('does not print dependency install hints for missing Windows absolute paths', async () => {
        const pluginsPath = createPluginsDirectory();
        const pluginPath = path.join(pluginsPath, 'local-plugin');
        fs.mkdirSync(pluginPath);
        fs.writeFileSync(path.join(pluginPath, 'package.json'), JSON.stringify({
            type: 'module',
            main: 'index.mjs',
        }));
        fs.writeFileSync(path.join(pluginPath, 'index.mjs'), 'import \'C:/missing/local-module.js\';\n');
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const { loadPlugins } = await importPluginLoader({
            enableServerPlugins: true,
        });

        await loadPlugins(createApp(), pluginsPath);

        const errors = errorSpy.mock.calls.flat().join('\n');
        expect(errors).not.toContain('Server plugin dependency');
        expect(errors).not.toContain('npm install');
        expect(errors).not.toContain('bun install');
    });

    test('does not load hidden staging directories or mutate release-pinned plugins', async () => {
        const pluginsPath = createPluginsDirectory();
        const pluginPath = path.join(pluginsPath, 'pinned-plugin');
        const hiddenPath = path.join(pluginsPath, '.server-plugin-updates');
        fs.mkdirSync(pluginPath);
        fs.mkdirSync(hiddenPath);
        fs.writeFileSync(path.join(pluginPath, '.sillybunny-release.json'), '{}');
        fs.writeFileSync(path.join(hiddenPath, 'index.mjs'), 'throw new Error("hidden staging code loaded");\n');
        const gitFactory = jest.fn();
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const { loadPlugins } = await importPluginLoader({
            enableServerPlugins: true,
            enableServerPluginsAutoUpdate: true,
        }, {
            commandExists: true,
            gitFactory,
        });

        await loadPlugins(createApp(), pluginsPath);

        expect(gitFactory).not.toHaveBeenCalled();
        expect(logSpy.mock.calls.flat().join('\n')).toContain('Skipping mutable auto-update for release-pinned plugin pinned-plugin');
    });

    test('records the plugin folder as the native resolver spells it, which the supervisor compares with the manager', async () => {
        const pluginsPath = createPluginsDirectory();
        const pluginPath = path.join(pluginsPath, 'short-plugin');
        fs.mkdirSync(pluginPath);
        fs.writeFileSync(path.join(pluginPath, 'index.mjs'), [
            'export const info = { id: "short_plugin", name: "Short", description: "Test" };',
            'export function init() {}',
        ].join('\n'));
        const longSpelling = path.join(pluginsPath, 'Short-Plugin-Long-Name');
        const resolveNative = fs.realpathSync.native;
        jest.spyOn(fs.realpathSync, 'native').mockImplementation(target => (String(target) === pluginPath ? longSpelling : resolveNative(target)));
        const { getLoadedServerPlugins, loadPlugins } = await importPluginLoader({ enableServerPlugins: true });

        await loadPlugins(createApp(), pluginsPath);

        expect(getLoadedServerPlugins()).toContainEqual({ id: 'short_plugin', directoryPath: longSpelling });
    });

    test('records the plugin folder with the JS resolver when native realpath fails with EISDIR, so the plugin still loads', async () => {
        const pluginsPath = createPluginsDirectory();
        const pluginPath = path.join(pluginsPath, 'volume-plugin');
        fs.mkdirSync(pluginPath);
        fs.writeFileSync(path.join(pluginPath, 'index.mjs'), [
            'export const info = { id: "volume_plugin", name: "Volume", description: "Test" };',
            'export function init() {}',
        ].join('\n'));
        const resolveNative = fs.realpathSync.native;
        jest.spyOn(fs.realpathSync, 'native').mockImplementation((target) => {
            if (String(target) === pluginPath) {
                throw Object.assign(new Error('EISDIR: illegal operation on a directory, realpath'), { code: 'EISDIR' });
            }
            return resolveNative(target);
        });
        const { getLoadedServerPluginIds, getLoadedServerPlugins, loadPlugins } = await importPluginLoader({ enableServerPlugins: true });

        await loadPlugins(createApp(), pluginsPath);

        expect(getLoadedServerPluginIds()).toContain('volume_plugin');
        expect(getLoadedServerPlugins()).toContainEqual({ id: 'volume_plugin', directoryPath: fs.realpathSync(pluginPath) });
    });

    test('continues to load dot-prefixed plugins that are not updater storage', async () => {
        const pluginsPath = createPluginsDirectory();
        const pluginPath = path.join(pluginsPath, '.custom-plugin');
        fs.mkdirSync(pluginPath);
        fs.writeFileSync(path.join(pluginPath, 'index.mjs'), [
            'export const info = { id: "hidden_plugin", name: "Hidden", description: "Test" };',
            'export function init() {}',
        ].join('\n'));
        const app = createApp();
        const { getLoadedServerPluginIds, getLoadedServerPlugins, loadPlugins } = await importPluginLoader({ enableServerPlugins: true });

        await loadPlugins(app, pluginsPath);

        expect(getLoadedServerPluginIds()).toContain('hidden_plugin');
        expect(getLoadedServerPlugins()).toContainEqual({
            id: 'hidden_plugin',
            directoryPath: fs.realpathSync.native(pluginPath),
        });
    });
});

describe('a server plugin that does not start', () => {
    const PLUGIN = 'export const info = { id: "clock", name: "Clock", description: "" };\nexport async function init() {}\n';

    async function loadAndList(files) {
        const pluginsPath = createPluginsDirectory();
        for (const [name, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(pluginsPath, name)), { recursive: true });
            fs.writeFileSync(path.join(pluginsPath, name), content);
        }
        for (const method of ['log', 'error', 'warn']) {
            jest.spyOn(console, method).mockImplementation(() => undefined);
        }
        const { loadPlugins } = await importPluginLoader({ enableServerPlugins: true });
        await loadPlugins(createApp(), pluginsPath);
        const { openNotifications } = await import('../../../src/sillybunny-notifications.js');
        return { shared: openNotifications({ handle: 'admin', admin: true }), member: openNotifications({ handle: 'member' }) };
    }

    test('is reported once to the administrators, by its name only', async () => {
        const { shared, member } = await loadAndList({
            'broken/package.json': JSON.stringify({ main: 'main.mjs' }),
            'broken/main.mjs': 'throw new Error("no /srv/secret");\n',
            'broken/index.mjs': 'export const info = {};\n',
            'single.mjs': 'export default {};\n',
        });

        expect(shared.map(({ kind, values }) => [kind, values])).toEqual(expect.arrayContaining([
            ['plugin-failed', { plugin: 'broken' }],
            ['plugin-failed', { plugin: 'single.mjs' }],
        ]));
        expect(shared).toHaveLength(2);
        expect(member).toEqual([]);
    });

    test('is not reported when another entry point of its folder starts, or when a folder holds no plugin', async () => {
        const { shared } = await loadAndList({
            'clock/package.json': JSON.stringify({ main: 'missing.mjs' }),
            'clock/index.mjs': PLUGIN,
            'notes/readme.txt': 'text',
            'tools/package.json': '{}',
        });

        expect(shared).toEqual([]);
    });
});
