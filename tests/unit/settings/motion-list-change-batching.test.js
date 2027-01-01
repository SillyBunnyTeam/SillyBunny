import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { installI18nGlobals } from '../../support/util/i18n-globals.js';
import { captureBrowserGlobals } from '../../support/util/browser-globals.js';

installI18nGlobals();

const {
    applyListChange,
    captureListChange,
} = await import('../../../public/scripts/sillybunny-motion.js');

const restoreBrowserGlobals = captureBrowserGlobals();

afterEach(() => {
    jest.clearAllMocks();
    restoreBrowserGlobals();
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
