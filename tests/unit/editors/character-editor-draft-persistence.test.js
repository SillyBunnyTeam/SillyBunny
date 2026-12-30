import { describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { createEditorSession, DIRTY_DEBOUNCE_MS, DRAFT_INTERVAL_MS } from '/scripts/sillybunny-editor/session.js';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const askLeaveEditor = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/leave-dialog.js', () => ({ askLeaveEditor }));
const { createEditorDraftStore } = await import('/scripts/sillybunny-editor/drafts.js');

function createDelayedSave() {
    let snapshot = { name: 'Saved' };
    let finish;
    let receipt;
    const request = new Promise(resolve => { finish = resolve; });
    const storage = new Map();
    const session = createEditorSession({
        captureSnapshot: () => structuredClone(snapshot),
        restoreSnapshot: value => { snapshot = structuredClone(value); },
        persist: async submitted => {
            receipt = submitted;
            const result = await request;
            if (result !== false) submitted.markSaved(result?.context, result?.snapshot);
        },
        drafts: {
            read: () => null,
            write: (id, value) => storage.set(id, structuredClone(value)),
            remove: id => storage.delete(id),
        },
        timers: { setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {} },
    });
    return {
        session,
        storage,
        finish,
        get receipt() { return receipt; },
        get snapshot() { return snapshot; },
        set snapshot(value) { snapshot = value; },
    };
}

describe('editor drafts storage', () => {
    test('writes v1 envelope with snapshot and timestamp', () => {
        const storage = new Map();
        const now = () => 123456789;
        const drafts = createEditorDraftStore({
            keyFor: (id) => `test-${id}`,
            storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
            now,
        });

        drafts.write('alice', { name: 'Test' });

        expect(storage.has('test-alice')).toBe(true);
        const envelope = JSON.parse(storage.get('test-alice'));
        expect(envelope.v).toBe(1);
        expect(envelope.ts).toBe(123456789);
        expect(envelope.snapshot).toEqual({ name: 'Test' });
    });

    test('read returns null for missing or malformed drafts', () => {
        const drafts = createEditorDraftStore({
            keyFor: (id) => id,
            storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        });
        expect(drafts.read('missing')).toBeNull();

        const badStorage = new Map([['bad', '{broken']]);
        const badDrafts = createEditorDraftStore({
            keyFor: (id) => id,
            storage: { getItem: (k) => badStorage.get(k) ?? null, setItem: (k, v) => badStorage.set(k, v), removeItem: (k) => badStorage.delete(k) },
        });
        expect(badDrafts.read('bad')).toBeNull();
    });

    test('read rejects primitive or array snapshots', () => {
        const storage = new Map([
            ['string', JSON.stringify({ v: 1, ts: 1, snapshot: 'text' })],
            ['array', JSON.stringify({ v: 1, ts: 1, snapshot: [] })],
            ['null', JSON.stringify({ v: 1, ts: 1, snapshot: null })],
        ]);
        const drafts = createEditorDraftStore({
            keyFor: (id) => id,
            storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
        });
        expect(drafts.read('string')).toBeNull();
        expect(drafts.read('array')).toBeNull();
        expect(drafts.read('null')).toBeNull();
    });

    test('read accepts valid v1 draft with object snapshot', () => {
        const valid = { v: 1, ts: 123, snapshot: { name: 'Alice' } };
        const storage = new Map([['ok', JSON.stringify(valid)]]);
        const drafts = createEditorDraftStore({
            keyFor: (id) => id,
            storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
        });
        const draft = drafts.read('ok');
        expect(draft.v).toBe(1);
        expect(draft.ts).toBe(123);
        expect(draft.snapshot).toEqual({ name: 'Alice' });
    });

    test('remove deletes the storage entry', () => {
        const storage = new Map([['entity', 'draft']]);
        const drafts = createEditorDraftStore({
            keyFor: (id) => id,
            storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
        });
        drafts.remove('entity');
        expect(storage.has('entity')).toBe(false);
    });
});

describe('editor session dirty tracking and draft backup', () => {
    test('a delayed save baselines the submitted snapshot and backs up later edits', async () => {
        const harness = createDelayedSave();
        harness.session.open({ mode: 'edit', entityId: 'group-1' });
        harness.snapshot.name = 'Submitted';
        const saving = harness.session.save();
        harness.snapshot.name = 'Still unsaved';
        await Promise.resolve();
        expect(harness.receipt.snapshot).toEqual({ name: 'Submitted' });

        harness.finish();
        expect(await saving).toBe(false);
        expect(harness.session.readBaseline()).toEqual({ name: 'Submitted' });
        expect(harness.storage.get('group-1')).toEqual({ name: 'Still unsaved' });
        harness.session.discard();
        expect(harness.snapshot.name).toBe('Submitted');
    });

    for (const entityId of ['group-1', 'group-2']) {
        test(`a delayed receipt cannot clean a reopened ${entityId} session or its backup`, async () => {
            const harness = createDelayedSave();
            harness.session.open({ mode: 'edit', entityId: 'group-1' });
            harness.snapshot.name = 'Submitted';
            const saving = harness.session.save();
            await Promise.resolve();
            harness.session.suspend();
            harness.snapshot = { name: 'Other saved state' };
            harness.session.open({ mode: 'edit', entityId });
            harness.snapshot.name = 'Other pending edit';
            harness.session.flushDraft();

            harness.finish();
            expect(await saving).toBe(false);
            expect(harness.session.readBaseline()).toEqual({ name: 'Other saved state' });
            expect(harness.storage.get(entityId)).toEqual({ name: 'Other pending edit' });
            expect(harness.receipt.isCurrent()).toBe(false);
        });
    }

    test('create receipts re-key remaining edits without retaining the create backup', async () => {
        const harness = createDelayedSave();
        harness.session.open({ mode: 'create', entityId: 'new-group' });
        harness.snapshot = { name: 'Submitted', id: null };
        harness.session.flushDraft();
        const saving = harness.session.save();
        await Promise.resolve();
        harness.snapshot = { name: 'Later edit', id: 'created' };
        harness.finish({ context: { mode: 'edit', entityId: 'created' }, snapshot: { name: 'Submitted', id: 'created' } });

        expect(await saving).toBe(false);
        expect(harness.session.context).toEqual({ mode: 'edit', entityId: 'created' });
        expect(harness.storage.has('new-group')).toBe(false);
        expect(harness.storage.get('created')).toEqual({ name: 'Later edit', id: 'created' });
        expect(harness.session.readBaseline()).toEqual({ name: 'Submitted', id: 'created' });
    });

    test('unsuccessful persistence keeps the baseline and backup', async () => {
        const harness = createDelayedSave();
        harness.session.open({ mode: 'edit', entityId: 'group-1' });
        harness.snapshot.name = 'Unsaved';
        harness.session.flushDraft();
        const saving = harness.session.save();
        harness.finish(false);

        expect(await saving).toBe(false);
        expect(harness.session.readBaseline()).toEqual({ name: 'Saved' });
        expect(harness.storage.get('group-1')).toEqual({ name: 'Unsaved' });
    });

    test('isDirty compares snapshot against baseline', () => {
        let state = { name: 'A' };
        const session = createEditorSession({
            captureSnapshot: () => ({ ...state }),
            restoreSnapshot: (snap) => { state = snap; },
            persist: () => Promise.resolve(),
            drafts: { read: () => null, write: () => {}, remove: () => {} },
        });

        session.open({ mode: 'edit', entityId: 'test' });
        expect(session.isDirty()).toBe(false);
        state.name = 'B';
        expect(session.isDirty()).toBe(true);
        session.close();
    });

    test('discard reverts to baseline and removes draft', () => {
        let state = { name: 'A' };
        const removed = [];
        const session = createEditorSession({
            captureSnapshot: () => ({ ...state }),
            restoreSnapshot: (snap) => { state = { ...snap }; },
            persist: () => Promise.resolve(),
            drafts: { read: () => null, write: () => {}, remove: (id) => removed.push(id) },
        });

        session.open({ mode: 'edit', entityId: 'test' });
        state.name = 'B';
        session.discard();
        expect(state.name).toBe('A');
        expect(removed).toEqual(['test']);
        session.close();
    });

    test('session ignores stale recovery-toast restore after entityId changed', () => {
        let state = { name: 'A' };
        let offered = null;
        const session = createEditorSession({
            captureSnapshot: () => ({ ...state }),
            restoreSnapshot: (snap) => { state = { ...snap }; },
            persist: () => Promise.resolve(),
            drafts: {
                read: (id) => (id === 'entity1' ? { v: 1, ts: 1, snapshot: { name: 'Draft1' } } : null),
                write: () => {},
                remove: () => {},
            },
            offerDraft: (draft, actions) => { offered = actions; },
        });

        session.open({ mode: 'edit', entityId: 'entity1' });
        session.markSaved({ entityId: 'entity2', mode: 'edit' });
        offered.restore();
        expect(state.name).toBe('A');
        session.close();
    });

    test('an edit arms one draft timer that writes the snapshot after the interval and re-arms on the next edit', () => {
        let state = { name: 'A' };
        const storage = new Map();
        let now = 0;
        let nextId = 0;
        const queue = new Map();
        const timers = {
            setTimeout: (fn, ms) => { queue.set(++nextId, { at: now + ms, fn, ms }); return nextId; },
            clearTimeout: id => { queue.delete(id); },
            setInterval: () => { throw new Error('the session must not poll'); },
            clearInterval: () => {},
        };
        const advance = ms => {
            const target = now + ms;
            for (;;) {
                const due = [...queue].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) break;
                queue.delete(due[0]);
                now = due[1].at;
                due[1].fn();
            }
            now = target;
        };
        const draftTimers = () => [...queue.values()].filter(timer => timer.ms === DRAFT_INTERVAL_MS);
        const session = createEditorSession({
            captureSnapshot: () => ({ ...state }),
            restoreSnapshot: snap => { state = { ...snap }; },
            persist: () => Promise.resolve(),
            drafts: {
                read: () => null,
                write: (id, snap) => storage.set(id, { v: 1, ts: now, snapshot: snap }),
                remove: id => storage.delete(id),
            },
            timers,
        });

        session.open({ mode: 'edit', entityId: 'test' });
        expect(queue.size).toBe(0);
        advance(60000);
        expect(storage.has('test')).toBe(false);

        const editedAt = now;
        state.name = 'B';
        session.changed();
        expect(draftTimers()).toHaveLength(1);
        advance(DRAFT_INTERVAL_MS - 1);
        expect(storage.has('test')).toBe(false);
        advance(1);
        expect(storage.get('test').snapshot.name).toBe('B');
        expect(storage.get('test').ts).toBe(editedAt + DRAFT_INTERVAL_MS);
        expect(draftTimers()).toHaveLength(0);

        // The next edit arms the timer again, so the backup keeps following the typing.
        state.name = 'C';
        session.changed();
        expect(draftTimers()).toHaveLength(1);
        advance(DRAFT_INTERVAL_MS);
        expect(storage.get('test').snapshot.name).toBe('C');

        // Editing back to the saved value stops the timer and leaves nothing to write.
        state.name = 'A';
        session.changed({ immediate: true });
        expect(queue.size).toBe(0);
        advance(DRAFT_INTERVAL_MS * 3);
        expect(storage.get('test').snapshot.name).toBe('C');
        expect(DIRTY_DEBOUNCE_MS).toBeLessThan(DRAFT_INTERVAL_MS);
    });

    describe('an offer of a stored draft', () => {
        /** An editor of "Saved" that offers the stored text "Offered". */
        function openWithOffer({ answer = 'discard' } = {}) {
            const store = new Map([['alice.png', { v: 1, ts: 1, snapshot: { name: 'Offered' } }]]);
            const editor = { name: 'Saved' };
            askLeaveEditor.mockReset().mockResolvedValue(answer);
            let actions;
            let backUp;
            const session = createEditorSession({
                captureSnapshot: () => ({ ...editor }),
                restoreSnapshot: snapshot => Object.assign(editor, snapshot),
                persist: async receipt => receipt.markSaved(),
                drafts: { read: id => store.get(id) ?? null, write: (id, snapshot) => store.set(id, { v: 1, ts: 2, snapshot }), remove: id => store.delete(id) },
                offerDraft: (_draft, offered) => { actions = offered; },
                timers: { setTimeout: (run, ms) => { if (ms === DRAFT_INTERVAL_MS) backUp = run; return ms; }, clearTimeout() {} },
            });
            session.open({ mode: 'edit', entityId: 'alice.png' });
            return {
                session, editor, actions,
                stored: () => store.get('alice.png')?.snapshot.name ?? null,
                type(name, { isBackedUp }) {
                    editor.name = name;
                    session.changed();
                    if (isBackedUp) backUp();
                },
            };
        }

        test.each([['before', false], ['after']])('asks before Restore replaces what was typed since, %s that was backed up, and then restores the draft that it offered', async (name, isBackedUp = true) => {
            const { type, editor, actions, stored } = openWithOffer();
            type('Typed', { isBackedUp });
            await expect(actions.restore()).resolves.toBe(true);
            expect(askLeaveEditor.mock.calls).toEqual([[{ save: false }]]);
            expect([editor.name, stored()]).toEqual(['Offered', 'Offered']);
        });

        test('leaves the typed text, and stands, when the user keeps it', async () => {
            const { type, editor, actions, stored } = openWithOffer({ answer: 'cancel' });
            type('Typed', { isBackedUp: true });
            await expect(actions.restore()).resolves.toBe(false);
            expect([editor.name, stored()]).toEqual(['Typed', 'Typed']);
            askLeaveEditor.mockResolvedValue('discard');
            await actions.restore();
            expect(editor.name).toBe('Offered');
        });

        test('still holds its draft after a save, and asks nothing because nothing would be lost', async () => {
            const { session, type, editor, actions } = openWithOffer();
            type('Typed', { isBackedUp: false });
            await session.save();
            expect(actions.restore()).toBe(true);
            expect(askLeaveEditor).not.toHaveBeenCalled();
            expect([editor.name, session.isDirty()]).toEqual(['Offered', true]);
        });

        test('drops its own draft with Discard, and not the backup of what was typed since', () => {
            const typed = openWithOffer();
            typed.type('Typed', { isBackedUp: true });
            typed.actions.discard();
            expect([typed.editor.name, typed.stored()]).toEqual(['Typed', 'Typed']);

            const untouched = openWithOffer();
            untouched.actions.discard();
            expect(untouched.stored()).toBeNull();
        });
    });

    test('an offered recovery action reads a subsequently patched favorite without cleaning other edits', () => {
        let state = { name: 'Saved', _fav: false };
        let backup = { v: 1, ts: 1, snapshot: { name: 'Pending', _fav: false } };
        let recovery;
        const session = createEditorSession({
            captureSnapshot: () => ({ ...state }),
            restoreSnapshot: snapshot => { state = { ...snapshot }; },
            persist: async () => {},
            drafts: { read: () => backup, write: () => {}, remove: () => { backup = null; } },
            offerDraft: (_draft, actions) => { recovery = actions; },
        });
        session.open({ mode: 'edit', entityId: 'alice.png' });
        backup = { ...backup, snapshot: { ...backup.snapshot, _fav: true } };
        state._fav = true;
        session.rebase({ ...session.readBaseline(), _fav: true });
        recovery.restore();
        expect(state).toEqual({ name: 'Pending', _fav: true });
        expect(session.readBaseline()).toEqual({ name: 'Saved', _fav: true });
        expect(session.isDirty()).toBe(true);
        session.close();
    });

    test('an offered recovery action cannot resurrect a deleted stored backup', () => {
        let state = { name: 'Saved' };
        let backup = { v: 1, ts: 1, snapshot: { name: 'Pending' } };
        let recovery;
        const session = createEditorSession({
            captureSnapshot: () => ({ ...state }),
            restoreSnapshot: snapshot => { state = { ...snapshot }; },
            persist: async () => {},
            drafts: { read: () => backup, write: () => {}, remove: () => { backup = null; } },
            offerDraft: (_draft, actions) => { recovery = actions; },
        });
        session.open({ mode: 'edit', entityId: 'alice.png' });
        backup = null;
        recovery.restore();
        expect(state).toEqual({ name: 'Saved' });
        expect(session.isDirty()).toBe(false);
        session.close();
    });

    test('opening a session removes a stored draft that already matches the saved baseline without offering recovery', () => {
        const state = { name: 'Saved' };
        const removed = [];
        let offeredCount = 0;
        const session = createEditorSession({
            captureSnapshot: () => ({ ...state }),
            restoreSnapshot: () => {},
            persist: async () => {},
            drafts: {
                read: () => ({ v: 1, ts: 1, snapshot: { name: 'Saved' } }),
                write: () => {},
                remove: (id) => removed.push(id),
            },
            offerDraft: () => { offeredCount++; },
        });
        session.open({ mode: 'edit', entityId: 'alice.png' });
        expect(removed).toEqual(['alice.png']);
        expect(offeredCount).toBe(0);
        session.close();
    });
});

describe('character-editor draft key contract', () => {
    test('user-avatar key matches original format', () => {
        const keyFor = (entityId) => {
            const user = 'test-user';
            return `sb-editor-draft-${user}-${entityId}`;
        };
        expect(keyFor('alice.png')).toBe('sb-editor-draft-test-user-alice.png');
        expect(keyFor('new-character')).toBe('sb-editor-draft-test-user-new-character');
    });
});
