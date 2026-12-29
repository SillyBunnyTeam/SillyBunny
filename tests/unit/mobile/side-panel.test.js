/* eslint-disable playwright/no-standalone-expect, jest/no-conditional-expect -- Jest assertions run inside Jest tests, and gap rows assert only when the gap fits. */
import { describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const { computeSheetGeometry, computeSidePanelLayout, getSheetAnchorTop, resolveCssLengthPx } = await import('../../../public/scripts/sillybunny-editor/side-panel.js');

function panel(id, side = 'left') {
    return { id, side };
}

function layout({ width, height = 900, chatWidth, topBarHeight = 60, panels = [panel('panel')], collapsed }) {
    return computeSidePanelLayout({
        viewport: { width, height },
        chat: { width: chatWidth },
        topBarHeight,
        panels,
        collapsed,
    });
}

describe('computeSidePanelLayout', () => {
    test.each([
        [1024, 229, 280],
        [1280, 287, 287],
        [1440, 323, 323],
        [1920, 431, 420],
    ])('uses the §2.6 gap row at %i px', (width, gap, expectedPanelWidth) => {
        const result = layout({ width, chatWidth: width - gap * 2 });

        expect(result.mode).toBe('docked');
        expect(result.panelWidth).toBe(expectedPanelWidth);
        expect(result.panelRects.panel.width).toBe(expectedPanelWidth);
        expect(result.panelRects.panel.x + result.panelRects.panel.width).toBeLessThanOrEqual(result.chatRect.x);
        if (gap >= expectedPanelWidth) {
            expect(result.chatRect.x).toBe(gap);
        }
    });

    test('handles the 769–1180 px full-width chat rule without overlap', () => {
        const result = layout({ width: 1024, chatWidth: 1024 });

        expect(result.mode).toBe('docked');
        expect(result.chatRect).toMatchObject({ x: 280, width: 744 });
        expect(result.panelRects.panel.x + result.panelRects.panel.width).toBe(result.chatRect.x);
    });

    test('compresses a 100% chat column only as much as needed to make room', () => {
        const result = layout({ width: 1920, chatWidth: 1920, panels: [panel('right-panel', 'right')] });

        expect(result.mode).toBe('docked');
        expect(result.panelWidth).toBe(280);
        expect(result.chatRect).toMatchObject({ x: 0, width: 1640 });
        expect(result.panelRects['right-panel'].x).toBe(1640);
    });

    test('splits two panels on one side into equal-height rectangles', () => {
        const result = layout({
            width: 1440,
            chatWidth: 792,
            panels: [panel('first'), panel('second')],
        });

        expect(result.mode).toBe('docked');
        expect(result.panelRects.first).toMatchObject({ x: 0, y: 60, width: 324, height: 420 });
        expect(result.panelRects.second).toMatchObject({ x: 0, y: 480, width: 324, height: 420 });
    });

    test('reserves both sides while keeping the configured chat width', () => {
        const result = layout({
            width: 1440,
            chatWidth: 792,
            panels: [panel('left-panel', 'left'), panel('right-panel', 'right')],
        });

        expect(result.mode).toBe('docked');
        expect(result.panelRects['left-panel'].x + result.panelRects['left-panel'].width).toBe(result.chatRect.x);
        expect(result.chatRect.x + result.chatRect.width).toBe(result.panelRects['right-panel'].x);
        expect(result.chatRect.width).toBe(792);
    });

    test('switches to one active sheet below 360 px and docks at exactly 360 px', () => {
        const sheet = layout({
            width: 639,
            chatWidth: 400,
            panels: [panel('older'), panel('active', 'right')],
        });
        const docked = layout({ width: 640, chatWidth: 400 });

        expect(sheet.mode).toBe('sheet');
        expect(sheet.sheetPanelId).toBe('active');
        expect(sheet.panelModes).toEqual({ older: 'hidden', active: 'sheet' });
        expect(sheet.chatRect).toMatchObject({ x: 119.5, width: 400 });
        expect(docked.mode).toBe('docked');
        expect(docked.chatRect.width).toBe(360);
    });

    test('is one active sheet in a collapsed layout however much room the panels have', () => {
        const docked = layout({ width: 768, chatWidth: 768 });
        const single = layout({ width: 768, chatWidth: 768, collapsed: true });
        const pair = layout({ width: 768, chatWidth: 768, collapsed: true, panels: [panel('older'), panel('active', 'right')] });

        expect(docked.mode).toBe('docked');
        expect(single.mode).toBe('sheet');
        expect(single.sheetPanelId).toBe('panel');
        expect(single.panelRects).toEqual({});
        expect(single.chatShift).toBe(0);
        expect(single.chatRect).toMatchObject({ x: 0, width: 768 });
        expect(pair.panelModes).toEqual({ older: 'hidden', active: 'sheet' });
    });

    test('rejects invalid geometry and duplicate panels', () => {
        expect(() => layout({ width: 0, chatWidth: 0 })).toThrow('viewport.width');
        expect(() => layout({ width: 800, chatWidth: -1 })).toThrow('chat.width');
        expect(() => layout({ width: 800, chatWidth: 400, panels: [panel('same'), panel('same')] })).toThrow('Duplicate');
    });
});

describe('sheet geometry', () => {
    const shellRect = { top: 54, bottom: 844 };

    function fakeElement({ rendered, top }) {
        return {
            getClientRects: () => (rendered ? [{}] : []),
            getBoundingClientRect: () => ({ top }),
        };
    }

    test('anchors the sheet above a rendered composer', () => {
        const anchorTop = getSheetAnchorTop(shellRect, fakeElement({ rendered: true, top: 700 }));

        expect(anchorTop).toBe(700);
        expect(computeSheetGeometry({ shellRect, anchorTop, viewportHeight: 844 })).toEqual({
            sheetHeight: 422,
            panelTop: 272,
            chatHeight: 218,
        });
    });

    test('anchors the sheet at the bottom of the shell when the composer has no layout box', () => {
        const anchorTop = getSheetAnchorTop(shellRect, fakeElement({ rendered: false, top: 0 }));

        expect(anchorTop).toBe(844);
        const { sheetHeight, panelTop } = computeSheetGeometry({ shellRect, anchorTop, viewportHeight: 844 });
        expect(sheetHeight).toBeGreaterThan(0);
        expect(panelTop + sheetHeight).toBeLessThanOrEqual(shellRect.bottom);
    });

    test('keeps a short chat area above a sheet that is limited by the available height', () => {
        const result = computeSheetGeometry({ shellRect: { top: 54, bottom: 200 }, anchorTop: 200, viewportHeight: 844 });

        expect(result).toEqual({ sheetHeight: 140, panelTop: 54, chatHeight: 0 });
    });
});

describe('resolveCssLengthPx extended units, env(), and balanced calls', () => {
    const vars = new Map([
        ['--a', '200px'],
        ['--b', '50px'],
    ]);
    const envVars = new Map([
        ['safe-area-inset-left', '16px'],
        ['safe-area-inset-right', '12px'],
    ]);
    const options = {
        viewportWidth: 1400,
        viewportHeight: 800,
        rootFontSize: 16,
        readVar: name => vars.get(name) ?? '',
        readEnv: name => envVars.get(name) ?? '',
    };

    test('evaluates adjacent function calls without greedy paren capture', () => {
        expect(resolveCssLengthPx('var(--a) + var(--b)', options)).toBe(250);
        expect(resolveCssLengthPx('calc(100vw - 40px) - env(safe-area-inset-left, 0px)', options)).toBe(1344);
        expect(resolveCssLengthPx('min(var(--a) + var(--b), 300px)', options)).toBe(250);
    });

    test('evaluates vmin/vmax/vi/vb variants, absolute CSS units, and env() fallbacks', () => {
        expect(resolveCssLengthPx('50vmin', options)).toBe(400);
        expect(resolveCssLengthPx('50dvmin', options)).toBe(400);
        expect(resolveCssLengthPx('10vmax', options)).toBe(140);
        expect(resolveCssLengthPx('10lvmax', options)).toBe(140);
        expect(resolveCssLengthPx('50vi', options)).toBe(700);
        expect(resolveCssLengthPx('50vb', options)).toBe(400);
        expect(resolveCssLengthPx('1in', options)).toBe(96);
        expect(resolveCssLengthPx('2.54cm', options)).toBeCloseTo(96, 5);
        expect(resolveCssLengthPx('25.4mm', options)).toBeCloseTo(96, 5);
        expect(resolveCssLengthPx('101.6q', options)).toBeCloseTo(96, 5);
        expect(resolveCssLengthPx('72pt', options)).toBeCloseTo(96, 5);
        expect(resolveCssLengthPx('6pc', options)).toBe(96);
        expect(resolveCssLengthPx('env(safe-area-inset-left, 4px)', options)).toBe(16);
        expect(resolveCssLengthPx('env(safe-area-inset-top, 10px)', options)).toBe(10);
        expect(resolveCssLengthPx('calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))', options)).toBe(1372);
    });

    test('returns NaN for unsupported CSS units, functions, or unreadable env() values so callers can fall back to the lazy probe', () => {
        expect(Number.isNaN(resolveCssLengthPx('20ch', options))).toBe(true);
        expect(Number.isNaN(resolveCssLengthPx('abs(-20px)', options))).toBe(true);
        expect(Number.isNaN(resolveCssLengthPx('env(safe-area-inset-top, 0px)', {
            ...options,
            readEnv: () => null,
        }))).toBe(true);
        expect(Number.isNaN(resolveCssLengthPx('env(safe-area-inset-top, 0px)', {
            viewportWidth: 1400,
            viewportHeight: 800,
            rootFontSize: 16,
        }))).toBe(true);
        expect(Number.isNaN(resolveCssLengthPx('var(--sheldWidth, 50vw)', {
            ...options,
            readVar: name => (name === '--sheldWidth' ? '60ch' : ''),
        }))).toBe(true);
        expect(Number.isNaN(resolveCssLengthPx('calc(700px - var(--sb-safe-area-left, 0px))', {
            ...options,
            readVar: name => (name === '--sb-safe-area-left' ? 'env(safe-area-inset-left, 0px)' : ''),
            readEnv: () => null,
        }))).toBe(true);
        expect(resolveCssLengthPx('var(--missing-prop, 50vw)', options)).toBe(700);
    });
});
