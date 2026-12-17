/* eslint-disable playwright/no-conditional-in-test, playwright/no-conditional-expect -- A phone drives the native select and a desktop drives Select2. */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const readPublic = rel => readFileSync(new URL(`../../../public/${rel}`, import.meta.url), 'utf8');

const realAssets = new Map([
    ['/lib/jquery-3.5.1.min.js', readPublic('lib/jquery-3.5.1.min.js')],
    ['/lib/select2.min.js', readPublic('lib/select2.min.js')],
    ['/scripts/textgen-models.js', readPublic('scripts/textgen-models.js')],
    ['/scripts/service-tiers.js', readPublic('scripts/service-tiers.js')],
]);

function buildStubModules(mobile) {
    return new Map([
        ['/script.js', `
            export const amount_gen = 0;
            export const eventSource = { on() {}, emit() {} };
            export const event_types = {};
            export const getRequestHeaders = () => ({});
            export const max_context = 0;
            export const online_status = 'no_connection';
            export const setGenerationParamsFromPreset = () => {};
        `],
        ['/scripts/textgen-settings.js', 'export const textgenerationwebui_settings = {}; export const textgen_types = {};'],
        ['/scripts/tokenizers.js', 'export const tokenizers = {};'],
        ['/scripts/templates.js', 'export const renderTemplateAsync = async () => \'\';'],
        ['/scripts/popup.js', 'export const POPUP_TYPE = {}; export const callGenericPopup = async () => {};'],
        ['/scripts/i18n.js', 'export const t = (strings, ...values) => strings.reduce((out, part, i) => out + part + (values[i] ?? \'\'), \'\');'],
        ['/scripts/util/AccountStorage.js', 'export const accountStorage = { getItem: () => null, setItem() {} };'],
        ['/scripts/utils.js', 'export const escapeHtml = v => String(v ?? \'\'); export const localizePagination = () => {}; export const PAGINATION_TEMPLATE = \'\'; export const textValueMatcher = () => true;'],
        ['/scripts/RossAscends-mods.js', `export const isMobile = () => ${JSON.stringify(mobile)};`],
        ['/scripts/sillybunny-koboldcpp-models.js', 'export const initKoboldCppModels = () => {};'],
        ['/scripts/sillybunny-editor/option-details.js', 'export const registerOptionDetails = () => {};'],
        ['/scripts/sillybunny-editor/adapters/utility-dialogs.js', 'export const tabbyDownloaderOptions = () => ({});'],
        ['/scripts/sillybunny-model-details.js', 'export const describeMancerModel = () => \'\'; export const describeOpenRouterModel = () => \'\'; export const describeTogetherModel = () => \'\';'],
    ]);
}

for (const mobile of [false, true]) {
    test(`live provider catalogue preserves choices and ignores stale responses (${mobile ? 'mobile' : 'desktop'})`, async ({ page }) => {
        await page.setViewportSize({ width: mobile ? 390 : 1440, height: 900 });
        const stubs = buildStubModules(mobile);
        const markup = ['text', 'chat'].map(mode => `<div><select multiple class="openrouter_providers" id="openrouter_providers_${mode}"></select>
            <select id="openrouter_service_tier_${mode}"><option value="">Default</option><option value="flex">Flex</option><option value="priority">Priority</option></select></div>`).join('');

        await page.route('http://openrouter-providers.test/**', async route => {
            const pathname = new URL(route.request().url()).pathname;
            if (pathname === '/') {
                await route.fulfill({
                    status: 200,
                    contentType: 'text/html',
                    body: `<!doctype html><html><body>${markup}
                        <script src="/lib/jquery-3.5.1.min.js"></script>
                        <script src="/lib/select2.min.js"></script>
                    </body></html>`,
                });
                return;
            }
            const body = realAssets.get(pathname) ?? stubs.get(pathname);
            if (body !== undefined) {
                await route.fulfill({ status: 200, contentType: 'text/javascript', body });
                return;
            }
            await route.abort();
        });

        await page.goto('http://openrouter-providers.test/');
        await page.evaluate(async (isPhone) => {
            // Return an immediate empty error during initial mount so the module finishes its startup probe before the test queues requests.
            window.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
            const mod = await import('/scripts/textgen-models.js');
            window.__openRouter = mod;
            mod.initTextGenModels();
            await new Promise(resolve => setTimeout(resolve, 0));

            if (!isPhone) {
                for (const select of $('.openrouter_providers')) {
                    const config = $(select).data('select2').options.options;
                    $(select).select2('destroy').select2(config);
                }
            }

            window.pending = [];
            window.fetch = (url, options) => new Promise(resolve => window.pending.push({ url, options, resolve }));
        }, mobile);

        await page.evaluate(() => {
            const { setOpenRouterProviders, syncOpenRouterProvidersForModel } = window.__openRouter;
            window.changes = 0;
            $('.openrouter_providers').on('change', () => window.changes++);
            for (const mode of ['text', 'chat']) {
                const selector = `#openrouter_providers_${mode}`;
                setOpenRouterProviders(selector, ['Zeta', 'Missing']);
            }
            window.loading = Promise.all(['text', 'chat'].map(mode => syncOpenRouterProvidersForModel('test/old', `#openrouter_providers_${mode}`)));
        });
        if (!mobile) await page.evaluate(() => $('#openrouter_providers_chat').select2('open'));
        expect(await page.evaluate(() => window.pending.length)).toBe(1);
        // A saved preset or user change during loading must win over the earlier selection.
        await page.evaluate(() => {
            window.__openRouter.setOpenRouterProviders('#openrouter_providers_chat', ['Missing', 'Zeta']);
            window.pending.shift().resolve({ ok: true, json: async () => ['Alpha', 'Zeta', '<img src=x>'] });
        });
        await expect.poll(() => page.evaluate(() => window.pending.length)).toBe(2);
        await page.evaluate(async () => {
            for (const request of window.pending.splice(0)) request.resolve({ ok: true, json: async () => ({ providers: ['Alpha', 'Zeta'], service_tiers: ['flex', 'priority'] }) });
            await window.loading;
        });
        for (const mode of ['text', 'chat']) {
            await expect(page.locator(`#openrouter_providers_${mode} option`)).toHaveCount(4);
            await expect(page.locator(`#openrouter_service_tier_${mode}`)).toBeEnabled();
            await page.locator(`#openrouter_service_tier_${mode}`).selectOption('flex');
        }
        expect(await page.evaluate(() => Array.from(document.querySelector('#openrouter_providers_chat').selectedOptions, option => option.value))).toEqual(['Missing', 'Zeta']);
        await expect(page.locator('img')).toHaveCount(0);
        expect(await page.evaluate(() => window.changes)).toBe(0);
        // Only a desktop has Select2 to choose and remove providers with; a phone keeps the native select and runs the catalogue sync alone.
        if (!mobile) {
            const menu = page.locator('#select2-openrouter_providers_chat-results');
            await expect(menu.getByRole('option', { name: 'Alpha', exact: true })).toBeVisible();
            await menu.getByRole('option', { name: 'Alpha', exact: true }).click();
            expect(await page.evaluate(() => Array.from(document.querySelector('#openrouter_providers_chat').selectedOptions, option => option.value))).toEqual(['Missing', 'Zeta', 'Alpha']);
            await page.locator('#openrouter_providers_chat + .select2 .select2-selection__choice[title="Missing"] .select2-selection__choice__remove').click();
            expect(await page.evaluate(() => Array.from(document.querySelector('#openrouter_providers_chat').selectedOptions, option => option.value))).toEqual(['Zeta', 'Alpha']);
            expect(await page.evaluate(() => window.changes)).toBeGreaterThan(0);
        }
        const changes = await page.evaluate(() => window.changes);

        // Failed refreshes retain the last catalogue; newer model availability wins.
        await page.evaluate(() => {
            window.old = window.__openRouter.syncOpenRouterProvidersForModel('test/old', '#openrouter_providers_chat');
            window.pending.shift().resolve({ ok: false, status: 502 });
        });
        await expect.poll(() => page.evaluate(() => window.pending.length)).toBe(1);
        await page.evaluate(() => {
            window.newer = window.__openRouter.syncOpenRouterProvidersForModel('test/new', '#openrouter_providers_chat');
            window.pending.pop().resolve({ ok: true, json: async () => [] });
        });
        await expect.poll(() => page.evaluate(() => window.pending.length)).toBe(2);
        await page.evaluate(async () => {
            window.pending.pop().resolve({ ok: true, json: async () => ({ providers: ['Alpha'], service_tiers: ['priority'] }) });
            await window.newer;
            window.pending.pop().resolve({ ok: true, json: async () => ({ providers: ['Zeta'], service_tiers: ['flex'] }) });
            await window.old;
        });
        await expect(page.locator('#openrouter_providers_chat option')).toHaveCount(4);
        expect(await page.locator('#openrouter_providers_chat option:enabled').allTextContents()).toEqual(['Alpha']);
        expect(await page.evaluate(() => window.changes)).toBe(changes);
        await expect(page.locator('#openrouter_service_tier_chat')).toHaveValue('flex');
        await expect(page.locator('#openrouter_service_tier_chat option[value="flex"]')).toBeDisabled();
        await expect(page.locator('#openrouter_service_tier_chat option[value="priority"]')).toBeEnabled();
    });
}
