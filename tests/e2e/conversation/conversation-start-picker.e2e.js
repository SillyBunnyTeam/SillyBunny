import { expect, test } from '@playwright/test';
import { resetConversations } from '../../support/helpers/conversation-seed.js';
import { NEW_MENU } from '../../support/helpers/conversation-list-steps.js';
import { bootConversationWorkspace } from '../../support/helpers/conversation-workspace-boot.js';

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

const COMPOSER = '#sb_conversation_input';
const PICKER = '.sb-picker';

async function boot(page, baseURL, { stylesheetDelay = 0 } = {}) {
    const origin = new URL(baseURL).origin;
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    await bootConversationWorkspace(page, origin, stylesheetDelay);
    await resetConversations(page);
}

/** Opens the workspace on no thread, so that the rail's New button is the way in. */
async function openEmptyWorkspace(page) {
    await page.evaluate(async () => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
        const { stopConversationAutoWorker } = await import('/scripts/sillybunny-conversation/auto-engine.js');
        openConversationWorkspaceForAvatar(null, { showToast: false });
        stopConversationAutoWorker();
    });
    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-conversation-mode', 'on');
    await expect(page.locator(NEW_MENU)).toBeVisible();
}

async function chooseNewMenuItem(page, name) {
    await page.locator(NEW_MENU).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
    await expect(page.locator(PICKER)).toBeVisible();
}

test('New Conversation picks a character from the shared picker and focuses the composer @smoke', async ({ page, baseURL }) => {
    test.setTimeout(90000);
    await boot(page, baseURL);
    await openEmptyWorkspace(page);
    await page.evaluate(() => {
        const card = window.SillyTavern.getContext().characters.find(item => item.name === 'Seraphina');
        if (card) card.data.creator_notes = 'A cartographer who keeps a journal';
    });
    await chooseNewMenuItem(page, 'New Conversation');
    await expect(page.locator(`${PICKER} .sb-picker__option img.sb-conversation-picker-avatar`).first()).toBeVisible();
    await page.locator(`${PICKER} .sb-picker__search`).fill('cartographer');
    const matchingCharacter = page.locator(`${PICKER} .sb-picker__option:not(.is-hidden)`);
    await expect(matchingCharacter).toHaveCount(1);
    await expect(matchingCharacter.locator('.sb-picker__subtitle')).toContainText('A cartographer who keeps a journal');
    await page.locator(`${PICKER} .sb-picker__search`).fill('zzzz-no-such-character');
    await expect(page.locator(`${PICKER} .sb-picker__empty .sb-status-page__title`)).toHaveText('No Matching Characters');
    await page.locator(`${PICKER} .sb-picker__search`).fill('Seraphina');
    await page.locator(`${PICKER} .sb-picker__option`).filter({ hasText: 'Seraphina' }).click();

    await expect(page.locator(PICKER)).toHaveCount(0);
    await expect(page.locator(COMPOSER)).toBeEnabled();
    await expect(page.locator(COMPOSER)).toBeFocused();
});

test('New group keeps Create Group off until two members are chosen, then opens the group', async ({ page, baseURL }) => {
    test.setTimeout(90000);
    await boot(page, baseURL);
    await openEmptyWorkspace(page);
    await chooseNewMenuItem(page, 'New Group');

    const create = page.getByRole('button', { name: 'Create Group', exact: true });
    const options = page.locator(`${PICKER} .sb-picker__option`);
    await expect(create).toBeDisabled();
    await options.nth(0).click();
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect(create).toBeDisabled();
    await options.nth(1).click();
    await expect(create).toBeEnabled();
    await options.nth(1).click();
    await expect(create).toBeDisabled();
    await options.nth(1).click();
    await create.click();

    await expect(page.locator(PICKER)).toHaveCount(0);
    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-conversation-mode', 'on');
    await expect(page.locator(COMPOSER)).toBeFocused();
});

test('opening the first conversation focuses the composer after a slow stylesheet load, not after a fixed delay', async ({ page, baseURL }) => {
    test.setTimeout(90000);
    await boot(page, baseURL, { stylesheetDelay: 1500 });
    await page.evaluate(async () => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
        const { stopConversationAutoWorker } = await import('/scripts/sillybunny-conversation/auto-engine.js');
        const character = window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
        openConversationWorkspaceForAvatar(character.avatar, { showToast: false });
        stopConversationAutoWorker();
    });
    await expect(page.locator(COMPOSER)).toBeVisible({ timeout: 15000 });
    await expect(page.locator(COMPOSER)).toBeFocused();
});
