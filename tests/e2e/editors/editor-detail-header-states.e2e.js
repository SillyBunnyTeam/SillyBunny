import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { agentFixture } from '../../support/fixtures/in-chat-agents-editor.js';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { openAgentList, openPersonaList, openPromptList, openWorldInfoEntries } from '../../support/helpers/surfaces/list-steps.js';
import { BUNDLED_THEME_NAMES, selectTheme } from '../../support/helpers/page-contrast.js';
import { inEngines } from '../../support/engines.js';

// A header icon control of an editor's detail (Back, item menu, Edit/Preview toggle) is drawn like the one of the editor's own
// list: the same colour, corners and hover fill, and the shared pressed fill while the pointer is down. A resting rule of the
// editor that names an id or its own `.menu_button` rule would outrank the shared rules and reset one of the states.

const BOOK = 'SB_DETAIL_HEADER_BOOK';
const AGENT = agentFixture({ id: 'detail-header-agent', name: 'Detail header agent', tags: [] });
const PERSONA_AVATAR = 'sb-detail-header-persona.png';

const entries = Object.fromEntries([0, 1, 2].map(uid => [uid, {
    uid, comment: `Header entry ${uid}`, key: [`k${uid}`], keysecondary: [], content: `Entry ${uid}`, constant: false, vectorized: false,
    selective: true, order: 100, position: 0, disable: false, displayIndex: uid,
}]));

const SURFACES = [
    {
        name: 'World Info',
        openList: page => openWorldInfoEntries(page, BOOK),
        listButton: '#WorldInfo .sb-wi-list-header .sb-header-icon-button[aria-label="Search"]',
        row: '#WorldInfo .sb-wi-row',
        rowMenu: row => row.locator('.sb-wi-row-menu'),
        openDetail: '#WorldInfo .sb-wi-row',
        header: '#WorldInfo .sb-wi-entry .sb-wi-entry-header',
    },
    {
        name: 'Persona',
        openList: openPersonaList,
        listButton: '#PersonaManagement [data-action-id="search"]',
        // The row of the persona in use has a fill of its own.
        row: '#PersonaManagement .sb-persona-row:not([aria-current])',
        rowMenu: row => row.getByRole('button', { name: /^Actions for / }),
        openDetail: '#PersonaManagement .sb-persona-row [aria-label="Edit"]',
        header: '.sb-persona-editor .sb-persona-entry-header',
    },
    {
        name: 'Prompt',
        openList: page => openPromptList(page, 'chat-completion'),
        listButton: '.sb-prompt-editor .sb-prompt-list-header .sb-header-icon-button[aria-label="Search Prompts"]',
        row: '.sb-prompt-editor .sb-prompt-row[data-prompt-id="main"]',
        rowMenu: null,
        openDetail: '.sb-prompt-editor .sb-prompt-row[data-prompt-id="main"] .sb-prompt-row-name',
        header: '.sb-prompt-detail .sb-prompt-detail-header',
    },
    {
        name: 'Agent',
        openList: openAgentList,
        listButton: '.ica-agents-editor .sb-list-header .sb-header-icon-button[aria-label="Search Agents"]',
        row: `.ica-agents-editor [data-sb-list-key="agent:${AGENT.id}"]`,
        rowMenu: null,
        openDetail: `.ica-agents-editor [data-sb-list-key="agent:${AGENT.id}"]`,
        header: '.ica-agents-editor .ica-agent-detail .sb-persona-entry-header',
    },
];

inEngines(() => {
    test.beforeEach(async ({ page }) => {
        await page.route('**/api/avatars/get', async route => {
            const avatars = await fetchJsonOrSkip(route);
            if (avatars) await route.fulfill({ json: [...avatars, PERSONA_AVATAR] });
        });
        await page.route('**/api/worldinfo/**', route => {
            const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
            const buffer = route.request().postDataBuffer();
            const payload = buffer ? JSON.parse((route.request().headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString()) : {};
            if (endpoint === 'get') return route.fulfill({ status: payload.name === BOOK ? 200 : 404, json: payload.name === BOOK ? { entries } : {} });
            if (endpoint === 'list') return route.fulfill({ json: [{ name: BOOK, entries }] });
            return route.abort();
        });
        await bootApp(page, {
            writes: 'stubbed',
            backend: 'openai',
            settings: (settings, answer) => {
                answer.world_names = [BOOK];
                settings.power_user.personas = { ...settings.power_user.personas, [PERSONA_AVATAR]: 'Header persona' };
                answer.inChatAgents = [AGENT];
            },
        });
        await page.emulateMedia({ reducedMotion: 'reduce' });
    });

    /** A colour or length that a custom property resolves to, read through a probe so that the value is the computed one. */
    const resolve = (page, property, token) => page.evaluate(([name, value]) => {
        const probe = document.createElement('i');
        probe.style.setProperty(name, `var(${value})`);
        document.body.append(probe);
        const computed = getComputedStyle(probe)[name];
        probe.remove();
        return computed;
    }, [property, token]);

    const paint = (page, token) => resolve(page, 'background-color', token);

    async function readButton(button) {
        return button.evaluate(node => {
            const icon = node.querySelector('i, svg') ?? node;
            const style = getComputedStyle(node);
            return {
                iconColor: getComputedStyle(icon).color, iconOpacity: getComputedStyle(icon).opacity, borderWidth: style.borderTopWidth,
                outlineStyle: style.outlineStyle, radius: style.borderRadius, background: style.backgroundColor,
            };
        });
    }

    async function pointerOver(page, target) {
        const box = await target.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    }

    async function pointerDownOn(page, target) {
        await pointerOver(page, target);
        await page.mouse.down();
    }

    /** Ends a press away from its target, so that no click follows it. */
    async function releaseAway(page) {
        await page.mouse.move(2, 2);
        await page.mouse.up();
    }

    /** Opens the list of the surface, reads its search button, opens the detail and checks each icon control of the detail header. */
    async function expectDetailHeader(page, surface, { pointer }) {
        await surface.openList(page);
        const listButton = page.locator(surface.listButton).first();
        await expect(listButton).toBeVisible();
        const rest = await readButton(listButton);
        const flatHover = await paint(page, '--sb-flat-hover-bg');
        const flatActive = await paint(page, '--sb-flat-active-bg');

        await page.locator(surface.openDetail).first().evaluate(node => node.click());
        const header = page.locator(surface.header).first();
        await expect(header).toBeVisible();
        const buttons = header.locator('.sb-header-icon-button:visible');
        const count = await buttons.count();
        expect(count, 'the detail header has icon controls').toBeGreaterThanOrEqual(2);

        for (let index = 0; index < count; index++) {
            const button = buttons.nth(index);
            const label = await button.getAttribute('aria-label');
            await expect(button, `${label} is a shared editor icon button`).toHaveClass(/\bsb-editor-icon-button\b/);
            const state = await readButton(button);
            expect(state.iconColor, `${label} icon colour`).toBe(rest.iconColor);
            expect(state.iconOpacity, `${label} icon opacity`).toBe(rest.iconOpacity);
            expect(state.borderWidth, `${label} border`).toBe('0px');
            expect(state.outlineStyle, `${label} outline`).toBe('none');
            expect(state.radius, `${label} corners`).toBe(rest.radius);
            if (!pointer) continue;

            await button.hover();
            await expect.poll(() => readButton(button).then(read => read.background), `${label} hover fill`).toBe(flatHover);
            await page.mouse.move(2, 2);
            await pointerDownOn(page, button);
            await expect.poll(() => readButton(button).then(read => read.background), `${label} pressed fill`).toBe(flatActive);
            await releaseAway(page);
        }
    }

    /** Presses the row, and the menu of the row where it has one, and reads the fill that each shows while the pointer is down. */
    async function expectPressedRow(page, surface) {
        await surface.openList(page);
        const row = page.locator(surface.row).first();
        const menu = surface.rowMenu?.(row);
        // A row that activates presses at the boxed-row fill; the buttons in the list press at the flat fill. The menu is pressed first,
        // because a press on a row can open its detail, and an open detail hides the menus of the list.
        const targets = menu ? [[menu, await paint(page, '--sb-flat-active-bg')]] : [];
        targets.push([row, await paint(page, '--sb-row-active-bg')]);
        for (const [target, pressed] of targets) {
            await expect(target).toBeVisible();
            await pointerDownOn(page, target);
            await expect.poll(() => readButton(target).then(read => read.background), 'pressed fill').toBe(pressed);
            await releaseAway(page);
        }
    }

    test.describe('1440px', () => {
        test.use({ viewport: { width: 1440, height: 900 } });

        for (const surface of SURFACES) {
        // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectDetailHeader`.
            test(`${surface.name} detail header icon controls are drawn as the list's, hover and press at the shared fills`, async ({ page }) => {
                await expectDetailHeader(page, surface, { pointer: true });
            });

            // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectPressedRow`.
            test(`${surface.name} rows and the row menu show the shared pressed fill while the pointer is down`, async ({ page }) => {
                await expectPressedRow(page, surface);
            });
        }
    });

    test.describe('390px', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        for (const surface of SURFACES) {
        // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectDetailHeader`.
            test(`${surface.name} detail header icon controls are drawn as the list's`, async ({ page }) => {
                await expectDetailHeader(page, surface, { pointer: false });
            });
        }
    });

    /** The bundled themes in groups, so that each test switches and reads a few of them and stays well inside the time of a test. */
    const THEMES_PER_TEST = 3;
    const THEME_GROUPS = Array.from({ length: Math.ceil(BUNDLED_THEME_NAMES.length / THEMES_PER_TEST) },
        (_, index) => BUNDLED_THEME_NAMES.slice(index * THEMES_PER_TEST, (index + 1) * THEMES_PER_TEST));
    const HEADER_BUTTONS = '#WorldInfo .sb-wi-entry .sb-wi-entry-header .sb-header-icon-button';

    /**
 * Reads the states of the World Info entry header's icon controls in each theme: the hover fill and the pressed fill (an id rule of the
 * editor once showed the hover fill while the pointer was down), the focus ring, and that a disabled control shows no fill. The states
 * are forced on every control at once through the DevTools protocol, which a walk over every theme needs to stay within the time of a
 * test; the pointer itself is driven in `expectDetailHeader`.
 */
    async function expectHeaderStatesInThemes(page, themes) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('DOM.enable');
        await cdp.send('CSS.enable');
        await openWorldInfoEntries(page, BOOK);
        await page.locator('#WorldInfo .sb-wi-row').first().evaluate(node => node.click());
        await expect(page.locator(HEADER_BUTTONS).first()).toBeVisible();
        // The fills are read at rest, so that a read never lands inside the fade between two of them.
        await page.addStyleTag({ content: '.sb-wi-entry-header .sb-header-icon-button { transition: none !important; }' });
        const read = () => page.locator(HEADER_BUTTONS).evaluateAll(nodes => nodes.map((node) => {
            const style = getComputedStyle(node);
            return { label: node.getAttribute('aria-label'), fill: style.backgroundColor, ring: style.boxShadow, opacity: style.opacity };
        }));
        const setDisabled = disabled => page.locator(HEADER_BUTTONS).evaluateAll((nodes, value) => nodes.forEach((node) => { node.disabled = value; }), disabled);

        for (const theme of themes) {
            await selectTheme(page, theme);
            const [flatHover, flatActive, ring, disabledOpacity] = await Promise.all([
                paint(page, '--sb-flat-hover-bg'), paint(page, '--sb-flat-active-bg'),
                resolve(page, 'box-shadow', '--sb-focus-ring-inset'), resolve(page, 'opacity', '--sb-disabled-opacity'),
            ]);
            const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
            const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: HEADER_BUTTONS });
            const forceAll = states => Promise.all(nodeIds.map(nodeId => cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: states })));
            const rest = await read();
            expect(rest.length, 'the detail header has icon controls').toBeGreaterThanOrEqual(2);
            const of = (readings, key) => readings.map(reading => `${reading.label}: ${reading[key]}`);
            const every = (readings, key, value) => readings.map(reading => `${reading.label}: ${value ?? reading[key]}`);

            await forceAll(['hover']);
            expect(of(await read(), 'fill'), `${theme}: hover fill`).toEqual(every(rest, 'fill', flatHover));
            await forceAll(['hover', 'active']);
            expect(of(await read(), 'fill'), `${theme}: pressed fill`).toEqual(every(rest, 'fill', flatActive));
            await forceAll(['focus', 'focus-visible']);
            expect(of(await read(), 'ring'), `${theme}: focus ring`).toEqual(every(rest, 'ring', ring));

            await forceAll([]);
            await setDisabled(true);
            const disabled = await read();
            expect(of(disabled, 'opacity'), `${theme}: a disabled control is dimmed`).toEqual(every(rest, 'opacity', disabledOpacity));
            await forceAll(['hover']);
            expect(of(await read(), 'fill'), `${theme}: a disabled control shows no hover fill`).toEqual(of(disabled, 'fill'));
            await forceAll(['hover', 'active']);
            expect(of(await read(), 'fill'), `${theme}: a disabled control shows no pressed fill`).toEqual(of(disabled, 'fill'));
            await forceAll([]);
            await setDisabled(false);
        }
    }

    for (const { width, height } of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        test.describe(`${width}px bundled themes`, () => {
            test.use({ viewport: { width, height } });

            for (const themes of THEME_GROUPS) {
            // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectHeaderStatesInThemes`.
                test(`World Info detail header icon controls keep their states in the themes ${themes[0]} to ${themes.at(-1)}`, async ({ page, browserName }) => {
                // eslint-disable-next-line playwright/no-skipped-test -- the DevTools protocol exists in Chromium only
                    test.skip(browserName !== 'chromium', 'the states are forced with the DevTools protocol');
                    await expectHeaderStatesInThemes(page, themes);
                });
            }
        });
    }
});
