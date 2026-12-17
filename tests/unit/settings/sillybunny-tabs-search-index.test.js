/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { CLASSIC_SCROLLBARS_ATTRIBUTE } from '../../../public/scripts/sillybunny-settings-content.js';
import { importTabsModule } from '../../support/util/tabs-harness.js';

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

/** Types into the universal search and returns what its results show once the debounce has run. */
async function searchFor(text) {
    const input = document.querySelector('#sb-universal-search input');
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 300));
    return document.querySelector('.sb-search-results')?.textContent ?? '';
}

describe('the per-tab search index', () => {
    // A row that a tab gains after its first search is only in the DOM: the cached index does not know it until the tab opens.
    test('is rebuilt when its tab opens, so a row added after the first search is found', async () => {
        loaded = await importTabsModule({});
        const panel = document.querySelector('[data-sb-panel="appearance"]');
        const host = panel.querySelector('.sb-shell-panel-scroller') ?? panel;
        const addRow = text => {
            const row = document.createElement('div');
            row.className = 'ds-row';
            row.innerHTML = `<span class="ds-row-text"><span class="ds-row-label">${text}</span></span>`;
            host.append(row);
        };

        addRow('Zebra Alpha Setting');
        loaded.shell.openGlobalSearch({ focusInput: true });
        await loaded.flush();
        expect(await searchFor('zebra alpha')).toContain('Zebra Alpha Setting');

        addRow('Zebra Beta Setting');
        expect(await searchFor('zebra beta')).not.toContain('Zebra Beta Setting');

        // The tab that is open already is the one whose index a switch drops, so another tab opens first.
        loaded.shell.openTab('right', 'extensions');
        await loaded.flush(10);
        loaded.shell.openTab('right', 'appearance');
        await loaded.flush(10);
        loaded.shell.openGlobalSearch({ focusInput: true });
        await loaded.flush();
        expect(await searchFor('zebra beta')).toContain('Zebra Beta Setting');
    });
});

describe('the scrollbar probe of the settings page', () => {
    let restoreSizes;
    beforeEach(() => {
        // jsdom has no layout: give a box that scrolls the 15px scrollbar of a classic desktop.
        const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
        const clientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return this.style.overflow === 'scroll' ? 115 : 0; } });
        Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get() { return this.style.overflow === 'scroll' ? 100 : 0; } });
        restoreSizes = () => {
            Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth);
            Object.defineProperty(Element.prototype, 'clientWidth', clientWidth);
        };
    });
    afterEach(() => restoreSizes());

    test('marks the page for classic scrollbars when the settings open on a desktop', async () => {
        loaded = await importTabsModule({});
        expect(document.documentElement.hasAttribute(CLASSIC_SCROLLBARS_ATTRIBUTE)).toBe(false);

        loaded.shell.openTab('right', 'appearance');
        await loaded.flush(10);

        expect(document.documentElement.hasAttribute(CLASSIC_SCROLLBARS_ATTRIBUTE)).toBe(true);
    });

    test('measures nothing on a phone, where the page has no classic scrollbar to make room for', async () => {
        loaded = await importTabsModule({ mobile: true });

        loaded.shell.openTab('right', 'appearance');
        await loaded.flush(10);

        expect(document.documentElement.hasAttribute(CLASSIC_SCROLLBARS_ATTRIBUTE)).toBe(false);
    });
});
