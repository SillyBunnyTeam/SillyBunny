import { expect, test } from '@playwright/test';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { selectTheme } from '../../support/helpers/page-contrast.js';
import { expectToggleGroupForm, SELECTION_TONES } from '../../support/helpers/selection-forms.js';
import {
    bootWithPersonas, currentPersona, openPersona, openPersonaList, personaEntry, personaListButton, savedSettings, sessionAvatars,
} from '../../support/helpers/persona-pages.js';
import { reloadApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

test.setTimeout(60000);

test.beforeEach(({ page }) => bootWithPersonas(page));

async function expectSavedDescription(page, avatarId, description) {
    await expect.poll(() => savedSettings(page).some(payload => payload.power_user.persona_descriptions[avatarId]?.description === description)).toBe(true);
    return savedSettings(page).findLast(payload => payload.power_user.persona_descriptions[avatarId]?.description === description);
}

async function restoreDefault(page, avatarId, previous) {
    await page.evaluate(async ({ avatarId, previous }) => {
        const { setPersonaDefault } = await import('./scripts/personas.js');
        await setPersonaDefault(avatarId, false);
        if (previous) await setPersonaDefault(previous, true);
    }, { avatarId, previous });
}

test.describe('Persona editor', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    for (const { tone, theme } of SELECTION_TONES) {
        test(`the Edit / Preview toggle is a tray with a raised selected toggle in the ${tone} tone`, async ({ page }) => {
            const persona = await currentPersona(page);
            await openPersona(page, persona.avatarId);
            await selectTheme(page, theme);
            await expect(page.locator('html')).toHaveAttribute('data-sb-surface-tone', tone);
            await expectToggleGroupForm(page, personaEntry(page).locator('.sb-persona-entry-modes'), { tone, floor: 32 });
        });
    }

    test('a desktop editor shows the property bar and keeps the summary for the collapsed layout', async ({ page }) => {
        const entry = await openPersona(page, (await currentPersona(page)).avatarId);
        await expect(entry.locator('.sb-persona-properties')).toBeVisible();
        await expect(entry.locator('.sb-persona-property-summary')).toBeHidden();
    });

    test('Cancel reverts detached edits and Save preserves unknown descriptor keys in the settings payload', async ({ page }) => {
        const persona = await currentPersona(page);
        const unknown = { nested: ['extension-owned', { version: 7 }], enabled: true };
        await page.evaluate(async ({ avatarId, unknown }) => {
            const { power_user } = await import('./scripts/power-user.js');
            power_user.persona_descriptions[avatarId].e2e_unknown_descriptor_key = unknown;
        }, { avatarId: persona.avatarId, unknown });
        const entry = await openPersona(page, persona.avatarId);
        const header = entry.locator('.sb-persona-entry-header');
        await expect(header.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
        await expect(header.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(persona.name);
        await expect(header.getByRole('radio', { name: 'Edit', exact: true })).toBeChecked();
        await expect(header.getByRole('radio', { name: 'Preview', exact: true })).not.toBeChecked();
        await expect(header.getByRole('button', { name: 'Persona Actions', exact: true })).toBeVisible();
        await expect(header.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
        const save = header.getByRole('button', { name: 'Save', exact: true });
        await expect(save).toBeDisabled();
        const description = entry.getByRole('textbox', { name: 'Persona Description', exact: true });
        const baseline = await description.inputValue();
        await description.fill('Persona editor cancelled description');
        await expect(entry.getByLabel('Unsaved Changes', { exact: true })).toBeVisible();
        await expect(save).toBeEnabled();
        expect(await page.evaluate(async id => (await import('./scripts/power-user.js')).power_user.persona_descriptions[id].description, persona.avatarId)).toBe(persona.descriptor.description);
        await header.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(description).toHaveValue(baseline);
        await expect(save).toBeDisabled();
        await expect(entry.getByLabel('Unsaved Changes', { exact: true })).toBeHidden();
        const edited = 'Persona editor explicitly saved description';
        const firstSave = savedSettings(page).length;
        await description.fill(edited);
        await save.click();
        const payload = await expectSavedDescription(page, persona.avatarId, edited);
        expect(savedSettings(page).length).toBeGreaterThan(firstSave);
        expect(payload.power_user.persona_descriptions[persona.avatarId].e2e_unknown_descriptor_key).toEqual(unknown);
        await expect(save).toBeDisabled();
        await expect(entry.getByLabel('Unsaved Changes', { exact: true })).toBeHidden();
    });

    test('guards dirty Back navigation with Cancel/Discard/Save, and Escape in a field asks the same question', async ({ page }) => {
        const persona = await currentPersona(page);
        const entry = await openPersona(page, persona.avatarId);
        const description = entry.getByRole('textbox', { name: 'Persona Description', exact: true });
        const baseline = await description.inputValue();
        await description.fill('Unsaved guarded persona description');
        // Escape in a field does what Back does: a dirty editor asks first, and Settings stays open behind the question.
        const dialog = page.locator('dialog.popup[open]:not([closing])');
        await description.press('Escape');
        await expect(dialog).toBeVisible();
        await expect(page.locator('#sb-settings-page')).toBeVisible();
        await dialog.getByText('Cancel', { exact: true }).click();
        await expect(entry).toBeVisible();
        await expect(description).toHaveValue('Unsaved guarded persona description');
        await entry.getByRole('button', { name: 'Back', exact: true }).click();
        // The Cancel popup keeps [open] while it closes, and the second Back opens another guard before that ends.
        await expect(dialog).toBeVisible();
        // Cancel · Discard · Save in the order the dialog lays them out (the popup stacks them on a narrow dialog); Discard is
        // the one in the destructive colour.
        const buttons = await dialog.locator('.popup-controls > .menu_button').evaluateAll(nodes => nodes
            .filter(node => node.getClientRects().length)
            .map((node, index) => ({
                text: node.textContent.trim(), order: Number(getComputedStyle(node).order), index, red: node.classList.contains('sb-editor-discard'),
            })));
        expect(buttons.toSorted((a, b) => a.order - b.order || a.index - b.index).map(button => button.text)).toEqual(['Cancel', 'Discard', 'Save']);
        expect(buttons.filter(button => button.red).map(button => button.text)).toEqual(['Discard']);
        await expect(dialog.locator('.sb-editor-discard')).toHaveCSS('color', await page.evaluate(() => {
            const probe = document.createElement('span');
            probe.style.color = 'var(--sb-destructive-button-text)';
            document.body.append(probe);
            const color = getComputedStyle(probe).color;
            probe.remove();
            return color;
        }));
        await dialog.getByText('Cancel', { exact: true }).click();
        await expect(description).toHaveValue('Unsaved guarded persona description');
        await entry.getByRole('button', { name: 'Back', exact: true }).click();
        await dialog.getByText('Discard', { exact: true }).click();
        await expect(entry).toHaveCount(0);
        const reopened = await openPersona(page, persona.avatarId);
        await expect(reopened.getByRole('textbox', { name: 'Persona Description', exact: true })).toHaveValue(baseline);
        await expect(reopened.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        expect(savedSettings(page).some(payload => payload.power_user.persona_descriptions[persona.avatarId]?.description === 'Unsaved guarded persona description')).toBe(false);
    });

    test('Position reveals Depth and Role and saves the properties draft explicitly', async ({ page }) => {
        const persona = await currentPersona(page);
        const entry = await openPersona(page, persona.avatarId);
        const bar = entry.locator(':scope > .sb-persona-properties');
        await expect(bar).toBeVisible();
        const position = bar.locator('[data-sb-editor-field="position"] > button');
        const role = bar.locator('[data-sb-editor-field="role"] > button');
        await position.click();
        await page.getByRole('option', { name: 'In Story String / Prompt Manager', exact: true }).click();
        await expect(position).toHaveAccessibleName('Position: In Story String / Prompt Manager');
        await expect(bar.getByRole('spinbutton', { name: 'Depth', exact: true })).toBeHidden();
        await expect(role).toBeHidden();
        await position.click();
        await page.getByRole('option', { name: 'In-chat @ Depth', exact: true }).click();
        await expect(position).toHaveAccessibleName('Position: In-chat @ Depth');
        await expect(bar.getByRole('spinbutton', { name: 'Depth', exact: true })).toBeVisible();
        await expect(role).toBeVisible();
        await bar.getByRole('spinbutton', { name: 'Depth', exact: true }).fill('17');
        await role.click();
        await page.getByRole('option', { name: 'Assistant', exact: true }).click();
        await entry.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => savedSettings(page).findLast(payload => payload.power_user.persona_descriptions[persona.avatarId]?.depth === 17)?.power_user.persona_descriptions[persona.avatarId]).toMatchObject({ position: 4, depth: 17, role: 2 });
    });

    test('pagehide backs up a draft and reload offers Restore without persisting settings', async ({ page }) => {
        const persona = await currentPersona(page);
        const entry = await openPersona(page, persona.avatarId);
        const draftText = 'Recovered persona editor draft after reload';
        await entry.getByRole('textbox', { name: 'Persona Description', exact: true }).fill(draftText);
        const draftKey = await page.evaluate(async id => {
            const { personaDraftKey } = await import('./scripts/sillybunny-persona-views.js');
            window.dispatchEvent(new Event('pagehide'));
            return personaDraftKey(id);
        }, persona.avatarId);
        await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key))?.snapshot?.draft?.description, draftKey)).toBe(draftText);
        await reloadApp(page);
        const reopened = await openPersona(page, persona.avatarId);
        await showToasts(page);
        const restore = page.getByRole('button', { name: 'Restore', exact: true });
        await expect(restore).toBeVisible();
        await expect(reopened.getByRole('textbox', { name: 'Persona Description', exact: true })).toHaveValue(persona.descriptor.description || '');
        await restore.click();
        await expect(reopened.getByRole('textbox', { name: 'Persona Description', exact: true })).toHaveValue(draftText);
        await expect(reopened.getByLabel('Unsaved Changes', { exact: true })).toBeVisible();
        await expect(reopened.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
        expect(savedSettings(page).some(payload => payload.power_user.persona_descriptions[persona.avatarId]?.description === draftText)).toBe(false);
    });

    test('New saves a persona, inserts its row, and submits its name and description', async ({ page }) => {
        const list = await openPersonaList(page);
        const name = `PERSONA_EDITOR_E2E_${Date.now()}`;
        await personaListButton(page, 'new').click();
        const entry = personaEntry(page);
        await expect(entry.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        await entry.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
        await entry.getByRole('textbox', { name: 'Persona Description', exact: true }).fill('Disposable e2e persona');
        await entry.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => savedSettings(page).some(payload => Object.values(payload.power_user.personas).includes(name))).toBe(true);
        const payload = savedSettings(page).findLast(payload => Object.values(payload.power_user.personas).includes(name));
        const id = Object.keys(payload.power_user.personas).find(id => payload.power_user.personas[id] === name);
        await expect.poll(() => sessionAvatars(page).has(id)).toBe(true);
        expect(payload.power_user.persona_descriptions[id].description).toBe('Disposable e2e persona');
        await expect(entry.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        await entry.getByRole('button', { name: 'Back', exact: true }).click();
        await expect(list.getByRole('listitem', { name, exact: true })).toBeInViewport();
    });

    test('Default Persona saves immediately without dirtying the content draft and restores the previous default', async ({ page }) => {
        const persona = await currentPersona(page);
        const previous = await page.evaluate(async () => (await import('./scripts/power-user.js')).power_user.default_persona ?? null);
        const entry = await openPersona(page, persona.avatarId);
        const toggle = entry.getByRole('switch', { name: 'Default Persona', exact: true });
        const wasDefault = await toggle.isChecked();
        const firstSave = savedSettings(page).length;
        await toggle.click();
        await expect(toggle).toHaveJSProperty('checked', !wasDefault);
        const expected = [persona.avatarId, null][Number(wasDefault)];
        await expect.poll(() => savedSettings(page).length).toBeGreaterThan(firstSave);
        await expect.poll(() => savedSettings(page).at(-1)?.power_user.default_persona ?? null).toBe(expected);
        await expect(entry.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        await expect(entry.getByLabel('Unsaved Changes', { exact: true })).toBeHidden();
        const savesBeforeRestore = savedSettings(page).length;
        await restoreDefault(page, persona.avatarId, previous);
        await expect.poll(() => page.evaluate(async () => (await import('./scripts/power-user.js')).power_user.default_persona ?? null)).toBe(previous);
        await expect.poll(() => savedSettings(page).length).toBeGreaterThan(savesBeforeRestore);
        await expect.poll(() => savedSettings(page).at(-1)?.power_user.default_persona ?? null).toBe(previous);
    });

    test('openPersonaEditor bridge targets a persona and the notes section', async ({ page }) => {
        const persona = await currentPersona(page);
        const entry = await openPersona(page, persona.avatarId, 'notes');
        await expect(entry.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(persona.name);
        await expect(entry.locator('[data-sb-section="notes"]')).toBeInViewport();
        await expect(entry.getByRole('heading', { name: 'Scenario Notes', exact: true })).toBeInViewport();
    });
});

test.describe('Persona editor on mobile', () => {
    test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

    test('properties summary opens a sheet and Escape closes only the sheet, retaining unsaved values', async ({ page }) => {
        const persona = await currentPersona(page);
        const list = await openPersonaList(page);
        const row = list.getByRole('listitem', { name: persona.name, exact: true });
        await row.getByRole('button', { name: 'Edit', exact: true }).click();
        const entry = personaEntry(page);
        const header = entry.locator('.sb-persona-entry-header');
        for (const label of ['Back', 'Cancel', 'Save']) await expect(header.getByRole('button', { name: label, exact: true })).toBeInViewport();
        const summary = entry.locator('.sb-persona-property-summary');
        await expect(summary).toBeVisible();
        await expect(summary).toHaveAccessibleName(`Persona Properties: ${(await summary.textContent()).replace(/\s*›\s*$/, '')}`);
        await expect(entry.locator(':scope > .sb-persona-properties')).toBeHidden();
        await summary.click();
        const sheet = page.getByRole('dialog', { name: 'Persona Properties', exact: true });
        await expect(sheet).toBeVisible();
        await sheet.locator('[data-sb-editor-field="position"] > button').click();
        await page.getByRole('option', { name: 'In-chat @ Depth', exact: true }).click();
        await sheet.getByRole('spinbutton', { name: 'Depth', exact: true }).fill('23');
        await sheet.locator('[data-sb-editor-field="role"] > button').click();
        await page.getByRole('option', { name: 'User', exact: true }).click();
        await expect(sheet.getByRole('button', { name: 'Role: User', exact: true })).toBeVisible();
        expect((await sheet.getByRole('button', { name: 'Position: In-chat @ Depth', exact: true }).boundingBox()).height).toBeGreaterThanOrEqual(44);
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
        await expect(summary).toBeFocused();
        await expect(summary).toContainText('Depth 23');
        await expect(summary).toContainText('User');
        await expect(page.locator('#sb-settings-page')).toBeVisible();
        await expect(entry).toBeVisible();
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await summary.click();
        await expect(sheet.getByRole('spinbutton', { name: 'Depth', exact: true })).toHaveValue('23');
        await sheet.getByRole('button', { name: 'Close', exact: true }).click();
        await entry.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => savedSettings(page).findLast(payload => payload.power_user.persona_descriptions[persona.avatarId]?.depth === 23)?.power_user.persona_descriptions[persona.avatarId]).toMatchObject({ position: 4, depth: 23, role: 1 });
        await entry.getByRole('button', { name: 'Back', exact: true }).click();
        await expect(row).toBeInViewport();
    });

    // Moving a focused node blurs it, and each engine decides where the focus lands next; the sheet must keep it on its heading in WebKit and Firefox too.
    inEngines(() => {
        test('the properties sheet opens with the focus on its heading, and Tab then reaches its first control', async ({ page }) => {
            const persona = await currentPersona(page);
            const entry = await openPersona(page, persona.avatarId);
            await entry.locator('.sb-persona-property-summary').click();
            const sheet = page.getByRole('dialog', { name: 'Persona Properties', exact: true });
            await expect(sheet.locator('h2.sb-dialog__title')).toBeFocused();
            await page.keyboard.press('Tab');
            expect(await sheet.evaluate(dialog => dialog.contains(document.activeElement) && document.activeElement !== dialog.querySelector('h2'))).toBe(true);
        });
    });

    test('the properties sheet keeps a gutter and none of its controls is clipped', async ({ page }) => {
        const persona = await currentPersona(page);
        const entry = await openPersona(page, persona.avatarId);
        await entry.locator('.sb-persona-property-summary').click();
        const sheet = page.getByRole('dialog', { name: 'Persona Properties', exact: true });
        await sheet.locator('[data-sb-editor-field="position"] > button').click();
        await page.getByRole('option', { name: 'In-chat @ Depth', exact: true }).click();
        await expect(sheet.locator('[data-sb-editor-field="role"]')).toBeVisible();
        const edges = await sheet.evaluate(dialog => {
            const box = dialog.getBoundingClientRect();
            return [...dialog.querySelectorAll('.sb-persona-property')].filter(row => row.getClientRects().length).flatMap(row => [...row.children].map(child => {
                const rect = child.getBoundingClientRect();
                return { start: rect.left - box.left, end: box.right - rect.right };
            }));
        });
        expect(edges.length).toBeGreaterThanOrEqual(6);
        for (const { start, end } of edges) {
            expect(start).toBeGreaterThanOrEqual(8);
            expect(end).toBeGreaterThanOrEqual(8);
        }
    });

    test('the editor header holds Save and the menu at 320px, with Preview in the menu', async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 568 });
        const persona = await currentPersona(page);
        const header = (await openPersona(page, persona.avatarId)).locator('.sb-persona-entry-header');
        const box = await header.boundingBox();
        for (const label of ['Back', 'Persona Actions', 'Cancel', 'Save']) {
            const button = await header.getByRole('button', { name: label, exact: true }).boundingBox();
            expect(button.x).toBeGreaterThanOrEqual(box.x - 0.5);
            expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
        }
        expect(await header.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await expect(header.locator('.sb-persona-entry-mode-toggle')).toBeHidden();
        await header.getByRole('button', { name: 'Persona Actions', exact: true }).click();
        await expect(page.getByRole('menuitem', { name: 'Preview', exact: true })).toBeVisible();
    });

    test('text action buttons keep the 44px touch target', async ({ page }) => {
        const persona = await currentPersona(page);
        const entry = await openPersona(page, persona.avatarId);
        const heights = await entry.locator('.menu_button:not(.sb-header-icon-button):not(.sb-status-page__action)').evaluateAll(
            buttons => buttons.filter(button => button.getClientRects().length).map(button => parseFloat(getComputedStyle(button).minHeight)),
        );
        expect(heights.length).toBeGreaterThan(0);
        for (const height of heights) expect(height).toBeGreaterThanOrEqual(44);
    });
});
