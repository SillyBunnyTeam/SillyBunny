/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { stylesheetHref } from '../../support/util/stylesheet-keys.js';

const loadListEditorStyles = jest.fn(async () => {});
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/list-shell.js', () => ({
    loadListEditorStyles,
}));

const { ensureWindowStyles } = await import('../../../public/scripts/sillybunny-window-styles.js');

describe('ensureWindowStyles code face preloading', () => {
    let loader;
    let loadFont;
    let originalFonts;

    beforeEach(() => {
        jest.clearAllMocks();
        loader = jest.fn(async () => {});
        globalThis.SillyBunnyAssets = { loadStylesheetAsync: loader };
        document.documentElement.style.setProperty('--monoFontFamily', '\'Adwaita Mono\', monospace');
        originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
        loadFont = jest.fn(async () => []);
        Object.defineProperty(document, 'fonts', { configurable: true, value: { load: loadFont } });
    });

    afterEach(() => {
        delete globalThis.SillyBunnyAssets;
        document.documentElement.style.removeProperty('--monoFontFamily');
        if (originalFonts) {
            Object.defineProperty(document, 'fonts', originalFonts);
        } else {
            delete document.fonts;
        }
    });

    test('skips monospace font sheets and font loading by default', async () => {
        await ensureWindowStyles();

        expect(loadListEditorStyles).toHaveBeenCalledTimes(1);
        expect(loader.mock.calls.map(([href]) => href)).toEqual([stylesheetHref('css/sillybunny-windows.css')]);
        expect(loadFont).not.toHaveBeenCalled();
    });

    test('activates both deferred monospace font sheets and awaits document.fonts.load when codeFace is true', async () => {
        let finishFontLoad;
        loadFont.mockReturnValueOnce(new Promise(resolve => { finishFontLoad = resolve; }));

        let settled = false;
        const waiting = ensureWindowStyles({ codeFace: true }).then(() => { settled = true; });
        for (let i = 0; i < 6; i++) await Promise.resolve();

        expect(loader.mock.calls.map(([href]) => href)).toEqual(expect.arrayContaining([
            stylesheetHref('css/sillybunny-windows.css'),
            stylesheetHref('webfonts/AdwaitaMono/stylesheet.css'),
            stylesheetHref('webfonts/NotoSansMono/stylesheet.css'),
        ]));
        expect(loadFont).toHaveBeenCalledWith('1em \'Adwaita Mono\', monospace');
        expect(settled).toBe(false);

        finishFontLoad([]);
        await waiting;
        expect(settled).toBe(true);
    });
});
