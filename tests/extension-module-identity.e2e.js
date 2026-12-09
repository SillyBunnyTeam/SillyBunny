import { expect, test } from '@playwright/test';
import { matchesAssetPath, normalizeAssetPathname } from './helpers/frontend-asset-url.js';
import { bootApp } from './support/app/boot.js';
import { openPage } from './support/app/open.js';

test.use({ serviceWorkers: 'block' });

const PROVIDER = 'OpenAI Compatible';
const MODEL = 'sb-module-identity-model';

/**
 * Keeps the settings that this page saves in this page: the server's copy never changes.
 * @param {import('@playwright/test').Page} page
 */
async function isolateSettingsSaves(page) {
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok' } }));
}

/**
 * Records every JavaScript file the page loads as a script, with its query string.
 * A prefetch hint is not a script, so it does not count.
 * @param {import('@playwright/test').Page} page
 * @returns {string[]} The list fills while the page loads
 */
function recordScriptRequests(page) {
    const requested = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (request.resourceType() === 'script' && /\.m?js$/.test(url.pathname)) {
            requested.push(url.pathname + url.search);
        }
    });
    return requested;
}

/**
 * Groups URLs by logical asset path and keeps any module that loaded under more than one URL
 * (such as differing query strings or both raw and hashed `/frontend-assets/` spellings).
 * @param {string[]} urls Paths with their query strings
 * @returns {{ path: string, urls: string[] }[]}
 */
function findPathsLoadedTwice(urls) {
    const variantsByPath = new Map();
    for (const url of urls) {
        const logicalPath = normalizeAssetPathname(url);
        if (!variantsByPath.has(logicalPath)) {
            variantsByPath.set(logicalPath, new Set());
        }
        variantsByPath.get(logicalPath).add(url);
    }
    return [...variantsByPath]
        .filter(([, variants]) => variants.size > 1)
        .map(([logicalPath, variants]) => ({ path: logicalPath, urls: [...variants] }));
}

test('a TTS provider setting is saved by the one tts/index.js module @smoke', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const requested = recordScriptRequests(page);
    await isolateSettingsSaves(page);

    await bootApp(page, { writes: 'real' });
    // The Extensions page shows each extension as a row that opens its settings page, and the provider select is a
    // select row that picks through the shared picker, so the provider is chosen there and not on the native select.
    await openPage(page, 'right:extensions');
    const panel = page.locator('[data-sb-panel="extensions"]');
    await expect(panel).toHaveAttribute('aria-hidden', 'false');
    const row = panel.locator('.sb-subpage-row', { hasText: 'TTS' }).first();
    await expect(row).toBeAttached({ timeout: 30000 });
    await row.evaluate(element => element.click());
    const tts = panel.locator('.sb-subpage-detail-content');
    await expect(tts).toHaveCount(1);
    await tts.locator('.ds-select-row:has(#tts_provider) .ds-select-row__trigger').click();
    await page.locator('.sb-picker:visible, .sb-picker-sheet:visible').last().getByRole('option', { name: PROVIDER, exact: true }).click();

    const model = page.locator('#openai_compatible_model');
    await expect(model).toBeVisible();
    // A debounced save that another extension queued at start-up can reach the server first, without the model.
    const saveRequest = page.waitForRequest(request => request.url().endsWith('/api/settings/save')
        && request.postDataJSON()?.extension_settings?.tts?.[PROVIDER]?.model === MODEL);
    await model.fill(MODEL);

    await expect.poll(() => errors).toEqual([]);
    await expect.poll(() => page.evaluate(
        provider => window.SillyTavern.getContext().extensionSettings.tts?.[provider]?.model,
        PROVIDER,
    )).toBe(MODEL);
    const saved = (await saveRequest).postDataJSON();
    expect(saved.extension_settings.tts[PROVIDER].model).toBe(MODEL);

    expect(requested.filter(url => matchesAssetPath(url, '/scripts/extensions/tts/index.js'))).toHaveLength(1);
});

test('no bundled extension module loads under two URLs', async ({ page }) => {
    test.setTimeout(120000);
    // The default buffer holds 250 entries, and a boot loads about 500 files.
    await page.addInitScript(() => performance.setResourceTimingBufferSize(100000));
    const requested = recordScriptRequests(page);
    // Every bundled extension is on. An opt-in extension starts off on the first boot of a profile,
    // so the settings also say that this boot is not its first.
    await isolateSettingsSaves(page);

    await bootApp(page, {
        writes: 'real',
        settings: (settings) => {
            settings.extension_settings ??= {};
            settings.extension_settings.disabledExtensions = [];
            settings.extension_settings.lockedExtensionsUnlockApplied = true;
            settings.extension_settings.bundledOptInProcessedExtensions = ['sillybunny-debugger'];
        },
    });
    const bundled = await page.evaluate(async () => {
        const response = await fetch('/api/extensions/discover');
        const extensions = await response.json();
        return extensions.filter(extension => extension.type !== 'global' && extension.type !== 'local').map(extension => extension.name);
    });
    expect(bundled.length).toBeGreaterThan(0);
    // APP_READY does not wait for every extension script.
    const expectedIds = bundled.map(name => `${name.replace(/[^a-z0-9_-]/gi, '_')}-js`);
    await expect.poll(async () => {
        const ids = await page.evaluate(() => [...document.querySelectorAll('script[type="module"][id$="-js"]')].map(script => script.id));
        return expectedIds.filter(id => !ids.includes(id));
    }).toEqual([]);
    let lastCount = -1;
    await expect.poll(() => {
        const stable = requested.length === lastCount;
        lastCount = requested.length;
        return stable;
    }, { intervals: [1000], timeout: 30000 }).toBe(true);

    const resources = await page.evaluate(() => performance.getEntriesByType('resource')
        .filter(entry => entry.initiatorType !== 'link')
        .map(entry => new URL(entry.name))
        .filter(url => url.origin === location.origin && /\.m?js$/.test(url.pathname))
        .map(url => url.pathname + url.search));

    const extensionUrls = list => list.filter(url => normalizeAssetPathname(url).startsWith('/scripts/extensions/'));
    const requestedExtensions = extensionUrls(requested);
    const resourceExtensions = extensionUrls(resources);
    expect(requestedExtensions.length).toBeGreaterThan(0);
    expect(resourceExtensions.length).toBeGreaterThan(0);
    expect(findPathsLoadedTwice(requestedExtensions)).toEqual([]);
    expect(findPathsLoadedTwice(resourceExtensions)).toEqual([]);
});

test('a user-installed third-party extension gets the same app modules as the bundled ones', async ({ page, baseURL }) => {
    test.setTimeout(120000);
    const { default: fs } = await import('node:fs');
    const { default: path } = await import('node:path');
    // The folder goes where an install puts it: into the extensions folder of the account that this worker signs in to.
    const servers = JSON.parse(process.env.SILLYBUNNY_TEST_SERVER_LIST ?? 'null');
    const server = servers?.find(entry => entry.url === baseURL);
    // eslint-disable-next-line playwright/no-skipped-test -- Only a managed test server has a data root that the test can write to.
    test.skip(!server, 'the extension folder goes into the data root of a managed test server');
    const folder = path.join(server.dataRoot, process.env.SILLYBUNNY_TEST_WORKER_HANDLE ?? 'default-user', 'extensions', 'sb-identity-probe');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({
        display_name: 'SB Identity Probe',
        loading_order: 100,
        js: 'index.js',
        author: 'SillyBunny tests',
        version: '1.0.0',
    }));
    // The relative paths are the ones that extensions written for SillyTavern use.
    fs.writeFileSync(path.join(folder, 'index.js'), [
        'import { eventSource } from \'../../../../script.js\';',
        'import * as extensions from \'../../../extensions.js\';',
        'window.sbIdentityProbe = { eventSource, extensions };',
        '',
    ].join('\n'));

    try {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => performance.setResourceTimingBufferSize(100000));
        const requested = recordScriptRequests(page);
        await isolateSettingsSaves(page);
        await bootApp(page, { writes: 'real' });

        await expect.poll(() => page.evaluate(() => Boolean(window.sbIdentityProbe)), { timeout: 30000 }).toBe(true);
        // The context is made by the app's own modules, so it holds the objects that the page itself uses.
        const sameModules = await page.evaluate(() => {
            const context = window.SillyTavern.getContext();
            return {
                eventSource: context.eventSource === window.sbIdentityProbe.eventSource,
                extensionSettings: context.extensionSettings === window.sbIdentityProbe.extensions.extension_settings,
            };
        });
        expect(sameModules).toEqual({ eventSource: true, extensionSettings: true });

        const probeUrls = requested.filter(url => matchesAssetPath(url, '/scripts/extensions/third-party/sb-identity-probe/index.js'));
        expect(probeUrls).toHaveLength(1);
        expect(findPathsLoadedTwice(requested)).toEqual([]);
        expect(errors).toEqual([]);
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
});
