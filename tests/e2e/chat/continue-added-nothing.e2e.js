import { expect, test } from '@playwright/test';
import { GatedModel } from '../../support/helpers/gated-model.js';
import { openChat, readTexts, removeChats, startWithRealChats, user, writeChat } from '../../support/helpers/real-chats.js';

/* Continue on a model that ends its turn without a word. The app fills in fields of a message on the way, so only a real one tells. */

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 90_000 });

/** @type {GatedModel} */
let model;

test.beforeEach(async () => {
    model = new GatedModel();
    await model.start();
});

test.afterEach(async ({ page }) => {
    await removeChats(page);
    await model.stop();
});

test('says that the model added nothing, on a message that was imported without the fields of the app, and only then', async ({ page }) => {
    const [seraphina] = await startWithRealChats(page, model);
    const { file } = await writeChat(page, seraphina, [user('Hi'), { name: 'Seraphina', is_user: false, mes: 'Once upon', send_date: 'long ago' }]);
    await openChat(page, seraphina, file);
    const pressContinue = async () => {
        await page.locator('#options_button').click();
        await page.locator('#option_continue').click();
    };
    const toast = page.locator('.toast', { hasText: 'The model added nothing to the reply' });

    await pressContinue();
    await model.waitForRequests(1);
    model.answer(0, '');
    await expect(toast).toHaveCount(1);
    expect(await readTexts(page, seraphina, file)).toEqual(['Hi', 'Once upon']);

    await expect(toast).toHaveCount(0, { timeout: 20_000 });
    await pressContinue();
    await model.waitForRequests(2);
    model.answer(1, 'a time');
    await expect.poll(() => readTexts(page, seraphina, file)).toEqual(['Hi', 'Once upon a time']);
    await expect(toast).toHaveCount(0);
});
