import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { applyWelcomeSettings } from '../../support/helpers/welcome-dialog.js';
import { openPromptList } from '../../support/helpers/surfaces/list-steps.js';

test.use({ contextOptions: { reducedMotion: 'no-preference' } });

const EDITOR = '.ica-agents-editor';
const ROW = '.ica-agent-row[data-agent-id="qa-3"]';
const PROMPTS = '.sb-prompt-editor';

async function openAgents(page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await bootApp(page, { writes: 'stubbed', backend: 'openai', settings: settings => applyWelcomeSettings(settings) });
    await page.evaluate(async () => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        store.loadAgents(Array.from({ length: 24 }, (_, index) => ({
            ...store.createDefaultAgent(), id: `qa-${index}`, name: `QA Agent ${index}`, prompt: `QA prompt ${index}`,
            description: 'QA description for a row', category: 'custom', phase: 'pre', enabled: false, favorite: false,
            injection: { role: 0, order: index * 10, position: 0, depth: 0, scan: false },
        })));
        store.setGlobalSettings({ enabled: true, separateRecentChats: false });
        (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
    });
    await openPage(page, 'left:agents');
    await expect(page.locator(`${EDITOR} ${ROW}`)).toBeVisible();
    await holdSlides(page, EDITOR);
}

/** Holds each slide of a list at its first frame, so that a read sees the page as the slide found it. `release()` ends them. */
async function holdSlides(page, selector) {
    await page.evaluate(selector => {
        const editor = document.querySelector(selector);
        const animate = Element.prototype.animate;
        const state = { held: [], rowWrites: 0 };
        Element.prototype.animate = function holdingAnimate(...args) {
            const animation = animate.apply(this, args);
            if (editor.contains(this) && this.matches('.sb-list-editor__sidebar, .sb-list-editor__detail')) {
                animation.pause();
                state.held.push(animation);
            }
            return animation;
        };
        // A redraw of the Agents list replaces the badge of each row. The roving tab stop writes attributes only, when the focus returns to a row.
        const rows = editor.querySelector('.ica-agents-body');
        if (rows) new MutationObserver(records => { state.rowWrites += records.length; }).observe(rows, { subtree: true, childList: true });
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        state.until = async test => { for (let index = 0; index < 600 && !test(); index++) await frame(); };
        // The list has settled when no row has been written for a while: token counts arrive late and draw the rows again.
        state.quiet = async () => {
            let calm = 0;
            let seen = state.rowWrites;
            while (calm < 30) {
                await frame();
                calm = state.rowWrites === seen ? calm + 1 : 0;
                seen = state.rowWrites;
            }
        };
        state.seek = fraction => {
            for (const animation of state.held) {
                const { endTime } = animation.effect.getComputedTiming();
                animation.currentTime = Math.min(endTime * fraction, endTime - 0.5);
            }
        };
        state.release = async () => {
            const held = state.held.splice(0);
            held.forEach(animation => animation.finish());
            await state.until(() => editor.dataset.sliding === undefined && !editor.querySelector('.sb-list-editor__detail--travelling'));
        };
        window.__slide = state;
    }, selector);
}

inEngines(() => {
    test.describe('the work of a list editor slide', () => {
        test('the list is no size container while its width animates, and is one again when the slide ends', async ({ page }) => {
            await openAgents(page);
            const read = await page.evaluate(async ({ selector, row }) => {
                const editor = document.querySelector(selector);
                const sidebar = editor.querySelector('.sb-list-editor__sidebar');
                const state = window.__slide;
                const containerType = () => getComputedStyle(sidebar).containerType;
                const steps = { rest: containerType() };
                editor.querySelector(row).click();
                await state.until(() => state.held.length >= 2);
                steps.opening = containerType();
                await state.release();
                steps.open = containerType();
                editor.querySelector('.sb-list-editor__detail').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                await state.until(() => state.held.length >= 2);
                steps.closing = containerType();
                await state.release();
                steps.closed = containerType();
                return steps;
            }, { selector: EDITOR, row: ROW });
            expect(read).toEqual({ rest: 'inline-size', opening: 'normal', open: 'inline-size', closing: 'normal', closed: 'inline-size' });
        });

        test('closing an entry draws no row again before the slide starts', async ({ page }) => {
            await openAgents(page);
            const rowWrites = await page.evaluate(async ({ selector, row }) => {
                const editor = document.querySelector(selector);
                const state = window.__slide;
                editor.querySelector(row).click();
                await state.until(() => state.held.length >= 2);
                await state.release();
                await state.quiet();
                const before = state.rowWrites;
                editor.querySelector('.sb-list-editor__detail').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                await state.until(() => state.held.length >= 2);
                const writes = state.rowWrites - before;
                await state.release();
                return writes;
            }, { selector: EDITOR, row: ROW });
            expect(rowWrites, 'nodes added or removed in the list between the key and the first frame of the slide').toBe(0);
        });

        test('the rows of a narrow list keep their split form from the first frame of a slide to its last', async ({ page }) => {
            // A window this wide leaves the Prompt Manager a sidebar at its least width, where its rows drop their icons and tighten.
            await page.setViewportSize({ width: 1024, height: 768 });
            await bootApp(page, { writes: 'stubbed', backend: 'openai', settings: settings => applyWelcomeSettings(settings) });
            await openPromptList(page, 'chat-completion');
            await holdSlides(page, PROMPTS);
            const read = await page.evaluate(async selector => {
                const editor = document.querySelector(selector);
                const sidebar = editor.querySelector('.sb-list-editor__sidebar');
                const state = window.__slide;
                const rows = () => [...editor.querySelectorAll('.sb-prompt-row:not(.sb-prompt-row--template)')].filter(row => row.getClientRects().length);
                const form = () => ({
                    rows: rows().length > 0,
                    padding: [...new Set(rows().map(row => getComputedStyle(row).paddingInlineStart))],
                    icons: rows().filter(row => row.querySelector('.ds-entity-row__avatar')?.getClientRects().length).length,
                    narrowestTitle: Math.min(...rows().map(row => row.querySelector('.ds-entity-row__text').getBoundingClientRect().width)),
                });
                const slide = async start => {
                    start();
                    await state.until(() => state.held.length >= 2);
                    const steps = [];
                    for (const fraction of [0, 0.5, 1]) {
                        state.seek(fraction);
                        steps.push(form());
                    }
                    await state.release();
                    return steps;
                };
                const open = await slide(() => rows()[0].click());
                const split = { width: sidebar.getBoundingClientRect().width, ...form() };
                const close = await slide(() => editor.querySelector('.sb-prompt-detail [aria-label="Back to Prompt List"]').click());
                return { split, open, close };
            }, PROMPTS);
            expect(read.split.width).toBeLessThan(300);
            for (const step of [...read.open, ...read.close]) expect(step).toMatchObject({ rows: true, padding: ['6px'], icons: 0 });
            // The close slide starts with the subtitles and menus of the closed list, which narrow the titles for another reason.
            for (const step of read.open) expect(step.narrowestTitle).toBeGreaterThanOrEqual(read.split.narrowestTitle - 1);
        });
    });
});
