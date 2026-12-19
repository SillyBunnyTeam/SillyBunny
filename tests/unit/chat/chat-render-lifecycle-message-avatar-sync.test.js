/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { createMessageAvatarSync } from '../../../public/scripts/chat-render-lifecycle/index.js';

const ORIGIN = 'https://bunny.test';
const DEBOUNCE_MS = 80;
const RETRY_MS = 250;

class FakeMutationObserver {
    static instances = [];

    constructor(callback) {
        this.callback = callback;
        this.observed = [];
        this.disconnected = false;
        FakeMutationObserver.instances.push(this);
    }

    observe(target, options) {
        this.observed.push({ target, options });
    }

    disconnect() {
        this.disconnected = true;
    }

    deliver(records) {
        this.callback(records);
    }
}

/**
 * Splits `/thumbnail?type=...&file=...` and `/characters/...` the way `parseAvatarSource` of script.js does, in the part
 * that the sync depends on: a `preset` key marks a thumbnail.
 */
const parseAvatarSource = jest.fn((source) => {
    const thumbnail = /^\/thumbnail\?type=(avatar|persona)&file=(.+)$/.exec(source);
    if (thumbnail) {
        const folder = thumbnail[1] === 'avatar' ? 'characters' : 'User Avatars';
        return { type: thumbnail[1], file: decodeURIComponent(thumbnail[2]), preset: null, original: `/${folder}/${decodeURIComponent(thumbnail[2])}` };
    }
    const character = /^\/characters\/(.+)$/.exec(source);
    if (character) {
        return { type: 'avatar', file: decodeURIComponent(character[1]), original: source };
    }
    return source ? { type: null, file: source, original: source } : null;
});
const getThumbnailUrl = jest.fn((type, file) => `/thumbnail?type=${type}&file=${encodeURIComponent(file)}`);

let chat;
let activeSyncs;

function createSync(overrides = {}) {
    const sync = createMessageAvatarSync({
        parseAvatarSource,
        getThumbnailUrl,
        getContainer: () => chat,
        getOrigin: () => ORIGIN,
        documentRef: document,
        MutationObserverImpl: FakeMutationObserver,
        retryDelayMs: RETRY_MS,
        ...overrides,
    });
    activeSyncs.push(sync);
    return sync;
}

function addMessage({ src = null, thumbnail = null, original = null, withImage = true } = {}) {
    const message = document.createElement('div');
    message.className = 'mes';
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    if (withImage) {
        const image = document.createElement('img');
        if (src !== null) image.setAttribute('src', src);
        if (thumbnail !== null) image.setAttribute('data-thumbnail-src', thumbnail);
        if (original !== null) image.setAttribute('data-original-src', original);
        avatar.append(image);
    }
    message.append(avatar);
    chat.append(message);
    return message;
}

const readVariables = message => ({
    display: message.dataset.avatar,
    thumb: message.dataset.avatarThumb,
    original: message.dataset.avatarOriginal,
    avatar: message.style.getPropertyValue('--sb-message-avatar'),
    url: message.style.getPropertyValue('--mes-avatar-url'),
    thumbUrl: message.style.getPropertyValue('--mes-avatar-thumb-url'),
    originalUrl: message.style.getPropertyValue('--mes-avatar-original-url'),
});

beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = '<div id="chat"></div>';
    chat = document.getElementById('chat');
    FakeMutationObserver.instances = [];
    parseAvatarSource.mockClear();
    getThumbnailUrl.mockClear();
    activeSyncs = [];
});

afterEach(() => {
    for (const sync of activeSyncs) sync.dispose();
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('message avatar sync: the variables of one message', () => {
    test('a character avatar gets the display, thumbnail and original urls from its src', () => {
        const message = addMessage({ src: '/characters/Mara%20Rodriguez.png' });

        createSync().update(message);

        expect(readVariables(message)).toEqual({
            display: '/characters/Mara%20Rodriguez.png',
            thumb: '/thumbnail?type=avatar&file=Mara%20Rodriguez.png',
            original: '/characters/Mara%20Rodriguez.png',
            avatar: 'url("/characters/Mara%20Rodriguez.png")',
            url: 'url("/characters/Mara%20Rodriguez.png")',
            thumbUrl: 'url("/thumbnail?type=avatar&file=Mara%20Rodriguez.png")',
            originalUrl: 'url("/characters/Mara%20Rodriguez.png")',
        });
    });

    test('the thumbnail and original attributes decide the thumbnail and original urls', () => {
        const message = addMessage({
            src: '/characters/Mara.png',
            thumbnail: '/thumbnail?type=avatar&file=Mara.png',
            original: '/characters/Mara-original.png',
        });

        createSync().update(message);

        expect(readVariables(message)).toMatchObject({
            display: '/characters/Mara.png',
            thumb: '/thumbnail?type=avatar&file=Mara.png',
            original: '/characters/Mara-original.png',
        });
    });

    test('a thumbnail attribute alone gives the display url, the thumbnail and the original that the thumbnail points to', () => {
        const message = addMessage({ thumbnail: '/thumbnail?type=avatar&file=Mara.png' });

        createSync().update(message);

        expect(readVariables(message)).toMatchObject({
            display: '/thumbnail?type=avatar&file=Mara.png',
            thumb: '/thumbnail?type=avatar&file=Mara.png',
            original: '/characters/Mara.png',
        });
    });

    test('an original attribute alone gives all three urls', () => {
        const message = addMessage({ original: '/characters/Mara.png' });

        createSync().update(message);

        expect(readVariables(message)).toMatchObject({
            display: '/characters/Mara.png',
            thumb: '/characters/Mara.png',
            original: '/characters/Mara.png',
        });
    });

    test('the current source of the image stands in when no attribute names a source', () => {
        const message = addMessage();
        Object.defineProperty(message.querySelector('img'), 'currentSrc', { value: '/characters/Current.png' });

        createSync().update(message);

        expect(readVariables(message).display).toBe('/characters/Current.png');
    });

    test('a protocol-relative url keeps its two slashes', () => {
        const message = addMessage({ src: '//cdn.test/a.png' });

        createSync().update(message);

        expect(readVariables(message).display).toBe('//cdn.test/a.png');
    });

    test('spaces around a url on this origin are cut with the origin', () => {
        const message = addMessage({ src: `  ${ORIGIN}/characters/Padded.png  ` });

        createSync().update(message);

        expect(readVariables(message).display).toBe('/characters/Padded.png');
    });

    test('a remote url that carries this origin in its query keeps all of it', () => {
        const remote = `https://example.test/proxy?u=${ORIGIN}/a.png`;
        const message = addMessage({ src: remote });

        createSync().update(message);

        expect(readVariables(message).display).toBe(remote);
    });

    test('the thumbnail and original urls that the parser and the thumbnail builder return lose this origin, and a relative original gets a slash', () => {
        const message = addMessage({ src: '/characters/Mara.png' });
        const sync = createSync({
            parseAvatarSource: source => (source ? { type: 'avatar', file: 'Mara.png', original: `${ORIGIN}/characters/mara-original.png` } : null),
            getThumbnailUrl: () => `${ORIGIN}/thumbnail?type=avatar&file=Mara.png`,
        });

        sync.update(message);

        expect(readVariables(message)).toMatchObject({
            thumb: '/thumbnail?type=avatar&file=Mara.png',
            original: '/characters/mara-original.png',
        });

        const relative = addMessage({ src: '/characters/Rel.png' });
        createSync({ parseAvatarSource: source => (source ? { type: 'avatar', file: 'Rel.png', original: 'characters/rel-original.png' } : null) }).update(relative);

        expect(readVariables(relative).original).toBe('/characters/rel-original.png');
    });

    test('a file that is neither an avatar nor a persona gets a leading slash as its thumbnail', () => {
        const message = addMessage({ src: '/extras/sprite.png' });

        createSync({ parseAvatarSource: source => (source ? { type: null, file: 'extras/sprite.png', original: '/extras/sprite.png' } : null) }).update(message);

        expect(readVariables(message).thumb).toBe('/extras/sprite.png');
    });

    test('a thumbnail endpoint src is its own thumbnail, and a persona gets a persona thumbnail from a plain path', () => {
        const thumbMessage = addMessage({ src: '/thumbnail?type=persona&file=Me.png' });
        const plain = addMessage({ src: '/characters/Plain.png' });
        const sync = createSync();

        sync.update(thumbMessage);
        sync.update(plain);

        expect(readVariables(thumbMessage).thumb).toBe('/thumbnail?type=persona&file=Me.png');
        expect(getThumbnailUrl).toHaveBeenCalledTimes(1);
        expect(getThumbnailUrl).toHaveBeenCalledWith('avatar', 'Plain.png');
    });

    test('a source that is neither an avatar nor a persona is its own thumbnail with a leading slash', () => {
        const message = addMessage({ src: 'extras/sprite.png' });

        createSync().update(message);

        expect(readVariables(message)).toMatchObject({ display: '/extras/sprite.png', thumb: '/extras/sprite.png' });
        expect(getThumbnailUrl).not.toHaveBeenCalled();
    });

    test('an absolute url keeps its scheme, and a url on this origin loses the origin', () => {
        const remote = addMessage({ src: 'https://example.test/a.png' });
        const local = addMessage({ src: `${ORIGIN}/characters/Local.png` });
        const sync = createSync();

        sync.update(remote);
        sync.update(local);

        expect(readVariables(remote).display).toBe('https://example.test/a.png');
        expect(readVariables(local).display).toBe('/characters/Local.png');
        expect(readVariables(local).avatar).toBe('url("/characters/Local.png")');
    });

    test('a message without an avatar image, and one with no usable source, is left alone', () => {
        const noImage = addMessage({ withImage: false });
        const noSource = addMessage({ src: '' });

        createSync().update();

        expect(noImage.getAttribute('style')).toBeNull();
        expect(noImage.dataset.avatar).toBeUndefined();
        expect(noSource.getAttribute('style')).toBeNull();
        expect(noSource.dataset.avatar).toBeUndefined();
    });

    test('data-src and the current source stand in for a missing src attribute', () => {
        const message = addMessage();
        message.querySelector('img').setAttribute('data-src', '/characters/Lazy.png');

        createSync().update(message);

        expect(readVariables(message).display).toBe('/characters/Lazy.png');
    });

    test('an unchanged source is not written again, and a changed one is', () => {
        const message = addMessage({ src: '/characters/A.png' });
        const sync = createSync();
        sync.update(message);
        message.style.setProperty('--mes-avatar-url', 'url("kept")');

        sync.update(message);
        expect(message.style.getPropertyValue('--mes-avatar-url')).toBe('url("kept")');

        message.querySelector('img').setAttribute('src', '/characters/B.png');
        sync.update(message);
        expect(message.style.getPropertyValue('--mes-avatar-url')).toBe('url("/characters/B.png")');
    });

    test('a change of the thumbnail attribute alone, or of the original attribute alone, is written', () => {
        const message = addMessage({ src: '/characters/A.png', thumbnail: '/thumbnail?type=avatar&file=A.png', original: '/characters/A.png' });
        const sync = createSync();
        sync.update(message);

        message.querySelector('img').setAttribute('data-thumbnail-src', '/thumbnail?type=avatar&file=B.png');
        sync.update(message);
        expect(readVariables(message).thumb).toBe('/thumbnail?type=avatar&file=B.png');

        message.querySelector('img').setAttribute('data-original-src', '/characters/Original.png');
        sync.update(message);
        expect(readVariables(message).original).toBe('/characters/Original.png');
    });

    test('a root that is a message updates only that message, and the default root is the document', () => {
        const first = addMessage({ src: '/characters/A.png' });
        const second = addMessage({ src: '/characters/B.png' });
        const sync = createSync();

        sync.update(first);
        expect(first.dataset.avatar).toBe('/characters/A.png');
        expect(second.dataset.avatar).toBeUndefined();

        sync.update();
        expect(second.dataset.avatar).toBe('/characters/B.png');
    });

    test('a container root updates every message in it', () => {
        const first = addMessage({ src: '/characters/A.png' });
        const second = addMessage({ src: '/characters/B.png' });

        createSync().update(chat);

        expect(first.dataset.avatar).toBe('/characters/A.png');
        expect(second.dataset.avatar).toBe('/characters/B.png');
    });
});

describe('message avatar sync: start', () => {
    test('start updates at once and observes the chat for added messages and avatar attribute changes', () => {
        const message = addMessage({ src: '/characters/A.png' });
        const sync = createSync();

        sync.start();

        expect(message.dataset.avatar).toBe('/characters/A.png');
        expect(FakeMutationObserver.instances).toHaveLength(1);
        expect(FakeMutationObserver.instances[0].observed).toEqual([{
            target: chat,
            options: {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['src', 'data-src', 'data-thumbnail-src', 'data-original-src'],
            },
        }]);
    });

    test('without a container getter, start looks for the chat in the injected document', () => {
        const getElementById = jest.fn(() => chat);
        const sync = createSync({ getContainer: undefined, documentRef: { getElementById, querySelectorAll: () => [], addEventListener: () => {} } });

        sync.start();

        expect(getElementById).toHaveBeenCalledWith('chat');
        expect(FakeMutationObserver.instances[0].observed[0].target).toBe(chat);
    });

    test('a second start updates again and does not observe a second time', () => {
        const sync = createSync();
        sync.start();
        const message = addMessage({ src: '/characters/Late.png' });

        sync.start();

        expect(message.dataset.avatar).toBe('/characters/Late.png');
        expect(FakeMutationObserver.instances).toHaveLength(1);
    });

    test('without a chat, start tries again after the retry delay, once at a time, and observes when the chat exists', () => {
        let container = null;
        const sync = createSync({ getContainer: () => container });

        sync.start();
        sync.start();
        expect(jest.getTimerCount()).toBe(1);
        jest.advanceTimersByTime(RETRY_MS);
        expect(FakeMutationObserver.instances).toHaveLength(0);
        expect(jest.getTimerCount()).toBe(1);

        container = chat;
        jest.advanceTimersByTime(RETRY_MS - 1);
        expect(FakeMutationObserver.instances).toHaveLength(0);

        jest.advanceTimersByTime(1);
        expect(FakeMutationObserver.instances).toHaveLength(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('a start that finds the chat while a retry is waiting cancels the retry', () => {
        let container = null;
        const sync = createSync({ getContainer: () => container });
        sync.start();
        container = chat;

        sync.start();

        expect(FakeMutationObserver.instances).toHaveLength(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('the chat-style event updates the messages at once, with no delay', () => {
        const message = addMessage({ src: '/characters/A.png' });
        createSync().start();
        message.querySelector('img').setAttribute('src', '/characters/B.png');

        document.dispatchEvent(new Event('sb:chat-style-updated'));
        expect(message.dataset.avatar).toBe('/characters/A.png');
        jest.advanceTimersByTime(0);

        expect(message.dataset.avatar).toBe('/characters/B.png');
    });
});

describe('message avatar sync: the observer', () => {
    const attributeRecord = target => ({ type: 'attributes', target, addedNodes: [] });
    const childRecord = (target, addedNodes = []) => ({ type: 'childList', target, addedNodes });

    function startObserved() {
        const message = addMessage({ src: '/characters/A.png' });
        const sync = createSync({ documentRef: document });
        sync.start();
        const observer = FakeMutationObserver.instances[0];
        const updates = jest.spyOn(document, 'querySelectorAll');
        updates.mockClear();
        return { sync, message, observer, updates };
    }

    test('an attribute change inside an avatar updates the messages after 80 ms', () => {
        const { message, observer, updates } = startObserved();
        message.querySelector('img').setAttribute('src', '/characters/B.png');

        observer.deliver([attributeRecord(message.querySelector('img'))]);
        jest.advanceTimersByTime(DEBOUNCE_MS - 1);
        expect(message.dataset.avatar).toBe('/characters/A.png');

        jest.advanceTimersByTime(1);
        expect(message.dataset.avatar).toBe('/characters/B.png');
        expect(updates).toHaveBeenCalledTimes(1);
    });

    test('an attribute record on the chat itself does nothing', () => {
        const { observer, updates } = startObserved();

        observer.deliver([attributeRecord(chat)]);
        jest.advanceTimersByTime(DEBOUNCE_MS * 2);

        expect(updates).not.toHaveBeenCalled();
    });

    test('an attribute change outside an avatar does nothing', () => {
        const { message, observer, updates } = startObserved();
        const text = document.createElement('div');
        message.append(text);

        observer.deliver([attributeRecord(text)]);
        jest.advanceTimersByTime(DEBOUNCE_MS * 2);

        expect(updates).not.toHaveBeenCalled();
    });

    test.each([
        ['a record on the chat itself', container => childRecord(container)],
        ['an added message', () => {
            const added = document.createElement('div');
            added.className = 'mes';
            return childRecord(null, [added]);
        }],
        ['an added avatar', () => {
            const added = document.createElement('div');
            added.className = 'avatar';
            return childRecord(null, [added]);
        }],
        ['a node inside an avatar', () => {
            const avatar = document.createElement('div');
            avatar.className = 'avatar';
            const inner = document.createElement('img');
            avatar.append(inner);
            document.body.append(avatar);
            return childRecord(null, [inner]);
        }],
        ['a node that contains an avatar', () => {
            const wrapper = document.createElement('div');
            wrapper.innerHTML = '<div class="avatar"></div>';
            return childRecord(null, [wrapper]);
        }],
    ])('%s updates the messages after 80 ms', (_label, makeRecord) => {
        const { observer, updates } = startObserved();

        observer.deliver([makeRecord(chat)]);
        jest.advanceTimersByTime(DEBOUNCE_MS - 1);
        expect(updates).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        expect(updates).toHaveBeenCalledTimes(1);
    });

    test('an added node that is unrelated to avatars, or a text node, does nothing', () => {
        const { observer, updates } = startObserved();

        observer.deliver([childRecord(document.body, [document.createElement('span'), document.createTextNode('x')])]);
        jest.advanceTimersByTime(DEBOUNCE_MS * 2);

        expect(updates).not.toHaveBeenCalled();
    });

    test('records that follow the first matching one are not examined, and an earlier non-matching one is skipped', () => {
        const { message, observer, updates } = startObserved();
        const unrelated = document.createElement('div');
        message.append(unrelated);

        observer.deliver([attributeRecord(unrelated), childRecord(chat), attributeRecord(unrelated)]);
        jest.advanceTimersByTime(DEBOUNCE_MS);

        expect(updates).toHaveBeenCalledTimes(1);
    });

    test('a second batch inside the delay moves the update to 80 ms after itself, and the update runs once', () => {
        const { message, observer, updates } = startObserved();
        message.querySelector('img').setAttribute('src', '/characters/B.png');

        observer.deliver([childRecord(chat)]);
        jest.advanceTimersByTime(DEBOUNCE_MS - 30);
        observer.deliver([childRecord(chat)]);
        jest.advanceTimersByTime(DEBOUNCE_MS - 1);
        expect(updates).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        expect(updates).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('dispose disconnects the observer, clears pending timers, and removes the style listener', () => {
        const { sync, message, observer, updates } = startObserved();
        message.querySelector('img').setAttribute('src', '/characters/B.png');
        observer.deliver([childRecord(chat)]);

        sync.dispose();

        expect(observer.disconnected).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
        document.dispatchEvent(new Event('sb:chat-style-updated'));
        jest.advanceTimersByTime(DEBOUNCE_MS);
        expect(updates).not.toHaveBeenCalled();
    });

    test('dispose clears a pending start retry timer when the chat container is missing', () => {
        let container = null;
        const sync = createSync({ getContainer: () => container });

        sync.start();
        expect(jest.getTimerCount()).toBe(1);

        sync.dispose();
        expect(jest.getTimerCount()).toBe(0);

        sync.start();
        expect(jest.getTimerCount()).toBe(1);
        sync.dispose();
        expect(jest.getTimerCount()).toBe(0);

        container = chat;
        jest.advanceTimersByTime(RETRY_MS * 2);
        expect(FakeMutationObserver.instances).toHaveLength(0);
    });

    test('start and dispose tolerate a partial or null documentRef without addEventListener', () => {
        const partial = createSync({ getContainer: undefined, documentRef: { getElementById: () => chat } });
        expect(() => partial.start()).not.toThrow();
        expect(FakeMutationObserver.instances).toHaveLength(1);
        expect(() => partial.dispose()).not.toThrow();
        expect(FakeMutationObserver.instances[0].disconnected).toBe(true);

        const nullDoc = createSync({ documentRef: null });
        expect(() => nullDoc.start()).not.toThrow();
        expect(FakeMutationObserver.instances).toHaveLength(2);
        expect(() => nullDoc.dispose()).not.toThrow();
        expect(FakeMutationObserver.instances[1].disconnected).toBe(true);
    });

    test('clearTimeoutRef is skipped when no timer is active and clears zero-based injected handles', () => {
        const setTimeoutRef = jest.fn(() => 0);
        const clearTimeoutRef = jest.fn();
        let container = null;
        const sync = createSync({
            getContainer: () => container,
            setTimeoutRef,
            clearTimeoutRef,
        });

        sync.start();
        sync.start();
        expect(setTimeoutRef).toHaveBeenCalledTimes(1);
        expect(clearTimeoutRef).not.toHaveBeenCalled();

        sync.dispose();
        expect(clearTimeoutRef).toHaveBeenCalledTimes(1);
        expect(clearTimeoutRef).toHaveBeenCalledWith(0);

        clearTimeoutRef.mockClear();
        sync.dispose();
        expect(clearTimeoutRef).not.toHaveBeenCalled();

        sync.start();
        container = chat;
        sync.start();
        expect(clearTimeoutRef).toHaveBeenCalledTimes(1);
        expect(clearTimeoutRef).toHaveBeenCalledWith(0);

        clearTimeoutRef.mockClear();
        const observer = FakeMutationObserver.instances[0];
        observer.deliver([childRecord(chat)]);
        expect(clearTimeoutRef).not.toHaveBeenCalled();

        observer.deliver([childRecord(chat)]);
        expect(clearTimeoutRef).toHaveBeenCalledTimes(1);
        expect(clearTimeoutRef).toHaveBeenCalledWith(0);

        clearTimeoutRef.mockClear();
        sync.dispose();
        expect(clearTimeoutRef).toHaveBeenCalledTimes(1);
        expect(clearTimeoutRef).toHaveBeenCalledWith(0);

        clearTimeoutRef.mockClear();
        sync.dispose();
        expect(clearTimeoutRef).not.toHaveBeenCalled();

        sync.start();
        expect(clearTimeoutRef).not.toHaveBeenCalled();
    });
});
