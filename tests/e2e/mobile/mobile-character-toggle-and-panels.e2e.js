import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

async function boot(page, viewport) {
    // Opening a character with an embedded lorebook asks to import it, and that popup covers the shell. Settings
    // saves are stubbed, so the once-only "seen" flag never persists on a fresh data root.
    await page.setViewportSize(viewport);
    await bootApp(page, {
        writes: 'stubbed',
        settings: (settings) => {
            settings.power_user.world_import_dialog = false;
        },
    });
}

async function waitForCharacterPanelAnimations(page) {
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#sb-settings-page, #right-nav-panel')]
        .flatMap(element => element.getAnimations({ subtree: true }))
        // Firefox keeps the transitions of controls in the hidden Settings pages "running" at time 0, because nothing draws them.
        .filter(animation => animation.playState === 'running' && animation.effect?.getComputedTiming().endTime !== Infinity && animation.effect.target?.checkVisibility()).length), { timeout: 10000 }).toBe(0);
}

// Playwright's Firefox has no mobile mode: in a context with `isMobile`, `setViewportSize()` never returns while the page has
// no viewport meta, and `boot()` sets the size before the app loads. So the phone tests below are `@no-firefox`.
inEngines(() => {
    test.describe('round 1 character opening measurements', { tag: '@no-firefox' }, () => {
        test.use({ hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });
        for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 740 }, { width: 412, height: 915 }]) {
            test(`round 1 character opening measurement ${viewport.width}`, async ({ page }) => {
                await boot(page, viewport);
                // A fresh data root makes its thumbnails on the first request, which holds the list back by up to a second;
                // the measurement is of the opening, so the thumbnails are made before it starts.
                await page.evaluate(async () => {
                    const app = await import('/script.js');
                    await Promise.all(app.characters.map(character => fetch(app.getThumbnailUrl('avatar', character.avatar))));
                });
                if (viewport.width === 360) {
                    await page.evaluate(async () => {
                        const app = await import('/script.js');
                        app.characters.splice(0, app.characters.length);
                        await app.printCharacters(false);
                    });
                }
                if (viewport.width === 390) {
                    await page.evaluate(async () => {
                        const { registerAuthorsNotePanel } = await import('/scripts/sillybunny-editor/adapters/side-panels.js');
                        const controller = registerAuthorsNotePanel();
                        await controller.open({ opener: document.getElementById('sb-character-toggle') });
                    });
                    await expect(page.locator('.sb-side-panel:visible')).toHaveCount(1);
                }
                await page.evaluate(() => {
                    const chat = document.getElementById('chat');
                    for (let index = chat?.children.length ?? 0; index < 40; index++) {
                        const message = document.createElement('div');
                        message.className = 'mes sb-mes-sized';
                        message.innerHTML = '<div class="mes_text">QA chat history message with enough text to produce a stable layout width and height.</div>';
                        chat?.prepend(message);
                    }
                    window.__round1CharacterFrames = [];
                    window.__round1CharacterMutations = [];
                    window.__round1CharacterResizeCount = 0;
                    const sheet = document.getElementById('right-nav-panel');
                    if (sheet) {
                        new MutationObserver(mutations => window.__round1CharacterMutations.push(mutations.map(mutation => ({ attributeName: mutation.attributeName, value: sheet.getAttribute(mutation.attributeName) }))))
                            .observe(sheet, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
                    }
                    const resizeObserver = new ResizeObserver(() => { window.__round1CharacterResizeCount++; });
                    for (const element of [sheet, document.querySelector('.sb-character-list__header'), document.querySelector('.sb-character-list__box'), document.querySelector('#character_search_bar')].filter(Boolean)) resizeObserver.observe(element);
                    window.__round1CharacterSample = () => {
                        const selectors = {
                            sheet: '#right-nav-panel',
                            list: '.sb-character-list',
                            header: '.sb-character-list__header',
                            firstRows: '.sb-character-list__box .ds-entity-row:nth-child(-n+3)',
                            search: '#character_search_bar',
                        };
                        const rect = element => {
                            if (!element) return null;
                            const box = element.getBoundingClientRect();
                            return { x: box.x, y: box.y, width: box.width, height: box.height };
                        };
                        window.__round1CharacterFrames.push({
                            time: performance.now(),
                            sheet: rect(document.querySelector(selectors.sheet)),
                            list: rect(document.querySelector(selectors.list)),
                            header: rect(document.querySelector(selectors.header)),
                            rows: [...document.querySelectorAll(selectors.firstRows)].map(rect),
                            search: rect(document.querySelector(selectors.search)),
                            scrollTop: document.scrollingElement?.scrollTop ?? null,
                            visualViewport: window.visualViewport ? { offsetTop: window.visualViewport.offsetTop, offsetLeft: window.visualViewport.offsetLeft, width: window.visualViewport.width, height: window.visualViewport.height } : null,
                        });
                        const frame = window.__round1CharacterFrames.at(-1);
                        if (window.__round1CharacterShownAt === undefined && frame.list?.width > 0 && frame.list?.height > 0) window.__round1CharacterShownAt = frame.time;
                        // WebKit draws a frame only every 100 ms or so until the tap arrives and the tap takes a while to land, so
                        // the 1.7 s of the opening count from the first frame that shows the list. A page that never shows it stops at 10 s.
                        const stopAt = window.__round1CharacterShownAt === undefined ? window.__round1CharacterStart + 10_000 : window.__round1CharacterShownAt + 1700;
                        if (performance.now() < stopAt) requestAnimationFrame(window.__round1CharacterSample);
                        else window.__round1CharacterDone = true;
                    };
                    window.__round1CharacterStart = performance.now();
                    window.__round1CharacterDone = false;
                    requestAnimationFrame(window.__round1CharacterSample);
                });
                await page.locator('#sb-character-toggle').tap();
                await page.waitForFunction(() => window.__round1CharacterDone);
                const result = await page.evaluate(() => ({ frames: window.__round1CharacterFrames, mutations: window.__round1CharacterMutations, resizeCount: window.__round1CharacterResizeCount }));
                await test.info().attach(`character-opening-${viewport.width}`, { body: JSON.stringify(result), contentType: 'application/json' });
                const visible = result.frames.filter(frame => frame.list?.width > 0 && frame.list?.height > 0);
                expect(visible.length).toBeGreaterThan(3);
                expect(result.resizeCount).toBeGreaterThan(0);
                const firstVisible = visible[0];
                const settled = visible.filter(frame => frame.time >= firstVisible.time + 700 && frame.header);
                expect(settled.length).toBeGreaterThan(10);
                const geometryTargets = [
                    ['sheet', frame => frame.sheet],
                    ['header', frame => frame.header],
                    settled.some(frame => frame.rows[0]) ? ['first row', frame => frame.rows[0]] : null,
                ].filter(Boolean);
                for (const [name, readGeometry] of geometryTargets) {
                    const geometry = settled.map(readGeometry).filter(Boolean);
                    expect(geometry.length, `${name} has enough settled samples`).toBeGreaterThan(10);
                    const deltas = geometry.slice(1).map((next, index) => ({
                        x: next.x - geometry[index].x,
                        y: next.y - geometry[index].y,
                        width: next.width - geometry[index].width,
                        height: next.height - geometry[index].height,
                    }));
                    const largestFrameDelta = Math.max(...deltas.flatMap(delta => Object.values(delta).map(Math.abs)));
                    expect(largestFrameDelta, `${name} moves after the opening travel`).toBeLessThanOrEqual(1);
                    for (const property of ['x', 'y', 'width', 'height']) {
                        const changes = deltas.map(delta => delta[property]).filter(change => Math.abs(change) > 0.05);
                        const reversals = changes.slice(1).filter((change, index) => Math.sign(change) !== Math.sign(changes[index])).length;
                        expect(reversals, `${name} oscillates on ${property}`).toBe(0);
                    }
                }
            });
        }

        test('reopening Characters with an active editor avoids viewport jitter', async ({ page }) => {
            const viewport = { width: 390, height: 844 };
            await boot(page, viewport);
            await page.locator('#sb-character-toggle').tap();
            await page.evaluate(async () => {
                const app = await import('/script.js');
                app.setCharacterId(0);
                app.select_selected_character(0);
            });
            const panel = page.locator('#right-nav-panel');
            await expect(panel).toHaveAttribute('data-menu-type', 'character_edit');
            await expect(page.locator('#sb_character_editor_header')).toBeVisible();
            await page.locator('#sb-character-toggle').tap();
            await expect(page.locator('#sb-settings-page')).toBeHidden();
            await waitForCharacterPanelAnimations(page);

            await page.evaluate(() => {
                window.__activeEditorOpeningFrames = [];
                window.__activeEditorOpeningDone = new Promise(resolve => {
                    const start = performance.now();
                    let shownAt;
                    let settledFrames = 0;
                    const selectors = ['#sb-settings-page', '#right-nav-panel', '.scrollableInner', '#form_create', '#sb_character_editor_header', '#sb_character_editor_toolbar'];
                    const sample = () => {
                        const boxes = Object.fromEntries(selectors.map(selector => {
                            const element = document.querySelector(selector);
                            if (!element) return [selector, null];
                            const rect = element.getBoundingClientRect();
                            const style = getComputedStyle(element);
                            return [selector, { x: rect.x, y: rect.y, width: rect.width, height: rect.height, display: style.display, visibility: style.visibility, transform: style.transform }];
                        }));
                        window.__activeEditorOpeningFrames.push({
                            time: performance.now() - start,
                            boxes,
                            scrollTop: document.scrollingElement?.scrollTop ?? null,
                            visualViewport: window.visualViewport && {
                                offsetTop: visualViewport.offsetTop,
                                offsetLeft: visualViewport.offsetLeft,
                                width: visualViewport.width,
                                height: visualViewport.height,
                            },
                        });
                        const frame = window.__activeEditorOpeningFrames.at(-1);
                        if (shownAt === undefined && frame.boxes['#right-nav-panel']?.width > 0 && frame.boxes['#sb-settings-page']?.visibility === 'visible') shownAt = frame.time;
                        if (shownAt !== undefined && frame.time >= shownAt + 700) settledFrames++;
                        // The sampler runs until it holds the settled frames that the test reads, because a starved page draws few frames
                        // in any span of time. The span counts from the first frame that shows the panel, because WebKit draws a frame only
                        // every 100 ms or so until the tap arrives. A page that does not get there stops 10 s after it started or showed the panel.
                        const done = shownAt !== undefined && frame.time >= shownAt + 1700 && settledFrames > 10;
                        if (!done && frame.time < (shownAt ?? 0) + 10_000) requestAnimationFrame(sample);
                        else resolve();
                    };
                    requestAnimationFrame(sample);
                });
            });
            await page.locator('#sb-character-toggle').tap();
            await page.evaluate(() => window.__activeEditorOpeningDone);
            const frames = await page.evaluate(() => window.__activeEditorOpeningFrames);
            await test.info().attach('active-editor-character-opening', { body: JSON.stringify(frames), contentType: 'application/json' });

            const visible = frames.filter(frame => frame.boxes['#right-nav-panel']?.width > 0 && frame.boxes['#sb-settings-page']?.visibility === 'visible');
            expect(visible.length).toBeGreaterThan(10);
            expect(new Set(visible.map(frame => frame.scrollTop)).size).toBe(1);
            expect(new Set(visible.map(frame => frame.visualViewport?.offsetTop)).size).toBe(1);

            // The opening holds as many frames as the page draws in 600 ms: few on a starved runner, and fewer frames cannot show
            // more oscillation, so the count of them is not asserted.
            const opening = visible.filter(frame => frame.time <= visible[0].time + 600);
            for (const selector of ['#right-nav-panel', '.scrollableInner', '#form_create', '#sb_character_editor_header', '#sb_character_editor_toolbar']) {
                for (const property of ['x', 'y', 'width', 'height']) {
                    const values = opening.map(frame => frame.boxes[selector]?.[property]).filter(Number.isFinite);
                    const changes = values.slice(1).map((value, index) => value - values[index]).filter(change => Math.abs(change) > 0.75);
                    const directions = changes.map(Math.sign);
                    const reversals = directions.slice(1).filter((direction, index) => direction !== directions[index]).length;
                    expect(reversals, `${selector} ${property} has no opening oscillation`).toBeLessThanOrEqual(1);
                }
            }

            const settled = visible.filter(frame => frame.time >= visible[0].time + 700);
            expect(settled.length).toBeGreaterThan(10);
            for (const selector of ['#right-nav-panel', '.scrollableInner', '#form_create', '#sb_character_editor_header', '#sb_character_editor_toolbar']) {
                const geometry = settled.map(frame => frame.boxes[selector]).filter(Boolean);
                for (const property of ['x', 'y', 'width', 'height']) {
                    const changes = geometry.slice(1).map((box, index) => box[property] - geometry[index][property]);
                    expect(Math.max(...changes.map(Math.abs)), `${selector} ${property} stays settled`).toBeLessThanOrEqual(1);
                }
            }
            expect(new Set(settled.map(frame => frame.scrollTop)).size).toBe(1);
            expect(new Set(settled.map(frame => frame.visualViewport?.offsetTop)).size).toBe(1);
        });
    });

    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        test.describe(`${viewport.width}px editor empty state`, viewport.width === 390 ? { tag: '@no-firefox' } : {}, () => {
            test.use({ viewport, hasTouch: viewport.width === 390, isMobile: viewport.width === 390 });

            test('fills and wraps within the panel', async ({ page }) => {
                await boot(page, viewport);
                await page.evaluate(async () => {
                    const app = await import('/script.js');
                    app.setCharacterId(undefined);
                });
                await openPage(page, 'characters:editor');
                const panel = page.locator('#right-nav-panel');
                const empty = page.locator('#sb_character_editor_empty');
                await expect(panel).toHaveAttribute('data-menu-type', 'editor_empty');
                await expect(empty).toBeVisible();
                await waitForCharacterPanelAnimations(page);

                const geometry = await page.evaluate(() => {
                    const selectors = ['#right-nav-panel > .scrollableInner', '#sb_character_editor_empty', '#sb_character_editor_empty .sb-status-page__title', '#sb_character_editor_empty .sb-status-page__actions'];
                    const boxes = Object.fromEntries(selectors.map(selector => {
                        const element = document.querySelector(selector);
                        const rect = element.getBoundingClientRect();
                        const style = getComputedStyle(element);
                        return [selector, {
                            x: rect.x,
                            y: rect.y,
                            width: rect.width,
                            height: rect.height,
                            scrollWidth: element.scrollWidth,
                            clientWidth: element.clientWidth,
                            paddingBlock: parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd),
                        }];
                    }));
                    return { boxes, buttons: [...document.querySelectorAll('#sb_character_editor_empty .sb-status-page__actions button')].map(button => {
                        const rect = button.getBoundingClientRect();
                        return { x: rect.x, right: rect.right, width: rect.width };
                    }) };
                });
                const content = geometry.boxes['#right-nav-panel > .scrollableInner'];
                const status = geometry.boxes['#sb_character_editor_empty'];
                expect(status.height).toBeGreaterThanOrEqual(content.height - content.paddingBlock - 1);
                expect(content.scrollWidth).toBeLessThanOrEqual(content.clientWidth);
                expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth);
                expect(geometry.boxes['#sb_character_editor_empty .sb-status-page__title'].width).toBeLessThanOrEqual(status.width);
                expect(geometry.boxes['#sb_character_editor_empty .sb-status-page__actions'].scrollWidth).toBeLessThanOrEqual(geometry.boxes['#sb_character_editor_empty .sb-status-page__actions'].clientWidth);
                expect(geometry.buttons.every(button => button.x >= status.x && button.right <= status.x + status.width + 1)).toBe(true);

                const browse = empty.locator('#sb_character_empty_browse');
                await expect(browse).toHaveClass(/is-suggested/);
                await expect(browse).toHaveCSS('border-radius', '999px');
                await expect(browse).toHaveCSS('min-height', viewport.width === 390 ? '44px' : '38px');
                // A status page has one action; creating a character is the New action of the Characters list header.
                await expect(empty.locator('.sb-status-page__actions button')).toHaveCount(1);
                await expect(empty.locator('#sb_character_empty_create')).toHaveCount(0);
            });

            test('creating a character is the New action of the Characters list header', async ({ page }) => {
                await boot(page, viewport);
                await page.evaluate(async () => {
                    const app = await import('/script.js');
                    app.setCharacterId(undefined);
                });
                await openPage(page, 'characters:editor');
                await waitForCharacterPanelAnimations(page);
                await page.locator('#sb_character_empty_browse').click();
                const create = page.locator('.sb-character-list[data-mounted="true"] .sb-character-list__header [data-action-id="new"]');
                await expect(create).toBeVisible();
                await expect(create).toHaveAccessibleName('New');
                await create.click();
                await expect(page.locator('#right-nav-panel')).toHaveAttribute('data-menu-type', 'create');
            });
        });
    }

    test.describe('floating entry titles in the open right panel at 390px', { tag: '@no-firefox' }, () => {
        test.use({ hasTouch: true, isMobile: true, reducedMotion: 'reduce' });

        test('a tap on the title of an entry row reaches its field, because the title takes no pointer events', async ({ page }) => {
            await boot(page, { width: 390, height: 844 });
            await page.evaluate(async () => {
                const context = window.SillyTavern.getContext();
                if (!context.characters.length) await context.getCharacters();
                await context.selectCharacterById(context.characters.findIndex(character => /Seraphina/.test(character?.name ?? '')), { switchMenu: false });
            });
            await openPage(page, 'characters:editor');
            await waitForCharacterPanelAnimations(page);
            const titles = page.locator('#right-nav-panel.openDrawer .ds-row-entry__title');
            await expect(titles.first()).toBeVisible();

            // The first rows of the editor are the name and the nickname, which are inside the viewport.
            const hit = await titles.evaluateAll(labels => labels.filter((label) => {
                const box = label.getBoundingClientRect();
                return label.getClientRects().length > 0 && box.top >= 0 && box.bottom <= innerHeight;
            }).map((label) => {
                const box = label.getBoundingClientRect();
                const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                return { field: label.htmlFor, pointerEvents: getComputedStyle(label).pointerEvents, hit: target?.id };
            }));

            expect(hit.length, 'two titles are on screen').toBeGreaterThanOrEqual(2);
            expect(hit.map(({ pointerEvents }) => pointerEvents), 'the titles let the tap through').toEqual(hit.map(() => 'none'));
            expect(hit.map(({ hit: target }) => target), 'and the element at the centre of each title is its field').toEqual(hit.map(({ field }) => field));
        });
    });
});
