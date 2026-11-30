import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

import { SMOKE_SPECS, SMOKE_TAGGED_SPECS } from './e2e-smoke-specs.js';
import smokeConfig from './playwright.smoke.config.js';
import webkitConfig, { DIALOG_SPECS, TIMING_SPECS } from './playwright.webkit.config.js';
import firefoxConfig, { FIREFOX_SPECS, NOT_RUNNABLE_IN_FIREFOX } from './playwright.firefox.config.js';
import { parsePrimeCliArgs, resolvePrimeBrowser } from './e2e-servers-prime.js';

const testsDirectory = path.dirname(fileURLToPath(import.meta.url));
const testsPackage = JSON.parse(fs.readFileSync(path.join(testsDirectory, 'package.json'), 'utf8'));

describe('e2e smoke and cross-browser Playwright configs', () => {
    test.each([
        ['SMOKE_SPECS', SMOKE_SPECS],
        ['SMOKE_TAGGED_SPECS', SMOKE_TAGGED_SPECS],
        ['DIALOG_SPECS (WebKit)', DIALOG_SPECS],
        ['FIREFOX_SPECS', FIREFOX_SPECS],
    ])('%s lists unique existing e2e specs outside audit/ and foundation/', (_label, specs) => {
        expect(specs.length).toBeGreaterThan(0);
        expect(new Set(specs).size).toBe(specs.length);

        for (const spec of specs) {
            expect(spec).not.toMatch(/^(?:audit|foundation)\//);
            const specPath = path.join(testsDirectory, `${spec}.e2e.js`);
            expect({ spec, exists: fs.existsSync(specPath) }).toEqual({ spec, exists: true });
        }
    });

    test('smoke config uses Chromium, covers full and @smoke-tagged specs without overlap, and exposes the npm script', () => {
        expect(testsPackage.scripts['test:e2e:smoke']).toBe('playwright test --config playwright.smoke.config.js');
        expect(smokeConfig.projects).toEqual([
            {
                name: 'chromium',
                testMatch: SMOKE_SPECS.map(name => `**/${name}.e2e.js`),
                use: { browserName: 'chromium' },
            },
            {
                name: 'chromium-tagged',
                testMatch: SMOKE_TAGGED_SPECS.map(name => `**/${name}.e2e.js`),
                grep: /@smoke/,
                use: { browserName: 'chromium' },
            },
        ]);

        const fullSet = new Set(SMOKE_SPECS);
        for (const spec of SMOKE_TAGGED_SPECS) {
            expect(fullSet.has(spec)).toBe(false);
            const source = fs.readFileSync(path.join(testsDirectory, `${spec}.e2e.js`), 'utf8');
            expect(source).toContain('@smoke');
        }
    });

    test('WebKit and Firefox configs block service workers and keep browser projects explicit', () => {
        // Timing specs need the CPU alone, so a local run starts the two projects one after the other.
        for (const browser of ['webkit', 'firefox']) {
            const base = `playwright test --config playwright.${browser}.config.js`;
            expect(testsPackage.scripts[`test:e2e:${browser}`]).toBe(`${base} --project ${browser} && ${base} --project ${browser}-timing --workers=1`);
        }

        for (const [browser, config] of [['webkit', webkitConfig], ['firefox', firefoxConfig]]) {
            expect(config.projects.map(project => project.name)).toEqual([browser, `${browser}-timing`]);
            for (const project of config.projects) {
                expect(project.use).toEqual({ browserName: browser, serviceWorkers: 'block' });
            }
        }
        expect(webkitConfig.timeout).toBe(60_000);
        expect(firefoxConfig.timeout).toBe(60_000);
        const firefoxGlobalSetup = [firefoxConfig.globalSetup].flat().filter(Boolean);
        const hasExpectedGlobalSetup = firefoxConfig.webServer
            ? firefoxGlobalSetup.some(entry => entry.endsWith('e2e-servers-prime.js'))
            : firefoxGlobalSetup.includes('./helpers/restart-cache-clear-seed.js');
        expect(hasExpectedGlobalSetup).toBe(true);
    });

    test('the frame-timing specs run in their own one-worker project and in no other', () => {
        expect(TIMING_SPECS.length).toBeGreaterThan(0);
        for (const spec of TIMING_SPECS) {
            expect(DIALOG_SPECS).toContain(spec);
        }

        for (const config of [webkitConfig, firefoxConfig]) {
            const [main, timing] = config.projects;
            const matches = (project, spec) => project.testMatch?.some(glob => glob === `**/${spec}.e2e.js`) ?? false;
            const ignores = (project, spec) => project.testIgnore.some(glob => glob === `**/${spec}.e2e.js`);

            expect(timing.workers).toBe(1);
            expect(main.workers).toBeUndefined();
            for (const spec of TIMING_SPECS) {
                expect(matches(timing, spec)).toBe(true);
                expect(ignores(main, spec)).toBe(true);
            }
            // A project replaces the config's testIgnore, so each one must keep the folders that the suite leaves out.
            for (const project of [main, timing]) {
                expect(project.testIgnore).toEqual(expect.arrayContaining(['**/foundation/**', '**/audit/**']));
            }
        }
    });

    test('Firefox exclusions each document a reason and a RegExp pattern', () => {
        expect(NOT_RUNNABLE_IN_FIREFOX.length).toBeGreaterThan(0);
        for (const entry of NOT_RUNNABLE_IN_FIREFOX) {
            expect(typeof entry.reason).toBe('string');
            expect(entry.reason.trim().length).toBeGreaterThan(0);
            expect(entry.pattern).toBeInstanceOf(RegExp);
        }
    });

    test('server priming CLI supports chromium, webkit, and firefox and rejects unknown inputs', () => {
        for (const browser of ['chromium', 'webkit', 'firefox']) {
            expect(typeof resolvePrimeBrowser(browser).launch).toBe('function');
            const parsed = parsePrimeCliArgs([`--browser=${browser}`], { SILLYBUNNY_TEST_BASE_URL: 'http://127.0.0.1:4555' });
            expect(parsed.browserName).toBe(browser);
            expect(parsed.url).toBe('http://127.0.0.1:4555');
            expect(path.basename(parsed.dataRoot)).toBe('data');
        }

        expect(() => resolvePrimeBrowser('safari')).toThrow('Unsupported prime browser');
        expect(() => parsePrimeCliArgs(['--unknown=1'])).toThrow('Unknown argument');
    });
});
