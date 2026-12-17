import { afterEach, describe, expect, jest, test } from '@jest/globals';

// Seed minimal localStorage so i18n module load stays quiet in Node Jest.
if (!global.localStorage) {
    global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}

// i18n.js creates its MutationObserver while the module loads, and Node has none.
if (!global.MutationObserver) {
    global.MutationObserver = class {
        observe() {}
        disconnect() {}
        takeRecords() { return []; }
    };
}

const {
    applyListChange,
    captureListChange,
} = await import('../../../public/scripts/sillybunny-motion.js');

const originalGlobals = {
    document: global.document,
    window: global.window,
    HTMLElement: global.HTMLElement,
    Element: global.Element,
    MutationObserver: global.MutationObserver,
    localStorage: global.localStorage,
    fetch: global.fetch,
    scheduler: global.scheduler,
    $: global.$,
};

afterEach(() => {
    jest.clearAllMocks();
    global.document = originalGlobals.document;
    global.window = originalGlobals.window;
    global.HTMLElement = originalGlobals.HTMLElement;
    global.Element = originalGlobals.Element;
    global.MutationObserver = originalGlobals.MutationObserver;
    global.localStorage = originalGlobals.localStorage;
    global.fetch = originalGlobals.fetch;
    global.scheduler = originalGlobals.scheduler;
    global.$ = originalGlobals.$;
});

describe('motion batching', () => {
    test('sillybunny-motion.js separates layout reads from writes in captureListChange and applyListChange', () => {
        const events = [];
        class FakeHTMLElement {
            constructor(id, top) {
                this.id = id;
                this.dataset = { id };
                this.isConnected = true;
                this.inert = false;
                this._top = top;
                this.style = {
                    getPropertyValue: () => '',
                    getPropertyPriority: () => '',
                    setProperty: () => {},
                    removeProperty: () => {},
                };
            }
            getBoundingClientRect() {
                events.push(`read:${this.id}`);
                return { left: 0, top: this._top, width: 200, height: 40 };
            }
            animate() {
                events.push(`write:animate:${this.id}`);
                return { cancel() {}, finished: new Promise(() => {}) };
            }
        }
        global.HTMLElement = FakeHTMLElement;
        global.window = { matchMedia: () => ({ matches: false }) };
        global.document = { body: { classList: { contains: () => false } } };

        const items = [
            new FakeHTMLElement('a', 0),
            new FakeHTMLElement('b', 40),
            new FakeHTMLElement('c', 80),
        ];
        const container = new FakeHTMLElement('list', 0);
        container.querySelectorAll = () => items;

        const snap = captureListChange(container);
        events.length = 0;

        // Reorder items and move positions.
        items[0]._top = 80;
        items[2]._top = 0;
        applyListChange(snap);

        const firstWriteIdx = events.findIndex(e => e.startsWith('write:'));
        const lastReadIdx = events.reduce((acc, e, idx) => (e.startsWith('read:') ? idx : acc), -1);
        expect(firstWriteIdx).toBeGreaterThan(-1);
        expect(lastReadIdx).toBeGreaterThan(-1);
        // Every getBoundingClientRect read MUST finish before the first animation write!
        expect(lastReadIdx).toBeLessThan(firstWriteIdx);
    });
});
