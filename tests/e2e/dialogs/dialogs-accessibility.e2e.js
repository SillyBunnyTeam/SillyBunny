/* eslint-disable playwright/no-conditional-in-test, playwright/no-conditional-expect -- A modal and a non-modal surface, and a floating and a sheet layout, take different checks. */
import { expect, test } from '@playwright/test';
import { dialog as archiveDialog, isCollapsed, rows, waitForDetail } from '../../support/helpers/chats-archive.js';
import { a11yShot, expectSingleFocusRing, labelInNameProblems, settleTransitions, tabUntil, walkTabOrder } from '../../support/helpers/dialog-accessibility.js';
import { MIN_RING_WIDTH } from '../../support/helpers/focus-ring-carriers.js';
import { openPage } from '../../support/app/open.js';
import { waitForFocusInside } from '../../support/helpers/overlay-focus.js';
import { DESKTOP, PHONE, SURFACES, TEXT_SCALE, bootHomeWithDeletedReisen, bootMisc, bootMiscWithChat, openArchiveList, pressKey } from '../../support/helpers/dialog-accessibility-surfaces.js';
import { inEngines } from '../../support/engines.js';

/**
 * Accessibility checks for the dialog frame, the Chat Archive, action-menu sheets and side panels:
 * keyboard only, forced colours and 200% text. Run with SILLYBUNNY_A11Y_SHOTS=<dir> to keep screenshots.
 *
 * Motion is off (`reduced_motion` true and `prefers-reduced-motion: reduce`) everywhere except the
 * `with motion` test, because a running transition makes a computed colour or box a half-way value, and
 * a closing dialog keeps `[open]` until its animation ends. The `with motion` test covers that closing path.
 *
 * Text size: the app scales text through `power_user.font_scale`, which sets `--fontScale` and so
 * `--mainFontSize`. The settings slider stops at 1.5, but the stored value is applied as it is, so the
 * 200% checks set it to 2 in the intercepted settings. A root `font-size: 200%` changes nothing in the
 * dialogs, because their text does not use rem.
 *
 * Opening: where a step before the trigger is programmatic, the surface says why. Triggers are pressed
 * with Enter, the way a keyboard user does; the `Enter` tests below cover the double click that once
 * made that unsafe for a real `<button>`.
 */

// Elements that shorten their text with an ellipsis on purpose (a title, or the value shown in a select row).
// Everything else must show its full label.
// An entry row's title ellipsizes while the row is empty and not being edited, as AdwEntryRow's empty title does; it floats at Caption size on focus.
const ELLIPSIZING = ['.sb-dialog__title', '.sb-dialog__subtitle', '.ds-select-row__trigger', '.ds-row-entry--floating .ds-row-entry__title'];

// A control that the browser gives no name shows in the accessibility snapshot as its role alone, with at most its states after it.
const UNNAMED_CONTROL = /^\s*- (?:button|link|textbox|searchbox|switch|checkbox|radio|combobox|slider|spinbutton|tab|menuitem|option)(?: \[[^\]]+\])*:?\s*$/;

// --- Checks ---------------------------------------------------------------------------------------------

/** The alpha of a computed colour string such as `rgb(0, 0, 0)` or `color(srgb 0 0 0 / 0.5)`. */
function alphaOf(colour) {
    const slash = colour.match(/\/\s*([\d.]+%?)\s*\)$/);
    if (slash) return slash[1].endsWith('%') ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
    const legacy = colour.match(/^rgba\(([^)]+)\)$/);
    return legacy && legacy[1].split(',').length > 3 ? parseFloat(legacy[1].split(',')[3]) : 1;
}

const insideOnly = stops => stops.filter(stop => stop.kind === 'element' && stop.inside);
const outsideLabels = stops => stops.filter(stop => stop.kind === 'element' && !stop.inside).map(stop => stop.label);
const focusStateOf = (page, surface) => page.evaluate(selector => window.sbA11y.focusState(selector), surface.rootSelector);

// A control that a card or row lays over itself draws no ring: its drawer does (`surface.ringDrawers`, DESIGN.md, Focus Ring).
const drawerDrawsRing = stop => (stop.drawerRing?.width ?? 0) >= MIN_RING_WIDTH;

function focusProblems(stops, { forcedColours = false } = {}) {
    const shown = insideOnly(stops);
    const missing = shown
        .filter(stop => !(forcedColours ? stop.outline : stop.outline || stop.shadow || drawerDrawsRing(stop)))
        .map(stop => `${stop.label} outline ${stop.outlineDetail}, shadow ${stop.shadowDetail}${stop.drawerRing ? `, drawer ${stop.drawerRing.path} ring ${stop.drawerRing.width}px` : ''}`);
    // Forced colours paint no shadow, so two rings only exist in the normal rendering.
    const doubled = forcedColours ? [] : shown
        .filter(stop => stop.outline && stop.insetRing)
        .map(stop => `${stop.label} draws an outline (${stop.outlineDetail}) and a shadow ring (${stop.shadowDetail})`);
    const doubledOnDrawer = forcedColours ? [] : shown
        .filter(stop => drawerDrawsRing(stop) && (stop.outline || stop.shadow))
        .map(stop => `${stop.label} draws a ring (${stop.outlineDetail}, ${stop.shadowDetail}) and so does its drawer ${stop.drawerRing.path}`);
    // A ring in the colour of the control's own fill is invisible, as on a checked segment filled with Highlight.
    const hidden = shown
        .filter(stop => stop.outlineOnFill)
        .map(stop => `${stop.label} outline ${stop.outlineDetail} has the colour of its fill ${stop.fillDetail}`);
    const lost = shown
        .filter(stop => stop.outlineOnBackdrop)
        .map(stop => `${stop.label} outline ${stop.outlineDetail} has the colour of what is behind it`);
    return [...missing, ...doubled, ...doubledOnDrawer, ...hidden, ...lost];
}

/** Tab through a modal until the walk ends; through a panel until it leaves. */
function walkSurface(page, surface) {
    return surface.modal
        ? walkTabOrder(page, surface.rootSelector, { ringDrawers: surface.ringDrawers })
        : walkTabOrder(page, surface.rootSelector, { untilOutside: true, ringDrawers: surface.ringDrawers });
}

/** The walk that a surface's stops are read from: at least one stop inside it, and each shows one focus indicator. */
function expectFocusIndicators(stops) {
    expect.soft(insideOnly(stops).length, 'focusable stops').toBeGreaterThan(0);
    expect.soft(focusProblems(stops)).toEqual([]);
}

/**
 * A modal holds the focus when no stop lies outside it and the walk passes its last control. A browser with controls
 * wraps the focus through them, and one without keeps it on the last control, so a wrap is not required.
 * @returns The forward walk, whose stops carry the focus indicator fields.
 */
async function expectTabForwardStaysInside(page, surface) {
    const forward = await walkSurface(page, surface);
    expect(outsideLabels(forward.stops), 'Tab reached the page behind').toEqual([]);
    expect(forward.wrapped || forward.stuck, 'Tab ends inside the modal').toBe(true);
    expect(forward.reachedLast, 'Tab reaches the last control of the modal').toBe(true);
    return forward;
}

/**
 * The walk starts on the last control, where a user who tabbed through the modal is. A modal can open with its focus on the
 * first control, and Shift+Tab from there leaves the controls in a browser that does not wrap the focus (Firefox puts it on
 * the dialog and keeps it there), so a walk from the opening focus never passes the rest.
 */
async function expectTabBackwardStaysInside(page, surface) {
    await page.evaluate(selector => window.sbA11y.focusLastTabbable(selector), surface.rootSelector);
    const backward = await walkTabOrder(page, surface.rootSelector, { backwards: true });
    expect(outsideLabels(backward.stops), 'Shift+Tab reached the page behind').toEqual([]);
    expect(backward.wrapped || backward.stuck, 'Shift+Tab ends inside the modal').toBe(true);
    expect(backward.reachedFirst, 'Shift+Tab reaches the first control of the modal').toBe(true);
}

async function expectTabStaysInside(page, surface) {
    const forward = await expectTabForwardStaysInside(page, surface);
    await expectTabBackwardStaysInside(page, surface);
    return forward;
}

/** A non-modal surface lets the focus go on: Tab reaches an element outside it, or the walk stays on the last control of the page, where nothing follows. */
async function tabLeavesOrPageEnds(page, walk) {
    if (walk.leftRoot) return true;
    const ends = await page.evaluate(() => window.sbA11y.tabbableEnds('body'));
    return walk.stuck && walk.stops.at(-1).id === ends?.last;
}

async function pressEscapeSteps(page, surface, context, opener) {
    if (surface.pushPage) await surface.pushPage(page, context);
    for (const step of surface.escapes) {
        // A step names its own way out where Escape cannot be it, as on the last page of a first run.
        await (step.act ? step.act(page, context) : pressKey(page, 'Escape'));
        if (step.closes) await expect(surface.isOpen(page)).toHaveCount(0);
        await step.check(page, context);
        const target = step.closes ? opener : step.focus(page, context);
        const active = await page.evaluate(() => window.sbA11y.focusState('body'));
        await expect(target, `focus after Escape is on ${active.label ?? 'the document'}`).toBeFocused();
    }
}

/**
 * Marks the test as an expected failure when the surface lists a product defect for this check and width, as
 * `knownBugs: [{ check, widths?, why }]`. The run stays green, and the test turns red once the defect is fixed, which is
 * the cue to delete the entry.
 */
function expectKnownBugs(surface, check, viewport) {
    const known = (surface.knownBugs ?? []).filter(bug => bug.check === check && (!bug.widths || bug.widths.includes(viewport.width)));
    test.fail(known.length > 0, known.map(bug => bug.why).join('; '));
}

inEngines(() => {
    for (const surface of SURFACES) {
        test.describe(`${surface.title}`, () => {
            for (const viewport of surface.viewports) {
                const size = `${viewport.width}×${viewport.height}`;

                test.describe(size, () => {
                // The walk of the focus indicators shares this test's page and its forward walk: a test of its own would boot the page again for the same Tab stops.
                    test('keyboard: opens with focus inside, every Tab stop shows a focus indicator, and Tab stays inside a modal', async ({ page, baseURL }) => {
                        const context = await surface.boot(page, baseURL, viewport, { motion: false });
                        await surface.open(page, context);
                        const initial = await focusStateOf(page, surface);
                        expect.soft(initial.inside, `initial focus is ${initial.label ?? 'the document'}`).toBe(true);
                        if (!surface.modal) {
                            const forward = await walkSurface(page, surface);
                            expectFocusIndicators(forward.stops);
                            expect(await tabLeavesOrPageEnds(page, forward), 'Tab leaves a non-modal panel, or ends on the last control of the page').toBe(true);
                            // A page has a document stop after its last control, so the first Shift+Tab can land on the document.
                            const stepsBack = surface.hasEscape === false ? 2 : 1;
                            let returned = false;
                            for (let step = 0; step < stepsBack && !returned; step++) {
                                await pressKey(page, 'Shift+Tab');
                                returned = (await focusStateOf(page, surface)).inside === true;
                            }
                            expect(returned, 'Shift+Tab returns into the panel').toBe(true);
                            return;
                        }
                        expectFocusIndicators((await expectTabForwardStaysInside(page, surface)).stops);
                    });

                    if (surface.modal) {
                        test('keyboard: Shift+Tab stays inside a modal and reaches its first control', async ({ page, baseURL }) => {
                            const context = await surface.boot(page, baseURL, viewport, { motion: false });
                            await surface.open(page, context);
                            await expectTabBackwardStaysInside(page, surface);
                        });
                    }

                    if (surface.modal && surface.pushPage) {
                        test('keyboard: after a page is pushed, focus is inside and Tab and Shift+Tab stay inside the modal', async ({ page, baseURL }) => {
                            const context = await surface.boot(page, baseURL, viewport, { motion: false });
                            await surface.open(page, context);
                            await surface.pushPage(page, context);
                            const onPage = await focusStateOf(page, surface);
                            expect.soft(onPage.inside, `focus after the page is pushed is ${onPage.label ?? 'the document'}`).toBe(true);
                            await expectTabStaysInside(page, surface);
                        });
                    }

                    if (surface.hasEscape !== false) {
                        test('keyboard: Escape closes or pops one level and focus returns to the opener', async ({ page, baseURL }) => {
                            const context = await surface.boot(page, baseURL, viewport, { motion: false });
                            const opener = await surface.open(page, context);
                            await pressEscapeSteps(page, surface, context, opener);
                            await expect(surface.isOpen(page)).toHaveCount(0);
                        });
                    }

                    if (surface.structure) {
                        test('structure: the dialog has a role and a name that follows its page, is modal, and every control in it has a name', async ({ page, baseURL }) => {
                            const context = await surface.boot(page, baseURL, viewport, { motion: false });
                            await surface.open(page, context);
                            for (const state of surface.states) {
                                await state.enter(page, context);
                                await settleTransitions(page);
                                const dialog = page.locator(surface.rootSelector).last();
                                await expect(dialog, `${state.name}: role`).toHaveRole(surface.structure.role ?? 'dialog');
                                const expectedName = typeof state.title === 'function' ? await state.title(page, viewport) : state.title ?? surface.structure.name;
                                await expect(dialog, `${state.name}: name`).toHaveAccessibleName(expectedName);
                                expect(await dialog.evaluate(node => node.matches(':modal')), `${state.name}: modal`).toBe(true);
                                const unnamed = (await dialog.ariaSnapshot()).split('\n').filter(line => UNNAMED_CONTROL.test(line)).map(line => line.trim());
                                expect.soft(unnamed, `${state.name}: controls without a name`).toEqual([]);
                            }
                        });
                    }

                    if (surface.structure) {
                        test('structure: the name of a control that shows text contains that text (Label in Name)', async ({ page, baseURL }) => {
                            const context = await surface.boot(page, baseURL, viewport, { motion: false });
                            await surface.open(page, context);
                            for (const state of surface.states) {
                                await state.enter(page, context);
                                await settleTransitions(page);
                                expect.soft(await labelInNameProblems(page.locator(surface.rootSelector).last()), `${state.name}: controls whose name leaves out their text`).toEqual([]);
                            }
                        });
                    }

                    if (surface.hasEscape !== false) {
                        test('keyboard with motion: Escape closes through the closing animation and focus returns', async ({ page, baseURL }) => {
                            const context = await surface.boot(page, baseURL, viewport, { motion: true });
                            const opener = await surface.open(page, context);
                            await pressEscapeSteps(page, surface, context, opener);
                            await expect(surface.isOpen(page)).toHaveCount(0);
                        });
                    }

                    if (surface.destructive) {
                        test('keyboard: Return with Cancel focused does not confirm', async ({ page, baseURL }) => {
                            const context = await surface.boot(page, baseURL, viewport, { motion: false });
                            await surface.open(page, context);
                            await expect(surface.cancel(page), 'Cancel has the focus on open').toBeFocused();
                            await pressKey(page, 'Enter');
                            await expect(surface.isOpen(page)).toHaveCount(0);
                            expect(await surface.wasConfirmed(page, context)).toBe(false);
                        });
                    }

                    test('forced colours: frame boundary, text and selection checks stay visible', async ({ page, baseURL }) => {
                        const context = await surface.boot(page, baseURL, viewport, { motion: false });
                        await page.emulateMedia({ forcedColors: 'active' });
                        await surface.open(page, context);
                        for (const state of surface.states) {
                            await state.enter(page, context);
                            await settleTransitions(page);
                            await a11yShot(page, `forced-colours-${surface.id}-${viewport.width}-${state.name}`);
                            const report = await page.evaluate(([root, frame]) => window.sbA11y.forcedColours(root, frame), [surface.rootSelector, surface.frameSelector]);
                            expect.soft(report.frame, `${state.name}: frame boundary`).toEqual([]);
                            expect.soft(report.text, `${state.name}: transparent text`).toEqual([]);
                            if (state.name === 'selection') {
                                const checks = await page.evaluate(selector => window.sbA11y.selectionChecks(selector), surface.rootSelector);
                                const checked = checks.find(check => check.checked);
                                const unchecked = checks.find(check => !check.checked);
                                expect(checked, 'a checked selection check').toBeDefined();
                                expect(unchecked, 'an unchecked selection check').toBeDefined();
                                expect.soft(unchecked.boundary, 'unchecked check has a boundary').toBe(true);
                                expect.soft(checked.boundary, 'checked check has a boundary').toBe(true);
                                expect.soft(checked.fill, 'checked fill differs from unchecked').not.toBe(unchecked.fill);
                                expect.soft(checked.glyphFill, 'check glyph differs from its fill').not.toBe(checked.fill);
                            }
                        }
                    });

                    // A state is reached through the ones before it, so each test replays them and checks only its own.
                    for (const [index, checked] of surface.states.entries()) {
                        const suffix = surface.states.length > 1 ? ` (${checked.name})` : '';
                        test(`forced colours: buttons, switches and the focus ring stay visible${suffix}`, async ({ page, baseURL }) => {
                            expectKnownBugs(surface, 'forced-controls', viewport);
                            const context = await surface.boot(page, baseURL, viewport, { motion: false });
                            await page.emulateMedia({ forcedColors: 'active' });
                            await surface.open(page, context);
                            for (const state of surface.states.slice(0, index + 1)) {
                                await state.enter(page, context);
                                await settleTransitions(page);
                            }
                            const report = await page.evaluate(([root, frame]) => window.sbA11y.forcedColours(root, frame), [surface.rootSelector, surface.frameSelector]);
                            const bounded = report.controls.filter(control => !surface.flatControls?.test(control));
                            expect.soft(bounded, `${checked.name}: control boundaries or fills`).toEqual([]);
                            expect.soft(report.selected, `${checked.name}: selected segment`).toEqual([]);
                            const { stops } = await walkSurface(page, surface);
                            expect.soft(focusProblems(stops, { forcedColours: true }), `${checked.name}: focus indicator`).toEqual([]);
                        });
                    }

                    test('200% text: no label is clipped', async ({ page, baseURL }) => {
                        expectKnownBugs(surface, 'clipped-labels', viewport);
                        const context = await surface.boot(page, baseURL, viewport, { motion: false, fontScale: TEXT_SCALE });
                        expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fontScale').trim()), 'the app applied the text scale').toBe(String(TEXT_SCALE));
                        await surface.open(page, context);
                        for (const state of surface.states) {
                            await state.enter(page, context);
                            await settleTransitions(page);
                            await a11yShot(page, `text-200-${surface.id}-${viewport.width}-${state.name}`);
                            const report = await page.evaluate(([root, ellipsizing]) => window.sbA11y.scale(root, ellipsizing), [surface.rootSelector, ELLIPSIZING]);
                            expect.soft(report.clipped, `${state.name}: clipped labels`).toEqual([]);
                        }
                    });

                    test('200% text: header controls, responses and the last content stay usable', async ({ page, baseURL }) => {
                        const context = await surface.boot(page, baseURL, viewport, { motion: false, fontScale: TEXT_SCALE });
                        await surface.open(page, context);
                        for (const state of surface.states) {
                            await state.enter(page, context);
                            await settleTransitions(page);
                            const report = await page.evaluate(([root, ellipsizing]) => window.sbA11y.scale(root, ellipsizing), [surface.rootSelector, ELLIPSIZING]);
                            // A page scrolls, so only its width has to fit the viewport.
                            expect.soft(surface.scrolls ? report.insideAcross : report.insideViewport, `${state.name}: frame inside the viewport`).toBe(true);
                            expect.soft(report.overlaps, `${state.name}: overlapping header controls`).toEqual([]);
                            if (surface.hasResponses !== false) {
                                expect.soft(report.responseCount, `${state.name}: responses found`).toBeGreaterThan(0);
                            }
                            expect.soft(report.responses, `${state.name}: responses visible`).toEqual([]);
                            const last = await page.evaluate(selector => window.sbA11y.lastContent(selector), surface.rootSelector);
                            expect.soft(last.problems, `${state.name}: last content reachable`).toEqual([]);
                            await a11yShot(page, `text-200-${surface.id}-${viewport.width}-${state.name}-end`);
                        }
                    });
                });
            }
        });
    }

    // Restore is a button of the card, not a dialog, so it is checked here with the same probes as the surfaces above.
    test.describe('The Restore button of a deleted assistant card', () => {
        const CARD = '#chat > .welcomePanel .sbHomeCard[data-sb-home-key="assistant-reisen"]';
        const restoreOf = page => page.locator(`${CARD} .sbHomeFootButton`);

        for (const viewport of [DESKTOP, PHONE]) {
            test.describe(`${viewport.width}×${viewport.height}`, () => {
                test('keyboard: Tab reaches it, it shows one focus ring, and Enter restores the card and keeps the focus on it', async ({ page, baseURL }) => {
                    await bootHomeWithDeletedReisen(page, baseURL, viewport, { motion: false });
                    const restore = restoreOf(page);
                    await expect(restore).toHaveAccessibleName('Restore Reisen');
                    await restore.focus();
                    await pressKey(page, 'Shift+Tab');
                    const { stops } = await walkTabOrder(page, CARD, { untilOutside: true });
                    expect(insideOnly(stops).map(stop => stop.label), 'the controls Tab reaches in the card').toHaveLength(1);
                    expect(focusProblems(stops)).toEqual([]);
                    await restore.focus();

                    await pressKey(page, 'Enter');

                    await expect(page.locator(`${CARD} .sbHomeCardOpen`)).toBeEnabled();
                    await expect(page.locator(`${CARD} .sbHomeFootButton`)).toHaveCount(2);
                    await expect(page.locator(`${CARD} .sbHomeFootButton`).first(), 'the focus stays on the card').toBeFocused();
                });

                test('forced colours: the button, the card and its text stay visible, and the focus ring too', async ({ page, baseURL }) => {
                    await bootHomeWithDeletedReisen(page, baseURL, viewport, { motion: false });
                    await page.emulateMedia({ forcedColors: 'active' });
                    await restoreOf(page).focus();
                    await pressKey(page, 'Shift+Tab');
                    await a11yShot(page, `forced-colours-restore-${viewport.width}`);

                    const report = await page.evaluate(selector => window.sbA11y.forcedColours(selector, selector), CARD);
                    const { stops } = await walkTabOrder(page, CARD, { untilOutside: true });

                    // The footer buttons of a card are flat on purpose: the label and the icon carry the button, and the card's own
                    // boundary and the focus ring below bound it. So the check of control boundaries, which holds a dialog button
                    // to a border or a fill, is not made here.
                    expect.soft(report.frame, 'card boundary').toEqual([]);
                    expect.soft(report.text, 'transparent text').toEqual([]);
                    expect(insideOnly(stops).length, 'focusable stops in the card').toBe(1);
                    expect.soft(focusProblems(stops, { forcedColours: true }), 'focus indicator').toEqual([]);
                });

                test('200% text: the label is not clipped and the button stays inside the card', async ({ page, baseURL }) => {
                    await bootHomeWithDeletedReisen(page, baseURL, viewport, { motion: false, fontScale: TEXT_SCALE });
                    await a11yShot(page, `text-200-restore-${viewport.width}`);

                    const report = await page.evaluate(([root, ellipsizing]) => window.sbA11y.scale(root, ellipsizing), [CARD, ELLIPSIZING]);
                    const inside = await restoreOf(page).evaluate((button, root) => {
                        const box = button.getBoundingClientRect();
                        const card = document.querySelector(root).getBoundingClientRect();
                        return box.left >= card.left && box.right <= card.right + 1 && box.bottom <= card.bottom + 1;
                    }, CARD);

                    expect.soft(report.clipped, 'clipped labels').toEqual([]);
                    expect(inside, 'the button is inside the card').toBe(true);
                });
            });
        }
    });

    test.describe('One focus ring on a button', () => {
        test('the Editor Presets button shows one ring, not an outline beside the shared ring', async ({ page, baseURL }) => {
            await bootMisc(page, baseURL, DESKTOP, { motion: false });
            await openPage(page, 'left:editor');
            const action = page.locator('#sb-settings-page [data-sb-editor-presets]');
            await expect(action).toBeVisible();
            await expect(action).toHaveClass(/sb-list-header__button/);
            await expectSingleFocusRing(page, action);
        });
    });

    test.describe('Forced colours keep a focus indicator on controls that hide their outline', () => {
    // After a mouse click, a lone Shift press does not make Gecko treat a later `focus()` as keyboard focus, so `:focus-visible`
    // does not match and the row shows no ring. Chromium counts the Shift press.
        test('the composer buttons and the Options and Extensions menu rows', { tag: '@no-firefox' }, async ({ page, baseURL, browserName }) => {
        // These rows keep a transparent outline that the engine repaints in forced colours. WebKit has no
        // forced-colours palette, so its emulation leaves the outline transparent.
        // eslint-disable-next-line playwright/no-skipped-test -- an engine gap, not a pending test
            test.skip(browserName === 'webkit', 'WebKit does not repaint a transparent outline in forced colours');
            await bootMiscWithChat(page, baseURL, DESKTOP, { motion: false, guidedBar: true });
            await page.emulateMedia({ forcedColors: 'active' });
            const indicatorOf = control => control.evaluate(element => {
                const style = getComputedStyle(element);
                return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), colour: style.outlineColor };
            });
            const expectIndicator = async (control, name) => {
                await page.keyboard.press('Shift');
                await control.focus();
                await expect(control, `${name} has the focus`).toBeFocused();
                const indicator = await indicatorOf(control);
                expect(indicator.style, `${name} outline style`).not.toBe('none');
                expect(indicator.width, `${name} outline width`).toBeGreaterThan(0);
                expect(alphaOf(indicator.colour), `${name} outline colour ${indicator.colour}`).toBeGreaterThan(0);
            };
            await expectIndicator(page.locator('#send_form .menu_button:not(#send_but):visible').first(), '#send_form .menu_button');
            await page.locator('#options_button').click();
            await expectIndicator(page.locator('#options .options-content a:visible').first(), '#options row');
            await page.keyboard.press('Escape');
            await page.locator('#extensionsMenuButton').click();
            await expectIndicator(page.locator('#extensionsMenu > .extension_container > div:visible').first(), '#extensionsMenu row');
        });
    });

    test.describe('Enter on a real button', () => {
        const openDataSecurity = async (page, baseURL) => {
            await bootMisc(page, baseURL, DESKTOP, { motion: false });
            await openPage(page, 'right:data-security');
        };

        test('activates it once', async ({ page, baseURL }) => {
            await openDataSecurity(page, baseURL);
            const trigger = page.locator('#clear_cookies_cache_button');
            await expect(trigger).toBeVisible();
            await page.waitForFunction(() => document.getElementById('clear_cookies_cache_button')?.dataset.sbCookiesCacheBound === 'true');
            await page.evaluate(() => {
                window.sbA11yClicks = 0;
                document.addEventListener('click', () => { window.sbA11yClicks++; }, true);
            });
            await trigger.focus();
            await page.keyboard.press('Enter');
            await expect.poll(() => page.evaluate(() => window.sbA11yClicks)).toBe(1);
        });

        test('Change Password opens exactly one popup', async ({ page, baseURL }) => {
            await openDataSecurity(page, baseURL);
            const accountButton = page.locator('#account_button');
            await expect(accountButton).toBeVisible();
            await accountButton.focus();
            await page.keyboard.press('Enter');
            const changePassword = page.locator('dialog[open] .userChangePasswordButton');
            await expect(changePassword).toBeVisible();
            await changePassword.focus();
            await page.keyboard.press('Enter');
            await expect(page.locator('dialog[open] input[name="confirm"]')).toHaveCount(1);
            // A second click would land on the new popup or open another one, so give it time to arrive.
            await settleTransitions(page);
            await expect(page.locator('dialog[open] input[name="confirm"]')).toHaveCount(1);
            await expect(page.locator('dialog[open]:not([closing])')).toHaveCount(2);
        });

        test('Clear cookies and cache opens its alert and leaves it open', async ({ page, baseURL }) => {
            await openDataSecurity(page, baseURL);
            const trigger = page.locator('#clear_cookies_cache_button');
            await expect(trigger).toBeVisible();
            await page.waitForFunction(() => document.getElementById('clear_cookies_cache_button')?.dataset.sbCookiesCacheBound === 'true');
            await trigger.focus();
            await page.keyboard.press('Enter');
            const alert = page.getByRole('alertdialog');
            await expect(alert).toBeVisible();
            await settleTransitions(page);
            await expect(alert).toBeVisible();
            await expect(page.locator('dialog[open]:not([closing])')).toHaveCount(1);
        });

        test('an element that is only an .interactable still activates once', async ({ page, baseURL }) => {
            await bootMiscWithChat(page, baseURL, DESKTOP, { motion: false });
            const trigger = page.locator('#options_button');
            await expect(trigger).toHaveJSProperty('tagName', 'DIV');
            await page.evaluate(() => {
                window.sbA11yClicks = 0;
                document.addEventListener('click', event => { if (event.target.id === 'options_button') window.sbA11yClicks++; }, true);
            });
            await trigger.focus();
            await page.keyboard.press('Enter');
            await expect(page.locator('#options')).toBeVisible();
            await expect.poll(() => page.evaluate(() => window.sbA11yClicks)).toBe(1);
        });
    });

    test.describe('Chat Archive keyboard navigation', () => {
        const archive = SURFACES.find(surface => surface.id === 'chat-archive');

        for (const viewport of archive.viewports) {
            test(`${viewport.width}×${viewport.height}: sidebar and list arrows, Enter opens a chat, Back returns to its row, selection mode`, async ({ page, baseURL }) => {
                const context = await archive.boot(page, baseURL, viewport, { motion: false });
                const opener = await archive.open(page, context);

                const locations = page.locator('.sbca-location');
                await tabUntil(page, '.sbca-location');
                await expect(locations.first()).toBeFocused();
                await pressKey(page, 'ArrowDown');
                await expect(locations.nth(1)).toBeFocused();
                await pressKey(page, 'End');
                await expect(locations.last()).toBeFocused();
                await pressKey(page, 'Home');
                await expect(locations.first()).toBeFocused();

                const collapsed = await isCollapsed(page);
                await openArchiveList(page);
                await tabUntil(page, '.sbca-row');
                const reached = await page.evaluate(() => [...document.querySelectorAll('.sbca-row')].indexOf(document.activeElement));
                expect(reached, 'Tab reached a row').toBeGreaterThanOrEqual(0);
                await pressKey(page, 'ArrowDown');
                await expect(rows(page).nth(reached + 1)).toBeFocused();
                await pressKey(page, 'ArrowUp');
                await expect(rows(page).nth(reached)).toBeFocused();

                const key = await rows(page).nth(reached).getAttribute('data-sbca-key');
                await pressKey(page, 'Enter');
                await waitForDetail(page);
                await settleTransitions(page);
                await page.locator('.sbca-dialog .sb-dialog__back').last().focus();
                await page.keyboard.press('Space');
                await expect.poll(() => page.evaluate(() => document.activeElement?.dataset?.sbcaKey ?? '')).toBe(key);

                const menuButton = page.locator('.sbca-dialog .sb-dialog__header:visible .sb-dialog__menu').last();
                await menuButton.focus();
                await page.keyboard.press('Space');
                await waitForFocusInside(page, '.sb-action-popover, .sb-action-sheet');
                const select = page.getByRole('menuitem', { name: 'Select Chats' });
                await expect(select).toBeVisible();
                await select.focus();
                await expect(select).toBeFocused();
                await pressKey(page, 'Enter');
                await expect(page.locator('.sbca-dialog .sb-dialog__header.is-selection-mode')).toBeVisible();
                await settleTransitions(page);
                await rows(page).first().focus();
                await pressKey(page, 'Enter');
                await expect(page.locator('.sbca-row .sb-selection-check:checked')).toHaveCount(1);
                await pressKey(page, 'Escape');
                await expect(page.locator('.sbca-row .sb-selection-check')).toHaveCount(0);
                await expect(archiveDialog(page)).toBeVisible();

                await pressKey(page, 'Escape');
                if (collapsed) {
                    await expect(page.locator('.sbca-location').first()).toBeVisible();
                    await pressKey(page, 'Escape');
                }
                await expect(archiveDialog(page)).toBeHidden();
                await expect(opener).toBeFocused();
            });
        }
    });

    test.afterEach(async ({ page }, testInfo) => {
        if (testInfo.status === testInfo.expectedStatus) return;
        await a11yShot(page, `failed-${testInfo.titlePath.slice(1).join('-').replace(/\W+/g, '-').slice(0, 120)}`);
    });
});
