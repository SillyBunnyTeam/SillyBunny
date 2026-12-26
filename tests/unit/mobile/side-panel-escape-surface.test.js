/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Jest assertions run inside Jest tests. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const { hasEscapeSurface } = await import('../../../public/scripts/sillybunny-editor/side-panel.js');

afterEach(() => {
    document.body.innerHTML = '';
});

// jsdom lays nothing out, so a shown surface is one that reports a box and a computed opacity.
const shown = (element) => {
    element.getClientRects = () => [{ width: 10, height: 10 }];
    element.style.opacity = '1';
    return element;
};

describe('hasEscapeSurface', () => {
    test('is false with nothing open, and true while a floating window is shown', () => {
        document.body.innerHTML = '<div id="movingDivs"><div id="panel" class="draggable"></div></div>';
        expect(hasEscapeSurface()).toBe(false);

        const panel = shown(document.getElementById('panel'));
        expect(hasEscapeSurface()).toBe(true);
        panel.hidden = true;
        expect(hasEscapeSurface()).toBe(false);
    });

    test('counts the zoomed avatar and the Quick Reply popout, which are draggable windows outside the moving divs', () => {
        document.body.innerHTML = '<div class="zoomed_avatar draggable" forChar="a"></div><div id="qr--popout" class="draggable"></div>';
        expect(hasEscapeSurface()).toBe(false);
        shown(document.getElementById('qr--popout'));
        expect(hasEscapeSurface()).toBe(true);
    });
});
