import { expect, test } from '@playwright/test';
import { seedConversation, uniquePersona } from '../../support/helpers/conversation-seed.js';
import { applyGettingStartedSettings, gettingStartedValue } from '../../support/helpers/getting-started-state.js';
import { serveImages } from '../../support/helpers/image-backend.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { DESKTOP, PHONE } from '../../support/helpers/matrix.js';
import { bootApp } from '../../support/app/boot.js';

// A picture in the making is one row of "In Progress" for as long as it runs, and nothing of it stays on screen after it ended (#1287).
test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: DESKTOP });
test.describe.configure({ timeout: 90_000 });

const title = page => page.locator('#sb-topbar-title');
const centre = page => page.getByRole('dialog', { name: 'Notifications' });
const rows = page => centre(page).getByRole('list', { name: 'In Progress' }).getByRole('listitem');
/** How far the work is, when it knows that. A spinner is a progress bar without a value. */
const bar = page => rows(page).locator('[role="progressbar"][aria-valuenow]');
const stopOf = row => row.getByRole('button', { name: 'Stop' });
const pending = page => page.locator('.sb-conversation-image-pending');
/** Everything that an extension could lay over the page for its work, by what it says. */
const overlays = page => page.evaluate(() => [...document.body.children]
    .filter(node => getComputedStyle(node).position === 'fixed' && node.getClientRects().length > 0 && /generating|queued|image|sprite|review/i.test(node.textContent) && !node.matches('#toast-container, #sb-toast-overlay, #sb-notification-centre, dialog') && node.textContent.length < 200)
    .map(node => node.textContent.trim()));
const isRinging = page => page.evaluate(async () => (await import('/scripts/sillybunny-toast-motion.js')).notificationStore.running.count);

/** Every message that the app raises from now on, by its words. */
async function recordMessages(page) {
    await page.evaluate(() => {
        window.sbSaid = [];
        for (const type of ['info', 'success', 'warning', 'error']) {
            const raise = window.toastr[type];
            window.toastr[type] = (message, heading, options) => {
                if (options?.timeOut !== 0) window.sbSaid.push(typeof message === 'string' ? message : message.textContent);
                return raise(message, heading, options);
            };
        }
    });
}
const said = page => page.evaluate(() => window.sbSaid.splice(0));

/** @returns {Promise<Awaited<ReturnType<typeof serveImages>> & { avatars: string[], captions: { isHeld: boolean, isAsked: boolean, release: () => void } }>} */
async function start(page, { backend = 'comfyui', messages = [{ mes: 'Good morning.' }] } = {}) {
    const images = await serveImages(page);
    let release = () => {};
    const held = new Promise((resolve) => { release = resolve; });
    const captions = { isHeld: false, isAsked: false, release };
    await page.route('**/api/backends/chat-completions/generate', async (route) => {
        if (captions.isHeld && route.request().postData()?.includes('chat caption')) {
            captions.isAsked = true;
            await held;
        }
        await route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: 'By the lake.' }, finish_reason: 'stop' }] } }).catch(() => {});
    });
    const persona = uniquePersona();
    await bootApp(page, {
        writes: 'stubbed',
        backend: 'openai',
        settings(settings, answer) {
            // The route below reads what a request asks for.
            answer.request_compression = { ...answer.request_compression, enabled: false };
            applyGettingStartedSettings(settings, { value: gettingStartedValue({ hidden: true, hiddenBy: 'account' }) });
            settings.user_avatar = persona;
            settings.power_user.world_import_dialog = false;
            settings.extension_settings['quick-image-gen'] = images.settings(backend);
        },
    });
    await showToasts(page);
    const avatars = await page.evaluate(async () => {
        const { getExtensionCapability } = await import('/scripts/sillybunny-conversation/extension-capabilities.js');
        await getExtensionCapability('quick-image-gen').ensureReady();
        return (await import('/script.js')).characters.slice(0, 2).map(({ avatar }) => avatar);
    });
    await seedConversation(page, { avatar: avatars[1], chats: [{ messages: [{ mes: 'Another conversation.' }] }] });
    await seedConversation(page, { avatar: avatars[0], chats: [{ messages }] });
    await openConversation(page, avatars[0]);
    await recordMessages(page);
    return { ...images, avatars, captions };
}

async function openConversation(page, avatar) {
    await page.evaluate(async (file) => {
        const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
        const { ensureConversationChatLoaded } = await import('/scripts/sillybunny-conversation/conversation-store.js');
        await openConversationWorkspaceForAvatar(file, { showToast: false });
        await ensureConversationChatLoaded(file);
    }, avatar);
    await expect(page.locator('#sb_conversation_input')).toBeVisible();
}

const askForSelfie = page => page.evaluate(async () => {
    const { handleConversationSlashAction } = await import('/scripts/sillybunny-conversation/timeline-slash-commands.js');
    window.sbSelfie = false;
    void handleConversationSlashAction('/selfie outdoors').then(() => { window.sbSelfie = true; });
});
const selfieIsOver = page => expect.poll(() => page.evaluate(() => window.sbSelfie)).toBe(true);
const askForImage = page => page.evaluate(() => {
    window.sbImage = null;
    void window.SillyTavern.getContext().executeSlashCommandsWithOptions('/qig mode=direct quiet=true lake').then(({ pipe }) => { window.sbImage = pipe; });
});
const openCentre = async (page) => {
    await title(page).click();
    await expect(centre(page)).toBeVisible();
};
const expectNothingLeft = async (page) => {
    await expect(rows(page)).toHaveCount(0);
    expect(await overlays(page)).toEqual([]);
    expect(await isRinging(page)).toBe(0);
};

test.describe('a picture in Conversation mode', () => {
    for (const backend of ['comfyui', 'a1111']) {
        for (const end of ['image', 'error']) {
            test(`has one row until its ${end} with ${backend}, and nothing stays`, async ({ page }) => {
                const { jobs, captions } = await start(page, { backend });
                captions.isHeld = true;
                await askForSelfie(page);
                await expect.poll(() => jobs.length).toBe(1);
                await expect(pending(page)).toHaveCount(1);
                // The timeline shows it, so the title does not.
                expect(await isRinging(page)).toBe(0);
                expect(await overlays(page)).toEqual([]);
                await openCentre(page);
                await expect(rows(page)).toHaveCount(1);
                await expect(rows(page)).toContainText('Generating an image');
                if (backend === 'a1111') await expect(bar(page)).toHaveAttribute('aria-valuenow', '42');
                jobs[0].finish(end);
                if (end === 'image') {
                    // The character still writes the words that go with it.
                    await expect.poll(() => captions.isAsked).toBe(true);
                    await expect(bar(page)).toHaveCount(0);
                    await expect(rows(page)).toHaveCount(1);
                    captions.release();
                }
                await selfieIsOver(page);
                await expectNothingLeft(page);
                await expect(pending(page)).toHaveCount(0);
                await expect(page.locator('.sb-conversation-image-preview img')).toHaveCount(end === 'image' ? 1 : 0);
                expect(await said(page)).toEqual(end === 'image' ? [] : [expect.stringContaining('Quick Image Gen failed')]);
            });
        }
    }

    for (const place of ['centre', 'timeline']) {
        test(`ends with Stop in the ${place}, with one message`, async ({ page }) => {
            const { jobs } = await start(page);
            await askForSelfie(page);
            await expect.poll(() => jobs.length).toBe(1);
            if (place === 'centre') {
                await openCentre(page);
                await stopOf(rows(page)).click();
                await expect(rows(page)).toHaveCount(0);
            } else {
                await pending(page).getByRole('button', { name: 'Stop' }).click();
                await openCentre(page);
            }
            await selfieIsOver(page);
            await expectNothingLeft(page);
            await expect(pending(page)).toHaveCount(0);
            expect(await said(page)).toEqual(['Image generation stopped']);
        });
    }

    test('has its row and the ring where the timeline does not show it: an empty conversation, and another one', async ({ page }) => {
        const { jobs, avatars } = await start(page, { messages: [] });
        await askForSelfie(page);
        await expect.poll(() => jobs.length).toBe(1);
        await expect(pending(page)).toHaveCount(0);
        await expect.poll(() => isRinging(page)).toBe(1);

        await openConversation(page, avatars[1]);
        await expect(page.getByRole('log', { name: 'Messages' }).getByText('Another conversation.')).toBeVisible();
        await expect(pending(page)).toHaveCount(0);
        await openCentre(page);
        await expect(rows(page)).toHaveCount(1);
        jobs[0].finish('image');
        await selfieIsOver(page);
        await expectNothingLeft(page);
    });

    test('at a phone width shows nothing over the composer', async ({ page }) => {
        await page.setViewportSize(PHONE);
        const { jobs } = await start(page);
        await askForSelfie(page);
        await expect.poll(() => jobs.length).toBe(1);
        expect(await overlays(page)).toEqual([]);
        await openCentre(page);
        await expect(rows(page)).toHaveCount(1);
        jobs[0].finish('image');
        await selfieIsOver(page);
        await expectNothingLeft(page);
    });
});

test('an image of the user beside a picture of a character has a row of its own, whose Stop leaves the other alone', async ({ page }) => {
    const { jobs } = await start(page);
    await askForSelfie(page);
    await expect.poll(() => jobs.length).toBe(1);
    await askForImage(page);
    await expect.poll(() => jobs.length).toBe(2);
    await openCentre(page);
    await expect(rows(page)).toHaveCount(2);
    const own = rows(page).filter({ hasText: 'Image Generation' });
    await stopOf(own).click();
    await expect(own).toHaveCount(0);
    await expect(rows(page)).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => window.sbImage)).toContain('cancelled');
    expect(await said(page)).toEqual([expect.stringContaining('Stopped waiting')]);
    jobs[0].finish('image');
    await selfieIsOver(page);
    await expectNothingLeft(page);
});
