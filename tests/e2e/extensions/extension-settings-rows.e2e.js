import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });


/** The settings the app has sent to the server, newest last. */
function recordSaves(page) {
    const saved = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/settings/save') return;
        const buffer = request.postDataBuffer();
        if (!buffer) return;
        const text = request.headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer;
        saved.push(JSON.parse(text.toString()));
    });
    return saved;
}

async function loadApp(page) {
    await bootApp(page, { writes: 'stubbed' });
}

async function openExtensions(page) {
    await openPage(page, 'right:extensions');
    const panel = page.locator('[data-sb-panel="extensions"]');
    await expect.poll(() => panel.locator('.sb-subpage-row').count(), { timeout: 30000 }).toBeGreaterThan(3);
    return panel;
}

async function openSubpage(panel, title) {
    await panel.locator('.sb-subpage-row', { hasText: title }).first().evaluate(element => element.click());
    const content = panel.locator('.sb-subpage-detail-content');
    await expect(content).toHaveCount(1);
    return content;
}

async function closePage(panel) {
    await panel.locator('.sb-subpage-back').evaluate(element => element.click());
    await expect(panel.locator('.sb-subpage-detail-content')).toHaveCount(0);
}

/** Picks an option in the select row that adopted `#id`, through the shared picker. */
async function pick(page, content, id, label) {
    await content.locator(`.ds-select-row:has(#${id}) .ds-select-row__trigger`).click();
    const surface = page.locator('.sb-picker:visible, .sb-picker-sheet:visible').last();
    await surface.getByRole('option', { name: label, exact: true }).click();
}

const savedValue = (saved, ...path) => path.reduce((value, key) => value?.[key], saved.at(-1)?.extension_settings);

test.describe('built-in extension settings rows', () => {
    test('a built-in page gets the shared rows around the same nodes, and a third-party page keeps its markup', async ({ page }) => {
        test.slow();
        await page.setViewportSize({ width: 1440, height: 900 });
        await loadApp(page);
        const panel = await openExtensions(page);

        // A third-party extension mounts its own container in the settings column, as installed extensions do.
        await page.evaluate(() => {
            const container = document.createElement('div');
            container.id = 'qa_third_party_container';
            container.className = 'extension_container';
            container.innerHTML = `<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header"><b>QA Third Party</b></div><div class="inline-drawer-content">
                <label class="checkbox_label" for="qa_tp_on"><input id="qa_tp_on" type="checkbox"><span>Switch</span></label>
                <div class="flex-container flexFlowColumn"><label for="qa_tp_url">Address</label><input id="qa_tp_url" class="text_pole" type="text" placeholder="http://"></div>
                <div class="flex-container flexFlowColumn"><label for="qa_tp_mode">Mode</label><select id="qa_tp_mode" class="text_pole"><option value="a">A</option><option value="b">B</option></select></div>
                <div class="flex-container flexFlowColumn"><label for="qa_tp_count">Count</label><input id="qa_tp_count" class="text_pole" type="number" value="3"></div>
            </div></div>`;
            document.getElementById('extensions_settings2').append(container);
        });
        await expect(panel.locator('.sb-subpage-row', { hasText: 'QA Third Party' })).toHaveCount(1);
        const third = await openSubpage(panel, 'QA Third Party');
        await expect(third.locator('#qa_tp_on')).toBeVisible();
        await expect(third.locator('.ds-row-switch, .ds-row-entry--floating, .ds-select-row, .ds-row--spin, [data-sb-adopted-label]')).toHaveCount(0);
        await expect(third.locator('#qa_tp_on')).not.toHaveAttribute('role', 'switch');
        await expect(third.locator('label[for="qa_tp_url"]')).toBeVisible();
        await expect(third.locator('#qa_tp_mode')).toBeVisible();
        // Markup the extension adds after the page opened is left alone as well.
        await page.evaluate(() => document.querySelector('#qa_third_party_container .inline-drawer-content').insertAdjacentHTML('beforeend', '<div><label for="qa_tp_late">Late</label><input id="qa_tp_late" type="text"></div>'));
        await expect(third.locator('#qa_tp_late')).toBeVisible();
        await expect(third.locator('.ds-row-entry--floating')).toHaveCount(0);
        await closePage(panel);

        const nodes = await page.evaluate(() => {
            window.__sbExtensionNodes = Object.fromEntries(['vectors_source', 'vectors_query', 'vectors_enabled_chats', 'vector_altEndpoint_address'].map(id => [id, document.getElementById(id)]));
            return Object.keys(window.__sbExtensionNodes);
        });
        expect(nodes).toHaveLength(4);
        const vectors = await openSubpage(panel, 'Vector Storage');
        // The secondary endpoint shows for the sources that need a URL, and a hidden field has no accessible name.
        await pick(page, vectors, 'vectors_source', 'Ollama');
        await expect(vectors.locator('.ds-row-switch input[type="checkbox"][role="switch"]')).not.toHaveCount(0);
        await expect(vectors.locator('.ds-select-row #vectors_source')).toHaveCount(1);
        await expect(vectors.locator('.ds-row--spin #vectors_query')).toHaveCount(1);
        await expect(vectors.locator('.ds-row-switch #vectors_enabled_chats')).toHaveCount(1);
        await expect(vectors.locator('.ds-row-entry--floating #vector_altEndpoint_address')).toHaveCount(1);
        expect(await page.evaluate(() => Object.entries(window.__sbExtensionNodes).every(([id, node]) => document.getElementById(id) === node))).toBe(true);

        // The field is named once, by the row's title; the placeholder it carried stays as its description.
        const address = vectors.locator('#vector_altEndpoint_address');
        await expect(address).toHaveAccessibleName('Secondary Embedding endpoint URL');
        await expect(address).toHaveAccessibleDescription('e.g. http://localhost:5001');
        await expect(vectors.locator('label[for="vector_altEndpoint_address"]')).toHaveCount(1);
        await expect(vectors.locator('[data-sb-adopted-label]').first()).toBeHidden();
        await expect(vectors.locator('[data-sb-copy-placeholder]')).toHaveCount(0);

        const overflow = await panel.locator('.sb-subpage-detail').evaluate(element => element.scrollWidth - element.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
    });

    test('a value set through the adopted rows is saved by the extension as before', async ({ page }) => {
        test.slow();
        await page.setViewportSize({ width: 1440, height: 900 });
        const saved = recordSaves(page);
        await loadApp(page);
        const panel = await openExtensions(page);

        // Switches, a select and a spin row: Vector Storage.
        const vectors = await openSubpage(panel, 'Vector Storage');
        const queryBefore = await page.evaluate(() => Number(document.getElementById('vectors_query').value));
        await pick(page, vectors, 'vectors_source', 'OpenAI');
        await expect.poll(() => savedValue(saved, 'vectors', 'source')).toBe('openai');
        expect(await page.evaluate(() => document.getElementById('vectors_source').value)).toBe('openai');

        await vectors.locator('.ds-row-switch:has(#vectors_enabled_chats)').click();
        await expect.poll(() => savedValue(saved, 'vectors', 'enabled_chats')).toBe(true);
        await expect(vectors.locator('#vectors_enabled_chats')).toBeChecked();

        await vectors.locator('.ds-row--spin:has(#vectors_query) .ds-spin-btn--up').click();
        await expect.poll(() => savedValue(saved, 'vectors', 'query')).toBe(queryBefore + 1);
        await expect(vectors.locator('#vectors_query')).toHaveValue(String(queryBefore + 1));
        await vectors.locator('#vectors_query').fill('7');
        await vectors.locator('#vectors_query').blur();
        await expect.poll(() => savedValue(saved, 'vectors', 'query')).toBe(7);
        await closePage(panel);

        // A text field in an adopted floating row: the Text-to-speech regex pattern, shown once the filter is on.
        const tts = await openSubpage(panel, 'TTS');
        await tts.locator('.ds-row-switch:has(#tts_apply_regex)').click();
        await expect(tts.locator('#tts_regex_block')).toBeVisible();
        await expect(tts.locator('.ds-row-entry--floating #tts_regex_pattern')).toBeVisible();
        await tts.locator('#tts_regex_pattern').fill('/[0-9]+/g');
        await expect.poll(() => savedValue(saved, 'tts', 'regex_pattern')).toBe('/[0-9]+/g');
        await expect.poll(() => savedValue(saved, 'tts', 'apply_regex')).toBe(true);
        await closePage(panel);

        // A text field that has a Connect button beside it: Image Generation with the AUTOMATIC1111 source.
        const sd = await openSubpage(panel, 'Image Generation');
        await pick(page, sd, 'sd_source', 'Stable Diffusion Web UI (AUTOMATIC1111)');
        await expect.poll(() => savedValue(saved, 'sd', 'source')).toBe('auto');
        const url = sd.locator('.ds-row-entry--floating #sd_auto_url');
        await expect(url).toBeVisible();
        await expect(sd.locator('.ds-row-entry--floating .ds-row-suffix #sd_auto_validate')).toBeVisible();
        await url.fill('http://127.0.0.1:9999');
        await expect.poll(() => savedValue(saved, 'sd', 'auto_url')).toBe('http://127.0.0.1:9999');
    });

    test('the Custom image source and the Fish Audio and VoxSherpa providers lay their fields out in groups, and save as before', async ({ page }) => {
        test.slow();
        await page.setViewportSize({ width: 1440, height: 900 });
        const saved = recordSaves(page);
        await loadApp(page);
        const panel = await openExtensions(page);

        // The Custom source's fields are rows of the group that holds the Source row, also when another source was on at opening.
        const sd = await openSubpage(panel, 'Image Generation');
        await pick(page, sd, 'sd_source', 'Custom (OpenAI-compatible)');
        const group = sd.locator('.ds-pref-group:has(#sd_source)');
        await expect(group.locator('.ds-row-entry--floating #sd_custom_url')).toBeVisible();
        // The key is a secret entry row, a masked text input as in Connections; Enter writes it to the source's secret, empties the field, and the status shows the stored
        // key from the secret state that secrets.js reads after the write.
        const writes = [];
        let stored = {};
        await page.route('**/api/secrets/write', async route => {
            const body = route.request().postDataJSON();
            writes.push({ key: body.key, value: body.value });
            stored = { [body.key]: [{ id: 'qa', value: 'sk-***', label: 'QA', active: true }] };
            await route.fulfill({ json: { id: 'qa' } });
        });
        await page.route('**/api/secrets/read', route => route.fulfill({ json: stored }));
        const key = group.locator('.ds-row-entry--floating #sd_custom_api_key');
        await expect(key).toHaveAttribute('type', 'text');
        await expect(key).toHaveCSS('-webkit-text-security', 'disc');
        const keyRow = group.locator('.ds-row-entry--floating:has(#sd_custom_api_key)');
        await expect(keyRow.locator('.ds-row-entry__reveal')).toBeVisible();
        await expect(keyRow.locator('.ds-row-entry__apply')).toBeHidden();
        await expect(key).toHaveAccessibleName('API Key');
        await expect(group.locator('.ds-row-entry--floating:has(#sd_custom_api_key) .ds-row-suffix > #sd_custom_key')).toHaveCount(1);
        await key.fill('sk-qa-custom');
        await expect(keyRow.locator('.ds-row-entry__apply')).toBeVisible();
        await key.press('Enter');
        await expect.poll(() => writes).toEqual([{ key: 'api_key_custom_openai_sd', value: 'sk-qa-custom' }]);
        await expect(key).toHaveValue('');
        await expect(keyRow.locator('.ds-row-entry__apply')).toBeHidden();
        await expect(key.locator('xpath=..').locator('.ds-row-entry__status[data-state="saved"]')).toBeVisible();
        expect(await page.content()).not.toContain('sk-qa-custom');
        await expect(group.locator('#sd_custom_params')).toBeVisible();
        await sd.locator('#sd_custom_url').fill('http://127.0.0.1:5001/v1');
        await expect.poll(() => savedValue(saved, 'sd', 'custom_url')).toBe('http://127.0.0.1:5001/v1');
        const expander = sd.locator('#sd_model_custom_settings');
        await expect(sd.locator('details')).toHaveCount(0);
        await expect(sd.locator('#sd_model_custom')).toBeHidden();
        await expander.locator('.ds-row-expander__toggle').click();
        await expect(sd.locator('.ds-row-entry--floating #sd_model_custom')).toBeVisible();
        await pick(page, sd, 'sd_source', 'Stable Diffusion Web UI (AUTOMATIC1111)');
        await expect(sd.locator('#sd_custom_url')).toBeHidden();
        await expect(expander).toBeHidden();
        await closePage(panel);

        const tts = await openSubpage(panel, 'TTS');
        const box = tts.locator('.ds-pref-group:has(> #tts_provider_settings)');
        await pick(page, tts, 'tts_provider', 'Fish Audio');
        await expect(tts.locator('#tts_provider_settings .sb-editor-section .ds-pref-group-heading')).toHaveText(['Fish Audio', 'Saved Voices']);
        await expect(box).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        const fishKey = tts.locator('.ds-row-entry--floating #fish_audio_api_key');
        await fishKey.fill('fa-qa');
        await fishKey.press('Enter');
        await expect.poll(() => writes.at(-1)).toEqual({ key: 'api_key_fish_audio', value: 'fa-qa' });
        await expect(fishKey).toHaveValue('');
        await expect(fishKey.locator('xpath=..').locator('.ds-row-entry__status[data-state="saved"]')).toBeVisible();
        const counter = tts.locator('.ds-row-slider #fish_audio_speed_counter');
        await counter.fill('1.5');
        await counter.press('Enter');
        await expect.poll(() => savedValue(saved, 'tts', 'Fish Audio', 'speed')).toBe(1.5);
        await expect(tts.locator('#fish_audio_speed')).toHaveValue('1.5');

        await pick(page, tts, 'tts_provider', 'VoxSherpa');
        await expect(tts.locator('#tts_provider_settings .sb-editor-section .ds-pref-group-heading')).toHaveText(['VoxSherpa TTS']);
        await expect(tts.locator('.ds-row-entry--floating #voxsherpa_tts_api_key')).toHaveAccessibleName('API Token (optional)');
        await expect(tts.locator('.ds-row:has(> .ds-row-suffix > #voxsherpa_tts_status) .ds-row-label')).toHaveText('Status');

        // A provider that keeps its own markup is one boxed list again.
        await pick(page, tts, 'tts_provider', 'System');
        await expect(tts.locator('#tts_provider_settings .sb-editor-section')).toHaveCount(0);
        await expect(box).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    });

    test('a link row of a TTS provider group draws the focus ring in the focus colour, as every other row does', async ({ page }) => {
        await loadApp(page);
        const tts = await openSubpage(await openExtensions(page), 'TTS');
        await pick(page, tts, 'tts_provider', 'Fish Audio');
        const link = tts.locator('#tts_provider_settings a.sb-link-row').first();
        await link.focus();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await expect(link).toBeFocused();
        const ring = () => link.evaluate(element => {
            const probe = document.createElement('span');
            probe.style.color = 'var(--sb-focus-ring-color)';
            element.append(probe);
            const color = getComputedStyle(probe).color;
            probe.remove();
            return getComputedStyle(element).boxShadow === `${color} 0px 0px 0px 2px inset`;
        });
        await expect.poll(ring).toBe(true);
    });

    test('Image Generation draws its group headings above their boxed lists, and Shareable as a switch row with a subtitle', async ({ page }) => {
        test.slow();
        await page.setViewportSize({ width: 1440, height: 900 });
        await loadApp(page);
        // The block with Shareable shows only while a character's chat is open.
        await page.evaluate(async () => {
            const core = await import('/script.js');
            await core.selectCharacterById(Object.keys(core.characters)[0], { switchMenu: false });
        });
        const panel = await openExtensions(page);
        const sd = await openSubpage(panel, 'Image Generation');

        for (const [id, title, description] of [
            ['sd_wand_visible', 'Chat Message Visibility (by source)', 'Uncheck to hide the extension\'s messages in chat prompts.'],
            ['sd_style', 'Style', 'Choose or save prompt prefixes and negative prompts for image generation.'],
        ]) {
            const layout = await sd.locator(`#${id}`).evaluate(control => {
                const section = control.closest('.sb-editor-section');
                const list = section.querySelector(':scope > .ds-pref-group');
                const header = section.querySelector(':scope > .ds-pref-group-header');
                const before = section.previousElementSibling?.matches('hr[hidden]') ? section.previousElementSibling.previousElementSibling : section.previousElementSibling;
                return {
                    heading: header?.querySelector('.ds-pref-group-heading')?.textContent.trim(),
                    description: header?.querySelector('.ds-pref-group-subtitle')?.textContent.trim(),
                    headerInBox: Boolean(header?.closest('.ds-pref-group')),
                    listInBox: Boolean(list.parentElement.closest('.ds-pref-group')),
                    controlInList: list.contains(control),
                    headerAboveList: header.getBoundingClientRect().bottom <= list.getBoundingClientRect().top,
                    gapAbove: before ? header.getBoundingClientRect().top - before.getBoundingClientRect().bottom : null,
                    listFill: getComputedStyle(list).backgroundColor,
                    headerFill: getComputedStyle(header).backgroundColor,
                };
            });
            expect(layout, title).toMatchObject({ heading: title, description, headerInBox: false, listInBox: false, controlInList: true, headerAboveList: true, headerFill: 'rgba(0, 0, 0, 0)' });
            expect(layout.listFill, title).not.toBe('rgba(0, 0, 0, 0)');
            // One group gap (24px less the density step) from the box above.
            expect(layout.gapAbove, title).toBeGreaterThanOrEqual(18);
        }

        const share = sd.locator('label.ds-row-switch:has(#sd_character_prompt_share)');
        await expect(share.locator('.ds-row-text > .ds-row-label')).toHaveText('Shareable');
        await expect(share.locator('.ds-row-text > .ds-row-subtitle')).toHaveText('When checked, character-specific prompts will be saved with the character card data.');
        const lines = await share.evaluate(row => {
            const title = row.querySelector('.ds-row-label').getBoundingClientRect();
            const subtitle = row.querySelector('.ds-row-subtitle').getBoundingClientRect();
            return { below: subtitle.top >= title.bottom - 1 };
        });
        expect(lines.below).toBe(true);
    });

    for (const viewport of [{ width: 1280, height: 800 }, { width: 360, height: 780 }]) {
        test(`a third-party extension separates boxes split by a rule at ${viewport.width}px`, async ({ page }) => {
            test.slow();
            await page.setViewportSize(viewport);
            await loadApp(page);
            await page.evaluate(() => {
                const container = document.createElement('div');
                container.className = 'extension_container';
                container.innerHTML = `<div class="inline-drawer">
                    <div class="inline-drawer-toggle inline-drawer-header"><b>QA Rule Groups</b></div>
                    <div class="inline-drawer-content">
                        <label class="checkbox_label"><input type="checkbox">A</label><hr>
                        <label class="checkbox_label"><input type="checkbox">B</label>
                        <div class="ds-pref-group">P</div>
                        <label class="checkbox_label"><input type="checkbox">C</label><hr>
                        <label class="checkbox_label"><input type="checkbox">D</label>
                        <div class="ds-pref-group">Q</div><hr>
                        <label class="checkbox_label"><input type="checkbox">E</label><hr>
                    </div>
                </div>`;
                document.getElementById('extensions_settings2').append(container);
            });
            const panel = await openExtensions(page);
            const content = await openSubpage(panel, 'QA Rule Groups');
            const body = content.locator('.inline-drawer-content');
            await expect(body.locator(':scope > hr[hidden]')).toHaveCount(4);
            await expect(body.locator(':scope > hr:visible')).toHaveCount(0);
            const groups = await body.locator(':scope > .ds-pref-group').evaluateAll(boxes => boxes.map((box, index) => ({
                row: box.textContent.trim(),
                marked: box.hasAttribute('data-sb-group-gap'),
                gap: index ? box.getBoundingClientRect().top - boxes[index - 1].getBoundingClientRect().bottom : null,
            })));
            expect(groups.slice(0, 2)).toEqual([
                { row: 'A', marked: false, gap: null },
                { row: 'B', marked: true, gap: 24 },
            ]);
            expect(groups.slice(2)).toEqual([
                { row: 'P', marked: false, gap: 0 },
                { row: 'C', marked: false, gap: 0 },
                { row: 'D', marked: true, gap: 24 },
                { row: 'Q', marked: false, gap: 0 },
                { row: 'E', marked: true, gap: 24 },
            ]);
        });
    }

    test('provider settings that Text-to-speech renders again are presented again, text field by text field', async ({ page }) => {
        test.slow();
        await page.setViewportSize({ width: 1440, height: 900 });
        await loadApp(page);
        const panel = await openExtensions(page);
        const tts = await openSubpage(panel, 'TTS');
        await expect(tts.locator('#tts_provider_settings')).toBeAttached();

        await pick(page, tts, 'tts_provider', 'Azure');
        const region = tts.locator('#tts_provider_settings .ds-row-entry--floating #azure_tts_region');
        await expect(region).toBeVisible();
        await expect(region).toHaveAccessibleName('Region');
        await region.fill('westus');
        await expect(region).toHaveValue('westus');

        const firstNode = await region.evaluate(element => { window.__sbRegion = element; return element.id; });
        expect(firstNode).toBe('azure_tts_region');
        await pick(page, tts, 'tts_provider', 'OpenAI Compatible');
        await expect(tts.locator('#azure_tts_region')).toHaveCount(0);
        await expect(tts.locator('#tts_provider_settings .ds-row-entry--floating')).not.toHaveCount(0);
        for (const input of await tts.locator('#tts_provider_settings .ds-row-entry--floating input').all()) {
            await expect(input).not.toHaveAccessibleName('');
        }

        await pick(page, tts, 'tts_provider', 'Azure');
        await expect(tts.locator('#tts_provider_settings .ds-row-entry--floating #azure_tts_region')).toBeVisible();
        await expect(tts.locator('#azure_tts_region')).toHaveCount(1);
        expect(await tts.locator('#tts_provider_settings .ds-row-entry--floating').count()).toBe(await tts.locator('#tts_provider_settings label.ds-row-entry__title').count());
    });

    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        test(`every built-in extension page opens without clipping or duplicated rows at ${viewport.width}px`, async ({ page }) => {
            test.slow();
            await page.setViewportSize(viewport);
            await loadApp(page);
            const panel = await openExtensions(page);
            const titles = await panel.locator('.sb-subpage-row').evaluateAll(rows => rows.map(row => row.querySelector('.ds-row-label')?.textContent.trim() ?? row.textContent.trim()));
            expect(titles.length).toBeGreaterThan(8);
            const BUILT_IN = ['Character Expressions', 'Image Generation', 'TTS', 'Guided Generations', 'Quick Reply', 'Chat Translation', 'Image Captioning', 'Summarize', 'Regex', 'Vector Storage'];
            for (const title of BUILT_IN) expect(titles.some(name => name.startsWith(title)), title).toBe(true);

            const report = [];
            for (const title of BUILT_IN) {
                const content = await openSubpage(panel, title);
                const result = await content.evaluate(element => {
                    const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
                    const detail = element.closest('.sb-subpage-detail');
                    const box = detail.getBoundingClientRect();
                    const clipped = [...element.querySelectorAll('.ds-row, .ds-row-entry--floating, .ds-select-row__trigger, input, select')]
                        .filter(node => visible(node) && !node.closest('.sb-legacy-search-hidden, .ds-select-row__native'))
                        .filter(node => { const rect = node.getBoundingClientRect(); return rect.width > 0 && (rect.right > box.right + 1 || rect.left < box.left - 1); })
                        .map(node => node.id || node.className);
                    const ids = [...element.querySelectorAll('[id]')].map(node => node.id);
                    const entries = [...element.querySelectorAll('.ds-row-entry__field input')];
                    const unnamedSelects = [...element.querySelectorAll('.ds-select-row')]
                        .filter(row => !(row.querySelector('.ds-select-row__trigger')?.getAttribute('aria-labelledby') && row.querySelector('.ds-row-label')?.textContent.trim()))
                        .map(row => row.querySelector('select')?.id ?? '');
                    return {
                        overflow: detail.scrollWidth - detail.clientWidth,
                        clipped,
                        duplicateIds: ids.filter((id, index) => ids.indexOf(id) !== index),
                        titleless: [...entries.filter(control => !control.labels?.length && !control.getAttribute('aria-label')).map(control => control.id), ...unnamedSelects],
                        doubleNamed: entries.filter(control => control.labels?.length > 1).map(control => control.id),
                        visibleRetired: [...element.querySelectorAll('[data-sb-adopted-label]')].filter(visible).length,
                        placeholders: element.querySelectorAll('[data-sb-copy-placeholder]').length,
                    };
                });
                report.push({ title, ...result });
                await closePage(panel);
            }
            for (const result of report) {
                expect(result.overflow, `${result.title} overflows`).toBeLessThanOrEqual(1);
                expect(result.clipped, `${result.title} clips`).toEqual([]);
                expect(result.titleless, `${result.title} has an unnamed field`).toEqual([]);
                expect(result.doubleNamed, `${result.title} names a field twice`).toEqual([]);
                expect(result.visibleRetired, `${result.title} still shows an adopted label`).toBe(0);
                expect(result.placeholders, `${result.title} has copy placeholders`).toBe(0);
            }
        });
    }
});

/** Narrower than this, a masked key field shows too few characters to see that text was typed. */
const USABLE_FIELD_WIDTH = 80;

test.describe('the source key rows on a 360px phone', () => {
    test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });

    /** The field's width and whether the title is cut, with the key manager drawn as Connections draws its own. */
    async function readKeyRow(content, id) {
        const row = content.locator(`.ds-row-entry--floating:has(#${id})`);
        const manager = row.locator('.ds-row-suffix > .manage-api-keys');
        await expect(manager).toHaveAccessibleName('Manage API keys');
        await expect(manager).toHaveAttribute('title', 'Manage API keys');
        await expect(manager.locator(':scope > span')).toBeHidden();
        return row.evaluate((element, fieldId) => {
            const title = element.querySelector('.ds-row-label');
            const manager = element.querySelector('.ds-row-suffix > .manage-api-keys').getBoundingClientRect();
            return {
                field: Math.round(document.getElementById(fieldId).getBoundingClientRect().width),
                titleCut: title.scrollWidth > title.clientWidth,
                manager: [Math.round(manager.width), Math.round(manager.height)],
            };
        }, id);
    }

    async function expectUsableAtRestAndTyping(content, id) {
        const rest = await readKeyRow(content, id);
        expect(rest.field, `${id} at rest`).toBeGreaterThanOrEqual(USABLE_FIELD_WIDTH);
        expect(rest).toMatchObject({ titleCut: false, manager: [44, 44] });
        await content.locator(`#${id}`).fill('sk-qa-typed-key');
        await expect(content.locator(`.ds-row-entry--floating:has(#${id}) .ds-row-entry__apply`)).toBeVisible();
        const typing = await readKeyRow(content, id);
        expect(typing.field, `${id} while typing`).toBeGreaterThanOrEqual(USABLE_FIELD_WIDTH);
        expect(typing.titleCut, `${id} title while typing`).toBe(false);
    }

    for (const [title, select, choice, group, id, secret] of [
        ['Image Generation', 'sd_source', 'Stability AI', '.ds-pref-group:has(#sd_source) [data-sd-source="stability"]', 'sd_stability_api_key', 'api_key_stability'],
        ['TTS', 'tts_provider', 'Azure', '#tts_provider_settings .sb-editor-section:has(.ds-pref-group-heading:text-is("Azure")) > .ds-pref-group', 'azure_tts_api_key', 'api_key_azure_tts'],
    ]) {
        test(`save ${choice} in its group without cutting the key title`, async ({ page }) => {
            await loadApp(page);
            const content = await openSubpage(await openExtensions(page), title);
            await pick(page, content, select, choice);
            const block = content.locator(group);
            const input = block.locator(`#${id}`);
            await expect(input).toBeVisible();
            await expect(input).toHaveCSS('-webkit-text-security', 'disc');
            await expectUsableAtRestAndTyping(block, id);
            await page.route('**/api/secrets/write', route => route.fulfill({ json: { id: 'qa' } }));
            await page.route('**/api/secrets/read', route => route.fulfill({ json: { [secret]: [{ id: 'qa', active: true, label: 'QA', value: 'sk-***' }] } }));
            const write = page.waitForRequest('**/api/secrets/write');
            await input.press('Enter');
            expect((await write).postDataJSON()).toMatchObject({ key: secret, value: 'sk-qa-typed-key' });
            await expect(input).toHaveValue('');
            await expect(block.locator('.ds-row-entry__status[data-state="saved"]')).toBeVisible();
        });
    }

    test('keep a usable field beside Reveal, Apply and the icon-only key manager, at rest and while typing', async ({ page }) => {
        test.slow();
        await loadApp(page);
        const panel = await openExtensions(page);

        const sd = await openSubpage(panel, 'Image Generation');
        await pick(page, sd, 'sd_source', 'Custom (OpenAI-compatible)');
        await expectUsableAtRestAndTyping(sd, 'sd_custom_api_key');
        await pick(page, sd, 'sd_source', 'MiniMax');
        await expectUsableAtRestAndTyping(sd, 'sd_minimax_api_key');
        // The collapsed expander's title sits on the line of its chevron, although the toggle takes the 44px touch height.
        const centres = await sd.locator('#sd_model_custom_settings').evaluate(row => [row.querySelector('.ds-row-label'), row.querySelector('.ds-row-expander__arrow')]
            .map(part => { const box = part.getBoundingClientRect(); return box.top + box.height / 2; }));
        expect(Math.abs(centres[0] - centres[1])).toBeLessThanOrEqual(2);
        // The key manager keeps upstream's handler: it opens the key manager.
        await sd.locator('.ds-row-entry--floating:has(#sd_minimax_api_key) .manage-api-keys').click();
        await expect(page.locator('dialog[open]').last()).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        await closePage(panel);

        const tts = await openSubpage(panel, 'TTS');
        await pick(page, tts, 'tts_provider', 'Fish Audio');
        await expectUsableAtRestAndTyping(tts, 'fish_audio_api_key');
    });
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test.describe(`the drawer header of an extension page at ${viewport.width}px`, () => {
        test.use({ viewport });

        test('keeps a control of the extension, and a click on it leaves the card open', async ({ page }) => {
            await loadApp(page);
            await page.evaluate(() => {
                const drawer = document.createElement('div');
                drawer.innerHTML = '<div class="inline-drawer">'
                    + '<div class="inline-drawer-toggle inline-drawer-header"><div class="flex-container"><b>E2E Header Button</b><button type="button" id="e2e-header-button" class="menu_button">Act</button></div>'
                    + '<div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>'
                    + '<div class="inline-drawer-content" style="display:none"><label><input type="checkbox" id="e2e-header-control"> Control</label></div></div>';
                document.getElementById('extensions_settings2').append(drawer);
                // A button that does not stop the click from reaching upstream's delegated drawer handler.
                window.__e2eHeaderClicks = 0;
                document.getElementById('e2e-header-button').addEventListener('click', () => { window.__e2eHeaderClicks++; });
            });
            const panel = await openExtensions(page);
            const content = await openSubpage(panel, 'E2E Header Button');
            const button = page.locator('#e2e-header-button');
            const control = page.locator('#e2e-header-control');
            await expect(control).toBeVisible();
            await expect(button).toBeVisible();
            const headerBar = content.locator('[data-sb-detail-header="controls"]');
            await expect(headerBar.locator('b')).toBeHidden();
            await expect(headerBar).not.toHaveAttribute('role', 'button');
            await expect(headerBar).not.toHaveAttribute('tabindex', /.*/);
            await expect(headerBar).toHaveCSS('cursor', 'default');
            await expect(headerBar).toHaveCSS('border-top-width', '0px');
            await expect(headerBar).toHaveCSS('overflow', 'visible');

            await button.click();
            expect(await page.evaluate(() => window.__e2eHeaderClicks)).toBe(1);
            await expect(control).toBeVisible();

            const bar = await headerBar.boundingBox();
            await page.mouse.click(bar.x + bar.width - 4, bar.y + bar.height / 2);
            await expect(control).toBeVisible();
        });

        test('built-in Summarize keeps its drawer header and popout button hidden', async ({ page }) => {
            await loadApp(page);
            const panel = await openExtensions(page);
            const content = await openSubpage(panel, 'Summarize');
            await expect(content.locator('#memory_settings > .inline-drawer > .inline-drawer-toggle')).toBeHidden();
            await expect(content.locator('#summaryExtensionPopoutButton')).toBeHidden();
        });
    });
}
