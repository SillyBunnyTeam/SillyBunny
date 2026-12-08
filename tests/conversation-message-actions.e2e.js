import { expect, test } from '@playwright/test';
import { OPEN_ACTION_SHEET } from './helpers/action-sheet.js';
import { resetConversations, seedConversation, uniquePersona } from './helpers/conversation-seed.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';
import { waitForAppReady } from './helpers/app-ready.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });

async function openConversation(page, baseURL, { ooc = false, text = 'A disposable message for focus checks.' } = {}) {
    const origin = new URL(baseURL).origin;
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    let settingsVersion = Date.now();
    const persona = uniquePersona();
    const readEndpoints = new Set([
        '/api/characters/all', '/api/characters/chats', '/api/groups/all', '/api/backgrounds/all',
        '/api/avatars/get', '/api/stats/get', '/api/secrets/read', '/api/users/me',
    ]);
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(extension => !extension.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/settings/get') {
            const data = await fetchJsonOrSkip(route);
            if (!data) return;
            const settings = JSON.parse(data.settings);
            settings.firstRun = false;
            applyWelcomeSettings(settings);
            // This page sees only its own conversations, because the server's user is shared with the specs that run beside this one.
            settings.user_avatar = persona;
            settings.power_user.auto_connect = false;
            settings.power_user.reduced_motion = false;
            data.request_compression = { ...data.request_compression, enabled: false };
            data.settings = JSON.stringify(settings);
            return route.fulfill({ json: data });
        }
        if (url.pathname === '/api/settings/save') {
            return route.fulfill({ json: { version: ++settingsVersion } });
        }
        // The conversations are on the server of the test, which the spec seeds through the routes.
        if (readEndpoints.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/') || url.pathname.startsWith('/api/sillybunny-conversation/')) {
            return route.continue();
        }
        if (url.pathname.startsWith('/api/backends/')) {
            return route.fulfill({ json: { data: [] } });
        }
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) {
            return route.fulfill({ json: {} });
        }
        return route.continue();
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page, { timeout: 60000 });
    const avatar = await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        const character = window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
        if (!character?.avatar) throw new Error('No bundled Conversation character found.');
        return character.avatar;
    });
    await resetConversations(page);
    await seedConversation(page, { avatar });
    await page.evaluate(async ({ ooc, text }) => {
        const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
        const { stopConversationAutoWorker } = await import('/scripts/sillybunny-conversation/auto-engine.js');
        const { appendConversationChatMessage, ensureConversationChatLoaded } = await import('/scripts/sillybunny-conversation/conversation-store.js');
        const { handleConversationSlashAction } = await import('/scripts/sillybunny-conversation/timeline-slash-commands.js');
        const { renderConversationTimeline } = await import('/scripts/sillybunny-conversation/timeline-render.js');
        const context = window.SillyTavern.getContext();
        const character = context.characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
        if (!character?.avatar) throw new Error('No bundled Conversation character found.');
        await openConversationWorkspaceForAvatar(character.avatar, { showToast: false });
        await ensureConversationChatLoaded(character.avatar);
        stopConversationAutoWorker();
        if (ooc) {
            await handleConversationSlashAction('/ooc A disposable note for action checks.');
        } else {
            appendConversationChatMessage(character.avatar, {
                role: 'assistant', name: 'Seraphina', mes: text, extra: {},
            });
        }
        renderConversationTimeline();
    }, { ooc, text });
    const message = page.locator('.sb-conversation-message').filter({ hasText: ooc
        ? 'A disposable note for action checks.'
        : text });
    await expect(message).toBeVisible();
    const messageId = await message.getAttribute('data-message-id');
    return page.locator(`.sb-conversation-message[data-message-id="${messageId}"]`);
}

async function openOocNote(page, baseURL, width) {
    await page.setViewportSize({ width, height: 900 });
    const message = await openConversation(page, baseURL, { ooc: true });
    await expect(message).toHaveAttribute('data-role', 'system');
    await expect(message.locator('.sb-conversation-message-avatar')).toBeHidden();
    await expect(message.locator('.sb-conversation-message-meta')).toBeHidden();
    await message.hover();
    return message;
}

// Viewport rectangles include CSS transforms, which is how the hover pill is lifted off its bubble.
async function getRect(locator) {
    return locator.evaluate((element) => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        return { left, top, right, bottom };
    });
}

function rectsIntersect(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

async function openMessageMenu(page, trigger) {
    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Message Actions' });
    await expect(menu.getByRole('menuitem', { name: 'Edit Conversation Message', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Delete Message', exact: true })).toBeVisible();
    return menu;
}

async function editThenDeleteFromMenu(page, message, trigger, menu) {
    await menu.getByRole('menuitem', { name: 'Edit Conversation Message', exact: true }).click();
    await expect(message.locator('.sb-conversation-message-edit-textarea')).toHaveValue('A disposable note for action checks.');
    await message.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(message.locator('.sb-conversation-message-edit-textarea')).toHaveCount(0);
    await message.hover();
    await trigger.click();
    await menu.getByRole('menuitem', { name: 'Delete Message', exact: true }).click();
    const confirmation = page.locator('dialog.sb-popup-destructive-confirm');
    await expect(confirmation).toBeVisible();
    await expect(confirmation.locator('.popup-button-cancel')).toBeFocused();
    await confirmation.locator('.popup-button-cancel').click();
    await expect(message).toBeVisible();
}

const QUOTED_SPEECH = 'She looked up and said, "Help you?" before she turned away.';

const NO_GENERATED_MARK = ['none', '""', ''];

// The formatter wraps quoted speech in <q> and keeps the quote characters in the text, so the browser's own marks must be off.
async function readQuoteMarks(page, baseURL) {
    const message = await openConversation(page, baseURL, { text: QUOTED_SPEECH });
    const quote = message.locator('.sb-conversation-message-text q');
    await expect(quote).toHaveText('"Help you?"');
    return quote.evaluate(element => ({
        before: getComputedStyle(element, '::before').content,
        after: getComputedStyle(element, '::after').content,
    }));
}

test('quoted speech in a bubble gets no generated quote marks at 1440px', async ({ page, baseURL }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const marks = await readQuoteMarks(page, baseURL);
    expect(NO_GENERATED_MARK).toContain(marks.before);
    expect(NO_GENERATED_MARK).toContain(marks.after);
});

// A touch screen gets the trigger beside the bubble; a narrow window with a mouse keeps the hover toolbar.
test.describe('with a touch screen', () => {
    test.use({ hasTouch: true, isMobile: true });

    test('quoted speech in a bubble gets no generated quote marks at 390px', async ({ page, baseURL }) => {
        test.setTimeout(60000);
        await page.setViewportSize({ width: 390, height: 844 });
        const marks = await readQuoteMarks(page, baseURL);
        expect(NO_GENERATED_MARK).toContain(marks.before);
        expect(NO_GENERATED_MARK).toContain(marks.after);
    });

    test('OOC notes retain Edit and Delete through their message menu at 390px', async ({ page, baseURL }, testInfo) => {
        test.setTimeout(60000);
        const message = await openOocNote(page, baseURL, 390);
        const trigger = message.locator('.sb-conversation-mobile-menu-trigger');
        await expect(trigger).toBeVisible();
        await expect(message.locator('.sb-conversation-message-actions')).toBeHidden();
        // The mobile trigger belongs beside the note line, not a header row below it.
        const triggerRect = await getRect(trigger);
        const noteRect = await getRect(message.locator('.sb-conversation-message-text'));
        const bubbleRect = await getRect(message.locator('.sb-conversation-message-bubble'));
        expect(triggerRect.top).toBeGreaterThanOrEqual(bubbleRect.top - 1);
        expect(triggerRect.top).toBeLessThan(noteRect.bottom);
        expect(triggerRect.bottom).toBeGreaterThan(noteRect.top);
        await page.screenshot({ path: testInfo.outputPath('ooc-row.png') });
        const menu = await openMessageMenu(page, trigger);
        await page.screenshot({ path: testInfo.outputPath('ooc-menu.png') });
        await editThenDeleteFromMenu(page, message, trigger, menu);
    });
});

test('OOC notes retain Edit and Delete through their message menu at 1440px', async ({ page, baseURL }, testInfo) => {
    test.setTimeout(60000);
    const message = await openOocNote(page, baseURL, 1440);
    const trigger = message.locator('.sb-conversation-message-menu');
    await expect(trigger).toBeVisible();
    const note = message.locator('.sb-conversation-message-text');
    const pill = message.locator('.sb-conversation-message-actions');
    // System rows hide the name row, so the hover pill must sit clear of the single note line.
    await expect(pill).toHaveCSS('opacity', '1');
    expect(rectsIntersect(await getRect(pill), await getRect(note))).toBe(false);
    await page.screenshot({ path: testInfo.outputPath('ooc-row.png') });
    const menu = await openMessageMenu(page, trigger);
    await expect(message).toHaveClass(/has-open-menu/);
    expect(rectsIntersect(await getRect(pill), await getRect(note))).toBe(false);
    await page.screenshot({ path: testInfo.outputPath('ooc-menu.png') });
    await editThenDeleteFromMenu(page, message, trigger, menu);
});

test.describe('with a touch screen, motion variants', () => {
    test.use({ hasTouch: true, isMobile: true });

    for (const reducedMotion of ['reduce', 'no-preference']) {
        test(`mobile action sheet Close restores its message trigger focus with motion ${reducedMotion}`, async ({ page, baseURL }) => {
            test.setTimeout(60000);
            await page.setViewportSize({ width: 390, height: 844 });
            await page.emulateMedia({ reducedMotion });
            const message = await openConversation(page, baseURL);
            expect(await page.evaluate(async () => {
                const { prefersReducedMotion } = await import('/scripts/sillybunny-motion.js');
                return prefersReducedMotion();
            })).toBe(reducedMotion === 'reduce');
            const trigger = message.locator('.sb-conversation-mobile-menu-trigger');
            await trigger.focus();
            await trigger.press('Enter');
            const sheet = page.locator(OPEN_ACTION_SHEET);
            await expect(sheet).toBeVisible();
            await sheet.getByRole('button', { name: 'Close', exact: true }).click();
            await expect(sheet).toBeHidden();
            await expect(trigger).toHaveAttribute('aria-expanded', 'false');
            await expect(trigger).toBeFocused();
            await trigger.press('Enter');
            await expect(sheet).toBeVisible();
            // The sheet takes the keyboard focus a frame after it shows, and an Escape that arrives before that goes to the trigger behind it.
            await expect(sheet.locator(':focus')).toHaveCount(1);
            await page.keyboard.press('Escape');
            await expect(sheet).toBeHidden();
            await expect(trigger).toBeFocused();
        });
    }
});
