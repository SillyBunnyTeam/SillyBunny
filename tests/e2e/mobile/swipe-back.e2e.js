import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { EXCLUDED_FROM, inEngines } from '../../support/engines.js';
import { bootConversationPage, getCharacterAvatars, openConversationList } from '../../support/helpers/conversation-list-steps.js';
import { alternatingMessages, seedConversation } from '../../support/helpers/conversation-seed.js';

/* eslint-disable playwright/no-wait-for-timeout -- A touch is a timed gesture, and "nothing happens" can only be shown by waiting. */
/* eslint-disable playwright/no-standalone-expect -- The surfaces are opened by steps that each test calls. */

// Swipe back: a finger that moves to the right on a page with a Back button goes back, and nothing else does.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
test.describe.configure({ timeout: 120_000 });

const PAGES = {
    left: ['connections', 'sampling', 'prompting', 'editor', 'context', 'agents'],
    right: ['appearance', 'backgrounds', 'interface', 'bars', 'chat-style', 'messages', 'replies', 'characters-prompts', 'extensions', 'data-security', 'thumbnails', 'server', 'logs'],
    characters: ['characters', 'groups', 'editor', 'world-info', 'persona', 'import'],
};

/** Starts the app with `start`, and waits until it has loaded the swipe by itself, which it does when it is idle. */
async function bootWith(page, start) {
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await start();
    await expect.poll(() => requests.some(url => url.includes('/scripts/sillybunny-swipe-back.js')), { timeout: 30_000 }).toBe(true);
    // The module graph is complete once this import of the same module ends.
    await page.evaluate(() => import('/scripts/sillybunny-swipe-back.js').then(() => undefined));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => document.body.classList.remove('reduced-motion'));
}

const boot = page => bootWith(page, () => bootApp(page, { writes: 'stubbed' }));

/** What the phone's own Back does. */
const pressBack = page => page.evaluate(() => window.SillyBunnyShell.handleBackGesture());

const showsPage = page => page.evaluate(() => document.getElementById('sb-settings-page').classList.contains('sb-settings-page--content'));

const SURFACES = {
    'a settings page': {
        async open(page) {
            await openPage(page, 'left:sampling');
        },
        start: '#sb-settings-content-header',
        moves: '#sb-settings-content',
        isOpen: showsPage,
    },
    'a settings subpage': {
        async open(page) {
            await openPage(page, 'right:extensions');
            await page.locator('[data-sb-panel="extensions"] .sb-subpage-row:visible').first().click();
            await expect(page.locator('.sb-subpage--open')).toHaveCount(1);
        },
        start: '.sb-subpage--open .sb-subpage-detail-title',
        moves: '.sb-subpage-detail',
        isOpen: page => page.evaluate(() => Boolean(document.querySelector('.sb-subpage--open'))),
    },
    'a list editor': {
        async open(page) {
            await openPage(page, 'left:editor');
            await page.locator('[data-sb-panel="editor"] .sb-prompt-row').first().click();
            await expect(page.locator('.sb-list-editor[data-open="true"]')).toHaveCount(1);
        },
        // The text area fills the page, so the swipe starts on it.
        start: '.sb-list-editor[data-open="true"] textarea',
        moves: '[data-sb-panel="editor"] .sb-list-editor__detail',
        isOpen: page => page.evaluate(() => Boolean(document.querySelector('.sb-list-editor[data-open="true"]'))),
    },
};

/** Nothing of a swipe stays on the pages, and no slide runs any more. */
async function expectAtRest(page) {
    const moved = '#sb-settings-content, #sb-settings-sidebar, #right-nav-panel, .sb-list-editor__detail, .sb-subpage-detail, .sb-subpage-list, #sb_conversation_header, #sb_conversation_stage, #sb_conversation_list';
    await expect.poll(() => page.evaluate(selector => [...document.querySelectorAll(selector)]
        .filter(element => ['transform', 'translate', 'transition', 'visibility', 'opacity'].some(property => element.style.getPropertyValue(property)) || element.getAnimations().length > 0)
        .map(element => `${element.id || element.className}: ${element.getAttribute('style')}`), moved)).toEqual([]);
}

async function startOf(page, selector) {
    const box = await page.locator(`${selector}:visible`).first().boundingBox();
    return { x: Math.max(box.x + 24, 40), y: box.y + Math.min(box.height / 2, 200) };
}

test.describe('with a finger', { tag: [EXCLUDED_FROM.firefox, EXCLUDED_FROM.webkit] }, () => {
    // Real touches come from the DevTools protocol, so Chromium decides what scrolls and what the page sees.
    async function finger(page) {
        const cdp = await page.context().newCDPSession(page);
        let clock = Date.now() / 1000;
        const send = (type, points, seconds = 0.016) => {
            clock += seconds;
            return cdp.send('Input.dispatchTouchEvent', { type, timestamp: clock, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
        };
        return {
            send,
            /** `rest`: seconds before the first move. `stop`: seconds at the end, so that the release is no flick. */
            async drag({ x, y }, dx, { dy = 0, steps = 10, rest = 0.016, stop = 0, release = true } = {}) {
                await send('touchStart', [[x, y]]);
                for (let step = 1; step <= steps; step += 1) {
                    await send('touchMove', [[x + dx * step / steps, y + dy * step / steps]], step === 1 ? rest : 0.016);
                    await page.waitForTimeout(8);
                }
                if (stop) await send('touchMove', [[x + dx, y + dy]], stop);
                if (release) await send('touchEnd', []);
            },
        };
    }

    for (const [name, surface] of Object.entries(SURFACES)) {
        test(`${name} follows the finger, returns after a short way, and goes back after a long one or a flick`, async ({ page }) => {
            await boot(page);
            await surface.open(page);
            await expectAtRest(page);
            const touch = await finger(page);
            const start = await startOf(page, surface.start);
            const left = () => page.locator(`${surface.moves}:visible`).first().evaluate(element => element.getBoundingClientRect().x);
            const rest = await left();

            await touch.drag(start, 90, { stop: 0.4 });
            await expectAtRest(page);
            expect(await surface.isOpen(page)).toBe(true);
            expect(await left()).toBe(rest);

            await touch.drag(start, 200, { release: false });
            await expect.poll(left).toBeCloseTo(rest + 184, 0);
            // From the finger to the end the page moves one way only.
            await page.locator(`${surface.moves}:visible`).first().evaluate(element => {
                window.__positions = new Promise(resolve => {
                    const xs = [];
                    const until = performance.now() + 900;
                    const read = () => {
                        const box = element.getClientRects()[0];
                        if (box) xs.push(box.x);
                        if (performance.now() < until) requestAnimationFrame(read);
                        else resolve(xs);
                    };
                    read();
                });
            });
            await touch.send('touchEnd', []);
            const xs = await page.evaluate(() => window.__positions);
            expect(xs[0]).toBeCloseTo(rest + 184, 0);
            expect(Math.min(...xs.map((x, index) => x - (xs[index - 1] ?? x)))).toBeGreaterThan(-2);
            await expect.poll(() => surface.isOpen(page)).toBe(false);
            await expectAtRest(page);

            await surface.open(page);
            await expectAtRest(page);
            await touch.drag(start, 70, { steps: 5 });
            await expect.poll(() => surface.isOpen(page)).toBe(false);
            await expectAtRest(page);
        });
    }

    test('a Conversation chat goes back to the list, and the hidden Roleplay chat hears no swipe', async ({ page, baseURL }) => {
        await bootWith(page, () => bootConversationPage(page, baseURL));
        const { seraphina: avatar } = await getCharacterAvatars(page);
        await seedConversation(page, { avatar, replace: true, chats: [{ messages: alternatingMessages(Array.from({ length: 24 }, (_, index) => `Message ${index} with some words in it.`)) }] });
        await page.evaluate(async () => (await import('/scripts/sillybunny-conversation/conversation-data-browser.js')).conversationData.refresh());
        await openConversationList(page);
        // A message of the app can lie over the header, where the swipe starts.
        await page.addStyleTag({ content: '#toast-container, #sb-toast-overlay { display: none !important; }' });
        const shown = () => page.evaluate(() => document.getElementById('sheld').dataset.sbConversationPage);
        const touch = await finger(page);
        await page.evaluate(() => {
            window.__replySwipes = 0;
            document.addEventListener('click', event => {
                if (event.target instanceof Element && event.target.closest('.swipe_left, .swipe_right')) window.__replySwipes += 1;
            }, true);
        });
        for (const start of [{ x: 120, y: 80 }, { x: 80, y: 420 }]) {
            await page.locator('.sb-conversation-list-item').first().click();
            await expect.poll(shown).toBe('chat');
            await expectAtRest(page);
            await touch.drag(start, 80, { stop: 0.4 });
            await expectAtRest(page);
            expect(await shown()).toBe('chat');
            await touch.drag(start, 70, { steps: 5 });
            await expect.poll(shown).toBe('list');
            await expectAtRest(page);
        }
        expect(await page.evaluate(() => window.__replySwipes)).toBe(0);

        // The phone's own Back goes to the same place, and from the list it leaves the page.
        await page.locator('.sb-conversation-list-item').first().click();
        await expect.poll(shown).toBe('chat');
        expect(await pressBack(page)).toBe(true);
        await expect.poll(shown).toBe('list');
        expect(await pressBack(page)).toBe(false);
    });

    for (const [name, tab, item, editor] of [
        ['character', 'characters', '.sb-character-list .character_select', '#sb_character_editor_header'],
        ['group', 'groups', '.sb-character-list .group_select', '#sb_group_editor_header'],
    ]) {
        test(`the ${name} editor goes back to its list, by a swipe and by the phone's own Back`, async ({ page }) => {
            await boot(page);
            await page.evaluate(async () => {
                const { characters } = await import('/script.js');
                const { groups } = await import('/scripts/group-chats.js');
                groups.push({
                    id: 'swipe-back-group', name: 'Swipe back', members: characters.slice(0, 2).map(({ avatar }) => avatar),
                    disabled_members: [], member_models: {}, avatar_url: '', chat_id: 'swipe-back-chat', chats: ['swipe-back-chat'],
                    activation_strategy: 0, generation_mode: 0, allow_self_responses: false, hideMutedSprites: false, fav: false,
                });
            });
            const touch = await finger(page);
            const steps = {
                swipe: async () => { await touch.drag({ x: 80, y: 420 }, 200); },
                back: async () => { expect(await pressBack(page)).toBe(true); },
            };
            for (const goBack of Object.values(steps)) {
                await openPage(page, `characters:${tab}`);
                await expect(page.locator(item).first()).toBeVisible();
                await page.evaluate(async kind => {
                    const app = await import('/script.js');
                    const { openGroupEditor } = await import('/scripts/group-chats.js');
                    if (kind === 'group') return openGroupEditor('swipe-back-group');
                    app.setCharacterId(0);
                    app.select_selected_character(0);
                }, name);
                await expect(page.locator(editor)).toBeVisible();
                await expectAtRest(page);
                await goBack();
                await expect(page.locator(editor)).toBeHidden();
                await expect(page.locator(item).first()).toBeInViewport();
                expect(await showsPage(page)).toBe(true);
                await expectAtRest(page);
                await goBack();
                await expect.poll(() => showsPage(page)).toBe(false);
                await expectAtRest(page);
            }
        });
    }

    test('an editor with unsaved changes asks first and stays in its place', async ({ page }) => {
        await boot(page);
        const editor = SURFACES['a list editor'];
        await editor.open(page);
        const field = page.locator(`${editor.start}:visible`).first();
        await field.fill('Changed');
        await field.blur();
        await expectAtRest(page);
        const touch = await finger(page);
        await touch.drag(await startOf(page, editor.start), 200);
        await expect(page.locator('dialog[open]')).toHaveCount(1);
        await expectAtRest(page);
        expect(await editor.isOpen(page)).toBe(true);
    });

    test('what a touch means on the page stays as it is', async ({ page }) => {
        await boot(page);
        await openPage(page, 'left:sampling');
        const touch = await finger(page);
        const header = await startOf(page, '#sb-settings-content-header');
        const stays = async () => {
            await expectAtRest(page);
            expect(await showsPage(page)).toBe(true);
        };

        const slider = page.locator('[data-sb-panel="sampling"] input[type="range"]:visible').first();
        await slider.scrollIntoViewIfNeeded();
        const track = await slider.boundingBox();
        const before = await slider.inputValue();
        await touch.drag({ x: track.x + 8, y: track.y + track.height / 2 }, track.width - 16);
        await expect(slider).not.toHaveValue(before);
        await stays();

        // A scroll that drifts, a long press, and a finger that goes to the left.
        await touch.drag(header, 90, { dy: 160 });
        await stays();
        await touch.drag(header, 200, { rest: 0.5 });
        await stays();
        await touch.drag({ x: 300, y: header.y }, -200);
        await stays();

        // A second finger ends the swipe.
        await touch.drag(header, 180, { release: false });
        await touch.send('touchStart', [[header.x + 180, header.y], [200, 400]]);
        await touch.send('touchEnd', []);
        await stays();

        // The grip of a row drags the row, and a field that is being edited keeps the touch for its caret.
        await openPage(page, 'left:editor');
        const grip = await page.locator('.sb-prompt-grip:visible').first().boundingBox();
        await touch.drag({ x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 }, 160);
        await stays();
        const editor = SURFACES['a list editor'];
        await editor.open(page);
        await page.locator(`${editor.start}:visible`).first().focus();
        await touch.drag(await startOf(page, editor.start), 200);
        await expectAtRest(page);
        expect(await editor.isOpen(page)).toBe(true);
    });
});

test('every box that scrolls on a page of the shell leaves a sideways touch to the swipe', async ({ page }) => {
    test.setTimeout(300_000);
    await boot(page);
    await page.evaluate(async () => {
        const app = await import('/script.js');
        await app.selectCharacterById(app.characters.findIndex(character => /Seraphina/.test(character?.name ?? '')));
    });
    // Their content can be wide, so they keep the sideways scroll for themselves.
    const wide = '.sb-server-output, .sb-creator-notes-preview__body';
    const missing = new Set();
    for (const [shell, tabs] of Object.entries(PAGES)) {
        for (const tab of tabs) {
            await openPage(page, `${shell}:${tab}`);
            const found = await page.evaluate(exempt => [...document.querySelectorAll('#sb-settings-content *:not(textarea, select)')]
                .filter(element => {
                    const { overflowY, touchAction } = getComputedStyle(element);
                    return ['auto', 'scroll'].includes(overflowY) && touchAction !== 'pan-y' && touchAction !== 'none' && element.getClientRects().length > 0
                        && !element.matches(exempt) && element.scrollWidth <= element.clientWidth + 1;
                })
                .map(element => `${element.localName}#${element.id}.${[...element.classList].join('.')}`), wide);
            for (const element of found) missing.add(element);
        }
    }
    expect([...missing], 'Add the box to the swipe back list in sillybunny-mobile-shell.css').toEqual([]);
});

inEngines(() => {
    test('a page rests at its end after a swipe, in each engine', async ({ page }) => {
        await boot(page);
        // These events reach the page only. They prove the slide in the engine, and not what it does with a finger.
        const swipe = (selector, dx) => page.evaluate(async ([start, distance]) => {
            const target = [...document.querySelectorAll(start)].find(element => element.getClientRects().length > 0);
            let time = 0;
            const send = (type, x) => {
                const event = new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: 200 });
                Object.defineProperty(event, 'timeStamp', { value: time += 30 });
                target.dispatchEvent(event);
            };
            send('pointerdown', 60);
            for (let step = 1; step <= 8; step += 1) {
                send('pointermove', 60 + distance * step / 8);
                await new Promise(requestAnimationFrame);
            }
            time += 300;
            send('pointermove', 60 + distance);
            send('pointerup', 60 + distance);
        }, [selector, dx]);
        for (const surface of Object.values(SURFACES)) {
            await surface.open(page);
            await expectAtRest(page);
            await swipe(surface.start, 80);
            await expectAtRest(page);
            expect(await surface.isOpen(page)).toBe(true);
            await swipe(surface.start, 220);
            await expect.poll(() => surface.isOpen(page)).toBe(false);
            await expectAtRest(page);
        }
        expect(await page.locator('#sb-settings-page').evaluate(element => element.scrollLeft)).toBe(0);
    });
});

test('a computer does not load it', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ viewport: { width: 700, height: 800 }, hasTouch: false, isMobile: false, baseURL });
    const page = await context.newPage();
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await bootApp(page, { writes: 'stubbed' });
    await openPage(page, 'left:sampling');
    await page.mouse.move(100, 100);
    await page.mouse.down();
    await page.mouse.move(500, 100, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(3500);
    expect(await showsPage(page)).toBe(true);
    expect(requests.filter(url => url.includes('sillybunny-swipe-back'))).toEqual([]);
    await context.close();
});
