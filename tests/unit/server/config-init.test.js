import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// SillyBunny: the Remote-Link.cmd case reads files from the repository root, and the trusted proxy cases set the whitelist variables.
import { fileURLToPath } from 'node:url';
import _ from 'lodash';
import yaml from 'yaml';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { addMissingConfigValues } from '../../../src/config-init.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const defaultConfig = yaml.parse(fs.readFileSync(path.join(repoRoot, 'default', 'config.yaml'), 'utf8'));
const oldEnvKey = 'SILLYTAVERN_DISABLETHUMBNAILS';
const newEnvKey = 'SILLYTAVERN_THUMBNAILS_ENABLED';
const oldFilterEnvKey = 'SILLYTAVERN_PRIVATEADDRESSWHITELIST_ENABLED';
const newFilterEnvKey = 'SILLYTAVERN_PRIVATEADDRESSWHITELIST_MODE';
const whitelistEnvKey = 'SILLYTAVERN_WHITELIST';
const trustedProxiesEnvKey = 'SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES';

describe('addMissingConfigValues', () => {
    let tempDirectory;
    let configPath;

    beforeEach(() => {
        tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillytavern-config-'));
        configPath = path.join(tempDirectory, 'config.yaml');
        fs.writeFileSync(configPath, '{}\n');
        delete process.env[oldEnvKey];
        delete process.env[newEnvKey];
        delete process.env[oldFilterEnvKey];
        delete process.env[newFilterEnvKey];
        // SillyBunny: the trusted proxy migration reads these variables.
        delete process.env[whitelistEnvKey];
        delete process.env[trustedProxiesEnvKey];
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        delete process.env[oldEnvKey];
        delete process.env[newEnvKey];
        delete process.env[oldFilterEnvKey];
        delete process.env[newFilterEnvKey];
        // SillyBunny: the trusted proxy migration reads these variables.
        delete process.env[whitelistEnvKey];
        delete process.env[trustedProxiesEnvKey];
        fs.rmSync(tempDirectory, { recursive: true, force: true });
        jest.restoreAllMocks();
    });

    test.each([
        ['false', 'true'],
        ['true', 'false'],
    ])('migrates the boolean environment value %s to %s', (oldValue, newValue) => {
        process.env[oldEnvKey] = oldValue;

        addMissingConfigValues(configPath);

        expect(process.env[newEnvKey]).toBe(newValue);
        expect(process.env[oldEnvKey]).toBeUndefined();
    });

    test('enables hostWhitelist and empties cors.origin on a fresh install', () => {
        fs.rmSync(configPath, { force: true });

        addMissingConfigValues(configPath);

        const created = yaml.parse(fs.readFileSync(configPath, 'utf8'));
        expect(created.hostWhitelist.enabled).toBe(true);
        expect(created.hostWhitelist.scan).toBe(true);
        expect(created.cors.origin).toEqual([]);
    });

    test('preserves hostWhitelist.enabled=false for an existing config missing the hostWhitelist key', () => {
        fs.writeFileSync(configPath, 'port: 4444\n');

        addMissingConfigValues(configPath);

        const upgraded = yaml.parse(fs.readFileSync(configPath, 'utf8'));
        expect(upgraded.hostWhitelist.enabled).toBe(false);
        expect(upgraded.hostWhitelist.scan).toBe(true);
        expect(upgraded.hostWhitelist.hosts).toEqual([]);

        const firstSnapshot = fs.readFileSync(configPath, 'utf8');
        addMissingConfigValues(configPath);
        expect(fs.readFileSync(configPath, 'utf8')).toBe(firstSnapshot);
    });

    test('keeps hostWhitelist.enabled=false when the section exists without the key', () => {
        fs.writeFileSync(configPath, 'hostWhitelist:\n  hosts:\n    - example.com\n');

        addMissingConfigValues(configPath);

        const upgraded = yaml.parse(fs.readFileSync(configPath, 'utf8'));
        expect(upgraded.hostWhitelist).toEqual({ enabled: false, scan: true, hosts: ['example.com'] });
    });

    test('writes the config only once when it is upgraded', () => {
        fs.writeFileSync(configPath, 'port: 4444\n');
        const writeSpy = jest.spyOn(fs, 'writeFileSync');

        addMissingConfigValues(configPath);
        expect(writeSpy).toHaveBeenCalledTimes(1);

        addMissingConfigValues(configPath);
        expect(writeSpy).toHaveBeenCalledTimes(1);
    });

    test('keeps existing hostWhitelist and cors.origin values untouched on upgrade', () => {
        fs.writeFileSync(configPath, 'hostWhitelist:\n  enabled: false\ncors:\n  origin:\n    - "null"\n');

        addMissingConfigValues(configPath);

        const upgraded = yaml.parse(fs.readFileSync(configPath, 'utf8'));
        expect(upgraded.hostWhitelist.enabled).toBe(false);
        expect(upgraded.cors.origin).toEqual(['null']);
    });

    test('keeps Remote-Link.cmd compatible with default hostWhitelist and defaults CORS origin to []', () => {
        const remoteLink = fs.readFileSync(path.join(repoRoot, 'Remote-Link.cmd'), 'utf8');
        const serverMain = fs.readFileSync(path.join(repoRoot, 'src', 'server-main.js'), 'utf8');

        expect(remoteLink).toContain('--http-host-header localhost:4444');
        expect(serverMain).toContain('getConfigValue(\'cors.origin\', [])');
        expect(serverMain).toContain('corsOriginList.includes(\'null\')');
    });

    const readConfig = () => yaml.parse(fs.readFileSync(configPath, 'utf8'));

    // SillyBunny: true was a choice, so the filter stays on; upstream moves it to auto.
    test.each([
        [false, 'auto'],
        [true, true],
    ])('moves privateAddressWhitelist.enabled: %p to mode %p', (oldValue, mode) => {
        fs.writeFileSync(configPath, yaml.stringify({ listen: false, privateAddressWhitelist: { enabled: oldValue } }));

        addMissingConfigValues(configPath);

        const config = readConfig();
        expect(config.privateAddressWhitelist.mode).toBe(mode);
        expect(config.privateAddressWhitelist).not.toHaveProperty('enabled');
    });

    test('keeps an explicit private request filter mode on later runs', () => {
        fs.writeFileSync(configPath, yaml.stringify({ privateAddressWhitelist: { enabled: true } }));
        addMissingConfigValues(configPath);

        const config = readConfig();
        config.privateAddressWhitelist.mode = false;
        fs.writeFileSync(configPath, yaml.stringify(config));
        addMissingConfigValues(configPath);

        expect(readConfig().privateAddressWhitelist.mode).toBe(false);
    });

    test('adds mode auto to a config without the private request filter section', () => {
        addMissingConfigValues(configPath);

        expect(readConfig().privateAddressWhitelist.mode).toBe('auto');
    });

    test.each(['false', 'true'])('keeps the private request filter environment value %s under the new key', (value) => {
        process.env[oldFilterEnvKey] = value;

        addMissingConfigValues(configPath);

        expect(process.env[newFilterEnvKey]).toBe(value);
        expect(process.env[oldFilterEnvKey]).toBeUndefined();
    });

    // SillyBunny: an existing config keeps the proxies that its whitelist trusted before SillyTavern 1.20.
    test('copies the valid whitelist entries of an existing config into forwardedHeaders.trustedProxies', () => {
        fs.writeFileSync(configPath, yaml.stringify({ whitelist: ['::1', '127.0.0.1', '172.18.0.0/16', 'not an address'] }));

        addMissingConfigValues(configPath);

        const config = readConfig();
        expect(config.forwardedHeaders.trustedProxies).toEqual(['::1', '127.0.0.1', '172.18.0.0/16']);
        expect(config.whitelist).toEqual(['::1', '127.0.0.1', '172.18.0.0/16', 'not an address']);
    });

    test.each([
        ['one proxy', ['10.0.0.5']],
        ['no address', []],
    ])('trusts no other proxy when the whitelist of an existing config has %s', (_content, whitelist) => {
        fs.writeFileSync(configPath, yaml.stringify({ whitelist }));

        addMissingConfigValues(configPath);

        expect(readConfig().forwardedHeaders.trustedProxies).toEqual(whitelist);
    });

    test('copies SILLYTAVERN_WHITELIST into the trusted proxies of an existing config', () => {
        process.env[whitelistEnvKey] = JSON.stringify(['192.0.2.50', '192.0.2.51']);
        fs.writeFileSync(configPath, yaml.stringify({ listen: true }));

        addMissingConfigValues(configPath);

        expect(readConfig().forwardedHeaders.trustedProxies).toEqual(['192.0.2.50', '192.0.2.51']);
    });

    test('keeps the trusted proxies that a config or the environment already sets', () => {
        fs.writeFileSync(configPath, yaml.stringify({ whitelist: ['172.18.0.0/16'], forwardedHeaders: { trustedProxies: ['10.0.0.2', '10.0.0.4'] } }));
        addMissingConfigValues(configPath);
        expect(readConfig().forwardedHeaders.trustedProxies).toEqual(['10.0.0.2', '10.0.0.4']);

        process.env[trustedProxiesEnvKey] = JSON.stringify(['10.0.0.3']);
        fs.writeFileSync(configPath, yaml.stringify({ whitelist: ['172.18.0.0/16'] }));
        addMissingConfigValues(configPath);
        expect(readConfig().forwardedHeaders.trustedProxies).toEqual(['::1', '127.0.0.1']);
    });

    test('does not warn about an invalid whitelist entry once the trusted proxies are set', () => {
        fs.writeFileSync(configPath, yaml.stringify({ whitelist: ['127.0.0.1', 'not an address'], forwardedHeaders: { trustedProxies: ['127.0.0.1'] } }));

        addMissingConfigValues(configPath);

        expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('Not copying'));
    });

    test('gives a fresh install the loopback trusted proxies', () => {
        fs.rmSync(configPath, { force: true });

        addMissingConfigValues(configPath);

        expect(readConfig().forwardedHeaders.trustedProxies).toEqual(['::1', '127.0.0.1']);
    });

    // SillyBunny: a list that a config sets stays as it is. Upstream fills a shorter one up with the later default entries.
    test.each([
        ['a whitelist without the last default entries', 'whitelist', ['::1', '127.0.0.1']],
        ['a whitelist with one other address', 'whitelist', ['10.0.0.5']],
        ['an empty whitelist', 'whitelist', []],
        ['a whitelist longer than the default', 'whitelist', ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4', '10.0.0.5']],
        ['a shorter list inside a section', 'sso.trustedProxies', ['*']],
        ['an empty list inside a section', 'privateAddressWhitelist.allowedRanges', []],
    ])('keeps %s when it adds the settings that are missing', (_name, key, list) => {
        fs.writeFileSync(configPath, yaml.stringify(_.set({}, key, list)));

        addMissingConfigValues(configPath);

        const config = readConfig();
        expect(_.get(config, key)).toEqual(list);
        expect(config.port).toBe(defaultConfig.port);
    });

    test('adds the default of a list that a config does not set', () => {
        fs.writeFileSync(configPath, yaml.stringify({ port: 4444, sso: { autheliaAuth: true } }));

        addMissingConfigValues(configPath);

        const config = readConfig();
        expect(config.whitelist).toEqual(defaultConfig.whitelist);
        expect(config.sso).toEqual({ ...defaultConfig.sso, autheliaAuth: true });
    });
});
