/* global globalThis */
import { expect, test } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { OPEN_ACTION_SHEET } from './helpers/action-sheet.js';
import { protectMaintainerServer, showToasts } from './helpers/maintainer-server.js';
import { waitForAppReady } from './helpers/app-ready.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';

test.beforeEach(async ({ page }) => {
    await protectMaintainerServer(page);
    // The bundled characters carry a World/Lorebook. Opening one asks to import it, and that popup covers the
    // editor. Settings saves are stubbed below, so the "seen" flag would never persist on a fresh data root.
    // The motion tests need motion on, and the shared data root may have saved reduced motion.
    await page.route('**/api/settings/get', async route => {
        const data = await fetchJsonOrSkip(route);
        if (!data) return;
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        applyWelcomeSettings(settings);
        settings.power_user.world_import_dialog = false;
        settings.power_user.reduced_motion = false;
        return route.fulfill({ json: { ...data, settings: JSON.stringify(settings) } });
    });
    // Browser QA must not change the running instance's saved preferences.
    await page.route('**/api/settings/save', route => {
        const request = route.request();
        const body = request.headers()['content-encoding'] === 'gzip'
            ? gunzipSync(request.postDataBuffer()) : request.postDataBuffer();
        const payload = JSON.parse(body.toString());
        return route.fulfill({ json: { result: 'ok', version: payload._version + 1 } });
    });
});

const STARTUP_TIMEOUT = 30_000;

/** Opens the first character's editor on a page whose app document has just loaded. */
async function openFirstCharacter(page) {
    await page.waitForFunction(() => !document.getElementById('preloader'), null, { timeout: STARTUP_TIMEOUT });
    // The preloader goes before the character list is filled, so selecting index 0 at once finds nothing.
    // Take the module into `window` first: a predicate that awaits the import would never wait.
    await page.evaluate(async () => { window.qaApp = await import('/script.js'); });
    await page.waitForFunction(() => window.qaApp.characters.length > 0, null, { timeout: STARTUP_TIMEOUT });
    await page.locator('#sb-character-toggle').click();
    await page.evaluate(() => {
        window.qaApp.setCharacterId(0);
        window.qaApp.select_selected_character(0);
    });
    await expect(page.locator('#sb_character_editor_header')).toBeVisible();
}

async function openEditor(page) {
    await page.goto('/');
    await openFirstCharacter(page);
}

async function expectDuplicateAligned(page) {
    await expect.poll(() => page.evaluate(() => {
        const duplicate = document.getElementById('dupe_button').getBoundingClientRect();
        const exportButton = document.getElementById('export_button').getBoundingClientRect();
        return {
            horizontalOffset: Math.round(Math.abs(duplicate.x - exportButton.right - 2)),
            verticalOffset: Math.round(Math.abs(duplicate.y - exportButton.y)),
            heightOffset: Math.round(Math.abs(duplicate.height - exportButton.height)),
        };
    })).toEqual({ horizontalOffset: 0, verticalOffset: 0, heightOffset: 0 });
}

async function stubCharacterMutations(page) {
    await page.route('**/api/characters/edit*', route => route.fulfill({ body: 'ok' }));
    await page.route('**/api/characters/save*', route => route.fulfill({ body: 'ok' }));
}

/**
 * Starts a recording in the page of the most animations at one frame that targeted `selector` (an element it matches, or with
 * `within`, one inside such an element). A transition lasts a few hundred milliseconds, and the actions of a test (`check()`, an
 * assertion that retries) can take as long, so a count that begins after the action may find the animation over. The recording
 * looks on every frame instead, until `stopMotionWatch()` or the next call of this function.
 */
async function watchMotion(page, selector, { within = true } = {}) {
    await page.evaluate(({ selector, within }) => {
        if (window.__sbMotionWatch) window.__sbMotionWatch.active = false;
        const watch = { peak: 0, active: true };
        window.__sbMotionWatch = watch;
        const look = () => {
            if (!watch.active) return;
            const count = document.getAnimations().filter(animation => {
                const target = animation.effect?.target;
                return target instanceof Element && (within ? target.closest(selector) !== null : target.matches(selector));
            }).length;
            watch.peak = Math.max(watch.peak, count);
            requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
    }, { selector, within });
}

const motionPeak = page => page.evaluate(() => window.__sbMotionWatch.peak);

const stopMotionWatch = page => page.evaluate(() => {
    window.__sbMotionWatch.active = false;
    return window.__sbMotionWatch.peak;
});

const nextFrames = (page, count) => page.evaluate(async count => {
    for (let frame = 0; frame < count; frame++) await new Promise(requestAnimationFrame);
}, count);

/** Animations inside the editor form; unrelated app motion (e.g. loading spinners) is ignored. */
function countEditorAnimations(page) {
    return page.evaluate(() => {
        const form = document.getElementById('form_create');
        return document.getAnimations().filter(animation => {
            const target = animation.effect?.target;
            return target instanceof Node && Boolean(form?.contains(target));
        }).length;
    });
}

// A closed popover keeps its node, with `hidden` set at once, until its fade ends, so a menu opened right after another closes would otherwise match twice.
const OPEN_ACTION_POPOVER = '.sb-action-popover:not([hidden])';

async function openExportMenu(page) {
    const trigger = page.locator('#export_button');
    if (await trigger.isVisible()) {
        await trigger.click();
    } else {
        await page.locator('#sb_character_editor_more').click();
        await page.getByRole('menuitem', { name: /Export/ }).click();
    }
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
    test(`preview replaces every enabled source field at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await openEditor(page);
        const fields = await page.locator('[data-sb-segment-for]').evaluateAll(nodes => nodes.map(node => node.dataset.sbSegmentFor));
        expect(fields).toHaveLength(7);
        for (const id of fields) {
            const segment = page.locator(`[data-sb-segment-for="${id}"]`);
            const source = page.locator(`#${id}`);
            await source.scrollIntoViewIfNeeded();
            const value = await source.inputValue();
            const height = (await source.boundingBox()).height;
            const preview = page.locator(`[data-sb-preview-pane="${id}"]`);
            await expect(preview).toBeHidden();
            await segment.getByRole('radio', { name: 'Preview', exact: true }).check();
            await expect(source).toBeHidden();
            await expect(preview).toBeVisible();
            expect(Math.abs((await preview.boundingBox()).height - height)).toBeLessThan(2);
            await segment.getByRole('radio', { name: 'Edit', exact: true }).check();
            await expect(source).toBeVisible();
            await expect(preview).toBeHidden();
            await expect(source).toHaveValue(value);
        }
        await expect(page.locator('#sb_character_editor_save')).toBeDisabled();
    });

    test(`export downloads each format through the shell menu at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        // Exercise save-before-export without writing the user's character or chat.
        await page.route('**/api/characters/edit*', route => route.fulfill({ body: 'ok' }));
        await page.route('**/api/chats/save', route => route.fulfill({ json: {} }));
        await openEditor(page);
        for (const format of ['json', 'png']) {
            const trigger = page.locator('#export_button');
            await openExportMenu(page);
            const menu = page.locator(viewport.width < 769 ? OPEN_ACTION_SHEET : OPEN_ACTION_POPOVER);
            await expect(menu).toBeVisible();
            const save = page.waitForRequest(request => request.url().includes('/api/characters/edit'));
            const response = page.waitForResponse(response => response.url().endsWith('/api/characters/export'));
            const download = page.waitForEvent('download');
            await menu.getByRole('menuitem', { name: format.toUpperCase(), exact: true }).click();
            await save;
            expect((await response).ok()).toBe(true);
            expect((await download).suggestedFilename()).toMatch(new RegExp(`\\.${format}$`));
            await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        }
    });
}

// A popup keeps [open] while its close animation runs, so a popup opened right after another closes would otherwise match twice.
const activePopup = page => page.locator('dialog.popup[open]:not([closing])');

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`character editor popups keep their actions reachable at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await openEditor(page);

        await openExportMenu(page);
        await expect(page.locator(viewport.width < 451 ? OPEN_ACTION_SHEET : OPEN_ACTION_POPOVER)).toBeVisible();
        await page.keyboard.press('Escape');

        await page.evaluate(() => { void import('/script.js').then(app => app.duplicateCharacter()); });
        const duplicate = activePopup(page);
        await expect(duplicate).toContainText('duplicate this character');
        await duplicate.locator('.popup-button-cancel').click();

        await page.evaluate(async () => {
            const app = await import('/script.js');
            const personas = await import('/scripts/personas.js');
            const { power_user } = await import('/scripts/power-user.js');
            const character = app.characters[app.this_chid];
            const avatar = character.avatar;
            power_user.personas[avatar] = 'QA Connected Persona';
            power_user.persona_descriptions[avatar] = {
                title: '', description: 'QA persona', position: 0, depth: 2, role: 0, lorebook: '',
                connections: [{ type: 'character', id: avatar }], appendices: [], activeAppendices: {},
            };
            void personas.showCharConnections();
        });
        await expect(activePopup(page)).toContainText('Persona Connections');
        await page.keyboard.press('Escape');

        await page.locator('#world_button').click({ modifiers: ['Shift'] });
        await expect(activePopup(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await page.locator('#sb_character_editor_toolbar .chat_lorebook_button').click({ modifiers: ['Shift'] });
        await expect(activePopup(page)).toBeVisible();
        await page.keyboard.press('Escape');
    });

    test(`the action menu holds twelve items at most and leaves out what another place offers at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await openEditor(page);
        const more = page.locator('#sb_character_editor_more');
        const items = page.getByRole('menuitem');

        // Convert to Persona is in the character list's row menu, so the editor's menu does not repeat it.
        await more.click();
        await expect(page.getByRole('menuitem', { name: 'Link to World Info', exact: true })).toBeVisible();
        await expect(page.getByRole('menuitem', { name: 'Convert to Persona', exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(items.first()).toBeHidden();

        // A card with no book has the Link to World Info row in its Related group, so the menu leaves the item out.
        await page.evaluate(() => { window.qaApp.characters[window.qaApp.this_chid].data.extensions.world = ''; });
        await more.click();
        await expect(page.getByRole('menuitem', { name: 'Global Styles', exact: true })).toBeVisible();
        await expect(page.getByRole('menuitem', { name: 'Link to World Info', exact: true })).toHaveCount(0);
        // The toolbar buttons that fold into the menu on a narrow header repeat buttons of the header, so they are not the menu's own items.
        const folded = new Set(['Duplicate Character', 'Export and Download', 'Connected Personas', 'Character Lore', 'Character Connections']);
        const own = (await items.allTextContents()).map(text => text.trim()).filter(text => !folded.has(text));
        expect(own.length).toBeLessThanOrEqual(12);
    });

    test(`the action menu offers External Media while editing and leaves it out of the create form at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await openEditor(page);
        const more = page.locator('#sb_character_editor_more');
        const externalMedia = page.getByRole('menuitem', { name: 'External Media', exact: true });
        await more.click();
        await expect(externalMedia).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(externalMedia).toHaveCount(0);

        // The create form keeps the first character selected, so External Media would change that character, not the draft.
        await page.evaluate(() => window.SillyBunnyShell.openTab('characters', 'characters'));
        await page.locator('.sb-character-list [data-action-id="new"]').click();
        await expect(page.locator('#form_create')).toHaveAttribute('actiontype', 'createcharacter');
        await more.click();
        await expect(page.getByRole('menuitem', { name: 'Global Styles', exact: true })).toBeVisible();
        await expect(externalMedia).toHaveCount(0);
    });
}

test.describe('character toolbar resize', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('duplicate action returns aligned after switching from mobile to desktop', async ({ page }) => {
        await openEditor(page);
        const duplicate = page.locator('#dupe_button');
        await expect(duplicate).toHaveClass(/sb-editor-toolbar-collapsed/);

        await page.setViewportSize({ width: 769, height: 844 });
        await expect.poll(() => duplicate.evaluate(node => node.classList.contains('sb-editor-toolbar-collapsed'))).toBe(false);
        await expectDuplicateAligned(page);

        await page.setViewportSize({ width: 1440, height: 844 });
        await expectDuplicateAligned(page);

        await page.setViewportSize({ width: 390, height: 844 });
        await expect(duplicate).toHaveClass(/sb-editor-toolbar-collapsed/);

        await page.setViewportSize({ width: 1440, height: 844 });
        await expect.poll(() => duplicate.evaluate(node => node.classList.contains('sb-editor-toolbar-collapsed'))).toBe(false);
        await expectDuplicateAligned(page);
    });
});

for (const theme of ['Libadwaita Dark', 'Libadwaita Light']) test(`editor headings match Customize typography in ${theme}`, async ({ page }) => {
    await openEditor(page);
    await page.evaluate(theme => $('#themes').val(theme).trigger('change'), theme);
    const typography = node => {
        const style = getComputedStyle(node);
        return [style.fontSize, style.fontWeight, style.lineHeight, style.color];
    };
    const heading = await page.locator('#sb_character_section_character_fields').evaluate(typography);
    const subtitle = await page.locator('[data-sb-section="character-fields"] .ds-pref-group-subtitle').evaluate(typography);
    await page.locator('#sb-right-shell-toggle').click();
    await page.locator('button[data-sb-settings-tab="appearance"]').click();
    const reference = await page.getByRole('heading', { name: 'Theme Colors', exact: true }).evaluate(typography);
    const referenceSubtitle = await page.locator('[data-sb-category="theme-colors"] .sb-settings-flat-header small').evaluate(typography);
    expect(heading).toEqual(reference);
    expect(subtitle).toEqual(referenceSubtitle);
});

test('keyboard previews reset cleanly when another editor session opens', async ({ page }) => {
    await openEditor(page);
    const segment = page.locator('[data-sb-segment-for="description_textarea"]');
    const edit = segment.getByRole('radio', { name: 'Edit', exact: true });
    await edit.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#description_textarea')).toBeHidden();
    await page.evaluate(async () => {
        const app = await import('/script.js');
        app.select_selected_character(0);
    });
    await expect(edit).toBeChecked();
    await expect(page.locator('#description_textarea')).toBeVisible();
    await expect(page.locator('[data-sb-preview-pane="description_textarea"]')).toBeHidden();
    // An upstream programmatic input must not resurrect a stale preview mode.
    await page.locator('#description_textarea').evaluate(node => $(node).trigger('input'));
    await expect(page.locator('[data-sb-preview-pane="description_textarea"]')).toBeHidden();
    await expect(page.locator('#sb_character_editor_save')).toBeDisabled();
});

test('alternate greeting additions skip motion when reduced motion is enabled', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await stubCharacterMutations(page);
    await openEditor(page);
    await expect.poll(() => countEditorAnimations(page)).toBe(0);
    const list = page.locator('.alternate_greetings_list');
    const count = await list.locator('.sb-greeting-row').count();
    await watchMotion(page, '.alternate_greetings_list');
    await page.locator('#character_greetings_editor .sb-greetings-editor__add').click();
    await expect(list.locator('.sb-greeting-row')).toHaveCount(count + 1);
    // Motion would start within a frame or two of the row, so the recording runs past that before it is read.
    await nextFrames(page, 20);
    expect(await stopMotionWatch(page)).toBe(0);
});

test('alternate greeting additions animate the greeting list', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await stubCharacterMutations(page);
    await openEditor(page);
    const list = page.locator('.alternate_greetings_list');
    const count = await list.locator('.sb-greeting-row').count();
    // The motion of opening the editor must be over, so that only the motion of the addition is recorded.
    await expect.poll(() => countEditorAnimations(page)).toBe(0);
    await watchMotion(page, '.alternate_greetings_list');
    await page.locator('#character_greetings_editor .sb-greetings-editor__add').click();
    await expect(list.locator('.sb-greeting-row')).toHaveCount(count + 1);
    await expect.poll(() => motionPeak(page)).toBeGreaterThan(0);
    await stopMotionWatch(page);
});

test('edit and preview transitions honor reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await stubCharacterMutations(page);
    await openEditor(page);
    const wrapper = page.locator('#descriptionWrapper');
    const preview = page.locator('[data-sb-segment-for="description_textarea"]').getByRole('radio', { name: 'Preview', exact: true });
    await expect.poll(() => countEditorAnimations(page)).toBe(0);
    await watchMotion(page, '#descriptionWrapper');
    await preview.check();
    await expect.poll(() => motionPeak(page)).toBeGreaterThan(0);
    await stopMotionWatch(page);
    await expect.poll(() => countEditorAnimations(page)).toBe(0);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await watchMotion(page, '#descriptionWrapper');
    await wrapper.locator('[data-sb-segment-for="description_textarea"]').getByRole('radio', { name: 'Edit', exact: true }).check();
    await nextFrames(page, 20);
    expect(await stopMotionWatch(page)).toBe(0);
});

test('opening an alternate greeting row reveals its content with motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await stubCharacterMutations(page);
    await openEditor(page);
    const list = page.locator('.alternate_greetings_list');
    const add = page.locator('#character_greetings_editor .sb-greetings-editor__add');
    await add.click();
    const row = list.locator('.sb-greeting-row').last();
    const toggle = row.locator('.ds-row-expander__toggle').first();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => countEditorAnimations(page)).toBe(0);
    await toggle.click();
    await expect(row.locator('.ds-row-expander-content')).toBeHidden();
    await expect.poll(() => countEditorAnimations(page)).toBe(0);
    // Record the reveal when it starts: a poll for a running 250ms animation misses it on a busy machine.
    await row.evaluate(node => {
        const animate = Element.prototype.animate;
        globalThis.sbGreetingRevealAnimated = false;
        Element.prototype.animate = function (...args) {
            if (this === node || node.contains(this)) globalThis.sbGreetingRevealAnimated = true;
            return animate.apply(this, args);
        };
    });
    await toggle.click();
    await expect.poll(() => page.evaluate(() => globalThis.sbGreetingRevealAnimated)).toBe(true);
});

test('opening an alternate greeting row skips motion with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await stubCharacterMutations(page);
    await openEditor(page);
    const list = page.locator('.alternate_greetings_list');
    await page.locator('#character_greetings_editor .sb-greetings-editor__add').click();
    const row = list.locator('.sb-greeting-row').last();
    const toggle = row.locator('.ds-row-expander__toggle').first();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(row.locator('.ds-row-expander-content')).toBeHidden();
    await toggle.click();
    await expect(row.locator('.ds-row-expander-content')).toBeVisible();
    expect(await countEditorAnimations(page)).toBe(0);
});

/** Enters Quick Edit, leaves it again and returns how many hidden sections faded back in. */
async function countQuickEditRevealFades(page) {
    await stubCharacterMutations(page);
    await openEditor(page);
    const toggle = page.locator('#sb_character_editor_quick_edit');
    await page.evaluate(async () => {
        const powerUser = await import('/scripts/power-user.js');
        powerUser.setCharacterEditorQuickEdit(true);
    });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => countEditorAnimations(page)).toBe(0);
    await watchMotion(page, '#form_create .sb-editor-section:not([data-sb-section="essentials"])', { within: false });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await nextFrames(page, 20);
    return stopMotionWatch(page);
}

test('leaving Quick Edit fades the revealed sections in', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await countQuickEditRevealFades(page)).toBeGreaterThan(0);
});

test('leaving Quick Edit is instant with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await countQuickEditRevealFades(page)).toBe(0);
});

for (const viewport of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
    test(`the header and toolbar stay in view while the sheet scrolls at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await openEditor(page);
        // Both editors share .sb-editor-sheet__content, so scope to the character form.
        const content = page.locator('#form_create .sb-editor-sheet__content');
        const header = page.locator('#sb_character_editor_header');
        const toolbar = page.locator('#sb_character_editor_toolbar');
        const boxes = async () => ({ content: await content.boundingBox(), header: await header.boundingBox(), toolbar: await toolbar.boundingBox() });
        // The page opens with a scale; measure once it has settled.
        await expect.poll(() => page.evaluate(() => document.getAnimations()
            .filter(animation => animation.playState === 'running' && animation.effect?.getComputedTiming().endTime !== Infinity).length)).toBe(0);
        const before = await boxes();
        await content.hover();
        await page.mouse.wheel(0, 400);
        await expect.poll(() => content.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
        await content.evaluate(node => { node.scrollTop = node.scrollHeight; });
        await page.evaluate(async () => {
            for (let frame = 0; frame < 20; frame++) await new Promise(requestAnimationFrame);
        });
        await expect(header).toBeInViewport({ ratio: 1 });
        await expect(toolbar).toBeInViewport({ ratio: 1 });
        expect(await boxes()).toEqual(before);
        await expect(page.locator('.sb-editor-chrome-hidden')).toHaveCount(0);
    });
}

test('desktop fields share one height and Created by aligns with its section', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openEditor(page);
    const layout = await page.evaluate(() => {
        const form = document.getElementById('form_create');
        const heights = [...form.querySelectorAll('[data-sb-section]:not([data-sb-section="metadata"]) textarea[data-sb-editor-field]')]
            .filter(node => node.offsetParent)
            .map(node => Math.round(node.getBoundingClientRect().height));
        const x = selector => Math.round(form.querySelector(selector).getBoundingClientRect().x);
        const flat = [...form.querySelectorAll('.sb-greetings-editor__add, #sb_creator_notes_maximize')]
            .map(node => getComputedStyle(node).borderTopWidth);
        return {
            heights,
            createdBy: x('#creator_textarea'),
            notes: x('#creator_notes_textarea'),
            flat,
        };
    });
    expect(layout.heights.length).toBeGreaterThan(1);
    expect(new Set(layout.heights).size).toBe(1);
    expect(layout.createdBy).toBe(layout.notes);
    expect(layout.flat.every(width => width === '0px')).toBe(true);
});

test('the label rows of the Description and First Message fields keep the upstream ids that extensions anchor to', async ({ page }) => {
    await page.goto('/');
    await waitForAppReady(page, { timeout: STARTUP_TIMEOUT });
    for (const [id, textarea] of [['first_message_div', 'firstmessage_textarea'], ['description_div', 'description_textarea']]) {
        const anchor = page.locator(`#form_create #${id}`);
        await expect(anchor).toHaveCount(1);
        await expect(anchor).toHaveClass(/ds-row-textarea__label-row/);
        await expect(anchor.locator(`.editor_maximize[data-for="${textarea}"]`)).toHaveCount(1);
    }
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`Metadata fields take the size of their content at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await openEditor(page);
        const quickEdit = page.locator('#sb_character_editor_quick_edit');
        if (await quickEdit.isVisible() && await quickEdit.getAttribute('aria-pressed') === 'true') await quickEdit.click();
        const creator = page.locator('#creator_textarea');
        const version = page.locator('#character_version_textarea');
        const notes = page.locator('#creator_notes_textarea');
        await creator.scrollIntoViewIfNeeded();
        const height = locator => locator.evaluate(node => Math.round(node.getBoundingClientRect().height));
        const rowHeight = locator => locator.evaluate(node => Math.round(node.closest('.ds-row').getBoundingClientRect().height));
        // Created by and Character Version hold short values: entry rows as tall as the Nickname row, one under the other.
        await expect(page.locator('.ds-row-entry--floating .ds-row-entry__field > #creator_textarea')).toHaveCount(1);
        await expect(page.locator('.ds-row-entry--floating .ds-row-entry__field > #character_version_textarea')).toHaveCount(1);
        const nicknameRow = await rowHeight(page.locator('#character_nickname_pole'));
        expect(await rowHeight(creator)).toBe(nicknameRow);
        expect(await rowHeight(version)).toBe(nicknameRow);
        const [creatorBox, versionBox] = await Promise.all([creator.boundingBox(), version.boundingBox()]);
        expect(versionBox.y).toBeGreaterThan(creatorBox.y + creatorBox.height - 1);
        // A value with a line break keeps it, and the row grows to show it.
        const oneLine = await height(creator);
        await creator.fill('Maker\nContact');
        await expect(creator).toHaveValue('Maker\nContact');
        await expect.poll(() => height(creator)).toBeGreaterThan(oneLine);
        // The notes start at two field heights and grow with their text.
        const fieldHeight = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('creator_notes_textarea')).getPropertyValue('--sb-field-min-height')) || 46);
        await notes.fill('');
        expect(await height(notes)).toBeLessThanOrEqual(Math.ceil(fieldHeight * 2) + 1);
        await notes.fill(Array.from({ length: 8 }, (_, line) => `Line ${line + 1}`).join('\n'));
        await expect.poll(() => height(notes)).toBeGreaterThan(fieldHeight * 2 + 40);
    });
}

test('dirty draft recovers after page reload', async ({ page }) => {
    await openEditor(page);
    const name = page.locator('#character_name_pole');
    const initialName = await name.inputValue();
    await name.fill('Draft Recovery Test');
    await expect(page.locator('#sb_character_editor_dirty')).toBeVisible();
    // beforeunload writes the draft and arms the browser's leave prompt; accept it.
    page.on('dialog', dialog => dialog.accept());
    await page.reload();
    await openFirstCharacter(page);
    await showToasts(page);
    await page.locator('#sb_draft_restore_btn').click();
    await expect(name).toHaveValue('Draft Recovery Test');
    await expect(page.locator('#sb_character_editor_dirty')).toBeVisible();
    // Escape runs the dirty guard; Discard reverts to the saved card and drops the draft.
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(name).toHaveValue(initialName);
    expect(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('sb-editor-draft-')))).toBe(false);
    await expect(page.locator('#sb_character_editor_dirty')).toBeHidden();
});
