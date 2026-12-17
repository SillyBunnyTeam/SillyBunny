import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';

const testsDirectory = fileURLToPath(new URL('../..', import.meta.url));
const CONFIGS = readdirSync(testsDirectory).filter(name => /^playwright\.[\w-]+\.config\.js$/.test(name)).concat('playwright.config.js').sort();

/**
 * Loads every Playwright config in a child process, because a config reads its environment once when it loads, and
 * returns the `failOnFlakyTests` of each. `SILLYBUNNY_TEST_SERVERS=0` keeps a config from starting servers.
 */
function failOnFlakyOf(value) {
    const env = { ...process.env, CI: 'true', SILLYBUNNY_TEST_SERVERS: '0' };
    delete env.SILLYBUNNY_FAIL_ON_FLAKY_TESTS;
    if (value !== undefined) {
        env.SILLYBUNNY_FAIL_ON_FLAKY_TESTS = value;
    }
    const urls = CONFIGS.map(name => new URL(name, `file://${testsDirectory}`).href);
    const program = `const out = {};
        for (const url of ${JSON.stringify(urls)}) {
            const { default: config } = await import(url);
            out[url.split('/').pop()] = config.failOnFlakyTests;
        }
        console.log(JSON.stringify(out));`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { cwd: testsDirectory, env, encoding: 'utf8', timeout: 60_000 });
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: expect.any(String) });
    return JSON.parse(result.stdout.trim());
}

describe('Playwright configs and the switch for flaky tests', () => {
    test('are all read: a new config falls under the same rule', () => {
        expect(CONFIGS).toEqual([
            'playwright.audit.config.js',
            'playwright.config.js',
            'playwright.firefox.config.js',
            'playwright.foundation.config.js',
            'playwright.smoke.config.js',
            'playwright.webkit.config.js',
        ]);
    });

    test('let a test that passes only on its retry pass when SILLYBUNNY_FAIL_ON_FLAKY_TESTS is not 1, also on CI', () => {
        for (const value of [undefined, '', '0', 'true']) {
            const flags = failOnFlakyOf(value);
            expect({ value, flags }).toEqual({ value, flags: Object.fromEntries(CONFIGS.map(name => [name, false])) });
        }
    });

    test('fail a run that holds such a test when SILLYBUNNY_FAIL_ON_FLAKY_TESTS is 1, in every config', () => {
        expect(failOnFlakyOf('1')).toEqual(Object.fromEntries(CONFIGS.map(name => [name, true])));
    });
});
