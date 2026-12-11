import { expect, test } from '@playwright/test';
import { selectBackend } from '../../helpers/surfaces/steps.js';
import { bootApp } from '../../support/app/boot.js';

/*
 * Not a spec of the suite (it does not end in `.e2e.js`). tests/support-modules.e2e.js runs it as a child process against its
 * own server. The first test changes the backend and turns reduced motion on through real saves, as a spec that must reload its
 * own saves does, and leaves them. The second test stands for the next spec of the worker: it reads the account from outside the
 * page and expects it as the first test found it.
 */

/** @type {{ backend: string, reducedMotion: boolean } | null} */
let found = null;

const readAccount = async (request) => {
    const { token } = await (await request.get('/csrf-token')).json();
    const answer = await (await request.post('/api/settings/get', { headers: { 'X-CSRF-Token': token }, data: {} })).json();
    const settings = JSON.parse(answer.settings);
    return { backend: settings.main_api, reducedMotion: settings.power_user.reduced_motion };
};

test.describe.configure({ mode: 'serial' });

test('a spec of real writes leaves the backend and reduced motion changed', async ({ page, request }) => {
    found = await readAccount(request);
    await bootApp(page, { writes: 'real' });
    await selectBackend(page, found.backend === 'textgenerationwebui' ? 'koboldhorde' : 'llamacpp');
    await page.evaluate(async () => {
        const { power_user } = await import('/scripts/power-user.js');
        power_user.reduced_motion = true;
        await (await import('/script.js')).saveSettings();
    });

    const left = await readAccount(request);
    expect(left.backend, 'the real save stored the other backend').not.toBe(found.backend);
});

test('the next spec of the worker finds the account as the first one found it', async ({ request }) => {
    expect(found, 'the first test ran').not.toBeNull();
    expect(await readAccount(request)).toEqual(found);
});
