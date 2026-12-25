/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Playwright does not recognize Jest test callbacks. */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

/** The files that the composer's file input holds, which jsdom cannot hold for the module. */
let pendingFiles = [];
const setConversationPendingFiles = jest.fn((files) => {
    pendingFiles = [...files];
});

/** What the module registers on the data module, which is how a deletion and the read of the list reach it. */
let announceRemoval;
let announceLoad;
/** What the data module says: whether the list was read, and the ids of the conversations that it holds. */
let dataState;
let knownConversations;
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-data-browser.js', () => ({
    conversationData: {
        onRemoval: (listener) => {
            announceRemoval = listener;
            return () => {};
        },
        onLoad: (listener) => {
            announceLoad = listener;
            return () => {};
        },
        status: () => ({ state: dataState }),
        get: id => (knownConversations.has(id) ? { id } : null),
    },
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/attachments.js', () => ({
    getConversationPendingFiles: () => [...pendingFiles],
    setConversationPendingFiles,
}));

const { CHROME_IDS } = await import('../../../public/scripts/sillybunny-conversation/constants.js');
const { buildConversationRenderKey } = await import('../../../public/scripts/sillybunny-conversation/render-key.js');

const key = (avatar, chatId = 'main', personaId = 'p.png') => buildConversationRenderKey(avatar, '', chatId, personaId);
const A = key('a.png');
const B = key('b.png');
/** The key that the module stores a draft under: the render key without its chat. */
const getKey = renderKey => renderKey.slice(0, renderKey.lastIndexOf('\u001f'));

let swapComposerDraft;
let stashComposerDraft;
let input;
let inputEvents;

const file = name => ({ name });

const STORAGE_KEY = 'sb_conversation_drafts';
const storedDrafts = () => JSON.parse(sessionStorage.getItem(STORAGE_KEY));

async function loadModule() {
    jest.resetModules();
    ({ stashComposerDraft, swapComposerDraft } = await import('../../../public/scripts/sillybunny-conversation/composer-draft.js'));
}

/** A reload: the page's memory is gone and sessionStorage stays. */
async function reloadPage() {
    await loadModule();
    input = document.getElementById(CHROME_IDS.input);
    input.value = '';
    pendingFiles = [];
}

beforeEach(async () => {
    sessionStorage.clear();
    dataState = 'ready';
    knownConversations = new Set(['conv-1', 'conv-2', 'conv-b']);
    // The drafts live in the module, so each test starts with a fresh one.
    await loadModule();
    document.body.innerHTML = `<textarea id="${CHROME_IDS.input}"></textarea>`;
    input = document.getElementById(CHROME_IDS.input);
    inputEvents = 0;
    input.addEventListener('input', () => inputEvents++);
    pendingFiles = [];
    setConversationPendingFiles.mockClear();
});

describe('the draft of a conversation', () => {
    test('stays with its conversation: the box is empty in another one, and the draft is back on return', () => {
        input.value = 'for a';

        swapComposerDraft(A, B);
        expect(input.value).toBe('');

        swapComposerDraft(B, A);
        expect(input.value).toBe('for a');
    });

    test('is kept for each conversation on its own', () => {
        input.value = 'for a';
        swapComposerDraft(A, B);
        input.value = 'for b';
        swapComposerDraft(B, A);

        expect(input.value).toBe('for a');
        swapComposerDraft(A, B);
        expect(input.value).toBe('for b');
    });

    test('keeps its attachments with it, and leaves none behind in the other conversation', () => {
        input.value = 'look';
        pendingFiles = [file('cat.png'), file('dog.png')];

        swapComposerDraft(A, B);
        expect(pendingFiles).toEqual([]);

        swapComposerDraft(B, A);
        expect(input.value).toBe('look');
        expect(pendingFiles).toEqual([file('cat.png'), file('dog.png')]);
    });

    test('is kept when only attachments were added', () => {
        pendingFiles = [file('cat.png')];

        swapComposerDraft(A, B);
        swapComposerDraft(B, A);

        expect(pendingFiles).toEqual([file('cat.png')]);
    });

    test('does not come back once it was sent, because an empty box keeps nothing', () => {
        input.value = 'for a';
        swapComposerDraft(A, B);
        swapComposerDraft(B, A);
        input.value = '';

        swapComposerDraft(A, B);
        swapComposerDraft(B, A);

        expect(input.value).toBe('');
    });

    test('tells the box that it changed, so that it resizes to what it holds', () => {
        input.value = 'for a';
        swapComposerDraft(A, B);
        const afterClearing = inputEvents;
        swapComposerDraft(B, A);

        expect(afterClearing).toBeGreaterThan(0);
        expect(inputEvents).toBeGreaterThan(afterClearing);
    });
});

describe('a change of the drawn conversation that is not a switch', () => {
    test('another chat of the same conversation keeps the box as it is', () => {
        input.value = 'for a';
        pendingFiles = [file('cat.png')];

        swapComposerDraft(key('a.png', 'chat-1'), key('a.png', 'chat-2'));

        expect(input.value).toBe('for a');
        expect(pendingFiles).toEqual([file('cat.png')]);
    });

    test('the chat of a conversation that did not have one yet keeps the box as it is', () => {
        input.value = 'the first message';

        swapComposerDraft(key('a.png', ''), key('a.png', 'new-chat'));

        expect(input.value).toBe('the first message');
    });

    test('the same key changes nothing', () => {
        input.value = 'for a';

        swapComposerDraft(A, A);

        expect(input.value).toBe('for a');
    });

    test('another persona is another conversation', () => {
        input.value = 'as p';

        swapComposerDraft(key('a.png', 'main', 'p.png'), key('a.png', 'main', 'q.png'));

        expect(input.value).toBe('');
    });
});

describe('the first draw and the empty state', () => {
    test('a first draw takes nothing out of the box, since nothing was drawn before', () => {
        input.value = 'typed before the first draw';

        swapComposerDraft('', A);

        expect(input.value).toBe('typed before the first draw');
    });

    test('a first draw gives back what the workspace kept when it closed', () => {
        input.value = 'for a';
        stashComposerDraft(A);
        expect(input.value).toBe('');

        swapComposerDraft('', A);

        expect(input.value).toBe('for a');
    });

    test('a workspace that closes empties the box, so that its draft cannot go to the conversation that opens next', () => {
        input.value = 'for a';

        stashComposerDraft(A);
        swapComposerDraft('', B);

        expect(input.value).toBe('');
    });

    test('the empty state keeps the draft of the conversation that was drawn, and shows an empty box', () => {
        input.value = 'for a';

        swapComposerDraft(A, '');
        expect(input.value).toBe('');

        swapComposerDraft('', A);
        expect(input.value).toBe('for a');
    });

    test('stashing again, as every refresh of a closed workspace does, keeps what the first stash kept', () => {
        input.value = 'for a';

        stashComposerDraft(A);
        stashComposerDraft(A);
        swapComposerDraft('', A);

        expect(input.value).toBe('for a');
    });

    test('stashing with no conversation drawn does nothing', () => {
        input.value = 'kept';

        stashComposerDraft('');

        expect(input.value).toBe('kept');
    });
});

describe('the draft of a conversation that was deleted', () => {
    test('does not come back in a conversation that was made after it, though both have the same persona, character and group', () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for the first a';
        swapComposerDraft(A, B, 'conv-b');

        swapComposerDraft(B, A, 'conv-2');

        expect(input.value).toBe('');
    });

    test('comes back in its own conversation, which keeps its id', () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');

        swapComposerDraft(B, A, 'conv-1');

        expect(input.value).toBe('for a');
    });

    test('does not come back when it was on screen as the conversation went: the screen shows a conversation that has no record, and then nothing', () => {
        swapComposerDraft('', key('a.png', 'main'), 'conv-1');
        input.value = 'for the first a';

        swapComposerDraft(key('a.png', 'main'), key('a.png', ''), '');
        swapComposerDraft(key('a.png', ''), '', '');
        swapComposerDraft('', key('a.png', 'fresh'), 'conv-2');

        expect(input.value).toBe('');
    });

    test('does not come back in a conversation that has no record, which is what the character has after a delete', () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for the first a';
        swapComposerDraft(A, B, 'conv-b');

        swapComposerDraft(B, key('a.png', ''), '');

        expect(input.value).toBe('');
    });

    test('is dropped by the removal of its conversation, and a removal of one chat of it drops nothing, because a draft is kept per conversation', () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');
        input.value = 'for b';
        swapComposerDraft(B, A, 'conv-1');
        swapComposerDraft(A, B, 'conv-b');

        announceRemoval({ conversationId: 'conv-1', chatId: 'main' });
        swapComposerDraft(B, A, 'conv-1');
        expect(input.value).toBe('for a');

        swapComposerDraft(A, B, 'conv-b');
        announceRemoval({ conversationId: 'conv-1' });
        swapComposerDraft(B, A, 'conv-1');
        expect(input.value).toBe('');
    });

    test('a removal leaves the drafts of other conversations alone', () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');

        announceRemoval({ conversationId: 'conv-b' });
        swapComposerDraft(B, A, 'conv-1');

        expect(input.value).toBe('for a');
    });

    test('is dropped with its attachments', () => {
        swapComposerDraft('', A, 'conv-1');
        pendingFiles = [file('cat.png')];
        swapComposerDraft(A, B, 'conv-b');

        announceRemoval({ conversationId: 'conv-1' });
        swapComposerDraft(B, A, 'conv-1');

        expect(pendingFiles).toEqual([]);
    });
});

describe('the draft of a conversation that had no record yet', () => {
    test('comes back once the conversation has one, since it is the same character, persona and group', () => {
        swapComposerDraft('', key('a.png', ''), '');
        input.value = 'typed before the first message';
        swapComposerDraft(key('a.png', ''), B, 'conv-b');

        swapComposerDraft(B, key('a.png', 'main'), 'conv-1');

        expect(input.value).toBe('typed before the first message');
    });

    test('takes the id that the conversation gets while it is on screen, so the draft is tied to it from then on', () => {
        swapComposerDraft('', key('a.png', ''), '');
        input.value = 'the first message';
        swapComposerDraft(key('a.png', ''), key('a.png', 'main'), 'conv-1');

        swapComposerDraft(key('a.png', 'main'), B, 'conv-b');
        swapComposerDraft(B, key('a.png', 'main'), 'conv-2');

        expect(input.value).toBe('');
    });
});

describe('the draft of a conversation across a reload', () => {
    test('is stored as text when its conversation is left, and is back in the box after the reload', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');
        expect(storedDrafts()).toEqual({ [getKey(A)]: { text: 'for a', conversationId: 'conv-1' } });

        await reloadPage();
        swapComposerDraft('', A, 'conv-1');

        expect(input.value).toBe('for a');
    });

    test('keeps no file: the text comes back and the attachments do not', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'look';
        pendingFiles = [file('cat.png')];
        swapComposerDraft(A, B, 'conv-b');

        await reloadPage();
        swapComposerDraft('', A, 'conv-1');

        expect(input.value).toBe('look');
        expect(pendingFiles).toEqual([]);
    });

    test('stores nothing for a draft that holds only files, and removes the key when no draft is left', () => {
        swapComposerDraft('', A, 'conv-1');
        pendingFiles = [file('cat.png')];
        swapComposerDraft(A, B, 'conv-b');
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();

        swapComposerDraft(B, A, 'conv-1');
        input.value = 'text';
        swapComposerDraft(A, B, 'conv-b');
        expect(storedDrafts()).not.toBeNull();

        swapComposerDraft(B, A, 'conv-1');
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    });

    test('is stored from the box when the page is hidden, which is where the draft of the conversation on screen is', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'on screen';
        swapComposerDraft(A, B, 'conv-b');
        swapComposerDraft(B, A, 'conv-1');
        input.value = 'typed after coming back';

        window.dispatchEvent(new Event('pagehide'));

        expect(storedDrafts()).toEqual({ [getKey(A)]: { text: 'typed after coming back', conversationId: 'conv-1' } });
        await reloadPage();
        swapComposerDraft('', A, 'conv-1');
        expect(input.value).toBe('typed after coming back');
    });

    test('is stored by the page being hidden together with the drafts of the conversations that are not on screen', () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');
        input.value = 'for b';

        window.dispatchEvent(new Event('pagehide'));

        expect(storedDrafts()).toEqual({
            [getKey(A)]: { text: 'for a', conversationId: 'conv-1' },
            [getKey(B)]: { text: 'for b', conversationId: 'conv-b' },
        });
    });

    test('is not stored for an empty box when the page is hidden', () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = '  ';

        window.dispatchEvent(new Event('pagehide'));

        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    });

    test('is not in the storage any more once it is back in the box, so a sent message does not return after a reload', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');
        swapComposerDraft(B, A, 'conv-1');
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
        input.value = '';

        window.dispatchEvent(new Event('pagehide'));
        await reloadPage();
        swapComposerDraft('', A, 'conv-1');

        expect(input.value).toBe('');
    });

    test('goes out of the storage with its conversation, and a removal of one chat takes nothing', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');

        announceRemoval({ conversationId: 'conv-1', chatId: 'main' });
        expect(storedDrafts()).toEqual({ [getKey(A)]: { text: 'for a', conversationId: 'conv-1' } });

        announceRemoval({ conversationId: 'conv-1' });
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
        await reloadPage();
        swapComposerDraft('', A, 'conv-1');
        expect(input.value).toBe('');
    });

    test('does not return for a conversation that was deleted while the page was gone, and is dropped from the storage', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');
        knownConversations.delete('conv-1');

        await reloadPage();
        swapComposerDraft('', A, 'conv-1');

        expect(input.value).toBe('');
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    });

    test('does not return in a conversation that was made after the one it was typed in', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for the first a';
        swapComposerDraft(A, B, 'conv-b');
        knownConversations.delete('conv-1');
        knownConversations.add('conv-2');

        await reloadPage();
        swapComposerDraft('', A, 'conv-2');

        expect(input.value).toBe('');
    });

    test('a draft typed before the conversation had a record is stored and comes back', async () => {
        swapComposerDraft('', key('a.png', ''), '');
        input.value = 'typed before the first message';
        swapComposerDraft(key('a.png', ''), B, 'conv-b');

        await reloadPage();
        swapComposerDraft('', key('a.png', ''), '');

        expect(input.value).toBe('typed before the first message');
    });

    test('waits for the list: a conversation that is drawn before the list is read gets its draft when the list is', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'for a';
        swapComposerDraft(A, B, 'conv-b');

        dataState = 'loading';
        await reloadPage();
        swapComposerDraft('', A, '');
        expect(input.value).toBe('');
        expect(storedDrafts()).not.toBeNull();

        dataState = 'ready';
        announceLoad();

        expect(input.value).toBe('for a');
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    });

    test('does not write over what the user typed while the list was read', async () => {
        swapComposerDraft('', A, 'conv-1');
        input.value = 'old';
        swapComposerDraft(A, B, 'conv-b');

        dataState = 'loading';
        await reloadPage();
        swapComposerDraft('', A, '');
        input.value = 'new';
        dataState = 'ready';
        announceLoad();

        expect(input.value).toBe('new');
    });

    test('reads nothing wrong from a storage that holds other data', async () => {
        sessionStorage.setItem(STORAGE_KEY, '{"broken');
        await reloadPage();
        expect(() => swapComposerDraft('', A, 'conv-1')).not.toThrow();
        expect(input.value).toBe('');

        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ [getKey(A)]: { text: 5 }, [getKey(B)]: null, [`${getKey(A)}x`]: { text: 'ok', conversationId: 'conv-1' } }));
        await reloadPage();
        expect(() => swapComposerDraft('', A, 'conv-1')).not.toThrow();
        expect(input.value).toBe('');
    });

    test('keeps the draft in memory when the storage refuses the write', () => {
        const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('full', 'QuotaExceededError');
        });
        try {
            swapComposerDraft('', A, 'conv-1');
            input.value = 'for a';
            swapComposerDraft(A, B, 'conv-b');
            swapComposerDraft(B, A, 'conv-1');
            expect(input.value).toBe('for a');
        } finally {
            setItem.mockRestore();
        }
    });

    test('goes only to the sessionStorage: nothing in the localStorage, and no request', () => {
        const request = jest.fn();
        window.fetch = request;
        swapComposerDraft('', A, 'conv-1');
        input.value = 'private';
        swapComposerDraft(A, B, 'conv-b');
        window.dispatchEvent(new Event('pagehide'));

        expect(localStorage.length).toBe(0);
        expect(request).not.toHaveBeenCalled();
        delete window.fetch;
    });
});
