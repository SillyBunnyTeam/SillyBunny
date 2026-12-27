/** @jest-environment jsdom */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const A = 'avatar-a.png';
const B = 'avatar-b.png';

let records;
let dirty;
let answer;
let details;
let registration;
let folderListener;
let adapter;

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({
    getPersonaRecord: id => records[id] ?? null, setPersonaEditorAdapter: next => { adapter = next; },
}));
await jest.unstable_mockModule('../../../public/scripts/user.js', () => ({ getCurrentUserHandle: () => 'test-user' }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/list-shell.js', () => ({
    isListEditorCollapsed: ({ viewportMobile, width }) => viewportMobile || width < 720,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-folders.js', () => ({
    subscribe: listener => { folderListener = listener; return () => { folderListener = null; }; },
}));
const confirmEditorLeave = jest.fn(async ({ session }) => {
    if (!session.isOpen() || !session.isDirty()) return true;
    if (answer === 'cancel') return false;
    session[answer]();
    return true;
});
const confirmActiveEditorLeave = jest.fn(async () => (registration?.isActive() ? confirmEditorLeave(registration) : true));
const unregister = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/navigation.js', () => ({
    confirmActiveEditorLeave, confirmEditorLeave, registerEditorNavigation: value => { registration = value; return unregister; },
}));
const back = jest.fn(async ({ fallback }) => fallback());
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/object-navigation.js', () => ({ objectNavigation: { back } }));
const mountPersonaDetail = jest.fn(({ host }) => {
    const input = document.createElement('input');
    host.replaceChildren(input);
    const detail = {
        isDirty: jest.fn(() => dirty), save: jest.fn(() => { dirty = false; return true; }), discard: jest.fn(() => { dirty = false; }),
        destroy: jest.fn(() => input.remove()), refresh: jest.fn(), focusTarget: () => input, scrollToSection: jest.fn(),
    };
    details.push(detail);
    return detail;
});
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-detail.js', () => ({ mountPersonaDetail }));

const { eventSource, event_types } = await import('../../../public/scripts/events.js');
const { mountPersonaEditor, openPersonaEditor } = await import('../../../public/scripts/sillybunny-persona-editor.js');

let host;
let editor;
let resize;
const root = () => host.querySelector('.sb-persona-editor');
const list = { reveal: jest.fn() };

beforeEach(() => {
    jest.clearAllMocks();
    records = { [A]: { name: 'Ann' }, [B]: { name: 'Ben' } };
    dirty = false;
    answer = 'cancel';
    details = [];
    document.body.innerHTML = '<div id="host"></div>';
    host = document.getElementById('host');
    host.getClientRects = () => (host.hidden ? [] : [{}]);
    globalThis.matchMedia = jest.fn(() => ({ matches: false }));
    globalThis.ResizeObserver = class {
        constructor(callback) { resize = width => callback([{ contentRect: { width } }]); }
        observe() {}
        disconnect() {}
    };
    globalThis.SillyBunnyShell = {
        // The list takes the place of the editor.
        openTab: jest.fn(async () => { host.hidden = true; return list; }),
        showPersonaEditor: jest.fn(async () => editor),
        releasePersonaEditor: jest.fn(),
    };
    editor = mountPersonaEditor(host);
});

afterEach(() => {
    editor.destroy();
    delete globalThis.matchMedia;
    delete globalThis.ResizeObserver;
    delete globalThis.SillyBunnyShell;
    document.body.replaceChildren();
});

describe('opening a persona', () => {
    test('shows it, focuses its name and scrolls to the section that was asked for', async () => {
        await expect(openPersonaEditor({ avatarId: A, section: 'notes' })).resolves.toBe(true);
        expect(mountPersonaDetail).toHaveBeenCalledWith(expect.objectContaining({ avatarId: A, mode: 'edit' }));
        expect(root().dataset.personaAvatarId).toBe(A);
        expect(document.activeElement).toBe(details[0].focusTarget());
        expect(details[0].scrollToSection).toHaveBeenCalledWith('notes');
    });

    test('without an avatar id makes a new one, which has its own id once it is saved', async () => {
        await openPersonaEditor();
        const [{ avatarId, mode, onSaved }] = mountPersonaDetail.mock.calls[0];
        expect([avatarId, mode]).toEqual([null, 'create']);
        onSaved({ avatarId: B, created: true });
        expect(root().dataset.personaAvatarId).toBe(B);
        await openPersonaEditor({ avatarId: B });
        expect(mountPersonaDetail).toHaveBeenCalledTimes(1);
    });

    test('keeps the page of a persona that is open already, with its unsaved changes', async () => {
        await openPersonaEditor({ avatarId: A });
        dirty = true;
        await expect(openPersonaEditor({ avatarId: A, section: 'lorebook' })).resolves.toBe(true);
        expect(confirmEditorLeave).toHaveBeenCalledTimes(1);
        expect(mountPersonaDetail).toHaveBeenCalledTimes(1);
        expect(details[0].scrollToSection).toHaveBeenCalledWith('lorebook');
    });

    test.each([['cancel', false, 1], ['save', true, 2], ['discard', true, 2]])('over unsaved changes, %s decides', async (choice, opened, mounts) => {
        await openPersonaEditor({ avatarId: A });
        dirty = true;
        answer = choice;
        await expect(openPersonaEditor({ avatarId: B })).resolves.toBe(opened);
        expect(mountPersonaDetail).toHaveBeenCalledTimes(mounts);
        expect([details[0].save, details[0].discard].map(mock => mock.mock.calls.length)).toEqual([Number(choice === 'save'), Number(choice === 'discard')]);
    });

    test('does nothing for a persona that is gone', async () => {
        await expect(openPersonaEditor({ avatarId: 'gone.png' })).resolves.toBe(false);
        expect(mountPersonaDetail).not.toHaveBeenCalled();
    });

    test('a request that a newer one overtakes opens nothing, also while it asks about unsaved changes', async () => {
        let current = true;
        let showPage;
        globalThis.SillyBunnyShell.showPersonaEditor.mockImplementationOnce(() => new Promise(resolve => { showPage = resolve; }));
        const slowPage = openPersonaEditor({ avatarId: A, isCurrent: () => current });
        await Promise.resolve();
        current = false;
        showPage(editor);
        await expect(slowPage).resolves.toBe(false);
        expect(mountPersonaDetail).not.toHaveBeenCalled();

        current = true;
        let choose;
        confirmEditorLeave.mockImplementationOnce(() => new Promise(resolve => { choose = resolve; }));
        const slowAnswer = openPersonaEditor({ avatarId: B, isCurrent: () => current });
        await new Promise(resolve => setTimeout(resolve, 0));
        current = false;
        choose(true);
        await expect(slowAnswer).resolves.toBe(false);
        expect(mountPersonaDetail).not.toHaveBeenCalled();
    });

    test('gives up on a page that does not come within five seconds, and a late page opens nothing', async () => {
        jest.useFakeTimers();
        try {
            let showPage;
            globalThis.SillyBunnyShell.showPersonaEditor.mockImplementationOnce(() => new Promise(resolve => { showPage = resolve; }));
            const opening = openPersonaEditor({ avatarId: A });
            await jest.advanceTimersByTimeAsync(5000);
            await expect(opening).resolves.toBe(false);
            showPage(editor);
            await jest.advanceTimersByTimeAsync(0);
            expect(mountPersonaDetail).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    test('reports a page that failed to load', async () => {
        const failure = new Error('stylesheet');
        globalThis.SillyBunnyShell.showPersonaEditor.mockRejectedValueOnce(failure);
        await expect(openPersonaEditor({ avatarId: A })).rejects.toBe(failure);
    });
});

describe('leaving a persona', () => {
    const leave = async () => {
        mountPersonaDetail.mock.calls.at(-1)[0].requestClose();
        await new Promise(resolve => setTimeout(resolve, 0));
    };

    test('without an origin goes to its row in the list, closes the page and frees the Editor tab', async () => {
        await openPersonaEditor({ avatarId: A });
        await leave();
        expect(back).toHaveBeenCalledWith({ current: { kind: 'persona-editor', id: A }, fallback: expect.any(Function) });
        expect(globalThis.SillyBunnyShell.openTab).toHaveBeenCalledWith('characters', 'persona');
        expect(list.reveal).toHaveBeenCalledWith(A);
        expect(details[0].destroy).toHaveBeenCalledWith({ keepDraft: false });
        expect(globalThis.SillyBunnyShell.releasePersonaEditor).toHaveBeenCalledTimes(1);
        expect(root().dataset.personaAvatarId).toBeUndefined();
    });

    test('stays when the user keeps unsaved changes', async () => {
        await openPersonaEditor({ avatarId: A });
        dirty = true;
        await leave();
        expect(globalThis.SillyBunnyShell.openTab).not.toHaveBeenCalled();
        expect(details[0].destroy).not.toHaveBeenCalled();
    });

    test('keeps the page when Back opened a page over it and the persona stays on screen', async () => {
        back.mockImplementationOnce(async () => ({ ok: false, reason: 'cancelled' }));
        await openPersonaEditor({ avatarId: A });
        await leave();
        expect(details[0].destroy).not.toHaveBeenCalled();
    });

    test('a new persona leaves for the list without a row to show', async () => {
        await openPersonaEditor();
        await leave();
        expect(back).toHaveBeenCalledWith({ current: { kind: 'persona-create' }, fallback: expect.any(Function) });
        expect(list.reveal).not.toHaveBeenCalled();
    });
});

describe('the open page', () => {
    test('hands its state to the shared guards, and counts as open only while it is on screen', async () => {
        expect(registration.session.isOpen()).toBe(false);
        expect(registration.escape).toBe(false);
        expect(registration.guardSelector).toBeUndefined();
        await openPersonaEditor({ avatarId: A });
        dirty = true;
        expect([registration.session.isOpen(), registration.session.isDirty(), registration.isActive(), adapter.isOpen()]).toEqual([true, true, true, true]);
        registration.session.save();
        registration.session.discard();
        expect([details[0].save, details[0].discard].map(mock => mock.mock.calls.length)).toEqual([1, 1]);
        host.hidden = true;
        expect([registration.isActive(), adapter.isOpen()]).toEqual([false, false]);
    });

    test('follows changes of personas and folders', async () => {
        await openPersonaEditor({ avatarId: A });
        await adapter.refresh('states');
        await adapter.refresh('persona', A);
        await adapter.refresh('list');
        folderListener({ scope: 'characters' });
        folderListener({ scope: 'personas' });
        expect(details[0].refresh.mock.calls).toEqual([['states', undefined], ['persona', A], ['avatar', undefined], ['folders']]);
    });

    test('tells a persona that is deleted while it shows, and closes one that is deleted behind another page', async () => {
        await openPersonaEditor({ avatarId: A });
        delete records[A];
        await eventSource.emit(event_types.PERSONA_DELETED, { avatarId: A });
        expect(details[0].refresh).toHaveBeenCalledWith('persona', A);
        expect(details[0].destroy).not.toHaveBeenCalled();
        host.hidden = true;
        await eventSource.emit(event_types.PERSONA_DELETED, { avatarId: A });
        expect(details[0].destroy).toHaveBeenCalledTimes(1);
    });

    test('stays through a change of chat while it shows, and makes room for the character once the user has left it', async () => {
        await openPersonaEditor({ avatarId: A });
        await eventSource.emit(event_types.CHAT_CHANGED, 'chat');
        expect(details[0].destroy).not.toHaveBeenCalled();
        host.hidden = true;
        await eventSource.emit(event_types.CHAT_CHANGED, 'other');
        expect(details[0].destroy).toHaveBeenCalledTimes(1);
        expect(globalThis.SillyBunnyShell.releasePersonaEditor).toHaveBeenCalledTimes(1);
    });

    test('folds the property bar at the width where the other editors stack their panes', () => {
        resize(1000);
        expect(root().dataset.collapsed).toBe('false');
        resize(700);
        expect(root().dataset.collapsed).toBe('true');
        resize(0);
        expect(root().dataset.collapsed).toBe('true');
    });

    test('destroy keeps an unsaved draft and unregisters everything', async () => {
        await openPersonaEditor({ avatarId: A });
        dirty = true;
        editor.destroy();
        expect(details[0].destroy).toHaveBeenCalledWith({ keepDraft: true });
        expect(unregister).toHaveBeenCalledTimes(1);
        expect([adapter, folderListener]).toEqual([null, null]);
        expect(root()).toBeNull();
    });

    test('openPersonaEditor checks record existence and active-editor dirty guard before switching to the Editor tab', async () => {
        await expect(openPersonaEditor({ avatarId: 'missing.png' })).resolves.toBe(false);
        expect(globalThis.SillyBunnyShell.showPersonaEditor).not.toHaveBeenCalled();

        confirmActiveEditorLeave.mockResolvedValueOnce(false);
        await expect(openPersonaEditor({ avatarId: A })).resolves.toBe(false);
        expect(globalThis.SillyBunnyShell.showPersonaEditor).not.toHaveBeenCalled();
    });

    test('openPersonaEditor releases the persona editor page when mounting fails or returns false with no detail', async () => {
        globalThis.SillyBunnyShell.openTab = jest.fn();
        globalThis.SillyBunnyShell.showPersonaEditor.mockResolvedValueOnce(false);
        await expect(openPersonaEditor({ avatarId: A })).resolves.toBe(false);
        expect(globalThis.SillyBunnyShell.releasePersonaEditor).toHaveBeenCalledTimes(1);
        expect(globalThis.SillyBunnyShell.openTab).not.toHaveBeenCalled();

        // Superseded request must not clear personaEditorRequested for the newer caller.
        let current = true;
        globalThis.SillyBunnyShell.showPersonaEditor.mockImplementationOnce(async () => {
            current = false;
            return editor;
        });
        await expect(openPersonaEditor({ avatarId: A, isCurrent: () => current })).resolves.toBe(false);
        expect(globalThis.SillyBunnyShell.releasePersonaEditor).toHaveBeenCalledTimes(1);

        globalThis.SillyBunnyShell.showPersonaEditor.mockRejectedValueOnce(new Error('css failed'));
        await expect(openPersonaEditor({ avatarId: A })).rejects.toThrow('css failed');
        expect(globalThis.SillyBunnyShell.releasePersonaEditor).toHaveBeenCalledTimes(2);

        // Cleanly resolved showPage whose open() fails restores the Editor tab instead of leaving it blank.
        globalThis.SillyBunnyShell.showPersonaEditor.mockImplementationOnce(async () => {
            delete records[A];
            return editor;
        });
        await expect(openPersonaEditor({ avatarId: A })).resolves.toBe(false);
        expect(globalThis.SillyBunnyShell.releasePersonaEditor).toHaveBeenCalledTimes(3);
        expect(globalThis.SillyBunnyShell.openTab).toHaveBeenCalledWith('characters', 'editor');
    });

    test('sb:entity-editor-active closes an open persona editor immediately', async () => {
        await openPersonaEditor({ avatarId: A });
        expect(editor.hasDetail()).toBe(true);
        window.dispatchEvent(new CustomEvent('sb:entity-editor-active'));
        expect(details[0].destroy).toHaveBeenCalledTimes(1);
        expect(editor.hasDetail()).toBe(false);
    });
});
