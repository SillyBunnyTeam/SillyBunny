import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { installI18nGlobals } from '../../support/util/i18n-globals.js';
import { captureBrowserGlobals } from '../../support/util/browser-globals.js';

installI18nGlobals();

const {
    createEditorSession,
    DIRTY_DEBOUNCE_MS,
    DRAFT_INTERVAL_MS,
} = await import('../../../public/scripts/sillybunny-editor/session.js');

const restoreBrowserGlobals = captureBrowserGlobals();

afterEach(() => {
    jest.clearAllMocks();
    restoreBrowserGlobals();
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
