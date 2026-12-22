import { expect, test } from '@playwright/test';
import { WELCOME_COPY } from '../../support/helpers/copy-welcome.js';
import { assetRouteRegex } from '../../support/helpers/frontend-asset-url.js';
import { applyHomeTestSettings, captureAccountStorageSaves } from '../../support/helpers/getting-started-state.js';
import { IMPORT_PENDING_KEY as IMPORT_PENDING, SEEN_VERSION_KEY as SEEN_VERSION, SHOW_AT_STARTUP_KEY as SHOW_AT_STARTUP } from '../../support/helpers/welcome-dialog.js';
import { bootApp, reloadApp, waitUntilReady } from '../../support/app/boot.js';

/*
 * When Welcome opens at startup, and what it keeps. Each test names the account it boots with. The specs that are
 * not about Welcome keep it closed with a shared helper, so none of them answers for it here.
 */

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 90_000 });

const STARTUP_TIMEOUT = 30_000;

const hosts = page => page.locator('dialog.sb-dialog-host:not([closing])');
const shownPage = host => host.locator('.sb-dialog__page:not([hidden]):not(.is-underlay):not(.is-leaving)');
const titleOf = host => shownPage(host).locator('.sb-dialog__title');
const next = host => shownPage(host).getByRole('button', { name: 'Next', exact: true });

/**
 * Boots an account with the given Welcome keys in its account storage, and records what the app saves.
 * `seen: false` leaves the account that never met Welcome. Once the app has saved, a reload is served what it saved, as
 * the server would, so a test can tell what a later boot of the same account does.
 * @param {import('@playwright/test').Page} page
 * @param {{ firstRun?: boolean, showAtStartup?: 'true' | 'false' | null, seen?: boolean, importPending?: boolean, withoutQuickImageGenSettings?: boolean, defaultPersona?: boolean | { description: string }, multiUserAdmin?: boolean | null }} [account]
 *   `defaultPersona` boots the account with the user name the app gives until the user chooses one and no persona entry
 *   for the avatar, which the app then binds with empty fields. A description makes that persona the user's own.
 *   `multiUserAdmin` turns accounts on and says whether the logged-in account is an admin.
 * @returns {Promise<{ captured: Awaited<ReturnType<typeof captureAccountStorageSaves>>, booting: Promise<void> }>} What the app saves,
 *   and the boot, which a test that expects it to fail awaits itself.
 */
async function startBoot(page, { firstRun = false, showAtStartup = null, seen = true, importPending = false, withoutQuickImageGenSettings = false, defaultPersona = false, multiUserAdmin = null } = {}) {
    const accounts = multiUserAdmin === null ? {} : { enable_accounts: true };
    if (multiUserAdmin !== null) {
        await page.route('**/api/users/me', route => route.fulfill({ json: { handle: 'qa-account', name: 'QA Account', admin: multiUserAdmin } }));
    }
    const captured = await captureAccountStorageSaves(page);
    if (importPending) {
        // A reload keeps the session storage, so the marker is planted once, as the page that imported would have left it.
        await page.addInitScript((key) => {
            if (!sessionStorage.getItem('qa-marker-planted')) {
                sessionStorage.setItem('qa-marker-planted', '1');
                localStorage.setItem(key, '1');
            }
        }, IMPORT_PENDING);
    }
    // Welcome is what the spec tests, so bootApp() leaves it open and returns once it is open, or once the app is ready.
    const booting = bootApp(page, {
        writes: 'stubbed',
        firstRun: 'show',
        settings: (settings, answer) => {
            Object.assign(answer, accounts);
            if (captured.payload) {
                // Once the app has saved, a boot is served what it saved, as the server would.
                for (const key of Object.keys(settings)) delete settings[key];
                Object.assign(settings, structuredClone(captured.payload));
                return;
            }
            // A first run has no stored checklist, which is how Getting Started tells it from an old account.
            applyHomeTestSettings(settings, { firstRun, value: firstRun ? null : undefined, welcome: 'never-seen' });
            if (showAtStartup !== null) settings.accountStorage[SHOW_AT_STARTUP] = showAtStartup;
            if (seen) settings.accountStorage[SEEN_VERSION] = '1.0.0';
            if (withoutQuickImageGenSettings) delete settings.extension_settings['quick-image-gen'];
            if (defaultPersona) {
                settings.username = 'User';
                settings.power_user.personas = defaultPersona === true ? {} : { [settings.user_avatar]: 'User' };
                settings.power_user.persona_descriptions = defaultPersona === true ? {} : { [settings.user_avatar]: { description: defaultPersona.description, position: 0 } };
            }
        },
    });
    return { captured, booting };
}

/** @param {Parameters<typeof startBoot>} args */
async function boot(...args) {
    const { captured, booting } = await startBoot(...args);
    await booting;
    return captured;
}

// The tests answer Welcome themselves, so bootApp() has returned before the app is ready, and nothing else waits for it.
const waitForReady = page => waitUntilReady(page, { timeout: STARTUP_TIMEOUT });

async function expectHome(page) {
    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-home', 'on', { timeout: STARTUP_TIMEOUT });
}

/** The ready app has settled on Home with no dialog, which is how a boot that keeps Welcome closed looks. */
async function expectNoWelcome(page) {
    await waitForReady(page);
    await expectHome(page);
    await expect(hosts(page)).toHaveCount(0);
}

test.describe('a first run', () => {
    test('shows Welcome in place of the onboarding popup, and it is the only dialog', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false, withoutQuickImageGenSettings: true });

        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await expect(titleOf(host)).toHaveText('Welcome');
        await expect(page.locator('dialog[open]')).toHaveCount(1);
        await expect(page.locator('#qig-setup-wizard')).toHaveCount(0);
    });

    test('cannot be closed before the persona has a name: no Close, and Escape and the backdrop do nothing', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });

        await expect(shownPage(host).getByRole('button', { name: 'Close', exact: true })).toBeHidden();
        await page.keyboard.press('Escape');
        await page.mouse.click(5, 5);

        await expect(host).toBeVisible();
        await expect(titleOf(host)).toHaveText('Welcome');
    });

    test('asks for a name on the persona page: Next waits for a name, and a name is written as the onboarding popup wrote it', async ({ page }) => {
        const captured = await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await next(host).click();
        await expect(titleOf(host)).toHaveText('Your Persona');
        const name = shownPage(host).getByRole('textbox', { name: 'Your Name' });
        await expect(name).toHaveValue('');
        await expect(next(host)).toBeDisabled();

        await name.fill('   ');
        await expect(next(host)).toBeDisabled();
        await name.fill('Ada Lovelace');
        await expect(next(host)).toBeEnabled();
        await next(host).click();

        await expect(titleOf(host)).toHaveText('What’s Next');
        const written = await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            const { user_avatar } = await import('/scripts/personas.js');
            const { name1 } = await import('/script.js');
            return { name1, persona: power_user.personas[user_avatar], description: power_user.persona_descriptions[user_avatar] };
        });
        // Welcome writes the two fields; getPersonaRecord() and the persona editor add `appendices` and `activeAppendices` on first read, at a time that depends on load.
        expect(written).toMatchObject({ name1: 'Ada Lovelace', persona: 'Ada Lovelace', description: { description: '', position: 0 } });
        // Show at Startup is off by default: a new account meets Welcome once, at its first run.
        await expect(shownPage(host).getByRole('switch', { name: 'Show at Startup' })).not.toBeChecked();
        await shownPage(host).getByRole('button', { name: 'Start', exact: true }).click();
        await expect(hosts(page)).toHaveCount(0);
        await waitForReady(page);
        await expectHome(page);
        await expect.poll(() => captured.accountStorage[SHOW_AT_STARTUP], { timeout: 15_000 }).toBe('false');
        expect(captured.accountStorage[SEEN_VERSION]).toBeTruthy();
        // Getting Started read firstRun before the dialog ended, so the new account starts with its checklist shown.
        await expect(page.locator('#chat > .welcomePanel .sbHomeTile[data-sb-home-key="getting-started"]')).toBeVisible();
    });

    test('shows no startup or persona-change toasts across the first-run Welcome flow on mobile', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await boot(page, { firstRun: true, seen: false, withoutQuickImageGenSettings: true });

        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await page.evaluate(async () => {
            const { getExtensionCapability } = await import('/scripts/sillybunny-conversation/extension-capabilities.js');
            await getExtensionCapability('quick-image-gen').ensureReady();
        });
        await expect(page.locator('#toast-container > .toast, #sb-toast-overlay > .toast')).toHaveCount(0);

        await next(host).click();
        await shownPage(host).getByRole('textbox', { name: 'Your Name' }).fill('Ada');
        await next(host).click();
        await expect(titleOf(host)).toHaveText('What’s Next');
        await waitForReady(page);
        await expect(page.locator('#toast-container > .toast, #sb-toast-overlay > .toast')).toHaveCount(0);
    });

    test('does not open a second Welcome when the app is ready', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await next(host).click();
        await shownPage(host).getByRole('textbox', { name: 'Your Name' }).fill('Ada');
        await next(host).click();
        await shownPage(host).getByRole('button', { name: 'Start', exact: true }).click();

        await waitForReady(page);
        await expectHome(page);

        await expect(hosts(page)).toHaveCount(0);
    });
});

/** Walks a first run to What's Next, naming the persona on the way. */
async function nameThePersona(host, name = 'Ada Lovelace') {
    await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
    await next(host).click();
    await shownPage(host).getByRole('textbox', { name: 'Your Name' }).fill(name);
    await next(host).click();
    await expect(titleOf(host)).toHaveText('What’s Next');
}

test.describe('a first run, once the persona has a name', () => {
    test('lets startup go on while Welcome stays open on What’s Next, and the settings it saves carry the persona', async ({ page }) => {
        const captured = await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);

        await nameThePersona(host);

        await waitForReady(page);
        await expect(titleOf(host)).toHaveText('What’s Next');
        await expect.poll(() => captured.payload?.username, { timeout: 15_000 }).toBe('Ada Lovelace');
        const saved = captured.payload;
        expect(saved.firstRun).toBe(false);
        expect(Object.values(saved.power_user.personas)).toContain('Ada Lovelace');
        expect(Object.values(saved.power_user.persona_descriptions)).toContainEqual(expect.objectContaining({ description: '', position: 0 }));
        expect(saved.accountStorage[SHOW_AT_STARTUP]).toBe('false');
        expect(saved.accountStorage[SEEN_VERSION]).toBeTruthy();
    });

    test('is not asked for the name again by a reload on What’s Next: the first run is over and Welcome stays closed', async ({ page }) => {
        const captured = await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await nameThePersona(host);
        await expect.poll(() => captured.payload?.username, { timeout: 15_000 }).toBe('Ada Lovelace');

        await reloadApp(page);

        await expectNoWelcome(page);
        expect(await page.evaluate(async () => (await import('/script.js')).name1)).toBe('Ada Lovelace');
    });

    test('is asked for the name again by a reload on the persona page, before the name is written', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await next(host).click();
        await shownPage(host).getByRole('textbox', { name: 'Your Name' }).fill('Ada');

        await reloadApp(page);

        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await expect(shownPage(host).getByRole('button', { name: 'Close', exact: true })).toBeHidden();
        await next(host).click();
        await expect(shownPage(host).getByRole('textbox', { name: 'Your Name' })).toHaveValue('');
    });
});

test.describe('a first run, paging with Escape and through Import', () => {
    test('Escape on the first page does nothing, and on every later page it goes back one page', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });

        await page.keyboard.press('Escape');
        await expect(titleOf(host)).toHaveText('Welcome');
        await next(host).click();
        await expect(titleOf(host)).toHaveText('Your Persona');
        await page.keyboard.press('Escape');
        await expect(titleOf(host)).toHaveText('Welcome');
        await expect(shownPage(host).getByRole('button', { name: 'Close', exact: true })).toBeHidden();

        await next(host).click();
        await shownPage(host).getByRole('textbox', { name: 'Your Name' }).fill('Ada');
        await next(host).click();
        await expect(titleOf(host)).toHaveText('What’s Next');
        await page.keyboard.press('Escape');
        await expect(titleOf(host)).toHaveText('Your Persona');
        await expect(hosts(page)).toHaveCount(1);
    });

    test('goes through the Import page and back to the first page, which still has no Close', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });

        await shownPage(host).getByRole('button', { name: 'Import From SillyTavern' }).click();
        await expect(titleOf(host)).toHaveText('Import From SillyTavern');
        await shownPage(host).getByRole('button', { name: 'Back', exact: true }).click();

        await expect(titleOf(host)).toHaveText('Welcome');
        await expect(shownPage(host).getByRole('button', { name: 'Close', exact: true })).toBeHidden();
        await shownPage(host).getByRole('button', { name: 'Import From SillyTavern' }).click();
        await page.keyboard.press('Escape');
        await expect(titleOf(host)).toHaveText('Welcome');
        await next(host).click();
        await expect(shownPage(host).getByRole('textbox', { name: 'Your Name' })).toHaveValue('');
    });

    test('has no Close on the Import page either', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });

        await shownPage(host).getByRole('button', { name: 'Import From SillyTavern' }).click();

        await expect(titleOf(host)).toHaveText('Import From SillyTavern');
        await expect(shownPage(host).getByRole('button', { name: 'Back', exact: true })).toBeVisible();
        await expect(shownPage(host).getByRole('button', { name: 'Close', exact: true })).toBeHidden();
    });

    test('stays open when the Close of the Import page asks it to close, and still asks for the name', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await shownPage(host).getByRole('button', { name: 'Import From SillyTavern' }).click();
        await expect(titleOf(host)).toHaveText('Import From SillyTavern');

        // A first run does not show the button, so a click cannot reach it. The event runs its handler, which asks the
        // root of the dialog, as the Close of any page does.
        await shownPage(host).locator('.sb-dialog__close').dispatchEvent('click');

        await expect(titleOf(host)).toHaveText('Import From SillyTavern');
        await shownPage(host).getByRole('button', { name: 'Back', exact: true }).click();
        await next(host).click();
        await expect(shownPage(host).getByRole('textbox', { name: 'Your Name' })).toHaveValue('');
        await expect(hosts(page)).toHaveCount(1);
    });
});

test.describe('a first run when the Welcome dialog cannot load', () => {
    test('shows the onboarding popup of upstream alone, and no Welcome follows once the app is ready', async ({ page }) => {
        await page.route(assetRouteRegex('/scripts/sillybunny-welcome.js'), route => route.abort());
        // bootApp() refuses the onboarding popup of upstream, and that refusal is what this test expects of the first run.
        const { captured, booting } = await startBoot(page, { firstRun: true, seen: false });
        await expect(booting).rejects.toThrow('onboarding popup of upstream');
        const popup = page.locator('dialog.popup[open]');
        await expect(popup).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await expect(page.locator('dialog[open]')).toHaveCount(1);

        await popup.locator('.popup-input').fill('Ada');
        await popup.locator('.popup-button-ok').click();
        await waitForReady(page);
        await expectHome(page);

        await expect(page.locator('dialog[open]')).toHaveCount(0);
        await expect(page.locator('.toast-message', { hasText: 'TODO(copy)' })).toHaveCount(0);
        await expect.poll(() => captured.saves, { timeout: 15_000 }).toBeGreaterThan(0);
        expect(captured.accountStorage[SEEN_VERSION]).toBeUndefined();
    });
});

test.describe('a first run on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test('opens as a sheet with no Close, and a named persona leads to Home', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await expect(host).toHaveAttribute('data-presentation', 'sheet');
        await expect(shownPage(host).getByRole('button', { name: 'Close', exact: true })).toBeHidden();

        await next(host).click();
        await shownPage(host).getByRole('textbox', { name: 'Your Name' }).fill('Ada');
        await next(host).click();
        await shownPage(host).getByRole('button', { name: 'Start', exact: true }).click();

        await expect(hosts(page)).toHaveCount(0);
        await waitForReady(page);
        await expectHome(page);
    });
});

test.describe('an existing account', () => {
    test('with Show at Startup on opens Welcome once the app is ready, with the persona in its reopen form', async ({ page }) => {
        await boot(page, { showAtStartup: 'true' });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await waitForReady(page);

        await expect(shownPage(host).getByRole('button', { name: 'Close', exact: true })).toBeVisible();
        await next(host).click();
        await expect(titleOf(host)).toHaveText('Your Persona');
        await expect(shownPage(host).getByRole('textbox', { name: 'Your Name' })).toHaveCount(0);
        await expect(shownPage(host).getByRole('button', { name: 'Manage Personas' })).toBeVisible();
        await next(host).click();
        await expect(shownPage(host).getByRole('switch', { name: 'Show at Startup' })).toBeChecked();
    });

    test('with Show at Startup off and a seen version opens nothing', async ({ page }) => {
        await boot(page, { showAtStartup: 'false', seen: true });

        await expectNoWelcome(page);

        await expect(page.locator('dialog[open]')).toHaveCount(0);
    });

    test('that never met Welcome gets it once, with Show at Startup off, and records that it saw it', async ({ page }) => {
        const captured = await boot(page, { seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });

        await next(host).click();
        await next(host).click();
        await expect(shownPage(host).getByRole('switch', { name: 'Show at Startup' })).not.toBeChecked();
        await expect.poll(() => captured.accountStorage[SEEN_VERSION], { timeout: 15_000 }).toBeTruthy();
        expect(captured.accountStorage[SHOW_AT_STARTUP]).toBe('false');
    });

    test('Show at Startup is saved when the switch is flipped', async ({ page }) => {
        const captured = await boot(page, { seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await next(host).click();
        await next(host).click();

        await shownPage(host).getByRole('switch', { name: 'Show at Startup' }).check();
        await expect.poll(() => captured.accountStorage[SHOW_AT_STARTUP], { timeout: 15_000 }).toBe('true');
        await shownPage(host).getByRole('switch', { name: 'Show at Startup' }).uncheck();
        await expect.poll(() => captured.accountStorage[SHOW_AT_STARTUP], { timeout: 15_000 }).toBe('false');
    });

    test('Manage Personas closes Welcome and opens Characters, Personas', async ({ page }) => {
        await boot(page, { showAtStartup: 'true' });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await next(host).click();

        await shownPage(host).getByRole('button', { name: 'Manage Personas' }).click();

        await expect(hosts(page)).toHaveCount(0);
        await expect(page.locator('#PersonaManagement')).toBeVisible({ timeout: STARTUP_TIMEOUT });
    });
});

for (const [name, viewport, touch] of [['1440x900', { width: 1440, height: 900 }, false], ['390x844', { width: 390, height: 844 }, true]]) {
    test.describe(`a reopened Welcome at ${name}`, () => {
        test.use({ viewport, isMobile: touch, hasTouch: touch });

        test('closes on Escape on its first page, and the focus returns to the button that opened it', async ({ page }) => {
            await boot(page, { showAtStartup: 'false', seen: true });
            await expectNoWelcome(page);

            const menuButton = page.locator('#chat > .welcomePanel .sbHomeMenuButton');
            await menuButton.click();
            await page.getByRole('menuitem', { name: 'Show Welcome', exact: true }).click();
            const host = hosts(page);
            await expect(titleOf(host)).toHaveText('Welcome');
            await expect(shownPage(host).getByRole('button', { name: 'Close', exact: true })).toBeVisible();

            await page.keyboard.press('Escape');
            await expect(hosts(page)).toHaveCount(0);
            await expect(menuButton).toBeFocused();
        });
    });
}

test.describe('an existing account whose persona is still the default', () => {
    const nameField = host => shownPage(host).getByRole('textbox', { name: 'Your Name' });
    const stored = page => page.evaluate(async () => {
        const { power_user } = await import('/scripts/power-user.js');
        const { user_avatar } = await import('/scripts/personas.js');
        const { name1 } = await import('/script.js');
        const record = power_user.persona_descriptions[user_avatar];
        // Only what the Welcome page writes: a persona page that mounts meanwhile adds fields to the record (`appendices`).
        return { name1, persona: power_user.personas[user_avatar], description: { description: record?.description, position: record?.position } };
    });

    /** Opens Welcome at startup and goes to the persona page. */
    async function openPersonaPage(page, account = { defaultPersona: true }) {
        const captured = await boot(page, { showAtStartup: 'true', ...account });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await waitForReady(page);
        await next(host).click();
        await expect(titleOf(host)).toHaveText('Your Persona');
        return { host, captured };
    }

    test('shows an empty name field with the default name as its hint, and Manage Personas beside it', async ({ page }) => {
        const { host } = await openPersonaPage(page);

        await expect(nameField(host)).toHaveValue('');
        await expect(nameField(host)).toHaveAttribute('placeholder', 'User');
        await expect(shownPage(host).getByRole('button', { name: 'Manage Personas' })).toBeVisible();
        await expect(shownPage(host).locator('[data-sb-editor-field="welcome-persona-current"]')).toHaveCount(0);
        await expect(next(host)).toBeEnabled();
    });

    test('shows the hint in a readable colour below the raised title, also when the field has no focus', async ({ page }) => {
        const { host } = await openPersonaPage(page);

        await nameField(host).blur();

        await expect(nameField(host)).not.toBeFocused();
        await expect.poll(() => nameField(host).evaluate((input) => {
            const title = input.closest('.ds-row-entry__field').querySelector('.ds-row-entry__title');
            return Math.round(input.getBoundingClientRect().top + parseFloat(getComputedStyle(input).paddingTop) - title.getBoundingClientRect().bottom);
        }), 'the title clears the first line of the field').toBeGreaterThanOrEqual(-1);
        const hint = await nameField(host).evaluate(input => getComputedStyle(input, '::placeholder').color);
        expect(hint).not.toBe('rgba(0, 0, 0, 0)');
    });

    test('Next works without a name and leaves the persona as it was', async ({ page }) => {
        const { host } = await openPersonaPage(page);
        const before = await stored(page);

        await next(host).click();
        await expect(titleOf(host)).toHaveText('What’s Next');

        expect(await stored(page)).toEqual(before);
        expect(before.name1).toBe('User');
    });

    test('Next with only spaces in the field writes nothing', async ({ page }) => {
        const { host } = await openPersonaPage(page);
        const before = await stored(page);

        await nameField(host).fill('   ');
        await next(host).click();

        await expect(titleOf(host)).toHaveText('What’s Next');
        expect(await stored(page)).toEqual(before);
    });

    test('saves a typed name the way the first run does, and keeps it across a reload', async ({ page }) => {
        const { host, captured } = await openPersonaPage(page);

        await nameField(host).fill('Ada Lovelace');
        await next(host).click();

        await expect(titleOf(host)).toHaveText('What’s Next');
        expect(await stored(page)).toEqual({ name1: 'Ada Lovelace', persona: 'Ada Lovelace', description: { description: '', position: 0 } });
        await expect.poll(() => captured.payload?.username, { timeout: 15_000 }).toBe('Ada Lovelace');
        expect(Object.values(captured.payload.power_user.personas)).toContain('Ada Lovelace');

        await reloadApp(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await next(host).click();
        await expect(nameField(host)).toHaveCount(0);
        await expect(shownPage(host).getByText('Ada Lovelace', { exact: true })).toBeVisible();
    });

    test('keeps the typed name in the field when Back returns to the page, and Next saves it once more without harm', async ({ page }) => {
        const { host } = await openPersonaPage(page);

        await nameField(host).fill('Ada');
        await next(host).click();
        await shownPage(host).getByRole('button', { name: 'Back', exact: true }).click();

        await expect(titleOf(host)).toHaveText('Your Persona');
        await expect(nameField(host)).toHaveValue('Ada');
        await next(host).click();
        await expect(titleOf(host)).toHaveText('What’s Next');
        expect(await stored(page)).toEqual({ name1: 'Ada', persona: 'Ada', description: { description: '', position: 0 } });
    });

    test('Manage Personas still closes Welcome and opens Characters, Personas', async ({ page }) => {
        const { host } = await openPersonaPage(page);

        await shownPage(host).getByRole('button', { name: 'Manage Personas' }).click();

        await expect(hosts(page)).toHaveCount(0);
        await expect(page.locator('#PersonaManagement')).toBeVisible({ timeout: STARTUP_TIMEOUT });
    });

    test('keeps the reopen form for a persona named User that holds a description', async ({ page }) => {
        const { host } = await openPersonaPage(page, { defaultPersona: { description: 'Tall.' } });

        await expect(nameField(host)).toHaveCount(0);
        await expect(shownPage(host).getByText('User', { exact: true })).toBeVisible();
        await expect(shownPage(host).getByRole('button', { name: 'Manage Personas' })).toBeVisible();
    });

    test('is untouched by a first run, which still requires a name and has no Manage Personas', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await next(host).click();

        await expect(nameField(host)).toHaveAttribute('placeholder', ' ');
        await expect(next(host)).toBeDisabled();
        await expect(shownPage(host).getByRole('button', { name: 'Manage Personas' })).toHaveCount(0);
    });
});

test.describe('after an import', () => {
    test.beforeEach(async ({ page }) => {
        await page.route('**/api/users/import-sillytavern/**', route => route.fulfill({ status: 400, json: { error: 'The import route was not meant to be reached.' } }));
    });

    test('Welcome stays closed on a first run, and the account is marked as having seen it', async ({ page }) => {
        const captured = await boot(page, { firstRun: true, seen: false, importPending: true });

        await expectNoWelcome(page);

        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await expect.poll(() => captured.accountStorage[SEEN_VERSION], { timeout: 15_000 }).toBeTruthy();
        expect(captured.accountStorage[SHOW_AT_STARTUP]).toBe('false');
        expect(await page.evaluate(key => localStorage.getItem(key), IMPORT_PENDING)).toBeNull();
    });

    test('Welcome stays closed although the imported settings say Show at Startup, which the import turns off', async ({ page }) => {
        const captured = await boot(page, { showAtStartup: 'true', seen: false, importPending: true });

        await expectNoWelcome(page);

        await expect.poll(() => captured.accountStorage[SHOW_AT_STARTUP], { timeout: 15_000 }).toBe('false');
    });

    test('Show Welcome still opens it on that boot', async ({ page }) => {
        await boot(page, { seen: false, importPending: true });
        await expectNoWelcome(page);

        await page.locator('#chat > .welcomePanel .sbHomeMenuButton').click();
        await page.getByRole('menuitem', { name: 'Show Welcome', exact: true }).click();

        await expect(titleOf(hosts(page))).toHaveText('Welcome');
    });
});

test.describe('the Import From SillyTavern page', () => {
    // A request that no test answered must not reach the server, where it would replace the data of the account.
    test.beforeEach(async ({ page }) => {
        await page.route('**/api/users/import-sillytavern/**', route => route.fulfill({ status: 400, json: { error: 'The import route was not meant to be reached.' } }));
    });

    async function openImportPage(page) {
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await shownPage(host).getByRole('button', { name: 'Import From SillyTavern' }).click();
        await expect(titleOf(host)).toHaveText('Import From SillyTavern');
        return host;
    }

    const confirmImport = async (page) => {
        const alert = page.locator('dialog[role="alertdialog"]');
        await expect(alert).toBeVisible();
        await expect(alert).toContainText(WELCOME_COPY.importConfirm);
        await alert.getByRole('button', { name: 'Import', exact: true }).click();
    };

    /**
     * Answers an import request only when the test releases it, so the test sees the page while the import runs.
     * @param {import('@playwright/test').Page} page
     * @param {'folder' | 'zip'} kind
     * @param {{ status?: number, json: object }} answer
     */
    async function holdImport(page, kind, answer) {
        let release = () => {};
        const released = new Promise((resolve) => { release = resolve; });
        await page.route(`**/api/users/import-sillytavern/${kind}`, async (route) => {
            await released;
            return route.fulfill(answer);
        });
        return release;
    }

    /** The danger colour, read from the page because the theme and its light or dark tone set it. */
    const dangerColour = page => page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--sb-color-danger)';
        document.body.append(probe);
        const colour = getComputedStyle(probe).color;
        probe.remove();
        return colour;
    });

    test('a running import says so beside the spinner, Close, Back and Escape keep the page, and the import reloads it', async ({ page }) => {
        const release = await holdImport(page, 'folder', { json: { message: 'Imported 3 data sections.' } });
        await boot(page, { seen: false });
        const host = await openImportPage(page);
        const current = shownPage(host);
        await current.getByRole('textbox', { name: 'Folder Path' }).fill('/home/me/SillyTavern');

        await current.getByRole('button', { name: 'Import Folder', exact: true }).click();
        await confirmImport(page);

        await expect(current.getByRole('status')).toHaveText(WELCOME_COPY.importBusy);
        await expect(current.getByRole('status')).not.toHaveCSS('color', await dangerColour(page));
        await expect(current.getByRole('progressbar', { name: 'Importing' })).toBeVisible();
        await expect(current.getByRole('button', { name: 'Import Folder', exact: true })).toBeDisabled();
        await expect(current.getByRole('button', { name: 'Import Backup ZIP', exact: true })).toBeDisabled();

        await current.getByRole('button', { name: 'Close', exact: true }).click();
        await current.getByRole('button', { name: 'Back', exact: true }).click();
        await page.keyboard.press('Escape');

        await expect(hosts(page)).toHaveCount(1);
        await expect(titleOf(host)).toHaveText('Import From SillyTavern');
        await expect(current.getByRole('status')).toHaveText(WELCOME_COPY.importBusy);
        await expect(current.getByRole('progressbar', { name: 'Importing' })).toBeVisible();

        const reloaded = page.waitForEvent('load');
        release();
        await reloaded;
        await expectNoWelcome(page);
    });

    test('a failed import ends the wait: the spinner goes, the message of the server shows in the danger tone, and the page can close', async ({ page }) => {
        const release = await holdImport(page, 'zip', { status: 400, json: { error: 'A SillyTavern backup ZIP is required.' } });
        await boot(page, { seen: false });
        const host = await openImportPage(page);
        const current = shownPage(host);

        await current.locator('input[type="file"]').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('PK-not-a-real-zip') });
        await confirmImport(page);
        await expect(current.getByRole('progressbar', { name: 'Importing' })).toBeVisible();
        await expect(current.getByRole('status')).toHaveText(WELCOME_COPY.importBusy);

        release();

        await expect(current.getByRole('status')).toHaveText('A SillyTavern backup ZIP is required.');
        await expect(current.getByRole('status')).toHaveCSS('color', await dangerColour(page));
        await expect(current.getByRole('progressbar')).toHaveCount(0);
        expect(await page.evaluate(key => localStorage.getItem(key), IMPORT_PENDING)).toBeNull();
        await expect(current.getByRole('button', { name: 'Import Folder', exact: true })).toBeEnabled();
        await expect(current.getByRole('button', { name: 'Import Backup ZIP', exact: true })).toBeEnabled();

        await current.getByRole('button', { name: 'Back', exact: true }).click();
        await expect(titleOf(host)).toHaveText('Welcome');
    });

    test('has real buttons, and an empty folder path sends nothing', async ({ page }) => {
        let requests = 0;
        await page.route('**/api/users/import-sillytavern/**', (route) => { requests += 1; return route.abort(); });
        await boot(page, { seen: false });
        const host = await openImportPage(page);
        const current = shownPage(host);
        await expect(current.getByRole('button', { name: 'Import Folder', exact: true })).not.toHaveAttribute('data-sb-stub', /.*/);

        await current.getByRole('button', { name: 'Import Folder', exact: true }).click();

        await expect(current.getByRole('textbox', { name: 'Folder Path' })).toHaveAttribute('aria-invalid', 'true');
        await expect(page.locator('dialog[role="alertdialog"]')).toHaveCount(0);
        expect(requests).toBe(0);
    });

    test('a declined confirmation sends nothing and plants no marker', async ({ page }) => {
        let requests = 0;
        await page.route('**/api/users/import-sillytavern/**', (route) => { requests += 1; return route.abort(); });
        await boot(page, { seen: false });
        const host = await openImportPage(page);
        await shownPage(host).getByRole('textbox', { name: 'Folder Path' }).fill('/home/me/SillyTavern');

        await shownPage(host).getByRole('button', { name: 'Import Folder', exact: true }).click();
        const alert = page.locator('dialog[role="alertdialog"]');
        await expect(alert).toBeVisible();
        await alert.getByRole('button', { name: 'Cancel', exact: true }).click();

        await expect(alert).toHaveCount(0);
        expect(requests).toBe(0);
        expect(await page.evaluate(key => localStorage.getItem(key), IMPORT_PENDING)).toBeNull();
    });

    test('a folder import sends the path with the marker already set, reloads, and Welcome stays closed after the reload', async ({ page }) => {
        const seen = [];
        await page.route('**/api/users/import-sillytavern/folder', async (route) => {
            seen.push({ body: route.request().postDataJSON(), marker: await page.evaluate(key => localStorage.getItem(key), IMPORT_PENDING) });
            return route.fulfill({ json: { message: 'Imported 3 data sections.' } });
        });
        const captured = await boot(page, { seen: false });
        const host = await openImportPage(page);
        await shownPage(host).getByRole('textbox', { name: 'Folder Path' }).fill('/home/me/SillyTavern');

        await shownPage(host).getByRole('button', { name: 'Import Folder', exact: true }).click();
        await confirmImport(page);
        await page.waitForEvent('load');

        expect(seen).toEqual([{ body: { sourcePath: '/home/me/SillyTavern' }, marker: '1' }]);
        await expectNoWelcome(page);
        await expect.poll(() => captured.accountStorage[SHOW_AT_STARTUP], { timeout: 15_000 }).toBe('false');
        expect(await page.evaluate(key => localStorage.getItem(key), IMPORT_PENDING)).toBeNull();
    });

    test('a backup ZIP is uploaded as a form file, and a failed import shows the message of the server, clears the marker and stays', async ({ page }) => {
        const uploads = [];
        await page.route('**/api/users/import-sillytavern/zip', (route) => {
            uploads.push({ type: route.request().headers()['content-type'], size: route.request().postDataBuffer()?.length ?? 0 });
            return route.fulfill({ status: 400, json: { error: 'A SillyTavern backup ZIP is required.' } });
        });
        await boot(page, { seen: false });
        const host = await openImportPage(page);

        await shownPage(host).locator('input[type="file"]').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('PK-not-a-real-zip') });
        await confirmImport(page);

        await expect(shownPage(host).getByRole('status')).toHaveText('A SillyTavern backup ZIP is required.');
        expect(uploads).toHaveLength(1);
        expect(uploads[0].type).toMatch(/^multipart\/form-data/);
        expect(await page.evaluate(key => localStorage.getItem(key), IMPORT_PENDING)).toBeNull();
        await expect(shownPage(host).getByRole('button', { name: 'Import Folder', exact: true })).toBeEnabled();
        await expect(titleOf(host)).toHaveText('Import From SillyTavern');
    });

    test('an account that is not an admin is offered only the backup ZIP, which still imports', async ({ page }) => {
        const uploads = [];
        await page.route('**/api/users/import-sillytavern/zip', (route) => {
            uploads.push(route.request().headers()['content-type']);
            return route.fulfill({ status: 400, json: { error: 'A SillyTavern backup ZIP is required.' } });
        });
        await boot(page, { firstRun: true, seen: false, multiUserAdmin: false });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await expect(shownPage(host).getByRole('button', { name: 'Import From SillyTavern' })).not.toContainText(WELCOME_COPY.importRow);

        await openImportPage(page);

        const current = shownPage(host);
        await expect(current.getByRole('textbox', { name: 'Folder Path' })).toHaveCount(0);
        await expect(current.getByRole('button', { name: 'Import Folder', exact: true })).toHaveCount(0);
        await expect(current).not.toContainText(WELCOME_COPY.importExplanation);
        await expect(current.getByRole('button', { name: 'Import Backup ZIP', exact: true })).toBeVisible();
        // The page says why the folder import is missing.
        await expect(current).toContainText('You\'re using a non-admin account, so you can\'t import a SillyTavern folder. Upload a backup ZIP instead. Sorry!');
        await expect(current.locator('[data-sb-copy-placeholder]')).toHaveCount(0);

        await current.locator('input[type="file"]').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('PK-not-a-real-zip') });
        await confirmImport(page);

        await expect(current.getByRole('status')).toHaveText('A SillyTavern backup ZIP is required.');
        expect(uploads).toHaveLength(1);
        await expect(current.getByRole('button', { name: 'Import Backup ZIP', exact: true })).toBeEnabled();
    });

    test('an admin account keeps the folder import', async ({ page }) => {
        await boot(page, { firstRun: true, seen: false, multiUserAdmin: true });
        const host = hosts(page);
        await expect(host).toBeVisible({ timeout: STARTUP_TIMEOUT });
        await expect(shownPage(host).getByRole('button', { name: 'Import From SillyTavern' })).toContainText(WELCOME_COPY.importRow);

        await openImportPage(page);

        const current = shownPage(host);
        await expect(current).toContainText(WELCOME_COPY.importExplanation);
        await expect(current.getByRole('textbox', { name: 'Folder Path' })).toBeVisible();
        await expect(current.getByRole('button', { name: 'Import Folder', exact: true })).toBeVisible();
        await expect(current.getByRole('button', { name: 'Import Backup ZIP', exact: true })).toBeVisible();
    });

    test('closes a reopened Welcome from its Close', async ({ page }) => {
        await boot(page, { seen: false });
        const host = await openImportPage(page);

        await shownPage(host).getByRole('button', { name: 'Close', exact: true }).click();

        await expect(hosts(page)).toHaveCount(0);
    });
});
