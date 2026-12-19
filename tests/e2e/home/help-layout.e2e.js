import { chromium, expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { installFixtureChats } from '../../support/helpers/fixture-chats.js';
import { openFixtureTopic } from '../../support/helpers/help-topic-fixture.js';
import { assertIsolatedServer } from '../../support/helpers/maintainer-server.js';
import { measureEvenness, readFigures } from '../../support/helpers/pixel-evenness.js';
import { variantContextOptions } from '../../support/helpers/surface-matrix.js';
import { bootSurfaceApp } from '../../support/helpers/surfaces/boot.js';
import { settle } from '../../support/helpers/surfaces/settle.js';

/*
 * The layout of the Help window: its rows follow the density setting on every page, and a topic body is styled from
 * its markup. The compact setting is stored before the app boots, as it is for a returning user, and the text size
 * goes through the app's own control (`applyVariant`).
 */

test.describe.configure({ timeout: 90_000 });

const HOST = 'dialog.sb-dialog-host[open]:not([closing])';
const HELP = `${HOST} .sbHelpDialog`;
const SIZES = [
    { id: '1440x900', wide: true },
    { id: '390x844', wide: false },
];
const DENSITIES = ['normal', 'compact'];

async function openHelp(page) {
    await page.evaluate(async () => {
        const { openHelpWindow } = await import('/scripts/sillybunny-help/help-window.js');
        await openHelpWindow();
    });
    await expect(page.locator(HELP)).toBeVisible();
}

/** The row metrics that the density tokens give a row, read through a probe inside the dialog surface so they resolve where the rows do. */
const readTokens = page => page.locator(HELP).evaluate((dialog) => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;min-height:var(--sb-density-row-min-height);padding-inline-start:var(--sb-density-row-padding-inline);column-gap:var(--sb-density-row-gap);display:flex';
    dialog.append(probe);
    const style = getComputedStyle(probe);
    const tokens = { minHeight: style.minHeight, paddingInline: style.paddingInlineStart, gap: style.columnGap };
    probe.remove();
    return tokens;
});

/** The sizes of the rows of the page that is shown: the content rows, and the sidebar rows where the sidebar is visible. */
async function readRows(page) {
    return page.locator(HELP).evaluate((dialog) => {
        const shown = element => element.getClientRects().length > 0;
        const pageRoot = [...dialog.querySelectorAll('.sbHelpPage')].find(shown);
        const describe = (row) => {
            const style = getComputedStyle(row);
            return { height: row.getBoundingClientRect().height, minHeight: style.minHeight, paddingInline: style.paddingInlineStart, gap: style.columnGap };
        };
        return {
            view: pageRoot?.dataset.sbHelpView ?? null,
            art: pageRoot?.querySelector('.sbArtFigure') !== null,
            content: pageRoot ? [...pageRoot.querySelectorAll('.ds-row')].filter(shown).map(describe) : [],
            sidebar: [...dialog.querySelectorAll('.sbHelpSidebar .sbHelpNavRow')].filter(shown).map(describe),
        };
    });
}

const navRow = (page, label) => page.locator(`${HELP} .sbHelpNavRow`, { has: page.locator('.ds-row-label', { hasText: new RegExp(`^${label}$`) }) });

/** Moves to a page of the window by its sidebar row, which on a phone pushes the page over the list of sections. */
async function showPage(page, label, view) {
    await navRow(page, label).click();
    await expect(page.locator(`${HELP} .sbHelpPage[data-sb-help-view="${view}"]`).last()).toBeVisible();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250)))));
}

for (const size of SIZES) {
    for (const density of DENSITIES) {
        const variant = { viewport: size.id, density };
        test.describe(`${size.id}, ${density} density`, () => {
            test.use(variantContextOptions(variant));

            test('Help rows follow the density tokens on Overview as on a section page', async ({ page, baseURL }) => {
                await bootSurfaceApp(page, baseURL, { variant });
                expect(await page.evaluate(() => document.documentElement.dataset.sbCompactMode), 'the app took the density').toBe(String(density === 'compact'));
                await openHelp(page);

                const rowsAtStart = await readRows(page);
                const sidebarAtStart = rowsAtStart.sidebar;
                await showPage(page, 'Overview', 'index');
                const overview = await readRows(page);
                const overviewTokens = await readTokens(page);
                expect(overview.art, 'Overview shows its art, which is what the art rule of a dialog reacts to').toBe(true);
                expect(overview.content.length, 'Overview has content rows').toBeGreaterThan(0);

                if (size.wide) {
                    await showPage(page, 'Getting Around', 'section');
                } else {
                    // A phone pushed Overview over the list of sections; Back shows the list, and the section is pushed in its place.
                    await page.locator(`${HOST} .sb-dialog__back`).last().click();
                    await expect(page.locator(`${HELP} .sbHelpPage[data-sb-help-view="index"]`)).toBeHidden();
                    await showPage(page, 'Getting Around', 'section');
                }
                const section = await readRows(page);
                const sectionTokens = await readTokens(page);
                expect(section.art, 'a section page shows no art').toBe(false);

                // The tokens of the dialog are the same on both pages, so the density setting is the only thing that sizes a row.
                expect(overviewTokens, 'the row tokens of the dialog on Overview match those on a section page').toEqual(sectionTokens);

                // A sidebar row has the same height on Overview and on a section page. A phone covers the list while a page is open, so
                // its list is read before any page opens and compared with the tokens.
                const sidebarHeights = new Set([...overview.sidebar, ...section.sidebar].map(row => Math.round(row.height * 10)));
                if (size.wide) {
                    expect(overview.sidebar.length, 'the sidebar is beside Overview').toBeGreaterThan(0);
                    expect(sidebarHeights.size, `sidebar rows are one height on both pages (${[...sidebarHeights].join(', ')})`).toBe(1);
                } else {
                    expect(sidebarAtStart.length, 'the list of sections is the first page of a phone').toBeGreaterThan(0);
                    for (const row of sidebarAtStart) {
                        expect(row.minHeight, 'a sidebar row takes the density token').toBe(sectionTokens.minHeight);
                    }
                }

                // The content rows of Overview take the same row metrics as those of a section page and the tokens of the density.
                for (const row of overview.content) {
                    expect(row.minHeight, 'an Overview row is as high as the density says').toBe(sectionTokens.minHeight);
                    expect(row.paddingInline, 'an Overview row has the inset of the density').toBe(sectionTokens.paddingInline);
                    expect(row.gap, 'an Overview row has the gap of the density').toBe(sectionTokens.gap);
                }
                for (const row of section.content) {
                    expect(row.minHeight, 'a section row is as high as the density says').toBe(sectionTokens.minHeight);
                }
            });
        });
    }
}

/*
 * Help keeps the row sizes of its density setting while its front page shows art, so the art has to stay on whole device
 * pixels with the Boxed List row metrics (`tests/e2e/art/art-pixel-evenness.e2e.js` measures Help at normal density). This
 * measures it at compact density, where the rows are lowest. Chromium runs at the screen scale itself, because
 * Playwright's `deviceScaleFactor` lays the page out in CSS pixels and shows seams that no screen has.
 */
test.describe('the art of Overview at compact density', () => {
    test.use({ serviceWorkers: 'block' });
    test.describe.configure({ timeout: 180_000 });

    const SCREENS = [
        { width: 1440, height: 900, mode: 'panel' },
        { width: 390, height: 844, mode: 'banner' },
    ];

    for (const scale of [1, 1.5, 2]) {
        for (const screen of SCREENS) {
            test(`is drawn in even blocks at ${screen.width}x${screen.height} on a screen of scale ${scale}`, async ({}, testInfo) => {
                const browser = await chromium.launch({ args: [`--force-device-scale-factor=${scale}`, `--window-size=${screen.width},${screen.height}`] });
                try {
                    const { baseURL, storageState } = testInfo.project.use;
                    const context = await browser.newContext({ viewport: null, baseURL, ...(storageState ? { storageState } : {}), serviceWorkers: 'block', reducedMotion: 'reduce' });
                    await context.addInitScript(() => { try { localStorage.setItem('sb-compact-mode', 'true'); } catch { /* The page may not allow storage. */ } });
                    const page = await context.newPage();
                    assertIsolatedServer(baseURL, 'Help layout');
                    await installFixtureChats(page);
                    await openQuietChatForSmoke(page, { selectCharacter: false, writes: 'stubbed' });
                    await expect(page.locator('#chat > .welcomePanel')).toBeAttached({ timeout: 30_000 });
                    expect(await page.evaluate(() => [devicePixelRatio, document.documentElement.dataset.sbCompactMode])).toEqual([scale, 'true']);

                    await openHelp(page);
                    if (screen.mode === 'banner') {
                        // A phone opens Help on its list of sections, and the front page is its first row.
                        await navRow(page, 'Overview').click();
                    }
                    const scope = 'dialog.sb-dialog-host[open]';
                    await expect.poll(() => page.locator(scope).evaluate(root => [...root.querySelectorAll('.sbPixelArt')].every(image => image.complete && image.naturalWidth > 0))).toBe(true);
                    await expect.poll(async () => {
                        const first = JSON.stringify(await readFigures(page, { scope }));
                        await page.waitForTimeout(250);
                        return first === JSON.stringify(await readFigures(page, { scope }));
                    }, { timeout: 10_000 }).toBe(true);

                    const step = Math.max(1, Math.round(scale));
                    const figures = await readFigures(page, { scope });
                    expect(figures.length, 'Overview draws its art').toBeGreaterThan(0);
                    expect(new Set(figures.map(figure => figure.mode))).toEqual(new Set([screen.mode]));
                    const drawn = figures.map((figure) => {
                        const drawnStep = (figure.width * scale) / figure.nativeWidth;
                        expect(Math.abs(drawnStep - Math.round(drawnStep)), `${figure.id} is ${drawnStep} device pixels per art pixel`).toBeLessThan(0.01);
                        expect(Math.round(drawnStep), `${figure.id} is drawn at the fixed step`).toBe(step);
                        return { ...figure, step };
                    });
                    const results = await measureEvenness(page, { figures: drawn, ratio: scale, shot: await page.screenshot() });
                    expect(results.reduce((sum, { total }) => sum + total, 0), 'the window has opaque art pixels to check').toBeGreaterThan(1000);
                    for (const { id, bad, offset } of results) {
                        expect(bad, `${id}: art pixels that are not one even block (best offset ${offset})`).toBe(0);
                    }
                } finally {
                    await browser.close();
                }
            });
        }
    }
});

/*
 * A topic body is styled from its markup. The fixture topic holds every element of the contract (a template that the
 * test serves in place of the template of a topic), and the cells run it at both window sizes, in both densities and at
 * 200% text. Expected values are read from the tokens in the page, so a rule that stops using a token fails here.
 */
const TOPIC = `${HELP} .sbHelpPage[data-sb-help-view="topic"]`;

const BODY_CELLS = SIZES.flatMap(size => [
    { size, name: 'normal density', variant: { viewport: size.id, density: 'normal' } },
    { size, name: 'compact density', variant: { viewport: size.id, density: 'compact' } },
    { size, name: '200% text', variant: { viewport: size.id, density: 'normal', textScale: 2 } },
    { size, name: 'the light tone', variant: { viewport: size.id, density: 'normal', theme: 'libadwaita-light' } },
]);

/** Reads what the assertions need from the shown topic page, in one round trip so the page cannot change between reads. */
const readBody = page => page.locator(HELP).evaluate((dialog) => {
    const shown = element => element.getClientRects().length > 0;
    const topic = [...dialog.querySelectorAll('.sbHelpPage[data-sb-help-view="topic"]')].find(shown);
    const probe = (css) => {
        const element = document.createElement('div');
        element.style.cssText = `position:absolute;visibility:hidden;${css}`;
        dialog.append(element);
        const style = getComputedStyle(element);
        const read = { color: style.color, background: style.backgroundColor, radius: style.borderTopLeftRadius, size: style.fontSize, paddingTop: style.paddingTop, paddingLeft: style.paddingLeft };
        element.remove();
        return read;
    };
    const style = (element, ...properties) => Object.fromEntries(properties.map(property => [property, getComputedStyle(element)[property]]));
    const first = selector => topic.querySelector(`:scope > ${selector}`);
    const scroller = (() => {
        let node = topic;
        while (node && !(node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY))) node = node.parentElement;
        return node ?? topic;
    })();
    const keyLook = (key) => style(key, 'borderTopLeftRadius', 'backgroundColor', 'boxShadow', 'color', 'fontFamily', 'minWidth', 'paddingLeft', 'paddingRight');

    // The look of a key in Keyboard Shortcuts, taken from a real one.
    const outer = document.createElement('kbd');
    outer.className = 'sbKeys';
    outer.style.cssText = 'position:absolute;visibility:hidden';
    outer.append(document.createElement('kbd'));
    outer.firstChild.textContent = 'K';
    dialog.append(outer);
    const shortcutKey = keyLook(outer.firstChild);
    outer.remove();

    const key = first('p kbd') ?? topic.querySelector('p kbd');
    const keyBoxes = Object.fromEntries(['.sbHelpNote', 'ol.sbHelpSteps', '.sbHelpTable'].map(box => [box, topic.querySelector(`:scope > ${box} kbd`)]));
    const light = document.documentElement.dataset.sbSurfaceTone === 'light';
    const wideRight = scroller.getBoundingClientRect().right;
    const tables = [...topic.querySelectorAll(':scope > .sbHelpTable')];
    const blocks = [...topic.querySelectorAll(':scope > :is(p, h3:not(.sbHelpPageTitle), h4, ul, ol, .sbHelpNote)')];
    const ancestors = [];
    for (let node = topic; node && node !== dialog; node = node.parentElement) {
        ancestors.push({ tag: node.className || node.tagName, overflow: node.scrollWidth - node.clientWidth });
    }
    return {
        tokens: {
            cardRadius: probe('border-radius:var(--sb-radius-card)').radius,
            innerRadius: probe('border-radius:var(--sb-radius-inner)').radius,
            accent: probe('color:var(--sb-accent)').color,
            warning: probe('color:var(--sb-color-warning)').color,
            noteFill: probe(`background-color:color-mix(in srgb, var(--sb-accent) ${light ? 6 : 10}%, transparent)`).background,
            subtleBorder: probe('background-color:color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent)').background,
            cardFill: probe('background-color:var(--sb-card-fill)').background,
            keycapRadius: probe('border-radius:var(--sb-radius-inner)').radius,
            keycapFill: probe('background-color:var(--sb-raised-bg)').background,
            keycapEdgeColour: probe('color:var(--sb-keycap-edge)').color,
            keycapPadding: probe('padding-left:var(--spacing-xs)').paddingLeft,
            titleSize: probe('font-size:var(--sb-type-title)').size,
            medium: probe('padding-top:var(--spacing-md);padding-left:var(--spacing-lg)'),
            bodyInk: getComputedStyle(first('p')).color,
        },
        note: first('.sbHelpNote') && {
            ...style(first('.sbHelpNote'), 'borderInlineStartWidth', 'borderInlineStartColor', 'borderTopLeftRadius', 'backgroundColor', 'color', 'paddingTop', 'paddingLeft'),
        },
        steps: first('ol.sbHelpSteps') && {
            ...style(first('ol.sbHelpSteps'), 'borderInlineStartWidth', 'borderInlineStartColor', 'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderBottomWidth', 'borderTopLeftRadius', 'backgroundColor', 'listStyleType', 'boxShadow'),
            marker: getComputedStyle(first('ol.sbHelpSteps > li'), '::marker').fontVariantNumeric,
        },
        heading: style(first(':is(h3, h4):not(.sbHelpPageTitle)'), 'fontWeight', 'fontSize', 'lineHeight'),
        keys: {
            shortcutKey,
            key: keyLook(key),
            keyHeight: key.getBoundingClientRect().height,
            keyFontSize: getComputedStyle(key).fontSize,
            textFontSize: getComputedStyle(key.parentElement).fontSize,
            lineHeight: parseFloat(getComputedStyle(key.parentElement).lineHeight),
            keyDisplay: getComputedStyle(key).display,
            keyWrap: getComputedStyle(key).whiteSpace,
            keyInBox: Object.fromEntries(Object.entries(keyBoxes).map(([box, element]) => [box, element && style(element, 'backgroundColor', 'boxShadow')])),
        },
        lists: {
            plain: style(first('ul'), 'listStyleType', 'paddingInlineStart'),
            nested: style(first('ul > li > ul'), 'listStyleType'),
            nestedSteps: style(first('ol.sbHelpSteps > li > ol'), 'listStyleType'),
        },
        tables: tables.map(box => ({ ...style(box, 'overflowX', 'borderTopLeftRadius', 'backgroundColor'), tabIndex: box.tabIndex, role: box.getAttribute('role'), label: box.getAttribute('aria-label'), scrollWidth: box.scrollWidth, clientWidth: box.clientWidth, right: box.getBoundingClientRect().right, height: box.getBoundingClientRect().height })),
        wideRight,
        blocks: blocks.map(block => ({ tag: block.tagName, scrollWidth: block.scrollWidth, clientWidth: block.clientWidth, right: block.getBoundingClientRect().right })),
        ancestors,
        page: { scrollWidth: document.documentElement.scrollWidth, innerWidth },
        trail: style(topic.querySelector('.sbHelpTrail > ol'), 'listStyleType', 'display'),
        placeholder: topic.querySelector('[data-sb-copy-placeholder="true"]') !== null,
    };
});

for (const cell of BODY_CELLS) {
    test.describe(`a topic body at ${cell.size.id}, ${cell.name}`, () => {
        test.use(variantContextOptions(cell.variant));

        test('is styled from its markup and does not widen the page', async ({ page, baseURL }) => {
            await bootSurfaceApp(page, baseURL, { variant: cell.variant });
            await openFixtureTopic(page);
            await expect(page.locator(`${TOPIC} .sbHelpTable`).first()).toBeVisible();
            // A page that slides in is wider than its frame until the slide ends, so the measure waits for the motion.
            await settle(page);
            const body = await readBody(page);
            const { tokens } = body;

            // Nothing scrolls sideways, in the page or in any box that holds it.
            expect(body.page.scrollWidth, 'the document does not scroll sideways').toBeLessThanOrEqual(body.page.innerWidth);
            for (const ancestor of body.ancestors) {
                expect(ancestor.overflow, `${ancestor.tag} has no sideways overflow`).toBeLessThanOrEqual(1);
            }
            for (const block of body.blocks) {
                expect(block.scrollWidth, `a ${block.tag} holds its own text`).toBeLessThanOrEqual(block.clientWidth + 1);
                expect(block.right, `a ${block.tag} stays inside the page`).toBeLessThanOrEqual(body.wideRight + 1);
            }

            // A table scrolls inside its own box: the wide one does, the short one needs none, and neither is wider than the page.
            expect(body.tables).toHaveLength(2);
            const [short, wide] = body.tables;
            for (const box of body.tables) {
                expect(box.overflowX).toBe('auto');
                // Safari does not focus a scroll container, so the box asks for focus and names itself as a region.
                expect([box.tabIndex, box.role, box.label]).toEqual([0, 'region', 'Table']);
                expect(box.right, 'the box of a table stays inside the page').toBeLessThanOrEqual(body.wideRight + 1);
                expect(box.borderTopLeftRadius).toBe(tokens.cardRadius);
                expect(box.backgroundColor, 'the box of a table is a card').toBe(tokens.cardFill);
                expect(box.height, 'the box of a table keeps its height in a scrolling page').toBeGreaterThan(40);
            }
            // At 200% text the pane of a wide window is about 320px, which the short table does not fit either, so it scrolls too.
            if (!cell.variant.textScale) {
                expect(short.scrollWidth, 'a table that fits does not scroll').toBeLessThanOrEqual(short.clientWidth + 1);
            }
            expect(wide.scrollWidth, 'a table that is wider than the page scrolls in its box').toBeGreaterThan(wide.clientWidth + 1);

            // A note is a tinted box with a stripe, in the body ink: the accent at 10% on the dark tone and 6% on the light
            // tone, at the Inner radius, as the note of GNOME Help.
            expect(body.note.borderInlineStartWidth).toBe('3px');
            expect(body.note.borderInlineStartColor).toBe(tokens.accent);
            expect(body.note.backgroundColor).toBe(tokens.noteFill);
            expect(body.note.borderTopLeftRadius).toBe(tokens.innerRadius);
            expect(body.note.color).toBe(tokens.bodyInk);
            expect(body.note.paddingTop).toBe(tokens.medium.paddingTop);
            expect(body.note.paddingLeft).toBe(tokens.medium.paddingLeft);

            // Steps are an outline with no fill and no shadow, a stripe at the start and numbers in tabular figures, as the
            // steps of GNOME Help; a nested list changes its marker.
            expect(body.steps.borderInlineStartWidth).toBe('3px');
            expect(body.steps.borderInlineStartColor).toBe(tokens.warning);
            expect([body.steps.borderTopWidth, body.steps.borderTopStyle, body.steps.borderBottomWidth]).toEqual(['1px', 'solid', '1px']);
            expect(body.steps.borderTopColor).toBe(tokens.subtleBorder);
            expect(body.steps.backgroundColor, 'the steps have no fill').toBe('rgba(0, 0, 0, 0)');
            expect(body.steps.borderTopLeftRadius).toBe(tokens.innerRadius);
            expect(body.steps.listStyleType).toBe('decimal');
            expect(body.steps.boxShadow, 'the steps have no shadow').toBe('none');
            expect(body.steps.marker).toContain('tabular-nums');
            expect(body.lists.plain.listStyleType).toBe('disc');
            expect(body.lists.nested.listStyleType).toBe('circle');
            expect(body.lists.nestedSteps.listStyleType).toBe('lower-alpha');

            // A sub-heading takes the Title role.
            expect(body.heading.fontWeight).toBe('700');
            expect(body.heading.fontSize).toBe(tokens.titleSize);

            // A key is the keycap of Keyboard Shortcuts, which is libadwaita's: the raised fill, the Inner radius, 6px at the
            // sides, 20px at least and a lower edge of 2px. In a line of text it lowers its block padding and line height so it
            // fits inside --sb-line-body without raising the line. Inside a note or a table it loses its fill and keeps a ring; the steps have no fill, so a key keeps its own there.
            expect(body.keys.key).toEqual(body.keys.shortcutKey);
            expect(body.keys.keyFontSize, 'a key is as large as its text').toBe(body.keys.textFontSize);
            expect(body.keys.shortcutKey.borderTopLeftRadius).toBe(tokens.keycapRadius);
            expect(body.keys.shortcutKey.backgroundColor).toBe(tokens.keycapFill);
            expect(body.keys.shortcutKey.paddingLeft).toBe(tokens.keycapPadding);
            expect(body.keys.shortcutKey.paddingRight).toBe(tokens.keycapPadding);
            expect(body.keys.shortcutKey.minWidth).toBe('20px');
            expect(body.keys.shortcutKey.boxShadow).toBe(`${tokens.keycapEdgeColour} 0px -2px 0px 0px inset`);
            expect(body.keys.keyDisplay).toBe('inline-block');
            expect(body.keys.keyWrap).toBe('nowrap');
            expect(body.keys.keyHeight, 'a key does not raise its line').toBeLessThanOrEqual(body.keys.lineHeight + 0.5);
            const { 'ol.sbHelpSteps': inSteps, ...inTintedBoxes } = body.keys.keyInBox;
            expect(inSteps, 'the fixture holds a key in the steps').toBeTruthy();
            expect(inSteps.backgroundColor, 'a key in the steps keeps its fill').toBe(tokens.keycapFill);
            for (const [box, look] of Object.entries(inTintedBoxes)) {
                expect(look, `the fixture holds a key in ${box}`).toBeTruthy();
                expect(look.backgroundColor, `a key in ${box} has no fill`).toBe('rgba(0, 0, 0, 0)');
                expect(look.boxShadow, `a key in ${box} keeps a ring and the lower edge`).toContain('inset');
            }

            // The trail keeps its own list style, which the body rules must not reach.
            expect(body.trail).toEqual({ listStyleType: 'none', display: 'flex' });
            expect(body.placeholder).toBe(true);
        });

        test('a table that scrolls is reached with Tab, scrolls with the arrow keys and shows a focus ring', async ({ page, baseURL }) => {
            await bootSurfaceApp(page, baseURL, { variant: cell.variant });
            await openFixtureTopic(page);
            const tables = page.locator(`${TOPIC} .sbHelpTable`);
            await expect(tables).toHaveCount(2);
            await expect(page.getByRole('region', { name: 'Table' })).toHaveCount(2);
            const wide = tables.nth(1);
            await expect(wide).toBeVisible();

            await page.locator(`${TOPIC} a[href^="https://example.com"]`).focus();
            // The link in the first paragraph comes before both tables, which are the only other stops of the topic.
            await expect(tables.first()).not.toBeFocused();
            await page.keyboard.press('Tab');
            await expect(tables.first(), 'Tab reaches the box of the short table').toBeFocused();
            await page.keyboard.press('Tab');
            await expect(wide, 'Tab reaches the box of the wide table').toBeFocused();

            const ring = await wide.evaluate((box) => {
                const probe = document.createElement('div');
                probe.style.cssText = 'box-shadow:var(--sb-focus-ring-inset)';
                box.append(probe);
                const expected = getComputedStyle(probe).boxShadow;
                probe.remove();
                return { shown: getComputedStyle(box).boxShadow, expected, outline: getComputedStyle(box).outlineStyle, focusVisible: box.matches(':focus-visible') };
            });
            expect(ring.focusVisible, 'the keyboard focus is a focus-visible one').toBe(true);
            expect(ring.shown, 'the box draws the focus ring of the app').toContain(ring.expected);
            expect(ring.outline, 'a transparent outline stands for the ring under forced colours').toBe('solid');

            expect(await wide.evaluate(box => box.scrollLeft)).toBe(0);
            await page.keyboard.press('ArrowRight');
            await expect.poll(() => wide.evaluate(box => box.scrollLeft), 'an arrow key scrolls the box').toBeGreaterThan(0);
        });
    });
}

async function readTopicColumnGeometry(page) {
    return page.locator(HELP).evaluate((dialog) => {
        const detail = dialog.querySelector('.sbHelpDetail');
        const topic = detail.querySelector(':scope > .sbHelpPage[data-sb-help-view="topic"]');
        const detailRect = detail.getBoundingClientRect();
        const topicRect = topic.getBoundingClientRect();
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;inline-size:75ch';
        topic.append(probe);
        const expectedWidth = probe.getBoundingClientRect().width;
        probe.remove();

        const readBlock = (element) => {
            const rect = element.getBoundingClientRect();
            return {
                before: rect.left - detailRect.left,
                after: detailRect.right - rect.right,
                width: rect.width,
                textAlign: getComputedStyle(element).textAlign,
                scrollWidth: element.scrollWidth,
                clientWidth: element.clientWidth,
            };
        };
        const tables = [...topic.querySelectorAll(':scope > .sbHelpTable')];
        const style = getComputedStyle(topic);
        return {
            expectedWidth,
            pageSpansDetail: Math.abs(topicRect.left - detailRect.left) <= 1 && Math.abs(topicRect.right - detailRect.right) <= 1,
            paddingLeft: parseFloat(style.paddingLeft),
            paddingRight: parseFloat(style.paddingRight),
            scrollbarGutter: style.scrollbarGutter,
            gutterWidth: topic.offsetWidth - topic.clientWidth,
            scrollsVertically: topic.scrollHeight > topic.clientHeight + 1,
            overflow: topic.scrollWidth - topic.clientWidth,
            classicAttribute: document.documentElement.hasAttribute('data-sb-classic-scrollbars'),
            blocks: {
                trail: readBlock(topic.querySelector(':scope > .sbHelpTrail')),
                title: readBlock(topic.querySelector(':scope > .sbHelpPageTitle')),
                paragraph: readBlock(topic.querySelector(':scope > p')),
                list: readBlock(topic.querySelector(':scope > ul')),
                steps: readBlock(topic.querySelector(':scope > ol.sbHelpSteps')),
                note: readBlock(topic.querySelector(':scope > .sbHelpNote')),
                shortTable: readBlock(tables[0]),
                wideTable: readBlock(tables[1]),
                more: readBlock(topic.querySelector(':scope > .sb-editor-section')),
            },
        };
    });
}

async function readSectionColumnGeometry(page) {
    return page.locator(HELP).evaluate((dialog) => {
        const detail = dialog.querySelector('.sbHelpDetail');
        const section = detail.querySelector(':scope > .sbHelpPage[data-sb-help-view="section"]');
        const detailRect = detail.getBoundingClientRect();
        const pageRect = section.getBoundingClientRect();
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;inline-size:75ch';
        section.append(probe);
        const expectedWidth = probe.getBoundingClientRect().width;
        probe.remove();

        const readBlock = (element) => {
            const rect = element.getBoundingClientRect();
            return { before: rect.left - detailRect.left, after: detailRect.right - rect.right, width: rect.width };
        };
        const style = getComputedStyle(section);
        return {
            expectedWidth,
            pageSpansDetail: Math.abs(pageRect.left - detailRect.left) <= 1 && Math.abs(pageRect.right - detailRect.right) <= 1,
            scrollbarGutter: style.scrollbarGutter,
            gutterWidth: section.offsetWidth - section.clientWidth,
            overflow: section.scrollWidth - section.clientWidth,
            blocks: {
                title: readBlock(section.querySelector(':scope > .sbHelpPageTitle')),
                description: readBlock(section.querySelector(':scope > p')),
                group: readBlock(section.querySelector(':scope > .sb-editor-section')),
            },
        };
    });
}

async function readOverviewColumnGeometry(page) {
    return page.locator(HELP).evaluate((dialog) => {
        const detail = dialog.querySelector('.sbHelpDetail');
        const overview = detail.querySelector(':scope > .sbHelpPage[data-sb-help-view="index"]');
        const panel = overview.querySelector(':scope > .sbArtPanel');
        const group = overview.querySelector(':scope > .sb-editor-section');
        const detailRect = detail.getBoundingClientRect();
        const pageRect = overview.getBoundingClientRect();
        const panelRect = panel.getBoundingClientRect();
        const groupRect = group.getBoundingClientRect();
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;inline-size:75ch';
        overview.append(probe);
        const expectedWidth = probe.getBoundingClientRect().width;
        probe.remove();

        const style = getComputedStyle(overview);
        return {
            expectedWidth,
            mode: panel.dataset.sbArtMode,
            pageSpansDetail: Math.abs(pageRect.left - detailRect.left) <= 1 && Math.abs(pageRect.right - detailRect.right) <= 1,
            scrollbarGutter: style.scrollbarGutter,
            gutterWidth: overview.offsetWidth - overview.clientWidth,
            overflow: overview.scrollWidth - overview.clientWidth,
            beforePanel: panelRect.left - detailRect.left,
            afterContent: detailRect.right - groupRect.right,
            contentWidth: groupRect.width,
        };
    });
}

test.describe('Help centres and clamps its views in wide and ultrawide detail panes', () => {
    const variant = { viewport: '1920x1080', density: 'normal', reducedMotion: 'reduce' };
    test.use(variantContextOptions(variant));

    test('centres topic, section, and Overview columns while keeping scrollbars at the pane edge and refining topic blocks', async ({ page, baseURL, browserName }) => {
        await bootSurfaceApp(page, baseURL, { variant });
        // Wide page width brings the Help Window to its 1440px ceiling so that the detail pane exceeds 75ch.
        await page.evaluate(() => {
            document.documentElement.style.setProperty('--sheldWidth', '1440px');
        });
        await openFixtureTopic(page);
        await expect(page.locator(`${TOPIC} .sbHelpTable`).first()).toBeVisible();
        await expect(page.locator(`${HELP} .sb-list-editor__detail--travelling`)).toHaveCount(0);
        await page.evaluate(() => document.fonts.ready);

        const geometry = await readTopicColumnGeometry(page);

        expect(geometry.pageSpansDetail, 'the scrolling topic page fills the detail pane').toBe(true);
        expect(geometry.overflow, 'the topic page does not scroll sideways').toBeLessThanOrEqual(1);
        expect(geometry.paddingLeft, 'wide detail pane adds centering inline padding past 16px').toBeGreaterThan(32);
        expect(Math.abs(geometry.paddingLeft - geometry.paddingRight), 'inline padding is symmetric').toBeLessThanOrEqual(1);
        for (const [name, block] of Object.entries(geometry.blocks)) {
            expect(Math.abs(block.before - block.after), `${name} is centred in the detail pane (${block.before} before, ${block.after} after)`).toBeLessThanOrEqual(1);
            expect(Math.abs(block.width - geometry.expectedWidth), `${name} matches the 75ch measure`).toBeLessThanOrEqual(1.5);
        }
        for (const name of ['title', 'paragraph', 'list', 'steps', 'note', 'more']) {
            expect(geometry.blocks[name].textAlign, `${name} keeps start-aligned text`).toBe('start');
        }
        expect(geometry.blocks.shortTable.scrollWidth, 'short table fits inside the centred 75ch column').toBeLessThanOrEqual(geometry.blocks.shortTable.clientWidth + 1);
        expect(geometry.blocks.wideTable.scrollWidth, 'wide table scrolls horizontally inside the centred 75ch column').toBeGreaterThan(geometry.blocks.wideTable.clientWidth + 1);

        await showPage(page, 'Overview', 'index');
        const overview = await readOverviewColumnGeometry(page);
        expect(overview.mode, 'Overview keeps its art panel on wide desktop').toBe('panel');
        expect(overview.pageSpansDetail, 'Overview keeps its scrollbar at the detail pane edge').toBe(true);
        expect(overview.overflow, 'Overview does not scroll sideways').toBeLessThanOrEqual(1);
        expect(overview.beforePanel, 'wide Overview adds centering margin before the art panel').toBeGreaterThan(32);
        expect(Math.abs(overview.beforePanel - overview.afterContent), `Overview composition is centred (${overview.beforePanel} before, ${overview.afterContent} after)`).toBeLessThanOrEqual(1.5);
        expect(Math.abs(overview.contentWidth - overview.expectedWidth), 'Overview content column matches the 75ch measure').toBeLessThanOrEqual(1.5);

        await showPage(page, 'Getting Around', 'section');
        const section = await readSectionColumnGeometry(page);
        expect(section.pageSpansDetail, 'section page keeps its scrollbar at the detail pane edge').toBe(true);
        expect(section.overflow, 'section page does not scroll sideways').toBeLessThanOrEqual(1);
        for (const [name, block] of Object.entries(section.blocks)) {
            expect(Math.abs(block.before - block.after), `section ${name} is centred (${block.before} before, ${block.after} after)`).toBeLessThanOrEqual(1);
            expect(Math.abs(block.width - section.expectedWidth), `section ${name} matches the 75ch measure`).toBeLessThanOrEqual(1.5);
        }

        // Open a real topic with an Open button and See Also via keyboard. In Chromium the heading that takes focus by script then
        // matches :focus-visible, which is when the dialog draws its ring; Firefox does not match it there.
        await showPage(page, 'Models and Connections', 'section');
        const topicRow = page.locator(`${HELP} [data-sb-editor-field="help-section-topic-connect-to-a-model"]`);
        await topicRow.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator(`${TOPIC}[data-sb-help-id="connect-to-a-model"]`)).toBeVisible();

        const topicPolish = await page.locator(`${TOPIC}[data-sb-help-id="connect-to-a-model"]`).evaluate((topic) => {
            const trail = topic.querySelector(':scope > .sbHelpTrail');
            const title = topic.querySelector(':scope > .sbHelpPageTitle');
            const intro = topic.querySelector(':scope > p');
            const openButton = topic.querySelector(':scope > .sbHelpOpenPage > .sbHomeFlatButton');
            const sections = [...topic.querySelectorAll(':scope > .sb-editor-section')];
            const beforeMore = sections[0]?.previousElementSibling;
            const rect = node => node.getBoundingClientRect();
            const probe = document.createElement('div');
            probe.style.cssText = 'position:absolute;visibility:hidden;background:var(--sb-raised-bg)';
            topic.append(probe);
            const raisedBg = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return {
                titleFocused: document.activeElement === title,
                titleFocusVisible: title.matches(':focus-visible'),
                titleBoxShadow: getComputedStyle(title).boxShadow,
                titleOutline: getComputedStyle(title).outlineStyle,
                buttonBackground: getComputedStyle(openButton).backgroundColor,
                raisedBg,
                buttonHeight: rect(openButton).height,
                buttonStartDelta: Math.abs(rect(openButton).left - rect(intro).left),
                trailToTitle: rect(title).top - rect(trail).bottom,
                bodyToFooterDivider: rect(sections[0]).top - rect(beforeMore).bottom,
                footerDividerWidth: getComputedStyle(sections[0]).borderBlockStartWidth,
                footerPaddingTop: parseFloat(getComputedStyle(sections[0]).paddingBlockStart),
                moreToSeeAlso: rect(sections[1]).top - rect(sections[0]).bottom,
            };
        });
        expect(topicPolish.titleFocused, 'programmatic navigation keeps screen-reader focus on the topic title').toBe(true);
        expect(topicPolish.titleFocusVisible || browserName !== 'chromium', 'keyboard navigation triggers :focus-visible in Chromium so suppression is exercised').toBe(true);
        expect(topicPolish.titleBoxShadow, 'topic title does not draw the dialog tabindex focus box').toBe('none');
        expect(topicPolish.titleOutline, 'topic title keeps outline suppressed').toBe('none');
        expect(topicPolish.buttonBackground, 'Open button uses the raised secondary fill').toBe(topicPolish.raisedBg);
        expect(topicPolish.buttonHeight, 'Open button uses the 38px secondary control floor').toBeGreaterThanOrEqual(38);
        expect(topicPolish.buttonStartDelta, 'Open button aligns flush with the reading column').toBeLessThanOrEqual(1);
        expect(topicPolish.trailToTitle, 'breadcrumb sits tightly above the topic title').toBeLessThanOrEqual(8);
        expect(topicPolish.footerDividerWidth, 'footer sections open with a 1px divider below the article').toBe('1px');
        expect(topicPolish.bodyToFooterDivider, 'body ends 24px above the footer divider').toBeGreaterThanOrEqual(22);
        expect(topicPolish.footerPaddingTop, 'footer divider leaves 24px above More Information').toBe(24);
        expect(Math.abs(topicPolish.moreToSeeAlso - 24), 'More Information and See Also sit 24px apart').toBeLessThanOrEqual(1);
    });

    test('clamps and centres Overview, Section, and Topic views on ultrawide even with content clamp disabled', async ({ page, baseURL }) => {
        await bootSurfaceApp(page, baseURL, { variant });
        await page.setViewportSize({ width: 3440, height: 1440 });
        await page.evaluate(() => {
            document.documentElement.dataset.sbContentClamp = 'off';
            document.documentElement.style.setProperty('--sheldWidth', '3440px');
        });
        await openHelp(page);
        await expect(page.locator(`${HELP} .sbHelpPage[data-sb-help-view="index"]`)).toBeVisible();
        await page.evaluate(() => document.fonts.ready);

        const overview = await readOverviewColumnGeometry(page);
        expect(overview.mode, 'ultrawide Overview stays in panel mode').toBe('panel');
        expect(overview.beforePanel, 'ultrawide Overview adds large symmetric margins').toBeGreaterThan(500);
        expect(Math.abs(overview.beforePanel - overview.afterContent), 'ultrawide Overview stays centred').toBeLessThanOrEqual(1.5);
        expect(Math.abs(overview.contentWidth - overview.expectedWidth), 'ultrawide Overview content stays at 75ch').toBeLessThanOrEqual(1.5);

        await showPage(page, 'Models and Connections', 'section');
        const section = await readSectionColumnGeometry(page);
        expect(section.blocks.group.before, 'ultrawide section adds large symmetric margins').toBeGreaterThan(500);
        expect(Math.abs(section.blocks.group.before - section.blocks.group.after), 'ultrawide section stays centred').toBeLessThanOrEqual(1.5);
        expect(Math.abs(section.blocks.group.width - section.expectedWidth), 'ultrawide section stays at 75ch').toBeLessThanOrEqual(1.5);

        await page.locator(`${HELP} [data-sb-editor-field="help-section-topic-connect-to-a-model"]`).click();
        await expect(page.locator(`${TOPIC}[data-sb-help-id="connect-to-a-model"]`)).toBeVisible();
        const topic = await page.locator(`${HELP}`).evaluate((dialog) => {
            const detailRect = dialog.querySelector('.sbHelpDetail').getBoundingClientRect();
            const paragraphRect = dialog.querySelector('.sbHelpDetail .sbHelpPage[data-sb-help-view="topic"] > p').getBoundingClientRect();
            return {
                before: paragraphRect.left - detailRect.left,
                after: detailRect.right - paragraphRect.right,
                width: paragraphRect.width,
            };
        });
        expect(topic.before, 'ultrawide topic adds large symmetric margins').toBeGreaterThan(500);
        expect(Math.abs(topic.before - topic.after), 'ultrawide topic stays centred').toBeLessThanOrEqual(1.5);
        expect(Math.abs(topic.width - section.expectedWidth), 'ultrawide topic stays at 75ch').toBeLessThanOrEqual(1.5);
    });

    test('Overview recovers from banner to centred panel when resized taller at 1.5x scale', async ({ baseURL }, testInfo) => {
        const browser = await chromium.launch({ args: ['--force-device-scale-factor=1.5', '--window-size=1440,420'] });
        try {
            const { storageState } = testInfo.project.use;
            const context = await browser.newContext({
                viewport: { width: 1440, height: 420 },
                deviceScaleFactor: 1.5,
                baseURL,
                ...(storageState ? { storageState } : {}),
                serviceWorkers: 'block',
                reducedMotion: 'reduce',
            });
            const scaledPage = await context.newPage();
            await bootSurfaceApp(scaledPage, baseURL, { variant });
            await scaledPage.setViewportSize({ width: 1440, height: 420 });
            await scaledPage.evaluate(() => {
                document.documentElement.style.setProperty('--sheldWidth', '1440px');
            });
            await openHelp(scaledPage);
            await expect(scaledPage.locator(`${HELP} .sbHelpPage[data-sb-help-view="index"] .sbArtPanel`)).toHaveAttribute('data-sb-art-mode', 'banner');

            await scaledPage.setViewportSize({ width: 1920, height: 1080 });
            await expect(scaledPage.locator(`${HELP} .sbHelpPage[data-sb-help-view="index"] .sbArtPanel`)).toHaveAttribute('data-sb-art-mode', 'panel');
            await scaledPage.evaluate(() => document.fonts.ready);

            const overview = await readOverviewColumnGeometry(scaledPage);
            expect(overview.mode, 'Overview recovers to panel mode after resizing taller at 1.5x scale').toBe('panel');
            expect(Math.abs(overview.beforePanel - overview.afterContent), 'recovered Overview stays centred').toBeLessThanOrEqual(1.5);
            expect(Math.abs(overview.contentWidth - overview.expectedWidth), 'recovered Overview content column matches 75ch').toBeLessThanOrEqual(1.5);
        } finally {
            await browser.close();
        }
    });

    test('stays centred with classic scrollbars when Help opens directly without Settings', async ({ baseURL }, testInfo) => {
        const browser = await chromium.launch({ args: ['--window-size=1920,1080'], ignoreDefaultArgs: ['--hide-scrollbars'] });
        try {
            const { storageState } = testInfo.project.use;
            const context = await browser.newContext({
                viewport: { width: 1920, height: 1080 },
                baseURL,
                ...(storageState ? { storageState } : {}),
                serviceWorkers: 'block',
                reducedMotion: 'reduce',
            });
            const page = await context.newPage();
            await bootSurfaceApp(page, baseURL, { variant });
            await page.evaluate(() => {
                document.documentElement.style.setProperty('--sheldWidth', '1440px');
            });
            expect(await page.evaluate(() => document.documentElement.hasAttribute('data-sb-classic-scrollbars')), 'boot leaves classic-scrollbar sync unset before Help opens').toBe(false);
            await openFixtureTopic(page);
            await expect(page.locator(`${TOPIC} .sbHelpTable`).first()).toBeVisible();
            await expect(page.locator(`${HELP} .sb-list-editor__detail--travelling`)).toHaveCount(0);
            await page.evaluate(() => document.fonts.ready);

            const geometry = await readTopicColumnGeometry(page);
            expect(geometry.classicAttribute, 'opening Help directly sets data-sb-classic-scrollbars').toBe(true);
            expect(geometry.scrollsVertically, 'fixture topic scrolls vertically so classic scrollbar is drawn').toBe(true);
            expect(geometry.gutterWidth, 'classic scrollbar gutters reserve measurable room').toBeGreaterThan(8);
            expect(geometry.scrollbarGutter, 'classic scrollbars reserve symmetric gutters').toBe('stable both-edges');
            expect(geometry.overflow, 'the topic page does not scroll sideways').toBeLessThanOrEqual(1);
            for (const [name, block] of Object.entries(geometry.blocks)) {
                expect(Math.abs(block.before - block.after), `${name} stays centred with classic scrollbars (${block.before} before, ${block.after} after)`).toBeLessThanOrEqual(1);
                expect(geometry.expectedWidth - block.width, `${name} loses no more than the classic scrollbar gutters`).toBeLessThanOrEqual(geometry.gutterWidth + 1);
            }

            await showPage(page, 'Getting Around', 'section');
            const section = await readSectionColumnGeometry(page);
            expect(section.scrollbarGutter, 'section reserves symmetric classic scrollbar gutters').toBe('stable both-edges');
            expect(Math.abs(section.blocks.group.before - section.blocks.group.after), 'section stays centred with classic scrollbars').toBeLessThanOrEqual(1);

            await showPage(page, 'Overview', 'index');
            const overview = await readOverviewColumnGeometry(page);
            expect(overview.scrollbarGutter, 'Overview reserves symmetric classic scrollbar gutters').toBe('stable both-edges');
            expect(Math.abs(overview.beforePanel - overview.afterContent), 'Overview stays centred with classic scrollbars').toBeLessThanOrEqual(1.5);
        } finally {
            await browser.close();
        }
    });
});

test.describe('Help Open button wrap safety on narrow mobile sheets at 200% text', () => {
    const mobileVariant = { viewport: '390x844', density: 'normal', textScale: 2, reducedMotion: 'reduce' };
    test.use(variantContextOptions(mobileVariant));

    test('long Open page buttons wrap inside narrow mobile sheets at 200% text without sideways overflow', async ({ page, baseURL }) => {
        await bootSurfaceApp(page, baseURL, { variant: mobileVariant });
        await page.setViewportSize({ width: 320, height: 640 });
        await page.evaluate(async () => {
            const { openHelpWindow } = await import('/scripts/sillybunny-help/help-window.js');
            await openHelpWindow({ topicId: 'keyboard-shortcuts' });
        });
        await expect(page.locator(`${TOPIC}[data-sb-help-id="keyboard-shortcuts"]`)).toBeVisible();
        await page.evaluate(() => document.fonts.ready);

        const wrapMetrics = await page.locator(`${TOPIC}[data-sb-help-id="keyboard-shortcuts"]`).evaluate((topic) => {
            const button = topic.querySelector('.sbHelpOpenPage > .sbHomeFlatButton');
            const body = topic.closest('.sb-dialog__body');
            return {
                text: button.textContent,
                buttonRight: button.getBoundingClientRect().right,
                bodyRight: body.getBoundingClientRect().right,
                bodyOverflow: body.scrollWidth - body.clientWidth,
            };
        });
        expect(wrapMetrics.text).toBe('Open Keyboard Shortcuts');
        expect(wrapMetrics.buttonRight, 'wrapped Open button stays inside the 320px sheet').toBeLessThanOrEqual(wrapMetrics.bodyRight + 1);
        expect(wrapMetrics.bodyOverflow, 'wrapped Open button causes no sideways overflow').toBeLessThanOrEqual(1);
    });
});

test.describe('Help desktop open animation stays settled with motion enabled', () => {
    const variant = { viewport: '1920x1080', density: 'normal', reducedMotion: 'no-preference' };
    test.use(variantContextOptions(variant));

    test('opens settled in split view with no gap, travelling slide, or banner flash', async ({ page, baseURL }) => {
        await bootSurfaceApp(page, baseURL, { variant });
        await page.evaluate(() => {
            document.body.classList.remove('reduced-motion');
        });
        const motionActive = await page.evaluate(() => !document.body.classList.contains('reduced-motion') && !matchMedia('(prefers-reduced-motion: reduce)').matches);
        expect(motionActive, 'motion is active before sampling frames').toBe(true);

        const traceOpen = async (topicId = null) => page.evaluate(async (id) => {
            // Wait two quiet frames so boot layout does not overlap the first sampled frame.
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const { openHelpWindow } = await import('/scripts/sillybunny-help/help-window.js');
            const frames = [];
            let running = true;
            const sample = () => {
                const dialog = document.querySelector('dialog.sb-dialog-host[open] .sbHelpDialog');
                if (dialog) {
                    const sidebar = dialog.querySelector('.sbHelpSidebar');
                    const detail = dialog.querySelector('.sbHelpDetail');
                    const helpPage = detail?.querySelector('.sbHelpPage');
                    const panel = helpPage?.querySelector('.sbArtPanel');
                    const sr = sidebar?.getBoundingClientRect();
                    const dr = detail?.getBoundingClientRect();
                    frames.push({
                        detailWidth: dr?.width ?? 0,
                        gap: (sr && dr) ? dr.left - sr.right : null,
                        travelling: detail?.classList.contains('sb-list-editor__detail--travelling') ?? false,
                        view: helpPage?.dataset.sbHelpView ?? null,
                        artMode: panel?.dataset.sbArtMode ?? null,
                        aside: dialog.style.getPropertyValue('--sb-dialog-aside') || '0',
                    });
                }
                if (running) requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
            const handle = await openHelpWindow(id ? { topicId: id } : {});
            // At least 600 ms and eight frames: a loaded browser paints fewer frames in the same time.
            const started = performance.now();
            while (performance.now() - started < 600 || (frames.length < 8 && performance.now() - started < 5000)) {
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            running = false;
            await handle.close();
            await handle.closed;
            return frames;
        }, topicId);

        const overviewFrames = await traceOpen();
        expect(overviewFrames.length, 'sampled frames across the Help open animation').toBeGreaterThan(5);
        expect(overviewFrames.some(frame => frame.travelling), 'Help never runs an internal List-to-Split slide on desktop open').toBe(false);
        expect(overviewFrames.every(frame => frame.detailWidth > 0 && frame.gap !== null && Math.abs(frame.gap) <= 2), 'detail stays visible and adjacent to the sidebar on every frame').toBe(true);
        expect([...new Set(overviewFrames.map(frame => frame.artMode))], 'Overview art starts in panel mode on frame 0 without flashing banner').toEqual(['panel']);

        const topicFrames = await traceOpen('connect-to-a-model');
        expect(topicFrames.length, 'sampled frames across direct topic Help open').toBeGreaterThan(5);
        expect(topicFrames.some(frame => frame.travelling), 'direct topic open runs no internal slide').toBe(false);
        expect(topicFrames.every(frame => frame.detailWidth > 0 && frame.gap !== null && Math.abs(frame.gap) <= 2), 'direct topic detail stays visible and adjacent to the sidebar').toBe(true);
        expect([...new Set(topicFrames.map(frame => frame.view))], 'direct topic open renders the topic on frame 0 without flashing Overview').toEqual(['topic']);
        expect([...new Set(topicFrames.map(frame => frame.aside))], 'direct topic open does not widen the dialog for Overview art').toEqual(['0']);
    });
});
