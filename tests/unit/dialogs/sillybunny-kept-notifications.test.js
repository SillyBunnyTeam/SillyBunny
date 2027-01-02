/**
 * @jest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// The list across loads of the page, on the real toastr, the real queue and the real store. What a press does after one is in
// sillybunny-notification-kept.test.js, and the random model has loads, restarts and a second tab among its steps.
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

const PAGE = { handle: 'robin', created: 7, run: 'run-1' };
const PREFIX = 'sb-notification:';
const harness = useToastrHarness();
const { flush, advance, load } = harness;

/** @type {typeof import('../../../public/scripts/sillybunny-notification-storage.js')} */
let storageModule;
/** @type {typeof import('../../../public/scripts/sillybunny-temporary-chat-state.js')} */
let temporaryChat;
/** @type {typeof import('../../../public/scripts/sillybunny-toast-notification.js')} */
let notifications;

const store = () => harness.toastQueue.notificationStore;
const titles = () => store().entries.map(({ entry }) => entry.texts().title);
const texts = () => store().entries.map(({ entry }) => entry.texts());
const keys = () => Object.keys(localStorage).filter(key => key.startsWith(PREFIX));
const stored = () => keys().map(key => JSON.parse(localStorage.getItem(key)));
const put = (value, { id = 'x', page = 'run-1:robin@7' } = {}) => localStorage.setItem(`${PREFIX}${page}:${id}`, typeof value === 'string' ? value : JSON.stringify(value));
const failure = (title, more = {}) => ({ type: 'error', title, text: 'It failed.', time: Date.now() - 1000, ...more });

/** Lets every banner have its time. */
async function settle(turns = 4) {
    for (let turn = 0; turn < turns; turn++) {
        await advance(4500);
        await harness.finishAnimations();
    }
}

beforeAll(async () => {
    storageModule = await import('../../../public/scripts/sillybunny-notification-storage.js');
    temporaryChat = await import('../../../public/scripts/sillybunny-temporary-chat-state.js');
    notifications = await import('../../../public/scripts/sillybunny-toast-notification.js');
});

beforeEach(() => {
    store().follow(PAGE);
});

afterEach(() => {
    jest.restoreAllMocks();
    temporaryChat.exitTemporaryState();
});

describe('a load of the page', () => {
    test('brings the entries back with their words and their times, newest first, without a banner', async () => {
        const start = Date.now();
        harness.toastr.error('The disk is full.', 'Backup failed');
        await advance(60_000);
        harness.toastr.warning('<div>First line</div><div>Second <b>line</b><br>Third</div>', 'Many <i>lines</i>', { escapeHtml: false });
        await settle();
        load(PAGE);

        expect(texts()).toEqual([{ title: 'Many lines', text: 'First line\nSecond line\nThird' }, { title: 'Backup failed', text: 'The disk is full.' }]);
        expect(store().entries.map(({ time }) => time)).toEqual([start + 60_000, start]);
        expect(harness.toastQueue.getNotificationQueue()).toEqual({ shown: [], waiting: [] });
        expect(document.querySelector('.toast')).toBeNull();
    });

    test('finds a message whose banner had not left yet, also when the page got no chance to say goodbye', async () => {
        harness.toastr.error('It failed.', 'On screen');
        harness.toastr.error('It failed.', 'Waiting');
        await advance(100);
        load(PAGE, { isKilled: true });
        expect(titles()).toEqual(['Waiting', 'On screen']);
    });

    test('has the words that the card had last', async () => {
        const $toast = harness.toastr.error('It failed.', 'Import');
        await advance(200);
        $toast.find('.toast-message').text('It failed after 3 files.');
        await flush();
        await advance(200);
        load(PAGE, { isKilled: true });
        expect(texts()).toEqual([{ title: 'Import', text: 'It failed after 3 files.' }]);
    });

    test.each([
        ['a toast', toastr => toastr.success('Saved')],
        ['running work', toastr => toastr.info('Please wait...', 'Import', { timeOut: 0 })],
        ['a routine message whose banner showed', toastr => toastr.info('One line\nand another that is long enough for a card of its own', 'Done')],
        ['a question that stays on screen', toastr => toastr.info('<button>Yes</button><button>No</button>', 'Keep it?', { timeOut: 0, stays: true, escapeHtml: false })],
        ['a message that a class hides', toastr => toastr.error('It failed.', 'Hidden', { toastClass: 'silenced' })],
        ['a message that means something on this page only', toastr => toastr.error('Keep this page open', 'Not saved', { timeOut: 0, kept: false })],
    ])('leaves out %s', async (_name, raise) => {
        document.head.innerHTML = '<style>.silenced { display: none; }</style>';
        harness.measured = { width: 2000, em: 16 };
        raise(harness.toastr);
        await advance(200);
        load(PAGE);
        document.head.innerHTML = '';
        expect(titles()).toEqual([]);
        expect(keys()).toEqual([]);
    });

    test('keeps a routine message that had no banner, because the list has it', async () => {
        store().setDoNotDisturb(true);
        harness.toastr.success('<div>All of it</div><div>is there</div>', 'Import', { escapeHtml: false });
        await flush();
        load(PAGE);
        expect(titles()).toEqual(['Import']);
    });

    test('leaves out the buttons and the fields of a message, and keeps the rest of it', async () => {
        harness.toastr.warning('<div>Unsaved text <label><input type="checkbox"> Ask again</label></div><button>Restore</button><a href="https://example.com">Read more</a>', 'Draft', { escapeHtml: false });
        await flush();
        load(PAGE);
        expect(texts()).toEqual([{ title: 'Draft', text: 'Unsaved text\nRead more' }]);
    });

    test('keeps other words than those of the message, when these offer what ends with the page', async () => {
        harness.toastr.success('Image inserted. Click here to undo.', 'Image', { onclick: () => {}, kept: { text: 'Image inserted.' } });
        await flush();
        load(PAGE);
        expect(texts()).toEqual([{ title: 'Image', text: 'Image inserted.' }]);
    });

    test('shows the dot for an entry that the user had not seen, and none for the others', async () => {
        harness.toastr.error('It failed.', 'Seen');
        await settle();
        store().entries.forEach(store().see);
        load(PAGE);
        expect(store().indicator).toBe('none');
        harness.toastr.error('It failed.', 'Unseen');
        await settle();
        load(PAGE);
        expect(store().indicator).toBe('unseen');
    });
});

describe('an entry that is over', () => {
    test.each([
        ['Dismiss', () => store().entries[1].entry.dismiss()],
        ['its caller', (toastr, $first) => toastr.clear($first, { force: true })],
        ['its caller, who removes the card', (_toastr, $first) => $first.remove()],
        ['a newer message about the same', toastr => toastr.error('It failed.', 'Third', { about: 'thing' })],
    ])('does not come back: %s', async (name, end) => {
        const $first = harness.toastr.error('It failed.', 'First', { about: 'thing' });
        harness.toastr.error('It failed.', 'Second');
        await settle();
        end(harness.toastr, $first);
        await flush();
        load(PAGE);
        expect(titles()).toEqual(name.startsWith('a newer') ? ['Third', 'Second'] : ['Second']);
    });

    test('Clear takes the entries from before the load too, and the next load has none', async () => {
        harness.toastr.error('It failed.', 'First');
        await flush();
        load(PAGE);
        harness.toastr.error('It failed.', 'Second');
        await settle();
        store().clear();
        load(PAGE);
        expect(titles()).toEqual([]);
        expect(keys()).toEqual([]);
    });

    test('one that is on its way out does not come back', async () => {
        const $toast = harness.toastr.error('It failed.', 'First');
        await advance(200);
        $toast.find('.toast-close-button').trigger('click');
        await flush();
        load(PAGE);
        expect(titles()).toEqual([]);
    });
});

describe('the entries from before the load', () => {
    const before = async (...calls) => {
        calls.forEach(call => harness.toastr.error(...call));
        await settle();
        load(PAGE);
    };

    test('give their place to a message that says the same, which has a banner as any other', async () => {
        await before(['<b>It</b> failed.', 'Import', { escapeHtml: false }]);
        harness.toastr.error('It failed.', 'Import');
        await flush();
        expect(titles()).toEqual([]);
        expect(harness.toastQueue.getNotificationQueue().shown).toHaveLength(1);
        await settle();
        expect(titles()).toEqual(['Import']);
    });

    test.each([
        ['has other words', ['It failed.', 'Export'], {}],
        ['had a button of its own', ['<div>It failed.</div><button>Again</button>', 'Import', { escapeHtml: false }], {}],
        ['is critical', ['It failed.', 'Import', { timeOut: 0 }], {}],
        ['is about something else', ['It failed.', 'Import', { about: 'one' }], { about: 'two' }],
    ])('stay beside a message with the same words, when the earlier one %s', async (_name, call, options) => {
        await before(call);
        harness.toastr.error('It failed.', 'Import', options);
        await settle();
        expect(titles()).toHaveLength(2);
    });

    test('are a part of the 50 that the list keeps, and a critical one stays', async () => {
        await before(['It failed.', 'Critical', { timeOut: 0 }], ...Array.from({ length: 49 }, (_, index) => ['It failed.', `Failure ${index}`]));
        expect(titles()).toHaveLength(50);
        harness.toastr.error('It failed.', 'New');
        await settle();
        expect(titles()).toHaveLength(50);
        expect(titles()).toEqual(expect.arrayContaining(['New', 'Critical', 'Failure 1']));
        expect(titles()).not.toContain('Failure 0');
        load(PAGE);
        expect(titles()).toHaveLength(50);
    });
});

describe('the server', () => {
    test('that was started again ends the list of every account in this browser', async () => {
        put(failure('Of Ada'), { page: 'run-1:ada@3' });
        put(failure('Of Robin'));
        load({ ...PAGE, run: 'run-2' });
        expect(titles()).toEqual([]);
        expect(keys()).toEqual([]);
    });

    test('that is started again while the page is open changes nothing until the next load, and what came after it stays', async () => {
        harness.toastr.error('It failed.', 'Before');
        await settle();
        store().follow({ ...PAGE, run: 'run-2' });
        harness.toastr.error('It failed.', 'After');
        await settle();
        store().entries.forEach(store().see);
        expect(titles()).toEqual(['After', 'Before']);
        load({ ...PAGE, run: 'run-2' });
        expect(titles()).toEqual(['After']);
        expect(keys()).toHaveLength(1);
    });
});

describe('an account', () => {
    test('sees and changes only its own list', async () => {
        put(failure('Of Ada'), { page: 'run-1:ada@3' });
        harness.toastr.error('It failed.', 'Of Robin');
        await settle();
        store().clear();
        load({ handle: 'ada', created: 3, run: 'run-1' });
        expect(titles()).toEqual(['Of Ada']);
        load(PAGE);
        expect(titles()).toEqual([]);
        expect(keys()).toHaveLength(1);
    });

    test('has nothing of a deleted one with the same name', () => {
        put(failure('Of the first Robin'), { page: 'run-1:robin@5' });
        load(PAGE);
        expect(titles()).toEqual([]);
    });

    test('that is deleted leaves nothing in this browser, whatever its name is', () => {
        put(failure('Of Ada'), { page: `run-1:${encodeURIComponent('ada:l')}@3` });
        put(failure('Of Ada’s namesake'), { page: 'run-1:ada@4' });
        storageModule.forgetNotificationsOf('ada:l');
        expect(stored().map(({ title }) => title)).toEqual(['Of Ada’s namesake']);
        storageModule.forgetNotificationsOf('ad');
        expect(keys()).toHaveLength(1);
    });
});

describe('a temporary chat', () => {
    test.each([
        ['anything that does not say what it is about', undefined, []],
        ['the character of the chat', { avatar: 'Nova.png' }, []],
        ['an extension', { extension: 'memory' }, []],
        ['a conversation', { conversation: 'conv_1', avatar: 'Nova.png' }, ['Message']],
        ['a page of the settings', { page: 'server' }, ['Message']],
    ])('leaves nothing in the browser of a message about %s', async (_name, from, expected) => {
        temporaryChat.enterTemporaryState({ avatar: 'Nova.png', previousChatName: 'Chat' });
        harness.toastr.error('It failed.', 'Message', { from });
        await settle();
        temporaryChat.exitTemporaryState();
        await settle();
        expect(store().entries).toHaveLength(1);
        expect(stored().map(({ title }) => title)).toEqual(expected);
    });
});

describe('what the storage has can be anything', () => {
    test.each([
        ['no JSON', '{'],
        ['a list', '[]'],
        ['null', 'null'],
        ['no title and no text', { ...failure(''), text: '' }],
        ['a title that is no text', failure({ html: '<b>x</b>' })],
        ['a text that is no text', { ...failure('x'), text: 5 }],
        ['a kind that there is not', { ...failure('x'), type: 'constructor' }],
        ['a time that is no number', { ...failure('x'), time: '5' }],
        ['a time before all others', { ...failure('x'), time: -1 }],
        ['a text that is too long', { ...failure('x'), text: 'x'.repeat(20_001) }],
        ['more than an entry can have', { ...failure('x'), more: 'x'.repeat(300_000) }],
    ])('%s goes, and the others stay', (_name, value) => {
        put(value, { id: 'wrong' });
        put(failure('Right'), { id: 'right' });
        load(PAGE);
        expect(titles()).toEqual(['Right']);
        expect(keys()).toEqual([`${PREFIX}run-1:robin@7:right`]);
    });

    test('a part that is wrong is left out', () => {
        put(failure('x', { about: { a: 1 }, from: { page: 5, more: 'x' }, chat: { chat: { avatar: 5 }, file: 'a' }, action: { name: 'dismiss', values: [] }, seen: 'yes', critical: 1, dismiss: 'x', element: 'x' }));
        load(PAGE);
        const [{ entry, seen }] = store().entries;
        expect(seen).toBeUndefined();
        expect(entry).toMatchObject({ about: undefined, from: null, critical: false, kept: { action: undefined, chat: undefined }, element: null });
        expect(typeof entry.dismiss).toBe('function');
    });

    test('a time that has not come yet is now', () => {
        put(failure('x', { time: Date.now() + 90_000 }));
        load(PAGE);
        expect(store().entries[0].time).toBe(Date.now());
    });

    test('more than the list keeps are read down to it, and the rest goes', () => {
        for (let index = 0; index < 60; index++) put(failure(`Failure ${index}`, { time: index }), { id: String(index) });
        load(PAGE);
        expect(titles()).toHaveLength(50);
        expect(titles()[0]).toBe('Failure 59');
        expect(keys()).toHaveLength(50);
    });

    test('markup stays text in the title and the text', () => {
        const markup = '<img src=x onerror="globalThis.hit = true"><b>x</b>';
        put(failure(markup, { text: markup }));
        load(PAGE);
        expect(texts()).toEqual([{ title: markup, text: markup }]);
    });
});

describe('a storage that fails', () => {
    /** @returns {Promise<any>} The module that has not failed yet. */
    async function openStorage() {
        jest.resetModules();
        const { createNotificationStorage } = await import('../../../public/scripts/sillybunny-notification-storage.js');
        const storage = createNotificationStorage();
        storage.open(PAGE);
        return storage;
    }
    const fail = () => { throw new Error('QuotaExceededError'); };

    test('leaves the list as it is on this page when it is blocked', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(window, 'localStorage', 'get').mockImplementation(fail);
        load(PAGE);
        harness.toastr.error('It failed.', 'First');
        await settle();
        expect(titles()).toEqual(['First']);
        store().clear();
        await settle();
        expect(titles()).toEqual([]);
        expect(warn.mock.calls.filter(([line]) => line.includes('could not store the notifications')).length).toBeLessThanOrEqual(1);
        jest.restoreAllMocks();
    });

    test('says so once in the console, and has what it has room for again', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const storage = await openStorage();
        const full = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(fail);
        const record = {};
        for (let index = 0; index < 3; index++) storage.save(record, failure(`x ${index}`));
        expect(warn).toHaveBeenCalledTimes(1);
        full.mockRestore();
        storage.save(record, failure('y'));
        expect(stored().map(({ title }) => title)).toEqual(['y']);
    });
});

describe('two tabs of one browser', () => {
    /** The other tab: a store of its own on the same storage. */
    const openTab = () => {
        const tab = notifications.createNotificationStore({
            revive: ({ title, text, critical = false, type }) => /** @type {any} */ ({ element: null, state: 'listed', isFromBefore: true, words: '', texts: () => ({ title, text }), critical, type, kept: {}, dismiss() {} }),
        });
        tab.follow(PAGE);
        return tab;
    };
    const dismissIn = (tab, title) => {
        const { entry } = tab.entries.find(({ entry: { texts: read } }) => read().title === title);
        entry.state = 'gone';
        tab.forget(entry);
    };

    test('have the entries of each other after a load, whoever wrote last', async () => {
        const tab = openTab();
        harness.toastr.error('It failed.', 'Here');
        tab.raise({ element: null, state: 'listed', isFromBefore: true, type: 'error', words: null, texts: () => ({ title: 'There', text: '' }), critical: false, kept: {}, dismiss() {} });
        await advance(200);
        load(PAGE);
        expect(titles().sort()).toEqual(['Here', 'There']);
    });

    test('an entry that was dismissed in one does not come back from the other, which still changes it', async () => {
        harness.toastr.error('It failed.', 'First');
        harness.toastr.error('It failed.', 'Second');
        await settle();
        const tab = openTab();
        dismissIn(tab, 'First');
        await advance(200);
        expect(titles()).toEqual(['Second', 'First']);
        store().entries.forEach(store().see);
        await advance(200);
        load(PAGE);
        expect(titles()).toEqual(['Second']);
        expect(store().indicator).toBe('none');
    });

    test('one entry stays of two about the same thing', async () => {
        put(failure('Older', { about: 'thing', time: Date.now() - 5000 }), { id: 'a' });
        put(failure('Newer', { about: 'thing' }), { id: 'b' });
        load(PAGE);
        expect(titles()).toEqual(['Newer']);
        await advance(200);
        expect(keys()).toHaveLength(1);
    });
});

describe('a page that goes', () => {
    const event = name => window.dispatchEvent(new Event(name));
    const fail = () => harness.toastr.error('Check the server connection', 'Settings could not be saved');

    test('leaves nothing of the requests that its end has broken', async () => {
        harness.toastr.error('It failed.', 'Before');
        event('beforeunload');
        fail();
        await advance(3000);
        event('pagehide');
        harness.load(PAGE, { isKilled: true });
        expect(titles()).toEqual(['Before']);
    });

    test('keeps the earlier message that such a report took the place of', async () => {
        const start = Date.now();
        fail();
        await settle();
        event('beforeunload');
        fail();
        event('pagehide');
        harness.load(PAGE, { isKilled: true });
        expect(store().entries.map(({ time }) => time)).toEqual([start]);
    });

    test('and does not say so leaves nothing of its last second', async () => {
        harness.toastr.error('It failed.', 'Before');
        await advance(1500);
        fail();
        await advance(300);
        expect(stored()).toHaveLength(2);
        load(PAGE, { isSudden: true });
        expect(titles()).toEqual(['Before']);
    });

    test.each([
        ['the user stays', async () => { await advance(10_100); }],
        ['the browser brings it back', async () => { event('pagehide'); event('pageshow'); await advance(100); }],
    ])('has all of its messages when %s', async (_name, stay) => {
        harness.toastr.error('It failed.', 'Dismissed');
        await settle();
        event('beforeunload');
        fail();
        store().entries[0].entry.dismiss();
        await advance(500);
        expect(stored().map(({ title }) => title)).toEqual(['Dismissed']);
        await stay();
        expect(stored().map(({ title }) => title)).toEqual(['Settings could not be saved']);
    });
});

describe('the writes', () => {
    test('of a burst are one for each entry that stays', async () => {
        await advance(200);
        const setItem = jest.spyOn(Storage.prototype, 'setItem');
        for (let index = 0; index < 200; index++) harness.toastr.error('It failed.', `Failure ${index}`);
        await flush();
        expect(setItem).not.toHaveBeenCalled();
        await advance(100);
        const { calls } = setItem.mock;
        expect(calls.length).toBeLessThanOrEqual(53);
        expect(new Set(calls.map(([key]) => key)).size).toBe(calls.length);
        load(PAGE);
        expect(titles()).toHaveLength(50);
        expect(titles()[0]).toBe('Failure 199');
    });

    test('leave out an entry that is as the storage has it', async () => {
        harness.toastr.error('It failed.', 'First');
        await settle();
        const setItem = jest.spyOn(Storage.prototype, 'setItem');
        store().entries.forEach(({ entry }) => store().noteChange(entry));
        await advance(200);
        expect(setItem).not.toHaveBeenCalled();
    });
});

describe('the page and the server', () => {
    test('the list hears of the account and the start of the server once both are known, and of another start', async () => {
        jest.resetModules();
        const { followServerRun, isTokenForThisPage, noteServerRun } = await import('../../../public/scripts/csrf-token-refresh.js');
        const follow = jest.fn();
        followServerRun(follow);
        noteServerRun('run-1');
        expect(follow).not.toHaveBeenCalled();
        isTokenForThisPage({ handle: 'robin', created: 7 });
        expect(follow.mock.calls).toEqual([[PAGE]]);
        noteServerRun('run-1');
        noteServerRun(null);
        isTokenForThisPage({ handle: 'ada', created: 3 });
        expect(follow).toHaveBeenCalledTimes(1);
        noteServerRun('run-2');
        expect(follow.mock.calls[1]).toEqual([{ ...PAGE, run: 'run-2' }]);
    });

    test('a server that names no account has no list in the browser', async () => {
        jest.resetModules();
        const { followServerRun, isTokenForThisPage, noteServerRun } = await import('../../../public/scripts/csrf-token-refresh.js');
        const follow = jest.fn();
        isTokenForThisPage({});
        noteServerRun('run-1');
        followServerRun(follow);
        expect(follow).not.toHaveBeenCalled();
    });
});
