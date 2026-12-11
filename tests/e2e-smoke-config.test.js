import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

import { SMOKE_SPECS, SMOKE_TAGGED_SPECS } from './e2e-smoke-specs.js';
import baseConfig from './playwright.config.js';
import smokeConfig from './playwright.smoke.config.js';
import auditConfig from './playwright.audit.config.js';
import foundationConfig from './playwright.foundation.config.js';
import webkitConfig, { TIMING_SPECS } from './playwright.webkit.config.js';
import firefoxConfig from './playwright.firefox.config.js';
import { parsePrimeCliArgs, resolvePrimeBrowser } from './e2e-servers-prime.js';

const testsDirectory = path.dirname(fileURLToPath(import.meta.url));
const testsPackage = JSON.parse(fs.readFileSync(path.join(testsDirectory, 'package.json'), 'utf8'));

/** The spec lists name a spec by its file name without the extension, so a spec is found wherever it stands under tests/. */
function listSpecFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            return ['node_modules', 'audit', 'foundation', 'frontend'].includes(entry.name) ? [] : listSpecFiles(entryPath);
        }
        return entry.name.endsWith('.e2e.js') ? [entryPath] : [];
    });
}

const specFiles = new Map(listSpecFiles(testsDirectory).map(file => [path.basename(file, '.e2e.js'), file]));
const specFile = spec => specFiles.get(spec) ?? path.join(testsDirectory, `${spec}.e2e.js`);

describe('e2e smoke and cross-browser Playwright configs', () => {
    test.each([
        ['SMOKE_SPECS', SMOKE_SPECS],
        ['SMOKE_TAGGED_SPECS', SMOKE_TAGGED_SPECS],
        ['TIMING_SPECS', TIMING_SPECS],
    ])('%s lists unique existing e2e specs outside audit/ and foundation/', (_label, specs) => {
        expect(specs.length).toBeGreaterThan(0);
        expect(new Set(specs).size).toBe(specs.length);

        for (const spec of specs) {
            expect(spec).not.toMatch(/^(?:audit|foundation)\//);
            const specPath = specFile(spec);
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
            const source = fs.readFileSync(specFile(spec), 'utf8');
            expect(source).toContain('@smoke');
        }
    });

    test('every config blocks service workers, and no project says otherwise', () => {
        expect(baseConfig.use.serviceWorkers).toBe('block');
        for (const config of [smokeConfig, webkitConfig, firefoxConfig, auditConfig, foundationConfig]) {
            expect(config.use.serviceWorkers).toBe('block');
            for (const project of config.projects ?? []) {
                expect(project.use).not.toHaveProperty('serviceWorkers');
            }
        }
    });

    test('WebKit and Firefox configs keep browser projects explicit', () => {
        // Timing specs need the CPU alone, so a local run starts the two projects one after the other.
        for (const browser of ['webkit', 'firefox']) {
            const base = `playwright test --config playwright.${browser}.config.js`;
            expect(testsPackage.scripts[`test:e2e:${browser}`]).toBe(`${base} --project ${browser} && ${base} --project ${browser}-timing --workers=1`);
        }

        for (const [browser, config] of [['webkit', webkitConfig], ['firefox', firefoxConfig]]) {
            expect(config.projects.map(project => project.name)).toEqual([browser, `${browser}-timing`]);
            for (const project of config.projects) {
                expect(project.use).toEqual({ browserName: browser });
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
            expect(fs.readFileSync(specFile(spec), 'utf8')).toContain('inEngines(');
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

    test('WebKit and Firefox select by engine tag and drop only their own exclusion tag', () => {
        expect(webkitConfig.grep).toEqual(/@engines/);
        expect(webkitConfig.grepInvert).toEqual(/@no-webkit/);
        expect(firefoxConfig.grep).toEqual(/@engines/);
        expect(firefoxConfig.grepInvert).toEqual(/@no-firefox/);
        for (const config of [webkitConfig, firefoxConfig]) {
            expect(config.testMatch).toBe('*.e2e.js');
        }
    });

    test('an engine exclusion tag has a comment in its spec that names the engine behaviour', () => {
        const engineNames = { '@no-firefox': /Firefox|Gecko/, '@no-webkit': /WebKit|Safari/ };
        const specs = fs.readdirSync(testsDirectory).filter(name => name.endsWith('.e2e.js'));
        let tagged = 0;
        for (const spec of specs) {
            const source = fs.readFileSync(path.join(testsDirectory, spec), 'utf8');
            for (const [tag, engine] of Object.entries(engineNames)) {
                if (!source.includes(`'${tag}'`)) {
                    continue;
                }
                tagged++;
                const comments = source.split('\n').filter(line => line.trim().startsWith('//')).join('\n');
                expect({ spec, tag, reason: engine.test(comments) }).toEqual({ spec, tag, reason: true });
            }
        }
        expect(tagged).toBeGreaterThan(0);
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
