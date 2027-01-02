import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { REISEN_AVATAR, TEWI_AVATAR, withoutAssistantAccount } from '../../support/helpers/assistant-library.js';
import { installFixtureChats } from '../../support/helpers/fixture-chats.js';
import { applyHomeTestSettings } from '../../support/helpers/getting-started-state.js';
import { assertIsolatedServer } from '../../support/helpers/maintainer-server.js';
import { fetchBodyOrSkip } from '../../support/helpers/route-fetch.js';
import { sizeFreeTestFor } from '../../support/helpers/matrix.js';
import { contrastOf, decodeClip, GLYPH_CONTRAST } from '../../support/helpers/page-contrast.js';
import { OPENING_HOLD_MS } from '../../../public/scripts/sillybunny-home/greeting-art-opening.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';
import { openChatFromHome } from '../../support/app/chat.js';
import { inEngines } from '../../support/engines.js';

/**
 * The greeting picture of the bundled assistants, in the real app against the cards that the server seeded. Nothing
 * here stubs the library. The picture is a file in `public/img/sillybunny/`; a spec does not need it to be there,
 * because the figure is sized from the registry before the file loads, but a run that looks at the picture does.
 */
test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 120_000 });

const STARTUP_TIMEOUT = 30_000;
const REPLY = 'A stubbed reply.';
const ALT = 'Early one evening, Reisen waves from her low desk among stacks of paperwork, tea and a mortar of herbs, while Tewi\'s ear peeks round the door.';
const ALT_TEWI = 'Late at night, Tewi rests her chin on her hands at the desk beside a newspaper and carrots, while Reisen sleeps over her papers under a blanket.';
const ENLARGE = 'Enlarge Picture';
const HEIGHT_SHARE = 0.7;
const MIN_FILL = 0.75;
// The fit reads the overflow of the chat as whole pixels, so the picture can be up to a pixel smaller than the room.
const FIT_ROUNDING = 1.5;

const VIEWPORTS = [
    { name: 'desktop 1440x900', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone 390x844', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } },
];

const FIGURES = '#chat .sbGreetingArt';
const greetingOf = page => page.locator('#chat .mes[mesid="0"]');
const cardOf = (page, key) => page.locator(`#chat > .welcomePanel .sbHomeCard[data-sb-home-key="${key}"]`);
const CARD_AVATARS = { 'assistant-reisen': REISEN_AVATAR, 'assistant-tewi': TEWI_AVATAR };
const HOME_WAYS = {
    'Start New Chat': card => card.locator('.sbHomeFootButton').nth(0),
    'the card button': card => card.locator('.sbHomeCardOpen'),
    'Temporary Chat': card => card.locator('.sbHomeFootButton').nth(1),
};

inEngines(() => {
    test.beforeEach(({ baseURL }) => {
        assertIsolatedServer(baseURL, 'Greeting art');
    });

    /**
 * Starts the app on Home with the cards that the server seeded. Chats are saved for real, so a spec can read a saved
 * chat back, and the model is a stub that records what it is asked.
 * @param {import('@playwright/test').Page} page
 * @param {{ lastMode?: 'roleplay' | 'conversation', theme?: string, showTray?: boolean }} [options] `theme` is the name of a bundled theme to copy into the settings, as if the user had picked it.
 */
    async function boot(page, { lastMode = 'roleplay', theme = null, showTray = false } = {}) {
        const world = { generations: [], saves: [], pictures: [] };

        page.on('request', (request) => {
            const { pathname } = new URL(request.url());
            if (pathname.startsWith('/img/sillybunny/greeting-')) world.pictures.push(pathname);
        });

        await installFixtureChats(page);
        await page.route(/\/api\/chats\/save$/, async (route) => {
            const request = route.request();
            const buffer = request.postDataBuffer();
            const body = request.headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer;
            world.saves.push(body.toString());
            // The tests read the saved chat back from the server, so the save goes there on purpose: fallback() would hand it to the stub of bootApp().
            const sent = await fetchBodyOrSkip(route, response => response.body());
            if (!sent) return;
            await route.fulfill({ response: sent.response, body: sent.body });
        });
        await page.route('**/api/backends/chat-completions/generate', (route) => {
            world.generations.push(route.request().postDataJSON());
            return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: REPLY }, finish_reason: 'stop' }], model: 'qa-model' } });
        });

        await bootApp(page, {
            writes: 'stubbed',
            settings: (settings, answer) => {
                applyHomeTestSettings(settings);
                if (showTray) settings.extension_settings['guided-generations'] = { showActionButtonContainer: true };
                settings.accountStorage = { ...withoutAssistantAccount(settings.accountStorage), WelcomePage_LastMode: lastMode };
                if (theme) {
                    const { name, ...palette } = answer.themes.find(entry => entry.name === theme);
                    settings.power_user = { ...settings.power_user, ...palette, theme: name };
                }
            },
        });
        await expect(page.locator('#sheld')).toHaveAttribute('data-sb-home', 'on', { timeout: STARTUP_TIMEOUT });
        await expect(cardOf(page, 'assistant-reisen').locator('.sbHomeCardOpen')).toBeEnabled({ timeout: STARTUP_TIMEOUT });
        await page.evaluate(async () => {
            const { setOnlineStatus } = await import('/script.js');
            const { oai_settings } = await import('/scripts/openai.js');
            oai_settings.stream_openai = false;
            setOnlineStatus('Status check bypassed');
        });
        return world;
    }

    /**
 * Waits until nothing has been added to or removed from the chat for a while. Opening a chat prints it more than once, and
 * a test that goes on while it is printed again would hold an element that is about to be replaced.
 */
    const settleChat = page => page.evaluate(() => new Promise((resolve) => {
        const chat = document.getElementById('chat');
        const QUIET_MS = 800;
        let timer = setTimeout(done, QUIET_MS);
        const observer = new MutationObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(done, QUIET_MS);
        });
        observer.observe(chat, { childList: true });
        function done() {
            observer.disconnect();
            resolve();
        }
    }));

    /**
     * Waits until the focus steps that the chat loads started have run. The app moves the focus to the composer a debounce after each load
     * ends, and a chat that opens from Home loads twice, so the composer having the focus does not mean that the last step is over. The
     * timers of the page that have the same delay run in the order in which they were started, so a timer that is started now ends after those.
     */
    const waitForComposerFocusStep = page => page.evaluate(async () => {
        const { debounce_timeout } = await import('/scripts/constants.js');
        await new Promise(resolve => setTimeout(resolve, debounce_timeout.short));
    });

    /** Opens a chat from a card on Home and waits until that chat is loaded for good and shows its greeting. */
    async function openFromHome(page, key, way) {
        await openChatFromHome(page, HOME_WAYS[way](cardOf(page, key)), way === 'Temporary Chat' ? { temporary: true } : { avatar: CARD_AVATARS[key] });
        await expect(greetingOf(page)).toBeVisible({ timeout: STARTUP_TIMEOUT });
    }

    const waitForFrames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    /** Waits until the picture is above the greeting once, and stays once. */
    async function expectOneFigure(page, { assistant = 'reisen' } = {}) {
        await expect(page.locator(FIGURES)).toHaveCount(1, { timeout: STARTUP_TIMEOUT });
        await waitForFrames(page);
        await expect(page.locator(FIGURES)).toHaveCount(1);

        const figure = page.locator(FIGURES);
        await expect(figure).toHaveAttribute('data-sb-greeting-art', assistant);
        await expect(figure.locator('img')).toHaveAttribute('src', new RegExp(`^/img/sillybunny/greeting-${assistant}(@2x)?\\.webp$`));
        const position = await figure.evaluate((node) => {
            const message = node.closest('.mes');
            const text = message.querySelector('.mes_text');
            return {
                mesid: message.getAttribute('mesid'),
                insideText: Boolean(node.closest('.mes_text')),
                parent: node.parentElement.className,
                above: Boolean(node.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING),
            };
        });
        expect(position).toEqual({ mesid: '0', insideText: false, parent: 'mes_block', above: true });
    }

    /** The size of the enlarged picture and of the room it had, in CSS pixels. */
    const viewerRoom = viewer => viewer.evaluate((image) => {
        const body = image.closest('.sb-dialog__body');
        const style = getComputedStyle(body);
        return {
            column: body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
            boxHeight: window.innerHeight - 160,
            artWidth: Number(image.getAttribute('width')),
            artHeight: Number(image.getAttribute('height')),
            dpr: window.devicePixelRatio,
            width: image.getBoundingClientRect().width,
            src: image.getAttribute('src'),
            rendering: getComputedStyle(image).imageRendering,
        };
    });

    /** The size of the picture and of the room it had, in CSS pixels. */
    const measure = page => page.evaluate(() => {
        const figure = document.querySelector('#chat .sbGreetingArt');
        const image = figure.querySelector('img');
        const style = getComputedStyle(figure);
        const box = image.getBoundingClientRect();
        return {
            column: figure.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
            chatHeight: document.querySelector('#chat').clientHeight,
            // What the chat holds besides the picture, which is the height that a fitted picture has to leave room for.
            otherHeight: figure.closest('.mes').getBoundingClientRect().height - box.height,
            overflows: document.querySelector('#chat').scrollHeight > document.querySelector('#chat').clientHeight,
            touch: matchMedia('(pointer: coarse)').matches,
            width: box.width,
            height: box.height,
            artWidth: Number(image.getAttribute('width')),
            artHeight: Number(image.getAttribute('height')),
            dpr: window.devicePixelRatio,
            mode: figure.dataset.sbScale,
            step: figure.dataset.sbPixelStep,
            source: figure.dataset.sbSource,
            src: image.getAttribute('src'),
            rendering: getComputedStyle(image).imageRendering,
        };
    });

    /**
 * What the rule asks for in a room, worked out here from the rule and not from the page: the picture is fitted to the
 * column and 70% of the chat with its aspect kept; the largest whole step of that is drawn pixelated from the 1x file
 * when it fills at least 75% of the fitted width, and the fitted room is filled smoothly from the 2x file otherwise.
 */
    function ruleFor({ column, boxHeight, artWidth, artHeight, dpr }) {
        const fittedWidth = Math.min(column, (boxHeight * artWidth) / artHeight);
        const step = Math.floor((fittedWidth / artWidth) * dpr + 1e-9);
        const stepped = (artWidth * step) / dpr;
        return step >= 1 && stepped >= fittedWidth * MIN_FILL - 1e-6
            ? { mode: 'pixel', step, source: '1x', width: stepped, height: (artHeight * step) / dpr }
            : { mode: 'smooth', step: null, source: '2x', width: fittedWidth, height: (fittedWidth * artHeight) / artWidth };
    }

    /**
 * What the fit asks for in a room, worked out here and not from the page: the largest whole step of device pixels per
 * art pixel that fits the room, from the 1x file drawn pixelated, and only when none fits, the room filled smoothly
 * from the 2x file with the aspect kept.
 */
    function fitRuleFor({ column, boxHeight, artWidth, artHeight, dpr }) {
        const available = Math.min(column, (boxHeight * artWidth) / artHeight);
        for (let step = Math.max(1, Math.round(dpr)); step >= 1; step--) {
            const width = (artWidth * step) / dpr;
            if (width <= available + 0.01) return { mode: 'pixel', step, source: '1x', width, height: (artHeight * step) / dpr };
        }
        return { mode: 'smooth', step: null, source: '2x', width: available, height: (available * artHeight) / artWidth };
    }

    /**
 * Whether a measurement is what the rule asks for, down to the file that the picture shows. On a touch screen, a chat
 * that holds only the greeting may instead have the picture fitted to the room that its text leaves, with nothing
 * left to scroll.
 */
    function followsTheScale(m) {
        if (followsTheRule(m, m.chatHeight * HEIGHT_SHARE)) return true;
        // A height that is off by a pixel is off by the aspect ratio times that in the width, so the width has that much room.
        return m.touch && !m.overflows && followsTheRule(m, m.chatHeight - m.otherHeight - FIT_ROUNDING / 2, FIT_ROUNDING, fitRuleFor, (FIT_ROUNDING * m.artWidth) / m.artHeight);
    }

    function followsTheRule(m, boxHeight, slack = 0.51, rule_ = ruleFor, widthSlack = slack) {
        const rule = rule_({ ...m, boxHeight });
        const near = (actual, expected, limit = slack) => Math.abs(actual - expected) < limit;
        const file = rule.source === '2x' ? /@2x\.webp$/ : /greeting-[a-z]+\.webp$/;
        return m.mode === rule.mode && m.source === rule.source && m.step === (rule.step === null ? '' : String(rule.step))
        && m.rendering === (rule.mode === 'pixel' ? 'pixelated' : 'auto')
        && file.test(m.src) && near(m.width, rule.width, widthSlack) && near(m.height, rule.height);
    }

    const currentChat = page => page.evaluate(async () => (await import('/script.js')).getCurrentChatId());
    const savedChat = page => page.evaluate(async () => {
        const script = await import('/script.js');
        const character = script.characters[script.this_chid];
        const response = await fetch('/api/chats/get', {
            method: 'POST',
            headers: script.getRequestHeaders(),
            body: JSON.stringify({ ch_name: character.name, file_name: script.getCurrentChatId(), avatar_url: character.avatar }),
        });
        return response.json();
    });
    const reloadChat = page => page.evaluate(async () => (await import('/script.js')).reloadCurrentChat());

    async function sendMessage(page, text, expectedMessages) {
        await page.locator('#send_textarea').fill(text);
        await page.locator('#send_textarea').press('Enter');
        await expectReply(page, expectedMessages);
    }

    async function expectReply(page, expectedMessages) {
        await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat.length), { timeout: 30_000 }).toBe(expectedMessages);
        await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1)?.mes), { timeout: 30_000 }).toBe(REPLY);
        // The reply shows before its save ends, and the app answers a choice of another character with nothing until the generation has ended.
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isGenerating()), { timeout: 30_000 }).toBe(false);
    }

    for (const { name, options } of VIEWPORTS) {
        test.describe(`the greeting picture at ${name}`, () => {
            test.use(options);
            // Only the tests that read the size of the picture use `test`; the rest do not depend on the size.
            const sizeFreeTest = sizeFreeTestFor(test, options.viewport);

            for (const way of Object.keys(HOME_WAYS)) {
                sizeFreeTest(`shows once above the greeting of Reisen that ${way} opens, as a button named by its alt text`, async ({ page }) => {
                    await boot(page);
                    await openFromHome(page, 'assistant-reisen', way);

                    await expectOneFigure(page);
                    const open = page.locator(FIGURES).getByRole('button', { name: ENLARGE });
                    await expect(open).toBeVisible();
                    await expect(open).toHaveAttribute('aria-haspopup', 'dialog');
                    await expect(page.locator(`${FIGURES} img`)).toHaveAttribute('alt', ALT);
                    await expect(page.locator(`${FIGURES} img`)).not.toHaveAttribute('data-sb-copy-placeholder', /./);
                    await expect(page.locator(FIGURES).getByRole('img', { name: ALT })).toHaveCount(1);
                    await expect(page.locator(`${FIGURES} img`)).toHaveAttribute('decoding', 'async');
                });
            }

            sizeFreeTest('shows the picture of Tewi above her greeting', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-tewi', 'Start New Chat');

                await expectOneFigure(page, { assistant: 'tewi' });
                await expect(page.locator(`${FIGURES} img`)).toHaveAttribute('alt', ALT_TEWI);
                await expect(page.locator(FIGURES).getByRole('img', { name: ALT_TEWI })).toHaveCount(1);
            });

            test('is sized and drawn by the rule, from the one file that the rule needs', async ({ page, browserName }) => {
                const world = await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);

                const m = await measure(page);
                expect(followsTheScale(m), JSON.stringify(m)).toBe(true);
                expect(m.height).toBeLessThanOrEqual(m.chatHeight * HEIGHT_SHARE + 0.51);
                expect(m.width).toBeLessThanOrEqual(m.column + 0.51);
                // WebKit starts to fetch a file as soon as `src` is set, where Chromium and Firefox fetch only the last one set in the
                // same task, so after a fit WebKit has also asked for the 1x file that the page set for a moment before.
                const fetched = [...new Set(world.pictures)];
                expect(browserName === 'webkit' ? fetched.filter(file => file === m.src) : fetched).toEqual([m.src]);
            });

            test('has the control radius of the app at every size, and no frame of its own', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);

                const look = await page.evaluate(() => {
                    const open = document.querySelector('#chat .sbGreetingArtOpen');
                    const image = open.querySelector('img');
                    const edge = getComputedStyle(open, '::after');
                    return {
                        token: getComputedStyle(document.documentElement).getPropertyValue('--sb-radius-control').trim(),
                        openRadius: getComputedStyle(open).borderRadius,
                        openBorder: getComputedStyle(open).borderTopWidth,
                        openPadding: getComputedStyle(open).paddingTop,
                        imageRadius: getComputedStyle(image).borderRadius,
                        imageBorder: getComputedStyle(image).borderTopWidth,
                        imagePadding: getComputedStyle(image).paddingTop,
                        hairline: edge.boxShadow,
                    };
                });
                expect(look).toMatchObject({
                    token: '9px',
                    openRadius: '9px',
                    openBorder: '0px',
                    openPadding: '0px',
                    imageRadius: '0px',
                    imageBorder: '0px',
                    imagePadding: '0px',
                });
                expect(look.hairline).toMatch(/ 0px 0px 0px 1px inset$/);
            });

            test('keeps its place and its size through a reload of the chat, an edit of the greeting, and a swipe away and back', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);
                const before = await measure(page);

                await reloadChat(page);
                await expect(greetingOf(page)).toBeVisible();
                await expectOneFigure(page);
                expect(await measure(page)).toEqual(before);

                const message = greetingOf(page);
                await message.hover();
                await message.locator('.mes_edit').click();
                await message.locator('textarea.edit_textarea').fill('An edited greeting.');
                await expect(page.locator(FIGURES)).toHaveCount(1);
                await waitForFrames(page);
                expect(await measure(page), 'the picture stays still while the editor is open').toMatchObject({ width: before.width, height: before.height });
                await message.locator('.mes_edit_done').click();
                await expect(message.locator('.mes_text')).toContainText('An edited greeting.');
                await expectOneFigure(page);
                await expect.poll(async () => followsTheScale(await measure(page)), { timeout: 10_000, message: 'the picture has the size for the edited text' }).toBe(true);

                await message.hover();
                await message.locator('.swipe_right').click();
                await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat[0].mes), { timeout: 30_000 }).toBe(REPLY);
                await expect(page.locator('#send_but')).toBeVisible();
                await expect(page.locator(FIGURES)).toHaveCount(0);
                expect(await page.evaluate(() => window.SillyTavern.getContext().chat[0].swipe_id)).toBe(1);
                await message.hover();
                await message.locator('.swipe_left').click();
                await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat[0].swipe_id)).toBe(0);
                await expectOneFigure(page);
                await expect(message.locator('.mes_text')).toContainText('An edited greeting.');
            });

            sizeFreeTest('comes back when the chat is opened again after the page reloads', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);
                const saved = page.waitForResponse(response => /\/api\/chats\/save$/.test(response.url()) && response.ok());
                await sendMessage(page, 'Hello there', 3);
                const file = await currentChat(page);
                await saved;

                await reloadApp(page);
                await page.evaluate(async (chatFile) => {
                    const script = await import('/script.js');
                    const id = script.characters.findIndex(character => character.avatar === 'default_AssistantReisen.png');
                    await script.selectCharacterById(id, { switchMenu: false });
                    await script.openCharacterChat(chatFile);
                }, file);

                await expect(greetingOf(page)).toBeVisible({ timeout: STARTUP_TIMEOUT });
                await expectOneFigure(page);
                await expect(page.locator('#chat .mes')).toHaveCount(3);
            });

            sizeFreeTest('is on no later message, not in a chat of another character, and not left behind when the character changes', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);

                await sendMessage(page, 'Hello there', 3);
                await expect(page.locator('#chat .mes')).toHaveCount(3);
                await expect(page.locator(FIGURES)).toHaveCount(1);
                for (const id of [1, 2]) {
                    await expect(page.locator(`#chat .mes[mesid="${id}"] .sbGreetingArt`)).toHaveCount(0);
                }

                await page.evaluate(async () => {
                    const script = await import('/script.js');
                    const id = script.characters.findIndex(character => character.avatar === 'default_Seraphina.png');
                    await script.selectCharacterById(id, { switchMenu: false });
                });
                await expect(greetingOf(page)).toBeVisible({ timeout: STARTUP_TIMEOUT });
                await expect(greetingOf(page).locator('.name_text')).toHaveText('Seraphina');
                await waitForFrames(page);
                await expect(page.locator(FIGURES)).toHaveCount(0);

                await page.evaluate(async () => {
                    const script = await import('/script.js');
                    const id = script.characters.findIndex(character => character.avatar === 'default_AssistantTewi.png');
                    await script.selectCharacterById(id, { switchMenu: false });
                });
                await expectOneFigure(page, { assistant: 'tewi' });
            });

            sizeFreeTest('is not shown in Conversation', async ({ page }) => {
                await boot(page, { lastMode: 'conversation' });
                await cardOf(page, 'assistant-reisen').locator('.sbHomeFootButton').nth(0).click();

                await expect(page.locator('#sheld')).toHaveAttribute('data-sb-conversation-mode', 'on', { timeout: STARTUP_TIMEOUT });
                await waitForFrames(page);
                await expect(page.locator(FIGURES)).toHaveCount(0);
                await expect(page.locator('#sheld .sbGreetingArt')).toHaveCount(0);
            });

            sizeFreeTest('goes in Conversation over the same chat, and comes back when the app returns to Roleplay', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);

                await page.locator('#sb-mode-toggle').click();
                await page.getByRole('menuitemradio', { name: /Conversation/ }).click();
                await expect(page.locator('#sheld')).toHaveAttribute('data-sb-conversation-mode', 'on', { timeout: STARTUP_TIMEOUT });
                await expect(page.locator(FIGURES)).toHaveCount(0);

                await page.locator('#sb-mode-toggle').click();
                await page.getByRole('menuitemradio', { name: /Roleplay/ }).click();
                await expect(page.locator('#sheld')).not.toHaveAttribute('data-sb-conversation-mode', 'on');
                await expectOneFigure(page);
            });

            sizeFreeTest('never reaches the model, and never reaches the chat file', async ({ page }) => {
                const world = await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);
                const greeting = await page.evaluate(() => window.SillyTavern.getContext().chat[0]);

                const chatSaved = page.waitForResponse(response => /\/api\/chats\/save$/.test(response.url()) && response.ok());
                await sendMessage(page, 'Hello there', 3);
                await chatSaved;

                expect(world.generations).toHaveLength(1);
                const request = JSON.stringify(world.generations[0]);
                expect(request).not.toContain('greeting-');
                expect(request).not.toContain('sillybunny/');
                expect(request).toContain('I will be your SillyBunny assistant');
                for (const message of world.generations[0].messages) {
                    const types = [message.content].flat().map(part => part?.type ?? 'text');
                    expect(types, JSON.stringify(message)).not.toContain('image_url');
                    expect(types).not.toContain('image');
                }

                const [, saved] = await savedChat(page);
                expect(saved.mes).toBe(greeting.mes);
                expect(saved.extra ?? {}).toEqual(greeting.extra ?? {});
                expect(JSON.stringify(await savedChat(page))).not.toContain('greeting-');
                expect(world.saves.length).toBeGreaterThan(0);
                expect(world.saves.join('')).not.toContain('greeting-');
            });

            test('opens larger by mouse and by keyboard, and closes by mouse and by keyboard', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);
                const open = page.locator(FIGURES).getByRole('button', { name: ENLARGE });
                const viewer = page.locator('dialog.sb-dialog-host:not([closing]) .sbGreetingArtLarge');

                await open.click();
                await expect(viewer).toBeVisible();
                await expect(viewer).toHaveAttribute('alt', ALT);
                const dialog = page.locator('dialog.sb-dialog-host:not([closing])');
                const title = dialog.getByRole('heading', { name: 'Reisen' });
                await expect(title).toBeVisible();
                await expect(title).not.toHaveAttribute('data-sb-copy-slot', /./);
                const room = await viewerRoom(viewer);
                const rule = ruleFor(room);
                expect(room.src).toMatch(rule.source === '2x' ? /@2x\.webp$/ : /greeting-reisen\.webp$/);
                expect(room.rendering).toBe(rule.mode === 'pixel' ? 'pixelated' : 'auto');
                expect(Math.abs(room.width - rule.width)).toBeLessThan(0.51);
                await page.locator('dialog.sb-dialog-host:not([closing])').getByRole('button', { name: /close/i }).click();
                await expect(viewer).toHaveCount(0);
                await expect(open).toBeFocused();

                await page.keyboard.press('Enter');
                await expect(viewer).toBeVisible();
                await page.keyboard.press('Escape');
                await expect(viewer).toHaveCount(0);
                await expect(open).toBeFocused();

                await page.keyboard.press('Space');
                await expect(viewer).toBeVisible();
                await page.keyboard.press('Escape');
                await expect(viewer).toHaveCount(0);
            });

            test('keeps the focus on the picture button when the delayed autofocus of a chat load comes after it', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);
                // A chat that loads once more ends in the autofocus of the message box, 200 ms later. Focus lands on the
                // button in between, as when the viewer closes and returns the focus to it.
                await page.evaluate(async () => {
                    const { getChat } = await import('/script.js');
                    await getChat();
                    document.activeElement?.blur();
                    document.querySelector('#chat .sbGreetingArt .sbGreetingArtOpen').focus();
                });
                await page.waitForTimeout(600);
                await expect(page.locator(`${FIGURES} .sbGreetingArtOpen`)).toBeFocused();
            });

            test('sizes the enlarged picture again when the window is resized while it is open', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);
                const viewer = page.locator('dialog.sb-dialog-host:not([closing]) .sbGreetingArtLarge');
                await page.locator(`${FIGURES} .sbGreetingArtOpen`).click();
                await expect(viewer).toBeVisible();
                const before = await viewerRoom(viewer);

                // Only the height changes, because the width of the window is what the CSS of the picture follows by itself.
                await page.setViewportSize({ width: page.viewportSize().width, height: 320 });
                await expect.poll(async () => {
                    const room = await viewerRoom(viewer);
                    return Math.abs(room.width - ruleFor(room).width) < 0.51 && room.width !== before.width;
                }, { timeout: 10_000 }).toBe(true);
            });

            sizeFreeTest('is reached by the Tab key and shows the focus ring of the app when it is', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);
                const open = page.locator(`${FIGURES} .sbGreetingArtOpen`);
                await page.evaluate(() => document.activeElement?.blur());

                const ring = () => open.evaluate(node => getComputedStyle(node, '::after').boxShadow);
                const hairline = await ring();
                // The app focuses the composer a debounce after each load of the chat. A step that comes between the focus and the Tab
                // would send the Tab on from the composer, and not from the control before the picture.
                await waitForComposerFocusStep(page);
                await open.evaluate((node) => {
                    const tabbable = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
                        .filter(element => element.tabIndex >= 0 && !element.disabled && element.checkVisibility());
                    tabbable[tabbable.indexOf(node) - 1].focus();
                });
                await page.keyboard.press('Tab');
                await expect(open).toBeFocused();
                const focused = await ring();
                expect(focused).not.toBe(hairline);
                expect(focused).toMatch(/inset/);
                expect(focused).toMatch(/0px 0px 0px 2px/);
            });
        });
    }

    test.describe('the size of the picture follows its room', () => {
        test.use({ viewport: { width: 1800, height: 1100 } });

        test('is chosen again when the window is resized, and the file follows the rule', async ({ page }) => {
            const world = await boot(page);
            await openFromHome(page, 'assistant-reisen', 'Start New Chat');
            await expectOneFigure(page);
            const wide = await measure(page);
            expect(followsTheScale(wide), JSON.stringify(wide)).toBe(true);
            expect(wide).toMatchObject({ mode: 'pixel', source: '1x', step: '1' });
            expect([...new Set(world.pictures)]).toEqual([wide.src]);

            await page.setViewportSize({ width: 1440, height: 900 });
            await expect.poll(async () => followsTheScale(await measure(page)), { timeout: 10_000 }).toBe(true);
            const laptop = await measure(page);
            expect(laptop).toMatchObject({ mode: 'smooth', source: '2x', rendering: 'auto' });
            expect(laptop.src).toMatch(/@2x\.webp$/);
            expect(laptop.chatHeight).toBeLessThan(wide.chatHeight);
            expect(laptop.width).toBeLessThanOrEqual(laptop.column + 0.51);

            await page.setViewportSize({ width: 700, height: 420 });
            await expect.poll(async () => followsTheScale(await measure(page)), { timeout: 10_000 }).toBe(true);
            const small = await measure(page);
            expect(small.height).toBeLessThanOrEqual(small.chatHeight * HEIGHT_SHARE + 0.51);

            await page.setViewportSize({ width: 1800, height: 1100 });
            await expect.poll(async () => followsTheScale(await measure(page)), { timeout: 10_000 }).toBe(true);
            expect(await measure(page)).toEqual(wide);
            expect([...new Set(world.pictures)].sort()).toEqual([wide.src, laptop.src].sort());
        });

        test('keeps its size when only the height of the chat changes, as it does when a person types', async ({ page }) => {
            await boot(page);
            await openFromHome(page, 'assistant-reisen', 'Start New Chat');
            await expectOneFigure(page);
            const before = await measure(page);
            const settled = { width: before.width, height: before.height, mode: before.mode, src: before.src };

            await page.locator('#send_textarea').fill(Array.from({ length: 12 }, (_, line) => `Line ${line}`).join('\n'));
            await expect.poll(async () => (await measure(page)).chatHeight, { timeout: 10_000 }).toBeLessThan(before.chatHeight);
            expect(await measure(page)).toMatchObject(settled);

            await page.locator('#send_textarea').fill('');
            await page.setViewportSize({ width: 1800, height: 800 });
            await expect.poll(async () => (await measure(page)).chatHeight, { timeout: 10_000 }).toBeLessThan(before.chatHeight);
            expect(await measure(page)).toMatchObject(settled);
        });

        // The query for a fractional ratio can be one that never reports a change, so the window's own resize has to do it.
        // Firefox and WebKit have no Chrome DevTools Protocol session, and the test changes the pixel ratio through one.
        test('is chosen again on a window resize when the pixel ratio changed and its media query said nothing', { tag: ['@no-firefox', '@no-webkit'] }, async ({ page }) => {
            await page.addInitScript(() => {
                const original = window.matchMedia.bind(window);
                window.matchMedia = query => (/resolution/.test(query)
                    ? { matches: false, media: query, addEventListener() {}, removeEventListener() {} }
                    : original(query));
            });
            await boot(page);
            await openFromHome(page, 'assistant-reisen', 'Start New Chat');
            await expectOneFigure(page);
            const initial = await measure(page);
            expect(initial).toMatchObject({ mode: 'pixel', step: '1' });

            const session = await page.context().newCDPSession(page);
            await session.send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1100, deviceScaleFactor: 2, mobile: false });
            await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(2);
            await page.evaluate(() => window.dispatchEvent(new Event('resize')));

            await expect.poll(async () => followsTheScale(await measure(page)), { timeout: 10_000 }).toBe(true);
            expect(Number((await measure(page)).step)).toBeGreaterThan(Number(initial.step));
        });

        // Emulating a pixel ratio does not make Chromium report that the resolution query changed unless the window also
        // changes size, which is what moving a window to another screen does not do. The spec changes the ratio by emulation
        // and reports the change itself, on the lists that the page asked for, so what it proves is how the page answers.
        test('is chosen again when the pixel ratio changes, and keeps listening for the next change', { tag: ['@no-firefox', '@no-webkit'] }, async ({ page }) => {
            await page.addInitScript(() => {
                const original = window.matchMedia.bind(window);
                window.qaResolutionLists = [];
                window.matchMedia = (query) => {
                    const list = original(query);
                    if (/resolution/.test(query)) window.qaResolutionLists.push(list);
                    return list;
                };
            });
            await boot(page);
            await openFromHome(page, 'assistant-reisen', 'Start New Chat');
            await expectOneFigure(page);
            const initial = await measure(page);
            expect(initial).toMatchObject({ mode: 'pixel', step: '1' });
            const session = await page.context().newCDPSession(page);

            for (const deviceScaleFactor of [2, 3]) {
                const listsBefore = await page.evaluate(() => window.qaResolutionLists.length);
                await session.send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1100, deviceScaleFactor, mobile: false });
                await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(deviceScaleFactor);
                await page.evaluate(() => {
                    for (const list of [...window.qaResolutionLists]) list.dispatchEvent(new MediaQueryListEvent('change', { media: list.media, matches: false }));
                });

                await expect.poll(async () => followsTheScale(await measure(page)), { timeout: 10_000 }).toBe(true);
                const m = await measure(page);
                expect(Number(m.step), `at ${deviceScaleFactor} device pixels per CSS pixel`).toBeGreaterThan(Number(initial.step));
                expect(await page.evaluate(() => window.qaResolutionLists.length), 'listens for the ratio it has now').toBeGreaterThan(listsBefore);
            }
        });

        test('fills the small chat of Visual Novel mode smoothly from the 2x file', async ({ page }) => {
            await page.setViewportSize({ width: 1440, height: 900 });
            await boot(page);
            await openFromHome(page, 'assistant-reisen', 'Start New Chat');
            await expectOneFigure(page);
            await page.evaluate(() => {
                const toggle = document.querySelector('#waifuMode');
                toggle.checked = true;
                toggle.dispatchEvent(new Event('change', { bubbles: true }));
            });
            await expect(page.locator('body')).toHaveClass(/waifuMode/);

            await expect.poll(async () => followsTheScale(await measure(page)), { timeout: 10_000 }).toBe(true);
            const m = await measure(page);
            expect(m.chatHeight).toBeLessThan(300);
            expect(m).toMatchObject({ mode: 'smooth', source: '2x', rendering: 'auto' });
            expect(m.src).toMatch(/@2x\.webp$/);
            expect(m.height).toBeLessThanOrEqual(m.chatHeight * HEIGHT_SHARE + 0.51);
        });
    });

    /** Where `#chat` is scrolled, and whether the top of the greeting can be seen. */
    const viewOf = page => page.evaluate(async () => {
        const chat = document.getElementById('chat');
        const box = chat.getBoundingClientRect();
        const rectOf = selector => chat.querySelector(selector)?.getBoundingClientRect();
        const name = rectOf('.mes[mesid="0"] .ch_name');
        const picture = rectOf('.sbGreetingArt');
        return {
            top: chat.scrollTop,
            max: chat.scrollHeight - chat.clientHeight,
            nameRowInView: Boolean(name) && name.top >= box.top && name.bottom <= box.bottom,
            pictureTopInView: Boolean(picture) && picture.top >= box.top && picture.top < box.bottom,
            holding: (await import('/scripts/sillybunny-home/greeting-art-opening.js')).shouldHoldChatAtTop(),
            sinceWatch: performance.now() - (window.qaWatch?.start ?? 0),
        };
    });
    const isAtBottom = view => view.max > 0 && Math.abs(view.max - view.top) <= 2;

    /**
 * Records the scroll position of every frame in which the chat holds only its greeting, from the moment it is called.
 * Starting a new chat first shows the last chat of the character for a moment, and that one is no concern of the hold.
 */
    const watchFrames = page => page.evaluate(() => {
        const watch = { start: performance.now(), painted: [] };
        window.qaWatch = watch;
        const chat = document.getElementById('chat');
        const record = () => {
            if (chat.querySelector('.mes') && window.SillyTavern.getContext().chat.length === 1) watch.painted.push(chat.scrollTop);
            requestAnimationFrame(record);
        };
        requestAnimationFrame(record);
    });

    /** The hold ends a full hold time after the last sign that the chat is opening, and the app's late scrolls come before that. */
    async function waitUntilHoldIsOver(page) {
        await expect.poll(async () => (await viewOf(page)).sinceWatch, { timeout: 15_000 }).toBeGreaterThan(OPENING_HOLD_MS + 500);
        await expect.poll(async () => (await viewOf(page)).holding, { timeout: 15_000 }).toBe(false);
    }

    /**
     * Sends a message in the same task in which the app reports that the hold is on, and returns what the chat showed then. The hold
     * runs for a fixed time from the moment the picture is in place, and a chat that opens from Home gets to that moment after a load
     * time that depends on the speed of the page, so a test cannot send from outside the page inside a time that it knows. The send
     * is a script click: a click by Playwright is a person at work, and that ends the hold.
     */
    const sendWhileHeld = (page, text) => page.evaluate(async (message) => {
        const { shouldHoldChatAtTop } = await import('/scripts/sillybunny-home/greeting-art-opening.js');
        const composer = document.getElementById('send_textarea');
        const held = { top: document.getElementById('chat').scrollTop, holding: shouldHoldChatAtTop() };
        composer.value = message;
        composer.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('send_but').click();
        return held;
    }, text);

    /** Opens a chat from Home with the frames watched, and waits for the picture. */
    async function openWatched(page, way = 'Start New Chat') {
        await boot(page);
        await watchFrames(page);
        await openFromHome(page, 'assistant-reisen', way);
        await expectOneFigure(page);
    }

    test.describe('a chat that holds only the greeting, on desktop 1440x900', () => {
        test.use({ viewport: { width: 1440, height: 900 } });

        for (const way of ['Start New Chat', 'Temporary Chat']) {
            test(`opens at its top when ${way} opens it, and no frame is painted anywhere else`, async ({ page }) => {
                await openWatched(page, way);

                const opened = await viewOf(page);
                expect(opened.max, 'the greeting has to overflow, or there is nothing to hold').toBeGreaterThan(0);
                expect(opened).toMatchObject({ top: 0, nameRowInView: true, pictureTopInView: true });

                await waitUntilHoldIsOver(page);
                expect(await viewOf(page)).toMatchObject({ top: 0, nameRowInView: true, pictureTopInView: true, holding: false });
                const painted = await page.evaluate(() => window.qaWatch.painted);
                expect(painted.length).toBeGreaterThan(30);
                expect([...new Set(painted)]).toEqual([0]);
            });
        }

        test('goes to the bottom as usual when a message is sent while the chat is still held', async ({ page }) => {
            await boot(page);
            await watchFrames(page);
            await openFromHome(page, 'assistant-reisen', 'Start New Chat');
            expect(await sendWhileHeld(page, 'Hello there'), 'the message has to be sent while the app reports the hold').toEqual({ top: 0, holding: true });
            await expectReply(page, 3);
            await expect.poll(async () => isAtBottom(await viewOf(page)), { timeout: 10_000 }).toBe(true);
            await waitUntilHoldIsOver(page);
            expect(isAtBottom(await viewOf(page))).toBe(true);
        });

        test('goes to the bottom as usual when a message is sent after the hold', async ({ page }) => {
            await openWatched(page);
            await waitUntilHoldIsOver(page);

            await sendMessage(page, 'Hello there', 3);
            await expect.poll(async () => isAtBottom(await viewOf(page)), { timeout: 10_000 }).toBe(true);
        });

        test('opens at the bottom when the chat holds more than the greeting', async ({ page }) => {
            await openWatched(page);
            const saved = page.waitForResponse(response => /\/api\/chats\/save$/.test(response.url()) && response.ok());
            await sendMessage(page, 'Hello there', 3);
            const file = await currentChat(page);
            await saved;

            await reloadApp(page);
            await page.evaluate(async (chatFile) => {
                const script = await import('/script.js');
                const id = script.characters.findIndex(character => character.avatar === 'default_AssistantReisen.png');
                await script.selectCharacterById(id, { switchMenu: false });
                await script.openCharacterChat(chatFile);
            }, file);
            await expect(greetingOf(page)).toBeVisible({ timeout: STARTUP_TIMEOUT });
            await expect(page.locator('#chat .mes')).toHaveCount(3);
            await settleChat(page);

            await expect.poll(async () => isAtBottom(await viewOf(page)), { timeout: 10_000 }).toBe(true);
            expect((await viewOf(page)).holding).toBe(false);
        });

        for (const [gesture, scrollBy] of [
            ['wheel', async page => page.mouse.wheel(0, 120)],
            ['key', async page => page.keyboard.press('PageDown')],
        ]) {
            test(`stays where a person has scrolled it with the ${gesture}`, async ({ page }) => {
                await openWatched(page);
                expect((await viewOf(page)).holding).toBe(true);
                // The app focuses the composer a moment after each load of a chat, and a script blur does not keep it away. A key that reaches
                // the composer scrolls nothing. The picture's button is the one control in the chat that this focus step leaves alone.
                await page.locator(`${FIGURES} .sbGreetingArtOpen`).focus();
                await page.mouse.move(720, 450);

                await scrollBy(page);
                await expect.poll(async () => (await viewOf(page)).top, { timeout: 10_000 }).toBeGreaterThan(0);
                await waitUntilHoldIsOver(page);
                const scrolled = await viewOf(page);
                expect(scrolled.holding).toBe(false);
                expect(scrolled.top).toBeGreaterThan(0);
                await expect.poll(async () => (await viewOf(page)).top, { timeout: 5_000 }).toBe(scrolled.top);
            });
        }

        for (const [way, press] of [
            ['mouse', async button => button.click()],
            ['keyboard', async (button, page) => {
                // A focus step that runs between the focus and the key would send the Enter to the composer.
                await waitForComposerFocusStep(page);
                await button.focus();
                await page.keyboard.press('Enter');
            }],
        ]) {
            test(`ends the hold and goes to the bottom when the Go to bottom button is used by ${way}`, async ({ page }) => {
                await openWatched(page);
                expect(await viewOf(page)).toMatchObject({ top: 0, holding: true });

                await press(page.getByRole('button', { name: 'Go to bottom of chat' }), page);
                await expect.poll(async () => isAtBottom(await viewOf(page)), { timeout: 10_000 }).toBe(true);
                await expect.poll(async () => (await viewOf(page)).holding, { timeout: 10_000 }).toBe(false);
            });
        }

        test('does not take the chat back to the top when it is printed again later', async ({ page }) => {
            await openWatched(page);
            await waitUntilHoldIsOver(page);

            await page.evaluate(async () => {
                const chat = document.getElementById('chat');
                chat.scrollTop = chat.scrollHeight;
                await (await import('/script.js')).printMessages();
            });
            await expect(page.locator(FIGURES)).toHaveCount(1);
            await settleChat(page);
            await expect.poll(async () => isAtBottom(await viewOf(page)), { timeout: 10_000 }).toBe(true);
            expect((await viewOf(page)).holding).toBe(false);
        });

        test.describe('in a window tall enough for the whole greeting', () => {
            test.use({ viewport: { width: 1440, height: 1800 } });

            test('has nothing to hold', async ({ page }) => {
                await openWatched(page);

                expect(await viewOf(page)).toMatchObject({ top: 0, max: 0, holding: false });
            });
        });
    });

    test.describe('a chat that holds only the greeting, on a phone', () => {
        test.use(VIEWPORTS[1].options);

        test('is shown whole as it was, with nothing held', async ({ page }) => {
            await openWatched(page);
            expect(await viewOf(page)).toMatchObject({ top: 0, max: 0, nameRowInView: true, pictureTopInView: true, holding: false });

            await waitUntilHoldIsOver(page);
            expect(await viewOf(page)).toMatchObject({ top: 0, max: 0, holding: false });
        });
    });

    test.describe('the picture of a chat that holds only the greeting, on a phone, follows the composer and not the keyboard', () => {
        // The fit must have work in both states: Reisen's greeting overflows the chat while the picture has its normal
        // size, and it still fits with the tray open and the picture at the smallest share that the fit allows
        // (`GREETING_ART_MIN_FIT`). At 390x844 the open tray leaves too little room for her greeting. A change to the
        // length of her greeting can need another height.
        const PHONE = { ...VIEWPORTS[1].options.viewport, height: 880 };
        test.use({ ...VIEWPORTS[1].options, viewport: PHONE });

        test('is fitted again when the tray opens, and keeps its size while the keyboard is up', async ({ page }) => {
            await boot(page, { showTray: true });
            await openFromHome(page, 'assistant-reisen', 'Start New Chat');
            await expectOneFigure(page);
            await expect.poll(async () => (await measure(page)).overflows, { timeout: 10_000 }).toBe(false);
            const closed = await measure(page);

            const toggle = page.locator('.sb-bottom-chat-tray-toggle');
            await toggle.click();
            await expect.poll(async () => (await measure(page)).height, { timeout: 10_000 }).toBeLessThan(closed.height);
            await expect.poll(async () => (await measure(page)).overflows, { timeout: 10_000 }).toBe(false);
            const open = await measure(page);
            expect(followsTheScale(open), JSON.stringify(open)).toBe(true);
            // The fit reads the overflow of the chat as whole pixels, and Firefox lands up to a pixel from the size it had before the tray opened.
            const closedAgain = async () => {
                const now = await measure(page);
                return now.mode === closed.mode && now.src === closed.src && Math.abs(now.height - closed.height) < FIT_ROUNDING && Math.abs(now.width - closed.width) < (FIT_ROUNDING * closed.artWidth) / closed.artHeight;
            };
            await toggle.click();
            await expect.poll(closedAgain, { timeout: 10_000, message: `the picture comes back to ${JSON.stringify(closed)}` }).toBe(true);

            // A soft keyboard takes the height from the window, which Chromium reports as a smaller viewport.
            await page.locator('#send_textarea').focus();
            await page.setViewportSize({ width: PHONE.width, height: PHONE.height - 300 });
            await expect.poll(async () => (await measure(page)).chatHeight, { timeout: 10_000 }).toBeLessThan(closed.chatHeight - 200);
            await waitForFrames(page);
            expect(await closedAgain(), `the picture keeps ${JSON.stringify(closed)}`).toBe(true);

            await page.setViewportSize(PHONE);
            await page.locator('#send_textarea').blur();
            await expect.poll(async () => (await measure(page)).chatHeight, { timeout: 10_000 }).toBe(closed.chatHeight);
            expect(await closedAgain(), `the picture keeps ${JSON.stringify(closed)}`).toBe(true);
        });
    });

    test.describe('the greeting picture in a theme and a colour mode of its own', () => {
        test.use({ viewport: { width: 1440, height: 900 } });

        test('in Libadwaita Light is sized by the rule, keeps its hairline, and has an edge that stands out from the chat at 3:1', async ({ page }) => {
            await boot(page, { theme: 'Libadwaita Light' });
            expect(await page.evaluate(() => window.SillyTavern.getContext().powerUserSettings.theme)).toBe('Libadwaita Light');
            await openFromHome(page, 'assistant-reisen', 'Start New Chat');
            await expectOneFigure(page);

            const m = await measure(page);
            expect(followsTheScale(m), JSON.stringify(m)).toBe(true);
            const hairline = await page.locator(`${FIGURES} .sbGreetingArtOpen`).evaluate((open) => {
                const edge = getComputedStyle(open, '::after').boxShadow;
                return { edge, text: getComputedStyle(document.body).color };
            });
            expect(hairline.edge, 'the hairline').toMatch(/ 0px 0px 0px 1px inset$/);
            expect(hairline.text, 'a light theme has dark text, so the hairline is a dark one').not.toBe('rgb(255, 255, 255)');

            const box = await page.locator(`${FIGURES} .sbGreetingArtOpen`).evaluate((open) => {
                open.scrollIntoView({ block: 'center' });
                const { left, top, width, height } = open.getBoundingClientRect();
                return { left, top, width, height };
            });
            const y = Math.round(box.top + box.height / 2);
            const left = Math.round(box.left);
            const pixel = await decodeClip(page, { x: left - 6, y: y - 1, width: 16, height: 3 });
            expect(contrastOf(pixel(left, y), pixel(left - 4, y)), 'the edge of the picture against the chat beside it').toBeGreaterThanOrEqual(GLYPH_CONTRAST);
        });

        test.describe('in forced colours', () => {
            test.use({ forcedColors: 'active' });

            test('the picture keeps an edge that the palette does not drop', async ({ page, browserName }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);

                const edge = await page.locator(`${FIGURES} .sbGreetingArtOpen`).evaluate((open) => {
                    const own = getComputedStyle(open);
                    const after = getComputedStyle(open, '::after');
                    const drawn = style => ({
                        outline: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
                        border: style.borderTopStyle !== 'none' && parseFloat(style.borderTopWidth) > 0,
                    });
                    return { own: drawn(own), after: drawn(after), shadow: after.boxShadow };
                });

                // WebKit matches the query without applying the palette, so it keeps the shadow that forced colours remove elsewhere.
                // eslint-disable-next-line playwright/no-conditional-in-test, playwright/no-conditional-expect
                if (browserName !== 'webkit') expect(edge.shadow, 'forced colours remove the shadow').toBe('none');
                expect(Object.values(edge.own).concat(Object.values(edge.after)), 'an outline or a border of the button or its edge layer').toContain(true);
            });

            test('shows its focus as a heavier edge in another system colour, because the ring is a shadow', async ({ page }) => {
                await boot(page);
                await openFromHome(page, 'assistant-reisen', 'Start New Chat');
                await expectOneFigure(page);
                const open = page.locator(`${FIGURES} .sbGreetingArtOpen`);
                await page.evaluate(() => document.activeElement?.blur());
                const edgeOf = () => open.evaluate((node) => {
                    const style = getComputedStyle(node, '::after');
                    return { width: style.borderTopWidth, style: style.borderTopStyle, color: style.borderTopColor };
                });
                const resting = await edgeOf();

                // The app focuses the composer a debounce after each load of the chat. A step that comes between the focus and the Tab
                // would send the Tab on from the composer, and not from the control before the picture.
                await waitForComposerFocusStep(page);
                await open.evaluate((node) => {
                    const tabbable = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
                        .filter(element => element.tabIndex >= 0 && !element.disabled && element.checkVisibility());
                    tabbable[tabbable.indexOf(node) - 1].focus();
                });
                await page.keyboard.press('Tab');
                await expect(open).toBeFocused();
                const focused = await edgeOf();

                expect(resting.width).toBe('1px');
                expect(focused.width).toBe('2px');
                expect(focused.style).toBe('solid');
                expect(focused.color, 'the focus edge is not the colour of the resting edge').not.toBe(resting.color);
            });
        });
    });
});
