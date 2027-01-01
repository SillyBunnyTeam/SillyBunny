import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { JSDOM } from 'jsdom';
import { installI18nGlobals } from '../../support/util/i18n-globals.js';
import { captureBrowserGlobals } from '../../support/util/browser-globals.js';
import { mockAutocompletePowerUser } from '../../support/util/autocomplete-power-user.js';

installI18nGlobals();

const mockPowerUser = await mockAutocompletePowerUser();

await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    updateSecretDisplay: jest.fn(),
}));

const restoreBrowserGlobals = captureBrowserGlobals();

afterEach(() => {
    jest.clearAllMocks();
    mockPowerUser.stscript.autocomplete.state = 1;
    mockPowerUser.stscript.autocomplete.showInAllMacroFields = false;
    restoreBrowserGlobals();
});

describe('locale application', () => {
    test('initLocales translates every [data-i18n] element in one pass and the observer then translates added ones', async () => {
        const dom = new JSDOM(`<!doctype html><html><body>
            <span id="visible" data-i18n="hello">hello</span>
            <div hidden id="panel"></div>
        </body></html>`);
        const { window } = dom;
        const panel = window.document.getElementById('panel');
        const localeMap = { hello: 'hola', late: 'tarde' };
        for (let i = 0; i < 250; i++) {
            const item = window.document.createElement('span');
            item.dataset.i18n = `item_${i}`;
            item.textContent = `item_${i}`;
            panel.append(item);
            localeMap[`item_${i}`] = `elemento_${i}`;
        }

        const storage = new Map([['language', 'es']]);
        const yieldSpy = jest.fn(async () => {});
        const jqueryShim = target => ({
            find: selector => ({
                each: callback => [...target.querySelectorAll(selector)].forEach((element, index) => callback.call(element, index, element)),
                filter: () => ({ append: () => {}, each: () => {}, on: () => {}, val: () => {} }),
            }),
        });
        Object.assign(global, {
            window,
            document: window.document,
            Document: window.Document,
            Element: window.Element,
            Node: window.Node,
            MutationObserver: window.MutationObserver,
            localStorage: {
                getItem: key => storage.get(key) ?? null,
                setItem: (key, value) => storage.set(key, String(value)),
                removeItem: key => storage.delete(key),
            },
            scheduler: { yield: yieldSpy },
            $: jqueryShim,
            fetch: jest.fn(async url => ({
                ok: true,
                json: async () => (String(url).includes('lang.json') ? [{ lang: 'es', display: 'Español' }] : localeMap),
            })),
        });

        try {
            const i18nModule = await import(`../../../public/scripts/i18n.js?initial_locale=${Date.now()}`);
            await i18nModule.initLocales();

            // One synchronous pass leaves no gap between applying the locale and attaching the observer.
            expect(yieldSpy).not.toHaveBeenCalled();
            expect(window.document.getElementById('visible').textContent).toBe('hola');
            expect(panel.firstElementChild.textContent).toBe('elemento_0');
            expect(panel.lastElementChild.textContent).toBe('elemento_249');

            const added = window.document.createElement('span');
            added.dataset.i18n = 'late';
            added.textContent = 'late';
            window.document.body.append(added);
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(added.textContent).toBe('tarde');
        } finally {
            delete global.Document;
            delete global.Node;
        }
    });
});
