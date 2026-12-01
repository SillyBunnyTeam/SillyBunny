import { expect, test } from '@playwright/test';
import { resetConversations, seedConversation, uniquePersona } from './helpers/conversation-seed.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';
import { waitForAppReady } from './helpers/app-ready.js';
import { toastWithText } from './helpers/toasts.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });

async function openConversation(page, baseURL) {
    const origin = new URL(baseURL).origin;
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    let settingsVersion = Date.now();
    const persona = uniquePersona();
    const readOnlyEndpoints = new Set([
        '/api/characters/all', '/api/characters/chats', '/api/groups/all', '/api/backgrounds/all',
        '/api/avatars/get', '/api/stats/get', '/api/secrets/read', '/api/users/me',
    ]);

    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) {
            return route.abort();
        }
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
            data.request_compression = { ...data.request_compression, enabled: false };
            data.settings = JSON.stringify(settings);
            return route.fulfill({ json: data });
        }
        if (url.pathname === '/api/settings/save') {
            return route.fulfill({ json: { version: ++settingsVersion } });
        }
        // The conversations are on the server of the test, which the spec seeds through the routes.
        if (readOnlyEndpoints.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/') || url.pathname.startsWith('/api/sillybunny-conversation/')) {
            return route.continue();
        }
        if (url.pathname.startsWith('/api/backends/')) {
            return route.fulfill({ json: { data: [] } });
        }
        if (url.pathname.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.request().method())) {
            return route.fulfill({ json: {} });
        }
        return route.continue();
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page, { timeout: 60000 });
    const avatar = await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        const character = window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
        if (!character?.avatar) {
            throw new Error('No bundled Conversation character found.');
        }
        return character.avatar;
    });
    await resetConversations(page);
    await seedConversation(page, { avatar });
    await page.evaluate(async (avatar) => {
        const { setOnlineStatus } = await import('/script.js');
        const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
        const { stopConversationAutoWorker } = await import('/scripts/sillybunny-conversation/auto-engine.js');
        const { ensureConversationChatLoaded } = await import('/scripts/sillybunny-conversation/conversation-store.js');
        setOnlineStatus('no_connection');
        await openConversationWorkspaceForAvatar(avatar, { showToast: false });
        await ensureConversationChatLoaded(avatar);
        stopConversationAutoWorker();
    }, avatar);
    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-conversation-mode', 'on');
}

for (const width of [390, 1440]) {
    test(`Conversation composer stays visible but unavailable offline and recovers at ${width}px`, async ({ page, baseURL }, testInfo) => {
        test.setTimeout(60000);
        await page.setViewportSize({ width, height: 900 });
        await openConversation(page, baseURL);

        const input = page.locator('#sb_conversation_input');
        const send = page.locator('#sb_conversation_send');
        await expect(input).toBeVisible();
        await expect(input).toBeEnabled();
        await expect(input).toHaveAttribute('placeholder', 'Not connected to API!');
        await expect(send).toBeVisible();
        await expect(send).toBeDisabled();
        const offlineColors = await send.evaluate(element => {
            const style = getComputedStyle(element);
            return { background: style.backgroundColor, color: style.color, opacity: style.opacity };
        });
        await page.screenshot({ path: testInfo.outputPath('conversation-offline.png') });

        await input.fill('Unsent offline draft');
        await input.press('Enter');
        await expect(input).toHaveValue('Unsent offline draft');
        await expect(page.locator('.toast', { hasText: 'Not connected to API!' })).toHaveCount(1);
        await page.evaluate(async () => {
            const { submitConversationInput } = await import('/scripts/sillybunny-conversation/attachments.js');
            await submitConversationInput();
        });
        await expect(input).toHaveValue('Unsent offline draft');
        await expect(page.locator('.sb-conversation-message-text').filter({ hasText: 'Unsent offline draft' })).toHaveCount(0);

        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('/script.js');
            setOnlineStatus('Connected');
        });
        await expect(input).toBeEnabled();
        await expect(input).toHaveAttribute('placeholder', 'Type your message…');
        await expect(send).toBeEnabled();
        await expect(input).toHaveValue('Unsent offline draft');
        const connectedColors = await send.evaluate(element => {
            const style = getComputedStyle(element);
            return { background: style.backgroundColor, color: style.color, opacity: style.opacity };
        });
        // A disabled suggested button stays the accent and fades to the disabled opacity.
        expect(connectedColors.background).toBe(offlineColors.background);
        expect(connectedColors.color).toBe(offlineColors.color);
        expect(offlineColors.opacity).toBe('0.5');
        expect(connectedColors.opacity).toBe('1');

        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('/script.js');
            setOnlineStatus('no_connection');
        });
        await expect(send).toBeDisabled();
        await expect(input).toBeEnabled();
        await expect(input).toHaveValue('Unsent offline draft');
        await expect(input).toHaveAttribute('placeholder', 'Not connected to API!');
    });

    test(`Conversation Send stays disabled after an attachment fails during disconnect at ${width}px`, async ({ page, baseURL }) => {
        test.setTimeout(60000);
        await page.setViewportSize({ width, height: 900 });
        await openConversation(page, baseURL);
        let releaseUpload;
        let uploadStarted = false;
        const uploadHeld = new Promise(resolve => {
            releaseUpload = resolve;
        });
        await page.route('**/api/files/upload', async route => {
            uploadStarted = true;
            await uploadHeld;
            return route.fulfill({ status: 500, contentType: 'text/plain', body: 'Attachment upload failed' });
        });

        const input = page.locator('#sb_conversation_input');
        const send = page.locator('#sb_conversation_send');
        await input.fill('Draft with an attachment');
        await page.locator('#sb_conversation_file_input').setInputFiles({
            name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Unsent attachment'),
        });
        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('/script.js');
            const { submitConversationInput } = await import('/scripts/sillybunny-conversation/attachments.js');
            setOnlineStatus('Connected');
            window.conversationAttachmentSubmission = submitConversationInput();
        });
        await expect.poll(() => uploadStarted).toBe(true);
        await expect(send).toBeDisabled();

        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('/script.js');
            const { flushConversationRenders } = await import('/scripts/sillybunny-conversation/render-scheduler.js');
            setOnlineStatus('no_connection');
            flushConversationRenders();
        });
        await expect(send).toBeDisabled();
        await expect(input).toHaveAttribute('placeholder', 'Not connected to API!');
        releaseUpload();
        await page.evaluate(async () => {
            await window.conversationAttachmentSubmission;
        });

        await expect(send).toBeDisabled();
        await expect(input).toHaveValue('Draft with an attachment');
        await expect(page.locator('.sb-conversation-message-text').filter({ hasText: 'Draft with an attachment' })).toHaveCount(0);
        await expect(page.locator('#toast-container [data-sb-connection-notice="not-connected"]')).toHaveCount(1);
        await expect(toastWithText(page, 'No attachments were added.')).toHaveCount(0);
    });

    test(`Conversation Send stays disabled and preserves draft when disconnected during a succeeding upload at ${width}px`, async ({ page, baseURL }) => {
        test.setTimeout(60000);
        await page.setViewportSize({ width, height: 900 });
        await openConversation(page, baseURL);
        let releaseUpload;
        let uploadStarted = false;
        const uploadHeld = new Promise(resolve => {
            releaseUpload = resolve;
        });
        await page.route('**/api/files/upload', async route => {
            uploadStarted = true;
            await uploadHeld;
            return route.fulfill({ status: 200, json: { path: '/user/files/draft.txt' } });
        });

        const input = page.locator('#sb_conversation_input');
        const send = page.locator('#sb_conversation_send');
        await input.fill('Draft with a slow upload');
        await page.locator('#sb_conversation_file_input').setInputFiles({
            name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('Unsent attachment'),
        });
        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('/script.js');
            const { submitConversationInput } = await import('/scripts/sillybunny-conversation/attachments.js');
            setOnlineStatus('Connected');
            window.conversationAttachmentSubmission = submitConversationInput();
        });
        await expect.poll(() => uploadStarted).toBe(true);
        await expect(send).toBeDisabled();

        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('/script.js');
            const { flushConversationRenders } = await import('/scripts/sillybunny-conversation/render-scheduler.js');
            setOnlineStatus('no_connection');
            flushConversationRenders();
        });
        await expect(send).toBeDisabled();
        releaseUpload();
        await page.evaluate(async () => {
            await window.conversationAttachmentSubmission;
        });

        await expect(send).toBeDisabled();
        await expect(input).toHaveValue('Draft with a slow upload');
        await expect(page.locator('.sb-conversation-message-text').filter({ hasText: 'Draft with a slow upload' })).toHaveCount(0);
        await expect(page.locator('#toast-container [data-sb-connection-notice="not-connected"]')).toHaveCount(1);
    });
}
