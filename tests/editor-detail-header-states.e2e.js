import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { bootApp } from './support/app/boot.js';
import { agentFixture } from './fixtures/in-chat-agents-editor.js';
import { openAgentList, openPersonaList, openPromptList, openWorldInfoEntries } from './helpers/surfaces/list-steps.js';
import { inEngines } from './support/engines.js';

// A header icon control of an editor's detail (Back, item menu, Edit/Preview toggle) is drawn like the one of the editor's own
// list: the same colour, corners and hover fill, and the shared pressed fill while the pointer is down. A resting rule of the
// editor that names an id or its own `.menu_button` rule would outrank the shared rules and reset one of the states.

const BOOK = 'SB_DETAIL_HEADER_BOOK';
const AGENT = agentFixture({ id: 'detail-header-agent', name: 'Detail header agent', tags: [] });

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
        pressesHeader: false,
    },
    {
        name: 'Persona',
        openList: openPersonaList,
        listButton: '#PersonaManagement .sb-persona-list-header .sb-header-icon-button[aria-label="Search"]',
        row: '#PersonaManagement .sb-persona-row',
        rowMenu: row => row.getByRole('button', { name: /^Actions for / }),
        openDetail: '#PersonaManagement .sb-persona-row',
        header: '#PersonaManagement .sb-persona-editor .sb-persona-entry-header',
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

    async function pointerDownOn(page, target) {
        const box = await target.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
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
            if (surface.pressesHeader === false) continue;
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
            await page.keyboard.press('Escape');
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
});
