import { expect, test } from '@playwright/test';
import { enableExtensions, extensionSettings } from '../../support/helpers/surfaces/need-kit.js';
import { TOAST_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * "Manage Profiles" and "Manage Quick Reply Sets": the last footer item of each drop-down opens the window of that collection,
 * where Ctrl+click and Shift+click select, one alert states the count, and Delete, Move to Folder… and Export do their work.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90_000);

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const PROFILES = ['Atlas', 'Bestiary', 'Codex', 'Dossier', 'Ephemera'];
const SETS = ['Alpha Set', 'Bravo Set', 'Charlie Set', 'Delta Set'];

/** The sets that `/api/quick-replies/delete` was asked for, and those that it refuses to delete. */
let deleteRequests;
let refused;

function profile(name, index) {
    return {
        id: `cm-profile-${index}`, name, mode: 'cc', exclude: [], folderId: null, fav: false, api: 'openai', preset: 'Default', model: 'gpt-4o',
    };
}

function quickReplySet(name) {
    return {
        version: 2, name, disableSend: false, placeBeforeInput: false, injectInput: false, color: 'transparent', onlyBorderColor: false,
        qrList: [{
            id: 1, icon: '', showLabel: false, label: 'Greet', title: '', message: 'Hello.', contextList: [], preventAutoExecute: true,
            isHidden: false, executeOnStartup: false, executeOnUser: false, executeOnAi: false, executeOnChatChange: false,
            executeOnGroupMemberDraft: false, executeOnNewChat: false, executeBeforeGeneration: false, automationId: '',
        }],
        idIndex: 1,
    };
}

/** @param {import('@playwright/test').Page} page */
async function boot(page) {
    deleteRequests = [];
    refused = new Set();
    await page.route('**/api/quick-replies/delete', route => {
        const { name } = route.request().postDataJSON();
        deleteRequests.push(name);
        return refused.has(name) ? route.fulfill({ status: 500, body: 'refused' }) : route.fulfill({ body: 'ok' });
    });
    await page.route('**/api/quick-replies/save', route => route.fulfill({ body: 'ok' }));
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok', version: route.request().postDataJSON()._version + 1 } }));
    await page.route(/\/api\/backends\/[^/]+\/status/, route => route.fulfill({ json: { error: true } }));
    await bootApp(page, {
        writes: 'stubbed',
        backend: 'openai',
        settings: (settings, answer) => {
            settings.power_user.reduced_motion = false;
            settings.oai_settings.chat_completion_source = 'openai';
            settings.oai_settings.openai_model = 'gpt-4o';
            settings.oai_settings.preset_settings_openai = 'Default';
            extensionSettings(settings).connectionManager = {
                selectedProfile: 'cm-profile-2',
                folders: [{ id: 'f-north', name: 'North', sortOrder: 1 }, { id: 'f-south', name: 'South', sortOrder: 2 }],
                profiles: PROFILES.map(profile),
                favorites: [],
            };
            enableExtensions(settings, ['quick-reply']);
            extensionSettings(settings).quickReplyV2 = { isEnabled: true, isCombined: false, isPopout: false, config: { setList: [] } };
            answer.quickReplyPresets = SETS.map(quickReplySet);
        },
    });
}

const rows = page => page.locator('.sb-manage-row');
const row = (page, name) => page.locator('.sb-manage-row', { hasText: name }).first();
const alert = page => page.locator('dialog.popup.sb-popup-destructive-confirm:visible');
const title = page => page.locator('.sb-dialog-host[open] .sb-dialog__title');
/** A press away from the controls at the ends of a row. */
const pressAt = { position: { x: 200, y: 10 } };

/** The choices of the folder picker, which the Move to Folder… action opens over the window. */
const folderChoices = page => page.locator('.sb-picker__list [role="option"]:visible');

const connectionSettings = page => page.evaluate(() => window.SillyTavern.getContext().extensionSettings.connectionManager);

/** The window and its adapter load on first use, one module after another; loading them first keeps the cold-page time out of the expectations. */
async function preload(page, adapter) {
    await page.evaluate(async name => {
        await import('./scripts/sillybunny-manage/manage-window.js');
        await import(`./scripts/sillybunny-manage/adapters/${name}.js`);
        await import('./scripts/sillybunny-manage/run-action.js');
        await import('./scripts/sillybunny-manage/adapters/index.js');
        await import('./scripts/sillybunny-manage/export-files.js');
    }, adapter);
}

async function openProfiles(page, { preloadModules = true } = {}) {
    await openPage(page, 'left:connections');
    if (preloadModules) await preload(page, 'connection-profiles');
    await page.locator('.sb-connections-panel .ds-profile-row .ds-select-row__trigger').click();
    const items = page.locator('.sb-picker__footer-item:visible');
    await expect(items.last()).toHaveText('Manage Profiles');
    await items.last().click();
    await expect(rows(page).first()).toBeVisible();
}

async function openSets(page, { preloadModules = true } = {}) {
    await openPage(page, 'right:extensions');
    const section = page.locator('#qr_container');
    if (!await section.isVisible()) {
        await page.locator('[data-sb-subpage-row="qr_container"]').click();
        await section.waitFor({ state: 'visible' });
    }
    if (preloadModules) await preload(page, 'quick-reply-sets');
    await page.locator('[data-sb-editor-field="qr-set"] .ds-select-row__trigger').click();
    const items = page.locator('.sb-picker__footer-item:visible');
    await expect(items.last()).toHaveText('Manage Quick Reply Sets');
    await items.last().click();
    await expect(rows(page).first()).toBeVisible();
}

inEngines(() => {
    for (const viewport of VIEWPORTS) {
        test.describe(`${viewport.width}px`, () => {
            test.beforeEach(async ({ page }) => {
                await page.setViewportSize(viewport);
            });

            test('Manage Profiles ends the profile drop-down, the window is titled Connection Profiles, and Delete All is gone', async ({ page }) => {
                await boot(page);
                await openProfiles(page);
                await expect(title(page)).toHaveText('Connection Profiles');
                await expect(rows(page)).toHaveText(PROFILES);
                await expect(row(page, 'Codex')).toHaveAttribute('aria-current', 'true');

                await page.keyboard.press('Escape');
                await expect(page.locator('.sb-dialog-host[open]')).toHaveCount(0);
                await page.locator('.sb-connections-panel .ds-profile-row .ds-select-row__menu').click();
                await expect(page.getByRole('menuitem', { name: 'Delete…' })).toBeVisible();
                await expect(page.getByRole('menuitem', { name: /Delete All/ })).toHaveCount(0);
            });

            test('the first Shift+click selects a range from the active profile on a cold page', async ({ page }) => {
                await boot(page);
                await openProfiles(page, { preloadModules: false });
                await row(page, 'Ephemera').click({ ...pressAt, modifiers: ['Shift'] });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('3 selected');
            });

            test('the first Shift+click selects a range in Quick Reply Sets on a cold page', async ({ page }) => {
                await boot(page);
                await openSets(page, { preloadModules: false });
                await row(page, 'Delta Set').click({ ...pressAt, modifiers: ['Shift'] });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('4 selected');
            });

            test('Ctrl+click and Shift+click take three of five, Cancel changes nothing, and Delete removes them and redraws the drop-down', async ({ page }) => {
                await boot(page);
                await openProfiles(page);
                await row(page, 'Bestiary').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('3 selected');

                await page.locator('[data-action-id="delete"]').click();
                await expect(alert(page)).toContainText('Delete 3 profiles? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();
                expect((await connectionSettings(page)).profiles).toHaveLength(5);

                await page.locator('[data-action-id="delete"]').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Atlas', 'Ephemera']);
                const settings = await connectionSettings(page);
                expect(settings.profiles.map(item => item.name)).toEqual(['Atlas', 'Ephemera']);
                // The selected profile, Codex, was among the three.
                expect(settings.selectedProfile).toBeNull();
                await expect.poll(() => page.locator('#connection_profiles option').allTextContents()).toEqual(['<None>', 'Atlas', 'Ephemera']);
                await expect(page.locator('#connection_profiles')).toHaveValue('');
            });

            test('the remove button of a row asks about one profile and keeps the selected one when another goes', async ({ page }) => {
                await boot(page);
                await openProfiles(page);
                await row(page, 'Atlas').locator('.sb-manage-row__remove').click();
                await expect(alert(page)).toContainText('Delete this profile? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Bestiary', 'Codex', 'Dossier', 'Ephemera']);
                expect((await connectionSettings(page)).selectedProfile).toBe('cm-profile-2');
                await expect(page.locator('#connection_profiles')).toHaveValue('cm-profile-2');
            });

            test('Move to Folder… moves the selected profiles into the folder that the picker names', async ({ page }) => {
                await boot(page);
                await openProfiles(page);
                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Bestiary').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await page.locator('[data-action-id="move"]').click();
                await expect(folderChoices(page)).toHaveText(['Root (No Folder)', 'North', 'South']);
                await folderChoices(page).filter({ hasText: 'South' }).click();
                await expect(row(page, 'Atlas')).toContainText('South');
                await expect(row(page, 'Bestiary')).toContainText('South');
                const settings = await connectionSettings(page);
                expect(settings.profiles.filter(item => item.folderId === 'f-south').map(item => item.name)).toEqual(['Atlas', 'Bestiary']);
                await expect.poll(() => page.locator('#connection_profiles optgroup').evaluateAll(groups => groups.map(group => group.label))).toEqual(['📁 South']);
            });

            test('closing the folder picker without a pick moves nothing', async ({ page }) => {
                await boot(page);
                await openProfiles(page);
                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await page.locator('[data-action-id="move"]').click();
                await expect(folderChoices(page).first()).toBeVisible();
                await page.keyboard.press('Escape');
                await expect(folderChoices(page)).toHaveCount(0);
                expect((await connectionSettings(page)).profiles.every(item => item.folderId === null)).toBe(true);
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('1 selected');
            });

            test('pressing a profile selects it through the drop-down and closes the window', async ({ page }) => {
                await boot(page);
                await openProfiles(page);
                await row(page, 'Dossier').click(pressAt);
                await expect(page.locator('.sb-dialog-host[open]')).toHaveCount(0);
                await expect(page.locator('#connection_profiles')).toHaveValue('cm-profile-3');
                await expect.poll(async () => (await connectionSettings(page)).selectedProfile).toBe('cm-profile-3');
            });

            test('Manage Quick Reply Sets ends the set drop-down and lists every set with the edited one marked', async ({ page }) => {
                await boot(page);
                await openSets(page);
                await expect(title(page)).toHaveText('Quick Reply Sets');
                await expect(rows(page)).toHaveText(SETS);
                await expect(row(page, 'Alpha Set')).toHaveAttribute('aria-current', 'true');
                await row(page, 'Charlie Set').click(pressAt);
                await expect(page.locator('.sb-dialog-host[open]')).toHaveCount(0);
                await expect(page.locator('#qr--set')).toHaveValue('Charlie Set');
            });

            test('a secondary click on a row selects it instead of opening a menu', async ({ page }) => {
                await boot(page);
                await openSets(page);
                await row(page, 'Bravo Set').click({ ...pressAt, button: 'right' });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('1 selected');
                await expect(page.locator('[data-action-id="delete"]')).toBeVisible();
            });

            test('Delete of two sets sends one request for each, and a set that the server refuses stays and is reported', async ({ page }) => {
                await boot(page);
                refused.add('Charlie Set');
                await openSets(page);
                await row(page, 'Bravo Set').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Charlie Set').click({ ...pressAt, modifiers: ['Shift'] });
                await page.locator('[data-action-id="delete"]').click();
                await expect(alert(page)).toContainText('Delete 2 Quick Reply sets? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();
                expect(deleteRequests).toEqual([]);

                await page.locator('[data-action-id="delete"]').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(page.locator(TOAST_SELECTOR)).toHaveCount(1);
                await expect(page.locator(TOAST_SELECTOR)).toContainText('1 of 2 Quick Reply sets could not be deleted');
                expect([...deleteRequests].sort()).toEqual(['Bravo Set', 'Charlie Set']);
                await expect(rows(page)).toHaveText(['Alpha Set', 'Charlie Set', 'Delta Set']);
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('1 selected');
            });

            test('the remove button of a row asks about one set', async ({ page }) => {
                await boot(page);
                await openSets(page);
                await row(page, 'Delta Set').locator('.sb-manage-row__remove').click();
                await expect(alert(page)).toContainText('Delete this Quick Reply set? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Alpha Set', 'Bravo Set', 'Charlie Set']);
                expect(deleteRequests).toEqual(['Delta Set']);
            });

            test('Export gives one JSON file for one set and one ZIP for several', async ({ page }) => {
                await boot(page);
                await openSets(page);
                await row(page, 'Bravo Set').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                const single = page.waitForEvent('download');
                await page.locator('[data-action-id="export"]').click();
                // WebKit suggests a name with an underscore for each space.
                expect((await single).suggestedFilename()).toMatch(/^Bravo[ _]Set\.json$/);

                // A finished export ends the mode, so the sets are taken again.
                await row(page, 'Alpha Set').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Charlie Set').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                const several = page.waitForEvent('download');
                await page.locator('[data-action-id="export"]').click();
                expect((await several).suggestedFilename()).toMatch(/^Quick[ _]Reply[ _]Sets\.zip$/);
            });
        });
    }
});
