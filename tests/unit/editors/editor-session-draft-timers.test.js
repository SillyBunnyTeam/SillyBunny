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
    createEditorSession,
    DIRTY_DEBOUNCE_MS,
    DRAFT_INTERVAL_MS,
} = await import('../../../public/scripts/sillybunny-editor/session.js');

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

describe('editor session', () => {
    test('session.js schedules zero intervals when clean and arms a single one-shot draft timer only on edits', () => {
        let model = { name: 'Alice' };
        let snapshotCalls = 0;
        const setIntervalSpy = jest.fn(() => 999);
        const clearIntervalSpy = jest.fn();
        const timeouts = new Map();
        let nextTimeoutId = 1;
        const timers = {
            setInterval: setIntervalSpy,
            clearInterval: clearIntervalSpy,
            setTimeout: jest.fn((fn, ms) => {
                const id = nextTimeoutId++;
                timeouts.set(id, { fn, ms });
                return id;
            }),
            clearTimeout: jest.fn(id => timeouts.delete(id)),
        };
        const drafts = { read: jest.fn(() => null), write: jest.fn(), remove: jest.fn() };
        const session = createEditorSession({
            captureSnapshot: () => { snapshotCalls++; return { ...model }; },
            restoreSnapshot: s => { model = { ...s }; },
            persist: async () => {},
            drafts,
            timers,
        });

        session.open({ mode: 'edit', entityId: 'alice.png' });
        expect(setIntervalSpy).not.toHaveBeenCalled();
        expect(timeouts.size).toBe(0);

        const callsAfterOpen = snapshotCalls;
        expect(drafts.write).not.toHaveBeenCalled();
        expect(snapshotCalls).toBe(callsAfterOpen);

        // Editing arms one-shot dirty debounce (300ms) + one-shot draft timer (5000ms).
        model.name = 'Alice Updated';
        session.changed();
        const scheduledMs = [...timeouts.values()].map(t => t.ms).sort((a, b) => a - b);
        expect(scheduledMs).toEqual([DIRTY_DEBOUNCE_MS, DRAFT_INTERVAL_MS]);

        // Fire the 5s draft timeout once -> writes draft and does NOT reschedule itself.
        const draftEntry = [...timeouts.entries()].find(([, v]) => v.ms === DRAFT_INTERVAL_MS);
        timeouts.delete(draftEntry[0]);
        draftEntry[1].fn();
        expect(drafts.write).toHaveBeenCalledTimes(1);
        expect([...timeouts.values()].some(v => v.ms === DRAFT_INTERVAL_MS)).toBe(false);

        // Another edit re-arms the one-shot draft timer; markSaved cancels it cleanly.
        model.name = 'Alice v3';
        session.changed();
        expect([...timeouts.values()].some(v => v.ms === DRAFT_INTERVAL_MS)).toBe(true);
        session.markSaved();
        expect([...timeouts.values()].some(v => v.ms === DRAFT_INTERVAL_MS)).toBe(false);
        session.close();
    });
});
