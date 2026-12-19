/**
 * @jest-environment jsdom
 */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for the art layout. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
    ART_GAP,
    createArtPanel,
    BANNER_HEIGHT_SHARE,
    CHIN_SHARE_LIMIT,
    createHeroArt,
    FIGURE_GAP,
    isFigureShown,
    layoutArtNow,
    maxBannerRows,
    measureArtPanel,
    MIN_SMALLER_STEP_UNIT,
    MIN_BANNER_ROWS,
    MIN_CONTENT_WIDTH,
    PANEL_PADDING,
    planArtMode,
    planBanner,
    planWidening,
} from '../../../public/scripts/sillybunny-home/art-layout.js';
import { getPixelArt } from '../../../public/scripts/sillybunny-home/art-sources.js';
import { BANNER_FADE_START, BANNER_SHARE, pixelCssSize } from '../../../public/scripts/sillybunny-home/pixel-art.js';

// jsdom has no ResizeObserver. The stub records what the layout asks of it.
const observer = { observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn() };
window.ResizeObserver = class {
    observe(...args) { observer.observe(...args); }
    unobserve(...args) { observer.unobserve(...args); }
    disconnect(...args) { observer.disconnect(...args); }
};

/** A host with a width, which jsdom does not lay out. `width` can change through the returned object. */
function hostOfWidth(initial) {
    const state = { width: initial };
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientWidth', { get: () => state.width });
    return Object.assign(host, { state });
}

beforeEach(() => {
    Object.values(observer).forEach(mock => mock.mockClear());
});

afterEach(() => {
    document.body.replaceChildren();
    window.devicePixelRatio = 1;
    window.innerHeight = 768;
});

describe('measureArtPanel', () => {
    test('a single figure at 1x is its art size plus the padding', () => {
        const size = measureArtPanel(['gs-reisen'], { step: 1, ratio: 1 });

        expect(size.panelWidth).toBe(177 + 2 * PANEL_PADDING);
        expect(size.panelHeight).toBe(396 + 2 * PANEL_PADDING);
    });

    test('the same art is the same CSS size at 1x, 2x and 3x, because the step follows the ratio', () => {
        const at = (step, ratio) => measureArtPanel(['gs-reisen'], { step, ratio });

        expect(at(2, 2)).toEqual(at(1, 1));
        expect(at(3, 3)).toEqual(at(1, 1));
    });

    test('two figures stand side by side at one step, and the panel is as tall as the taller', () => {
        const size = measureArtPanel(['about-reisen', 'about-tewi'], { step: 1, ratio: 1 });

        expect(size.panelWidth).toBe(180 + 122 + FIGURE_GAP + 2 * PANEL_PADDING);
        expect(size.panelHeight).toBe(401 + 2 * PANEL_PADDING);
    });

    test('a 1.5 screen draws the art a third larger than 1x, and still in whole device pixels', () => {
        const size = measureArtPanel(['gs-reisen'], { step: 2, ratio: 1.5 });

        expect(size.panelWidth - 2 * PANEL_PADDING).toBeCloseTo(177 * 2 / 1.5, 10);
        expect((size.panelWidth - 2 * PANEL_PADDING) * 1.5).toBeCloseTo(177 * 2, 10);
    });

    test('fails fast on art that is not in the export', () => {
        expect(() => measureArtPanel(['not-art'], { step: 1, ratio: 1 })).toThrow('not-art');
    });
});

describe('planArtMode', () => {
    test('the content column keeps 360px beside a panel, and a panel is 16px from it', () => {
        expect([MIN_CONTENT_WIDTH, ART_GAP]).toEqual([360, 16]);
    });

    const panelWidth = 213 + 2 * PANEL_PADDING;
    const base = { panelWidth, panelHeight: 396, availableHeight: 600 };
    const wide = panelWidth + ART_GAP + MIN_CONTENT_WIDTH;

    test('a panel when the content column keeps its width and the panel fits the height', () => {
        expect(planArtMode({ ...base, contentWidth: wide })).toBe('panel');
        expect(planArtMode({ ...base, contentWidth: 1200 })).toBe('panel');
    });

    test('a banner when the column would be even a pixel narrower than the minimum', () => {
        expect(planArtMode({ ...base, contentWidth: wide - 1 })).toBe('banner');
        expect(planArtMode({ ...base, contentWidth: 300 })).toBe('banner');
    });

    test('a banner when the panel is taller than the room, however wide the window is', () => {
        expect(planArtMode({ ...base, contentWidth: 1200, availableHeight: 395 })).toBe('banner');
        expect(planArtMode({ ...base, contentWidth: 1200, availableHeight: 396 })).toBe('panel');
    });

    test('a panel that is shown stays until the column is more than 16px short, so a scrollbar does not flip it', () => {
        expect(planArtMode({ ...base, contentWidth: wide - 15, current: 'panel' })).toBe('panel');
        expect(planArtMode({ ...base, contentWidth: wide - 17, current: 'panel' })).toBe('banner');
        expect(planArtMode({ ...base, contentWidth: wide - 15, current: 'banner' })).toBe('banner');
    });

    test('a larger text size asks for a wider column', () => {
        const minContentWidth = MIN_CONTENT_WIDTH * 1.25;

        expect(planArtMode({ ...base, contentWidth: wide, minContentWidth })).toBe('banner');
        expect(planArtMode({ ...base, contentWidth: wide + 90, minContentWidth })).toBe('panel');
    });

    test('a host that has no limit on its height only looks at the width', () => {
        expect(planArtMode({ ...base, contentWidth: 1200, availableHeight: Number.POSITIVE_INFINITY })).toBe('panel');
    });
});

describe('maxBannerRows and planBanner', () => {
    const at = (viewportHeight, step = 1, ratio = 1) => ({ viewportHeight, step, ratio });
    const plan = (ids, viewportHeight, step = 1, ratio = 1) => planBanner({ ids, scale: { step, ratio }, viewportHeight });

    test('a banner may be 30% of the viewport height, with the padding above the art counted', () => {
        expect(BANNER_HEIGHT_SHARE).toBe(0.3);
        // 0.3 x 390 = 117 CSS pixels, less the 12 above the art.
        expect(maxBannerRows(at(390))).toBe(105);
        expect(maxBannerRows(at(600))).toBe(168);
    });

    test('a whole step covers one CSS pixel per row at its own ratio, so the limit is the same at 1x, 2x and 3x', () => {
        expect(maxBannerRows(at(390, 2, 2))).toBe(105);
        expect(maxBannerRows(at(390, 3, 3))).toBe(105);
    });

    test('a 1.5 screen draws a row 4/3 CSS pixels tall at step 2, so the limit is lower', () => {
        // 105 CSS pixels of room hold 78 rows of 4/3 pixels.
        expect(maxBannerRows(at(390, 2, 1.5))).toBe(78);
    });

    test('stops at the row that lands exactly on 30%', () => {
        expect(maxBannerRows(at((100 + PANEL_PADDING) / 0.3))).toBe(100);
        expect(maxBannerRows(at((100 + PANEL_PADDING) / 0.3 - 1))).toBe(99);
    });

    test('the group shows the usual crop of its tallest figure, and a shorter figure shows that many rows less the rows by which it is shorter', () => {
        // Reisen is 401 rows and Tewi 306, so Tewi's head is 95 rows under Reisen's. 62% of 401 rows is 248.
        expect(plan(['about-reisen', 'about-tewi'], 2000).rows).toEqual([248, 153]);
    });

    test('the rows are cut shorter on a short viewport, for the group as a whole', () => {
        expect(plan(['about-reisen', 'about-tewi'], 800).rows).toEqual([228, 133]);
        expect(plan(['about-reisen', 'about-tewi'], 600).rows).toEqual([168, 73]);
        expect(plan(['about-reisen', 'about-tewi'], 390).rows).toEqual([105, 10]);
    });

    test('a figure whose top is below the cut shows no rows, and the group still shows the rows of its tallest', () => {
        // 340px leaves 90 rows, and Tewi's head starts at row 95.
        expect(plan(['about-reisen', 'about-tewi'], 340).rows).toEqual([90, 0]);
    });

    test('the figures stand on one line however the ids are ordered, so the order changes nothing but the order of the rows', () => {
        expect(plan(['about-tewi', 'about-reisen'], 2000).rows).toEqual([153, 248]);
    });

    test('a single figure shows its usual crop, cut shorter on a short viewport, as before', () => {
        expect(plan(['empty-tewi'], 2000).rows).toEqual([190]);
        expect(plan(['empty-tewi'], 390).rows).toEqual([105]);
        expect(plan(['gs-reisen'], 2000).rows).toEqual([245]);
    });

    test('a figure with no chin row is shown when it has rows', () => {
        expect(isFigureShown({ rows: 1, chinLine: null, panelHeight: 100 })).toBe(true);
        expect(isFigureShown({ rows: 0, chinLine: null, panelHeight: 100 })).toBe(false);
        // A shorter figure that has no chin row keeps the rule of the rows.
        expect(plan(['about-reisen', 'gs-reisen'], 340).shown).toEqual([true, true]);
        expect(plan(['empty-tewi'], 340).shown).toEqual([true]);
    });

    test('a figure with a chin row is shown when the line under its chin is within 80% of the panel, and not otherwise', () => {
        expect(CHIN_SHARE_LIMIT).toBe(0.8);
        expect(isFigureShown({ rows: 50, chinLine: 80, panelHeight: 100 })).toBe(true);
        expect(isFigureShown({ rows: 50, chinLine: 80.01, panelHeight: 100 })).toBe(false);
        expect(isFigureShown({ rows: 0, chinLine: 10, panelHeight: 100 })).toBe(false);
    });

    describe('the pair of About, whose shorter figure is Tewi, with her chin on row 74', () => {
        const pair = ['about-reisen', 'about-tewi'];
        // Her head is 95 rows under Reisen's, so the line under her chin is 12 + 95 + 74 = 181 CSS pixels under the top of the panel.
        const CHIN_LINE = PANEL_PADDING + 95 + 74;

        test.each([
            [844, 241, true],
            [800, 228, true],
            [757, 215, true],
            [756, 214, false],
            [600, 168, false],
            [390, 105, false],
        ])('on a viewport %spx tall the banner has %s rows, and Tewi is shown: %s', (viewportHeight, rows, shown) => {
            const result = plan(pair, viewportHeight);

            expect(result.rows[0]).toBe(rows);
            expect(result.shown).toEqual([true, shown]);
            // The chin rule, written out.
            expect(shown).toBe(CHIN_LINE <= CHIN_SHARE_LIMIT * (PANEL_PADDING + rows));
        });

        // Tewi is drawn from the least viewport height whose banner holds her face, which depends on the size of a row in CSS
        // pixels (`step / ratio`) and not on the step alone. The thresholds were worked out by writing the rule out by hand.
        // A screen whose scale is not whole, such as 1.5x and 1.75x, tries a smaller step before it leaves her out, and has its
        // own cases in the next group; 1.25x has no step below its fixed step 1.
        test.each([
            ['1x', 1, 1, 757],
            ['1.25x', 1, 1.25, 614],
            ['2x', 2, 2, 757],
            ['3x', 3, 3, 757],
        ])('on a %s screen Tewi is drawn from %spx of viewport height up, and the fade then starts under her chin', (_name, step, ratio, threshold) => {
            const at = height => planBanner({ ids: pair, scale: { step, ratio }, viewportHeight: height });
            const row = step / ratio;

            expect(at(threshold - 1).shown).toEqual([true, false]);
            expect(at(threshold - 1).fade).toBe(BANNER_FADE_START);
            expect(at(threshold).shown).toEqual([true, true]);
            const { rows } = at(threshold);
            expect(at(threshold).fade).toBeCloseTo((PANEL_PADDING + (95 + 74) * row) / (PANEL_PADDING + rows[0] * row), 10);
            expect(at(threshold).fade).toBeLessThanOrEqual(CHIN_SHARE_LIMIT + 1e-9);
        });

        describe('a smaller whole step on a fractional screen, tried before the figure is left out', () => {
            const at = (step, ratio, height, ids = pair) => planBanner({ ids, scale: { step, ratio }, viewportHeight: height });
            const fadeOf = (step, ratio, rows) => (PANEL_PADDING + (95 + 74) * (step / ratio)) / (PANEL_PADDING + rows * (step / ratio));

            test('stays at the fixed step where the fixed step shows her face', () => {
                expect(MIN_SMALLER_STEP_UNIT).toBe(0.5);
                expect(at(2, 1.5, 992).scale).toEqual({ step: 2, ratio: 1.5 });
                expect(at(2, 1.75, 856).scale).toEqual({ step: 2, ratio: 1.75 });
                expect(at(3, 2.5, 896).scale).toEqual({ step: 3, ratio: 2.5 });
            });

            test.each([
                ['1.5x', 2, 1.5, 991, 520],
                ['1.75x', 2, 1.75, 855, 454],
            ])('on a %s screen the pair is drawn at step 1 from the old threshold down to %spx, with both faces shown', (_name, step, ratio, old, least) => {
                for (const height of [old, 800, 720, least]) {
                    const result = at(step, ratio, height);

                    expect(result.scale).toEqual({ step: 1, ratio });
                    expect(result.shown).toEqual([true, true]);
                    expect(result.rows[0]).toBe(Math.min(248, Math.floor(((0.3 * height - 12) * ratio) / 1)));
                    expect(result.fade).toBeCloseTo(fadeOf(1, ratio, result.rows[0]), 10);
                    expect(result.fade).toBeLessThanOrEqual(CHIN_SHARE_LIMIT + 1e-9);
                }
            });

            test.each([
                ['1.5x', 2, 1.5, 519],
                ['1.75x', 2, 1.75, 453],
            ])('on a %s screen the fixed step is kept, with her left out, where even step 1 does not show her face (%spx)', (_name, step, ratio, height) => {
                const result = at(step, ratio, height);

                expect(result.scale).toEqual({ step, ratio });
                expect(result.shown).toEqual([true, false]);
                expect(result.fade).toBe(BANNER_FADE_START);
            });

            test('draws the whole panel at the lower step, so Reisen shrinks with her', () => {
                const result = at(2, 1.5, 800);

                // At step 1 on a 1.5 screen a row is 2/3 of a CSS pixel, so 248 rows of Reisen are 165.3px and the panel adds 12.
                expect(result.rows).toEqual([248, 153]);
                expect(pixelCssSize(1, result.scale.step, result.scale.ratio)).toBeCloseTo(2 / 3, 10);
            });

            test('tries the lower steps from the largest, and takes the first that shows her', () => {
                // A 2.5 screen has step 3 as the fixed step, and step 2 (0.8 CSS pixels a row) is the largest lower one.
                expect(at(3, 2.5, 895).scale).toEqual({ step: 2, ratio: 2.5 });
                expect(at(3, 2.5, 895).shown).toEqual([true, true]);
                expect(at(3, 2.5, 614).scale).toEqual({ step: 2, ratio: 2.5 });
                expect(at(3, 2.5, 614).shown).toEqual([true, true]);
            });

            /** The chin rule written out by hand, for one step, so that a case can say which steps show her without asking `planBanner`. */
            const showsHer = (step, ratio, height) => {
                const row = step / ratio;
                const limit = Math.floor(((0.3 * height - 12) * ratio) / step + 1e-6);
                const panel = PANEL_PADDING + Math.min(248, limit) * row;
                return limit >= MIN_BANNER_ROWS && PANEL_PADDING + (95 + 74) * row <= 0.8 * panel;
            };

            // A 3.5 screen has step 4 as the fixed step, and rows of 1.143 (step 4), 0.857 (step 3), 0.571 (step 2) and 0.286 (step 1)
            // CSS pixels. By the rule written out by hand step 4 shows her from 856px, step 3 from 655px and step 2 from 454px, and
            // step 1 is under the floor.
            test.each([
                [855, 3],
                [700, 3],
                [655, 3],
            ])('on a 3.5x screen of %spx, where steps 3 and 2 both show her, takes the larger step %s', (height, step) => {
                const result = at(4, 3.5, height);

                expect(result.scale).toEqual({ step, ratio: 3.5 });
                expect(result.shown).toEqual([true, true]);
                // Step 2 shows her too, so only the order of the tries picks step 3.
                expect([showsHer(4, 3.5, height), showsHer(3, 3.5, height), showsHer(2, 3.5, height)]).toEqual([false, true, true]);
            });

            test.each([
                [654, 2],
                [600, 2],
                [454, 2],
            ])('on a 3.5x screen of %spx, where only step 2 shows her, takes step %s', (height, step) => {
                const result = at(4, 3.5, height);

                expect(result.scale).toEqual({ step, ratio: 3.5 });
                expect(result.shown).toEqual([true, true]);
                // Steps 4 and 3 leave her out here.
                expect([showsHer(4, 3.5, height), showsHer(3, 3.5, height), showsHer(2, 3.5, height)]).toEqual([false, false, true]);
            });

            test('keeps step 4 and leaves her out on a 3.5x screen under 454px, where step 1 is under the floor', () => {
                const result = at(4, 3.5, 453);

                expect(result.scale).toEqual({ step: 4, ratio: 3.5 });
                expect(result.shown).toEqual([true, false]);
            });

            test('takes a ratio within a millionth of a whole number as whole, so a screen that reports 1.9999999 does not shrink the pair', () => {
                for (const ratio of [1.9999999, 2.0000001]) {
                    const result = at(2, ratio, 600);

                    expect(result.scale.step).toBe(2);
                    expect(result.shown).toEqual([true, false]);
                }
                // The control: a scale that is not nearly whole takes the smaller step.
                expect(at(2, 1.99, 600).scale.step).toBe(1);
            });

            test('decides on the ratio of the screen, and not on the ratio of a scale that the width fit has enlarged', () => {
                // A width fit that shrinks the pair gives a ratio that is not whole, at step 1; on a whole screen no lower step is tried.
                const onWholeScreen = planBanner({ ids: pair, scale: { step: 2, ratio: 1.5 }, screenRatio: 2, viewportHeight: 600 });
                const onFractionalScreen = planBanner({ ids: pair, scale: { step: 2, ratio: 1.5 }, viewportHeight: 600 });

                expect(onWholeScreen.scale.step).toBe(2);
                expect(onFractionalScreen.scale.step).toBe(1);
            });

            test('never draws an art pixel below 0.5 CSS pixels for it, so a step that would shrink the pair too far is not tried', () => {
                // At 2.5, step 1 is 0.4 CSS pixels a row, which is under the floor, and step 2 does not show her at 613px: fixed step, left out.
                const result = at(3, 2.5, 613);
                expect(result.scale).toEqual({ step: 3, ratio: 2.5 });
                expect(result.shown).toEqual([true, false]);
                // At 2.25 step 1 is 0.444 CSS pixels a row, and the fixed step 2 does not show her at 600px.
                const other = at(2, 2.25, 600);
                expect(other.scale).toEqual({ step: 2, ratio: 2.25 });
                expect(other.shown).toEqual([true, false]);
            });

            test.each([
                ['1x', 1, 1],
                ['2x', 2, 2],
                ['3x', 3, 3],
            ])('never on a %s screen, whose steps are whole: the figure is left out as before', (_name, step, ratio) => {
                const result = at(step, ratio, 600);

                expect(result.scale).toEqual({ step, ratio });
                expect(result.shown).toEqual([true, false]);
            });

            test('does not touch a figure that has no chin row, a single figure or the group of a pair that has no figure with a chin', () => {
                expect(at(2, 1.5, 600, ['about-reisen', 'gs-reisen']).scale).toEqual({ step: 2, ratio: 1.5 });
                expect(at(2, 1.5, 600, ['about-tewi']).scale).toEqual({ step: 2, ratio: 1.5 });
                expect(at(2, 1.5, 600, ['empty-tewi']).scale).toEqual({ step: 2, ratio: 1.5 });
            });

            test('leaves out a figure that the width fit has left out, whatever the step', () => {
                const result = planBanner({ ids: pair, scale: { step: 2, ratio: 1.5 }, viewportHeight: 800, hidden: [1] });

                expect(result.shown).toEqual([true, false]);
                // A figure that is left out for width does not make the pair shrink.
                expect(result.scale.step).toBe(2);
            });
        });

        test('leaves out a figure that the width fit has left out, and then starts no fade for it', () => {
            const result = planBanner({ ids: pair, scale: { step: 1, ratio: 1 }, viewportHeight: 2000, hidden: [1] });

            expect(result.shown).toEqual([true, false]);
            expect(result.fade).toBe(BANNER_FADE_START);
        });

        test('starts the fade just under the shown chin, and keeps the usual start where the figure is left out', () => {
            expect(BANNER_FADE_START).toBe(0.58);
            expect(plan(pair, 844).fade).toBeCloseTo(CHIN_LINE / (PANEL_PADDING + 241), 10);
            expect(plan(pair, 800).fade).toBeCloseTo(CHIN_LINE / (PANEL_PADDING + 228), 10);
            expect(plan(pair, 600).fade).toBe(BANNER_FADE_START);
            expect(plan(pair, 340).fade).toBe(BANNER_FADE_START);
        });

        test('never starts the fade before the usual start, however high the chin is', () => {
            // At 2000px the banner has 248 rows and the chin line is 181 of 260, which is 70%. A higher chin line would give less than 58%.
            expect(plan(pair, 2000).fade).toBeGreaterThanOrEqual(BANNER_FADE_START);
            expect(plan(['about-reisen', 'about-tewi'], 2000).fade).toBeCloseTo(CHIN_LINE / (PANEL_PADDING + 248), 10);
        });

        test('is the same whichever way the ids are ordered, and the figure that is the tallest has no chin rule', () => {
            expect(plan(['about-tewi', 'about-reisen'], 800).shown).toEqual([true, true]);
            expect(plan(['about-tewi', 'about-reisen'], 600).shown).toEqual([false, true]);
            expect(plan(['about-tewi', 'about-reisen'], 800).fade).toBe(plan(pair, 800).fade);
        });

        test('a figure alone, and a pair with no figure that has a chin row, keep the usual fade', () => {
            expect(plan(['about-tewi'], 800).fade).toBe(BANNER_FADE_START);
            expect(plan(['about-reisen', 'gs-reisen'], 800).fade).toBe(BANNER_FADE_START);
            expect(plan(['empty-tewi'], 800).fade).toBe(BANNER_FADE_START);
        });
    });

    test('every row count is a whole number, so the cut falls between two art pixels', () => {
        for (const viewportHeight of [340, 391, 457, 600, 733, 900, 2000]) {
            for (const rows of plan(['about-reisen', 'about-tewi'], viewportHeight).rows) {
                expect(Number.isInteger(rows)).toBe(true);
            }
        }
    });

    test('keeps the scale it was given when the rows fit', () => {
        expect(plan(['gs-reisen'], 2000, 2, 1.5).scale).toEqual({ step: 2, ratio: 1.5 });
    });

    test('the art is hidden when even step 1 shows fewer than 90 rows', () => {
        expect(MIN_BANNER_ROWS).toBe(90);
        // 90 rows need 102 CSS pixels, which is 30% of 340.
        expect(plan(['gs-reisen'], 340).rows).toEqual([90]);
        expect(plan(['gs-reisen'], 339)).toBeNull();
        expect(plan(['gs-reisen'], 0)).toBeNull();
    });

    test('a landscape phone at 1.5x steps down to step 1 instead of hiding the banner', () => {
        // Step 2 on a 390px viewport shows 78 rows. Step 1 is 2/3 of a CSS pixel per row and shows 157.
        expect(plan(['gs-reisen'], 390, 2, 1.5)).toEqual({ scale: { step: 1, ratio: 1.5 }, rows: [157], shown: [true], fade: BANNER_FADE_START });
    });

    test('steps down by whole steps, to the largest that shows 90 rows', () => {
        // At 4x a row of step 4 is 1 CSS pixel and a row of step 3 is 3/4. 339px leaves 89.7 CSS pixels of room.
        expect(plan(['gs-reisen'], 339, 4, 4).scale).toEqual({ step: 3, ratio: 4 });
        // 250px leaves 63: step 3 shows 84 rows and step 2 shows 126.
        expect(plan(['gs-reisen'], 250, 4, 4).scale).toEqual({ step: 2, ratio: 4 });
    });

    test('a viewport under 240px tall at 1.5x hides the banner even at step 1', () => {
        // 90 rows of 2/3 pixels are 60 CSS pixels, plus 12, which is 30% of 240.
        expect(plan(['gs-reisen'], 240, 2, 1.5).scale).toEqual({ step: 1, ratio: 1.5 });
        expect(plan(['gs-reisen'], 239, 2, 1.5)).toBeNull();
    });
});

describe('the stylesheet of a banner', () => {
    const css = readFileSync(new URL('../../../public/css/sillybunny-home.css', import.meta.url), 'utf8');
    const rule = selector => css.match(new RegExp(`${selector.replace(/[.[\]'=]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

    test('stands the figures of a panel and of a banner on one line, at the bottom', () => {
        expect(rule('.sbArtPanel')).toMatch(/align-items:\s*flex-end/);
        expect(rule('.sbArtPanel[data-sb-art-mode=\'banner\']')).not.toMatch(/align-items/);
    });

    test('fades from 58% of its height unless the panel sets another start, which is inside the rows that BANNER_SHARE leaves', () => {
        expect(BANNER_SHARE).toBe(0.62);
        expect(BANNER_FADE_START).toBe(0.58);
        const banner = rule('.sbArtPanel[data-sb-art-mode=\'banner\']');
        expect(banner).toMatch(/-webkit-mask-image:\s*linear-gradient\(to bottom, #000 var\(--sb-art-fade, 58%\), transparent\)/);
        expect(banner).toMatch(/\smask-image:\s*linear-gradient\(to bottom, #000 var\(--sb-art-fade, 58%\), transparent\)/);
    });

    test('leaves out a figure that has the attribute of a figure with no place', () => {
        expect(rule('.sbArtFigure[data-sb-art-hidden]')).toMatch(/display:\s*none/);
    });
});

describe('the panels that have more than one figure', () => {
    const sources = (dir => {
        const found = [];
        const walk = (current) => {
            for (const entry of readdirSync(current, { withFileTypes: true })) {
                if (entry.isDirectory()) walk(`${current}/${entry.name}`);
                else if (entry.name.endsWith('.js')) found.push(readFileSync(`${current}/${entry.name}`, 'utf8'));
            }
        };
        walk(dir);
        return found;
    })(fileURLToPath(new URL('../../../public/scripts', import.meta.url)));

    test('every shorter figure of a panel of several figures has a chin row, because the banner keeps its face above the fade', () => {
        const groups = sources.flatMap(text => [...text.matchAll(/createArtPanel\(\[([^\]]*)\]/g)].map(match => [...match[1].matchAll(/'([^']+)'/g)].map(id => id[1])));
        const several = groups.filter(ids => ids.length > 1);

        // The panels of several figures that the scripts make.
        expect(several).toEqual([['about-reisen', 'about-tewi']]);
        for (const ids of several) {
            const arts = ids.map(id => getPixelArt(id));
            const tallest = Math.max(...arts.map(art => art.height));
            for (const art of arts.filter(each => each.height < tallest)) {
                // A figure that is shorter than the tallest of its panel.
                expect(art.chin).toBeGreaterThan(0);
            }
        }
    });
});

describe('planWidening', () => {
    test('is done when the column has enough, and when the screen has no room', () => {
        expect(planWidening({ shortfall: 0, gain: 0.7, probed: false, room: 100 })).toEqual({ action: 'done' });
        expect(planWidening({ shortfall: -20, gain: null, probed: false, room: 100 })).toEqual({ action: 'done' });
        expect(planWidening({ shortfall: 35, gain: null, probed: false, room: 0 })).toEqual({ action: 'done' });
    });

    test('probes with the shortfall once when no gain is known, and never past the room', () => {
        expect(planWidening({ shortfall: 34.2, gain: null, probed: false, room: 100 })).toEqual({ action: 'probe', extra: 35 });
        expect(planWidening({ shortfall: 35, gain: null, probed: false, room: 20 })).toEqual({ action: 'probe', extra: 20 });
    });

    test('takes a probe back when it gained under 5%, because the screen limits the window', () => {
        expect(planWidening({ shortfall: 35, gain: 0.04, probed: true, room: 100 })).toEqual({ action: 'take-back' });
        expect(planWidening({ shortfall: 35, gain: 0.05, probed: true, room: 100 })).toEqual({ action: 'correct', extra: 100 });
    });

    test('leaves a first widening that gained next to nothing where it is', () => {
        expect(planWidening({ shortfall: 35, gain: 0.01, probed: false, room: 100 })).toEqual({ action: 'done' });
    });

    test('corrects by the shortfall over the gain, never counting a gain above 1, and never past the room', () => {
        expect(planWidening({ shortfall: 35, gain: 0.75, probed: false, room: 500 })).toEqual({ action: 'correct', extra: 47 });
        expect(planWidening({ shortfall: 35, gain: 1.4, probed: true, room: 500 })).toEqual({ action: 'correct', extra: 35 });
        expect(planWidening({ shortfall: 35, gain: 0.75, probed: false, room: 40 })).toEqual({ action: 'correct', extra: 40 });
    });
});

describe('createArtPanel', () => {
    test('builds a hidden-from-assistive-technology panel of figures, sized as a banner before it is in the document', () => {
        window.innerHeight = 2000;
        const { panel } = createArtPanel(['about-reisen', 'about-tewi']);

        expect(panel.className).toBe('sbArtPanel');
        expect(panel.getAttribute('aria-hidden')).toBe('true');
        expect(panel.dataset.sbArtMode).toBe('banner');
        expect([...panel.children].map(figure => figure.dataset.sbArtPlaceholder)).toEqual(['about-reisen', 'about-tewi']);
        expect([...panel.children].map(figure => figure.style.height)).toEqual(['248px', '153px']);
        expect(panel.style.getPropertyValue('--sb-art-pad')).toBe(`${PANEL_PADDING}px`);
        expect(panel.style.getPropertyValue('--sb-art-figure-gap')).toBe(`${FIGURE_GAP}px`);
    });

    test('uses the step of the screen it is made on', () => {
        window.devicePixelRatio = 2;
        window.innerHeight = 2000;

        const { panel } = createArtPanel(['gs-reisen']);

        // Step 2 at ratio 2: 177 x 2 / 2.
        expect(panel.firstElementChild.style.width).toBe('177px');
        expect(panel.firstElementChild.style.height).toBe(`${Math.floor(396 * 0.62)}px`);
    });

    test('works out the scale again when its figures are swapped, because the screen may have changed', () => {
        window.innerHeight = 2000;
        const { panel, setArts } = createArtPanel(['gs-reisen']);
        expect(panel.firstElementChild.style.width).toBe('177px');

        window.devicePixelRatio = 3;
        setArts(['about-tewi']);

        // Step 3 at ratio 3 is the same CSS size as step 1 at 1x.
        expect(panel.firstElementChild.style.width).toBe('122px');
        expect(panel.firstElementChild.style.height).toBe(`${Math.floor(306 * 0.62)}px`);
    });

    test('is cut to 30% of the viewport height before it is in the document', () => {
        window.innerHeight = 390;

        const { panel } = createArtPanel(['about-reisen', 'about-tewi']);

        expect(panel.dataset.sbArtMode).toBe('banner');
        expect([...panel.children].map(figure => figure.style.height)).toEqual(['105px', '10px']);
    });

    test('is hidden before it is in the document when the viewport is too short for a banner', () => {
        window.innerHeight = 300;

        const { panel } = createArtPanel(['gs-reisen']);

        expect(panel.dataset.sbArtMode).toBe('hidden');
    });

    test('draws the pair of About at step 1 on a 1.5 screen of 720px, a 1920x1080 laptop at 150%, with both figures shown', () => {
        window.devicePixelRatio = 1.5;
        window.innerHeight = 720;

        const { panel } = createArtPanel(['about-reisen', 'about-tewi'], { placement: 'banner' });

        expect([...panel.children].map(figure => figure.hasAttribute('data-sb-art-hidden'))).toEqual([false, false]);
        // 180 art pixels at one device pixel each, on a 1.5 screen.
        expect(Number.parseFloat(panel.firstElementChild.style.width)).toBeCloseTo(120, 6);
        expect(Number.parseFloat(panel.style.getPropertyValue('--sb-art-fade'))).toBeGreaterThan(58);
    });

    describe('a figure that has no rows', () => {
        const figuresOf = panel => [...panel.children];

        test('is hidden, and the figure that remains is the only one in the row', () => {
            window.innerHeight = 350;

            const { panel } = createArtPanel(['about-reisen', 'about-tewi']);

            expect(figuresOf(panel).map(figure => figure.hasAttribute('data-sb-art-hidden'))).toEqual([false, true]);
        });

        test('is a figure with a chin that does not fit above the fade, and it is hidden with the usual fade', () => {
            window.innerHeight = 600;

            const { panel } = createArtPanel(['about-reisen', 'about-tewi']);

            expect([...panel.children].map(figure => figure.hasAttribute('data-sb-art-hidden'))).toEqual([false, true]);
            expect(panel.style.getPropertyValue('--sb-art-fade')).toBe('');
        });

        test('shows its shorter figure with a fade that starts under the chin where the banner has room', () => {
            window.innerHeight = 844;

            const { panel } = createArtPanel(['about-reisen', 'about-tewi']);

            expect([...panel.children].some(figure => figure.hasAttribute('data-sb-art-hidden'))).toBe(false);
            expect(Number.parseFloat(panel.style.getPropertyValue('--sb-art-fade'))).toBeCloseTo((100 * 181) / 253, 2);
            expect(panel.style.getPropertyValue('--sb-art-fade')).toMatch(/%$/);
        });

        test('shows no figure as hidden when the room is tall enough for both', () => {
            window.innerHeight = 2000;

            const { panel } = createArtPanel(['about-reisen', 'about-tewi']);

            expect(figuresOf(panel).some(figure => figure.hasAttribute('data-sb-art-hidden'))).toBe(false);
        });

        test('is left out of the width that the banner has to fit, so the figure that remains keeps the fixed step', () => {
            window.innerHeight = 350;
            // The pair is 180 + 8 + 122 = 310 art pixels wide, and Reisen alone is 180. In 305px the pair would have to shrink by 1.7%,
            // which gives the banner 94 rows, two short of the 96 that give Tewi her first row, so she is left out and Reisen is at the fixed step.
            const host = hostOfWidth(305);
            const { panel } = createArtPanel(['about-reisen', 'about-tewi'], { placement: 'banner' });
            host.append(panel);
            document.body.append(host);

            expect(panel.dataset.sbArtMode).toBe('banner');
            expect(panel.dataset.sbArtFit).toBe('fixed');
            expect(figuresOf(panel)[0].style.width).toBe('180px');
        });

        test('is left out of the width for every figure that has no room, so three figures never overflow', () => {
            window.innerHeight = 350;
            // Reisen is 180 art pixels wide and each Tewi 122, so the three are 180 + 122 + 122 + 16 = 440 wide, and the host has 305.
            const host = hostOfWidth(305);
            const { panel } = createArtPanel(['about-reisen', 'about-tewi', 'about-tewi'], { placement: 'banner' });
            host.append(panel);
            document.body.append(host);

            expect(figuresOf(panel).map(figure => figure.hasAttribute('data-sb-art-hidden'))).toEqual([false, true, true]);
            const drawnWidth = figuresOf(panel).filter(figure => !figure.hasAttribute('data-sb-art-hidden')).reduce((sum, figure) => sum + Number.parseFloat(figure.style.width), 0);
            expect(drawnWidth).toBeLessThanOrEqual(305);
        });

        test('is counted again when it has rows, and the pair then has to fit', () => {
            window.innerHeight = 2000;
            const host = hostOfWidth(250);
            const { panel } = createArtPanel(['about-reisen', 'about-tewi'], { placement: 'banner' });
            host.append(panel);
            document.body.append(host);

            expect(panel.dataset.sbArtFit).toBe('smooth');
            expect(figuresOf(panel).some(figure => figure.hasAttribute('data-sb-art-hidden'))).toBe(false);
        });
    });

    describe('with a fixed banner placement', () => {
        /** A host inside a window that has room, whose width follows the width that the window is given. */
        function hostInWindow(baseWidth) {
            const surface = document.createElement('div');
            surface.className = 'sb-dialog';
            const host = document.createElement('div');
            Object.defineProperty(host, 'clientWidth', { get: () => baseWidth + (Number.parseFloat(surface.style.getPropertyValue('--sb-dialog-aside')) || 0) });
            surface.append(host);
            document.body.append(surface);
            const writes = jest.spyOn(surface.style, 'setProperty');
            return { surface, host, asideWrites: () => writes.mock.calls.filter(([name]) => name === '--sb-dialog-aside') };
        }

        test('does not widen the window, where the usual placement widens it for the same panel', () => {
            window.innerHeight = 2000;
            const usual = hostInWindow(400);
            usual.host.append(createArtPanel(['gs-reisen']).panel);
            // The control: a panel that fits beside the content widens the window.
            expect(usual.asideWrites().length).toBeGreaterThan(0);
            document.body.replaceChildren();

            const fixed = hostInWindow(400);
            const { panel } = createArtPanel(['gs-reisen'], { placement: 'banner' });
            fixed.host.append(panel);

            expect(panel.dataset.sbArtMode).toBe('banner');
            expect(fixed.asideWrites()).toEqual([]);
            expect(fixed.surface.style.getPropertyValue('--sb-dialog-aside')).toBe('');
        });

        test('takes null or undefined options as the defaults', () => {
            expect(() => createArtPanel(['gs-reisen'], null)).not.toThrow();
            expect(() => createArtPanel(['gs-reisen'], undefined)).not.toThrow();
        });

        test('stays a banner in a host that has room for a panel, and leaves the host as a banner host', () => {
            window.innerHeight = 2000;
            const host = hostOfWidth(1200);
            const { panel } = createArtPanel(['gs-reisen'], { placement: 'banner' });

            host.append(panel);
            document.body.append(host);

            expect([panel.dataset.sbArtMode, host.dataset.sbArtMode]).toEqual(['banner', 'banner']);
            for (const name of ['--sb-art-w', '--sb-art-h', '--sb-art-gap']) {
                expect(host.style.getPropertyValue(name)).toBe('');
            }
        });

        test('is still hidden on a viewport that is too short for a banner, and shows the banner again when it grows', () => {
            window.innerHeight = 300;
            const host = hostOfWidth(1200);
            const { panel } = createArtPanel(['gs-reisen'], { placement: 'banner' });
            host.append(panel);
            document.body.append(host);
            expect(panel.dataset.sbArtMode).toBe('hidden');

            window.innerHeight = 2000;
            window.dispatchEvent(new Event('resize'));

            return new Promise(resolve => requestAnimationFrame(() => {
                expect(panel.dataset.sbArtMode).toBe('banner');
                resolve();
            }));
        });

        test('keeps the usual choice when no placement is given, or when it is auto', () => {
            window.innerHeight = 2000;
            for (const options of [undefined, {}, { placement: 'auto' }]) {
                const host = hostOfWidth(1200);
                const { panel } = createArtPanel(['gs-reisen'], options);
                host.append(panel);
                document.body.append(host);

                expect(panel.dataset.sbArtMode).toBe('panel');
                host.remove();
            }
        });

        test('refuses a placement that it does not know', () => {
            expect(() => createArtPanel(['gs-reisen'], { placement: 'side' })).toThrow(/placement/);
        });
    });

    test('decides its mode in the same task that puts it in the document, so a slide measures the right height', () => {
        window.innerHeight = 2000;
        const host = document.createElement('div');
        Object.defineProperty(host, 'clientWidth', { value: 1200 });
        const { panel } = createArtPanel(['gs-reisen']);
        expect(panel.dataset.sbArtMode).toBe('banner');

        host.append(panel);
        document.body.append(host);

        expect([panel.dataset.sbArtMode, host.dataset.sbArtMode]).toEqual(['panel', 'panel']);
        host.remove();
    });

    test('keeps panel when its host is drawn with no width, as a page that a slide covers is', () => {
        window.innerHeight = 2000;
        const host = hostOfWidth(1200);
        const { panel } = createArtPanel(['gs-reisen']);
        host.append(panel);
        document.body.append(host);
        expect(panel.dataset.sbArtMode).toBe('panel');

        panel.remove();
        host.state.width = 0;
        host.append(panel);

        expect([panel.dataset.sbArtMode, host.dataset.sbArtMode]).toEqual(['panel', 'panel']);
    });

    test('measures every panel before it writes the mode of any, so one panel does not restyle the document under the next', () => {
        window.innerHeight = 2000;
        const panels = [];
        // Each read of a host's width records the modes that both panels have at that moment.
        const seenAtRead = [];
        const hosts = [0, 1].map(() => {
            const state = { width: 1200 };
            const host = document.createElement('div');
            Object.defineProperty(host, 'clientWidth', { get: () => {
                seenAtRead.push(panels.map(panel => panel.dataset.sbArtMode));
                return state.width;
            } });
            return Object.assign(host, { state });
        });
        for (const host of hosts) {
            const { panel } = createArtPanel(['gs-reisen']);
            panels.push(panel);
            host.append(panel);
            document.body.append(host);
        }
        expect(panels.map(panel => panel.dataset.sbArtMode)).toEqual(['panel', 'panel']);
        seenAtRead.length = 0;
        hosts.forEach(host => { host.state.width = 300; });

        layoutArtNow();

        expect(panels.map(panel => panel.dataset.sbArtMode)).toEqual(['banner', 'banner']);
        expect(seenAtRead.length).toBeGreaterThanOrEqual(2);
        expect(seenAtRead.filter(modes => modes.join() !== 'panel,panel')).toEqual([]);
    });

    test('defines its element once, however many panels are made', () => {
        const first = createArtPanel(['gs-reisen']).panel;
        const second = createArtPanel(['gs-reisen-done']).panel;

        expect(customElements.get('sb-art-panel')).toBeDefined();
        expect(first).toBeInstanceOf(customElements.get('sb-art-panel'));
        expect(second).toBeInstanceOf(customElements.get('sb-art-panel'));
    });

    test('is taken out of the layout when it leaves the document, and put back with a new layout when it returns', () => {
        window.innerHeight = 2000;
        const wide = hostOfWidth(1200);
        const { panel } = createArtPanel(['gs-reisen']);
        wide.append(panel);
        document.body.append(wide);
        expect(observer.observe).toHaveBeenCalledWith(panel);
        expect(observer.observe).toHaveBeenCalledWith(wide);

        panel.remove();

        expect(observer.unobserve).toHaveBeenCalledWith(panel);
        expect(observer.unobserve).toHaveBeenCalledWith(wide);
        expect(observer.disconnect).toHaveBeenCalledTimes(1);

        observer.observe.mockClear();
        const narrow = hostOfWidth(300);
        narrow.append(panel);
        document.body.append(narrow);

        expect(observer.observe).toHaveBeenCalledWith(panel);
        expect(observer.observe).toHaveBeenCalledWith(narrow);
        expect([panel.dataset.sbArtMode, narrow.dataset.sbArtMode]).toEqual(['banner', 'banner']);
    });

    test('stops once, and leaves nothing behind, when the panel was never in the document', () => {
        const { panel } = createArtPanel(['gs-reisen']);
        panel.remove();

        expect(observer.unobserve).not.toHaveBeenCalled();
        expect(observer.observe).not.toHaveBeenCalled();
    });

    test('keeps its mode in a host that is not drawn', () => {
        window.innerHeight = 2000;
        const host = document.createElement('div');
        const { panel } = createArtPanel(['gs-reisen']);

        host.append(panel);
        document.body.append(host);

        expect(panel.dataset.sbArtMode).toBe('banner');
        expect(host.dataset.sbArtMode).toBeUndefined();
        host.remove();
    });

    test('uses --sb-art-base-inset instead of centering paddingInlineEnd when measuring available width', () => {
        window.innerHeight = 2000;
        const host = hostOfWidth(1100);
        host.style.paddingInlineEnd = '350px';
        host.style.setProperty('--sb-art-base-inset', '16px');
        const { panel } = createArtPanel(['help-reisen']);

        host.append(panel);
        document.body.append(host);

        expect(panel.dataset.sbArtMode).toBe('panel');
        expect(host.dataset.sbArtMode).toBe('panel');
        expect(host.style.getPropertyValue('--sb-art-inset')).toBe('16px');
        host.remove();
    });

    test('fits a banner to the centred column of a host with --sb-art-base-inset, not to the whole host', () => {
        window.innerHeight = 2000;
        // The host is 1100px wide and centres a 150px column, which is narrower than the 196px of the art at its fixed step.
        const host = hostOfWidth(1100);
        host.style.paddingInlineEnd = '475px';
        host.style.setProperty('--sb-art-base-inset', '16px');
        const { panel } = createArtPanel(['help-reisen'], { placement: 'banner' });

        host.append(panel);
        document.body.append(host);

        expect(panel.dataset.sbArtMode).toBe('banner');
        expect(panel.dataset.sbArtFit).not.toBe('fixed');
        expect(Number.parseFloat(panel.firstElementChild.style.width)).toBeLessThanOrEqual(150);
        host.remove();
    });

    test('swaps its figures for another set, and leaves them alone when the set is the same', () => {
        const { panel, setArts } = createArtPanel(['gs-reisen']);
        const first = panel.firstElementChild;

        setArts(['gs-reisen']);
        expect(panel.firstElementChild).toBe(first);

        setArts(['gs-reisen-done']);
        expect(panel.children).toHaveLength(1);
        expect(panel.firstElementChild.dataset.sbArtPlaceholder).toBe('gs-reisen-done');
    });
});

describe('createHeroArt', () => {
    test.each(['hero-duo', 'hero-duo-night'])('%s is a panel in the class that the band styles, with one hidden figure of its own size inside', (id) => {
        const { width, height } = getPixelArt(id);
        const { panel } = createHeroArt(id);
        const figure = panel.firstElementChild;

        expect(panel.classList.contains('sbHomeHeroArt')).toBe(true);
        expect(panel.getAttribute('aria-hidden')).toBe('true');
        expect(panel.children).toHaveLength(1);
        expect(figure.dataset.sbArtPlaceholder).toBe(id);
        expect(panel.querySelectorAll('img')).toHaveLength(1);
        expect([figure.style.width, figure.style.height]).toEqual([`${width}px`, `${height}px`]);
    });

    test('is on the same panel as the art of a window, so it shares the backdrop, the padding and the radius', () => {
        const { panel } = createHeroArt('hero-duo');

        expect(panel.classList.contains('sbArtPanel')).toBe(true);
        expect(panel.dataset.sbArtMode).toBe('panel');
    });

    test('leaves the padding to the style sheet, which gives a narrow band a smaller one', () => {
        const { panel } = createHeroArt('hero-duo');

        expect(panel.style.getPropertyValue('--sb-art-pad')).toBe('');
    });

    test('is sized at the fixed step of its screen before it is in the document: 3x is the same CSS size as 1x', () => {
        window.devicePixelRatio = 3;
        const { width, height } = getPixelArt('hero-duo');

        const figure = createHeroArt('hero-duo').panel.firstElementChild;

        expect([figure.style.width, figure.style.height]).toEqual([`${width}px`, `${height}px`]);
    });

    test('fails fast on a hero that is not in the export', () => {
        expect(() => createHeroArt('hero-trio')).toThrow('hero-trio');
    });

    test('its stop takes the panel out of the layout, whether or not the panel is in the document', () => {
        const { panel, stop } = createHeroArt('hero-duo');
        expect(observer.observe).toHaveBeenCalledWith(panel);

        stop();

        expect(observer.unobserve).toHaveBeenCalledWith(panel);
    });
});
