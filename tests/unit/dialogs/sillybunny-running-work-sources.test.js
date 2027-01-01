/**
 * @jest-environment jsdom
 */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// Work that has no toast: a source says what runs now, and one card for each stands with the other running work.
const listeners = new Map();
const showOpenChat = jest.fn();
/** What the timeline of the open Conversation shows. */
const shown = new Set();
const app = {
    characters: [{ name: 'Nova', avatar: 'nova.png' }, { name: 'Maren Holt', avatar: 'other.png' }, { name: 'Maren Holt', avatar: 'maren.png' }],
    this_chid: 2,
    name1: 'Ada',
    name2: 'Maren Holt',
    isWriting: false,
    isGenerating: () => app.isWriting,
    stopGeneration: jest.fn(),
    event_types: { GENERATION_STARTED: 'started', GENERATION_ENDED: 'ended', GENERATION_STOPPED: 'stopped', GROUP_WRAPPER_FINISHED: 'round-over', CHAT_CHANGED: 'chat' },
    eventSource: { on: (event, listener) => listeners.set(event, listener) },
};
jest.unstable_mockModule('../../../public/script.js', () => app);
jest.unstable_mockModule('../../../public/scripts/sillybunny-open-chat.js', () => ({
    isShownInConversation: selector => shown.has(selector),
    isChatCovered: () => document.documentElement.dataset.sbSettingsOpen === 'true',
    followChatCover: listener => new MutationObserver(listener).observe(document.documentElement, { attributes: true }),
    showOpenChat,
}));
jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({ user_avatar: 'ada.png' }));
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

const harness = useToastrHarness();
const { flush } = harness;

/** @type {typeof import('../../../public/scripts/sillybunny-running-work.js')} */
let running;
let store;

beforeAll(async () => {
    running = await import('../../../public/scripts/sillybunny-running-work.js');
});

beforeEach(() => {
    store = harness.toastQueue.notificationStore;
});

const cards = () => [...store.workshop.children].map(card => [card.querySelector('.toast-title').textContent, card.querySelector('.sb-work-text').textContent, [...card.querySelectorAll('button')].map(button => button.title || button.textContent)]);

describe('work that has no toast', () => {
    const stop = jest.fn();
    const narration = text => ({ title: 'Maren', text, controls: [{ id: 'stop', name: 'Stop', run: stop }] });

    test('has one card for its key, whose node and controls stay as its text changes', () => {
        running.syncWork('narration', narration('One'));
        const [card] = store.workshop.children;
        const button = card.querySelector('button');
        running.syncWork('narration', narration('Two'));
        expect(cards()).toEqual([['Maren', 'Two', ['Stop']]]);
        expect(store.workshop.firstElementChild).toBe(card);
        expect(card.querySelector('button')).toBe(button);
        button.click();
        expect(stop).toHaveBeenCalledTimes(1);
        running.syncWork('narration', null);
        expect(cards()).toEqual([]);
        expect(() => running.syncWork('narration', null)).not.toThrow();
    });

    test('is in the ring only when its source says so', () => {
        running.syncWork('narration', narration('One'));
        expect(store.running.count).toBe(0);
        const listener = jest.fn();
        store.subscribe(listener);
        running.syncWork('narration', { ...narration('One'), hasRing: true });
        expect(store.running).toEqual({ count: 1, share: null });
        expect(listener).toHaveBeenCalledTimes(1);
        running.syncWork('narration', { ...narration('One'), hasRing: true });
        expect(listener).toHaveBeenCalledTimes(1);
        running.syncWork('narration', { ...narration('One'), hasRing: true, progress: 0.25 });
        expect(store.running).toEqual({ count: 1, share: 0.25 });
        running.syncWork('narration', { ...narration('One'), hasRing: true });
        expect(store.running).toEqual({ count: 1, share: null });
        running.syncWork('narration', null);
        expect(store.running.count).toBe(0);
    });

    test('stays when toasts are cleared, whose callers know nothing of it, and with Clear', () => {
        running.syncWork('narration', narration('One'));
        const $work = harness.toastr.info('Working', 'Work', { timeOut: 0 });
        store.setDoNotDisturb(true);
        harness.toastr.clear();
        harness.toastr.remove();
        store.clear();
        expect($work[0].isConnected).toBe(false);
        expect(cards()).toHaveLength(1);
        running.syncWork('narration', null);
    });

    test('changes its controls and keeps the others', () => {
        const pause = { id: 'pause', name: 'Pause', icon: 'fa-pause', run: () => {} };
        const work = narration('One');
        running.syncWork('narration', { ...work, controls: [pause, ...work.controls] });
        const [first] = store.workshop.querySelectorAll('button');
        running.syncWork('narration', { ...work, controls: [{ ...pause, name: 'Play', icon: 'fa-play' }, ...work.controls] });
        expect(cards()[0][2]).toEqual(['Play', 'Stop']);
        expect(first.isConnected).toBe(true);
        expect(first.firstElementChild.className).toBe('fa-solid fa-play');
        expect([...store.workshop.querySelectorAll('button')].map(button => button.textContent)).toEqual(['', 'Stop']);
        running.syncWork('narration', work);
        expect(cards()[0][2]).toEqual(['Stop']);
        running.syncWork('narration', null);
    });
});

test('a character that writes in Conversation mode has a card, in any conversation and without the ring', () => {
    running.syncTyping('maren:1', { avatar: 'maren.png', name: 'Maren' });
    running.syncTyping('ada:2', { avatar: 'ada.png', name: 'Ada' });
    expect(cards()).toEqual([['Maren', 'Writing a message…', []], ['Ada', 'Writing a message…', []]]);
    expect(store.running.count).toBe(0);
    expect(store.works.map(({ from }) => from)).toEqual([{ avatar: 'ada.png' }, { avatar: 'maren.png' }]);
    running.syncTyping('maren:1', null);
    running.syncTyping('ada:2', null);
    expect(cards()).toEqual([]);
});

describe('a picture that a character makes', () => {
    const picture = (values = {}) => ({ title: 'Maren', from: { avatar: 'maren.png' }, isAsked: true, stop: jest.fn(), ...values });

    test('has a card with Stop and how far it is, and one of its own for each', () => {
        const first = picture();
        running.syncPicture(1, first);
        running.syncPicture(2, picture({ title: 'Nova', progress: 0.25 }));
        expect(cards()).toEqual([['Maren', 'Generating an image…', ['Stop']], ['Nova', 'Generating an image…', ['Stop']]]);
        expect([...store.workshop.children].map(card => card.dataset.sbProgress)).toEqual([undefined, '0.25']);
        store.workshop.querySelector('button').click();
        expect(first.stop).toHaveBeenCalledTimes(1);
        running.syncPicture(1, null);
        running.syncPicture(2, null);
        expect(cards()).toEqual([]);
    });

    test('is in the ring when the user asked for it and its timeline does not show it', async () => {
        shown.add('[data-image-work="3"]');
        running.syncPicture(3, picture());
        expect(store.running.count).toBe(0);
        shown.clear();
        document.documentElement.dataset.sbSettingsOpen = 'true';
        await flush();
        expect(store.running.count).toBe(1);
        delete document.documentElement.dataset.sbSettingsOpen;
        running.syncPicture(3, null);

        running.syncPicture(4, picture({ isAsked: false }));
        expect(store.running.count).toBe(0);
        running.syncPicture(4, null);
    });
});

describe('the reply of the open chat', () => {
    const composer = document.createElement('form');
    composer.id = 'send_form';
    /** The composer shows Stop, as it does for a reply and for an agent. */
    const showStop = async (isShown) => {
        composer.classList.toggle('sb-generating-controls', isShown);
        await flush();
    };
    const start = (type, options = {}, isDryRun = false) => listeners.get('started')(type, options, isDryRun);
    const write = async (type) => {
        start(type);
        app.isWriting = true;
        await showStop(true);
    };
    const end = async (event = 'ended') => {
        app.isWriting = false;
        await showStop(false);
        listeners.get(event)();
    };
    const REPLY = ['Maren Holt', 'Writing a reply…', ['Stop']];

    beforeAll(() => {
        document.body.append(composer);
        running.followReplies('normal');
    });

    beforeEach(() => {
        document.body.append(composer);
    });

    test('has a card with Stop from the time that the composer shows Stop', async () => {
        start('normal');
        // A command that is typed in the message box runs first, and nothing is written meanwhile.
        expect(cards()).toEqual([]);
        await write('normal');
        expect(cards()).toEqual([REPLY]);
        // Two characters can have one name.
        expect(store.works[0].from).toEqual({ avatar: 'maren.png' });
        store.workshop.querySelector('button').click();
        expect(app.stopGeneration).toHaveBeenCalledTimes(1);
        await end();
        expect(cards()).toEqual([]);
    });

    test('is the user\'s own message when the model writes that', async () => {
        await write('impersonate');
        expect(cards()).toEqual([['Ada', 'Writing your message…', ['Stop']]]);
        expect(store.works[0].from).toEqual({ persona: 'ada.png' });
        await end();
    });

    test('keeps its card while an agent works before it, though the page is not marked as generating any more', async () => {
        await write('normal');
        delete document.body.dataset.generating;
        // The agent gives the composer back before the request of the reply goes out.
        await showStop(false);
        await showStop(true);
        expect(cards()).toEqual([REPLY]);
        await end();
    });

    test.each([
        ['a quiet prompt', ['quiet']],
        ['a quiet prompt inside it', ['quiet', { isAuxiliaryGeneration: true }]],
        ['the job of an agent', ['normal', { isAuxiliaryGeneration: true }]],
        ['a preview of the prompt', ['normal', {}, true]],
    ])('keeps its card with %s during it, and has none for that alone', async (name, call) => {
        await write('swipe');
        start(...call);
        expect(cards()).toEqual([REPLY]);
        await end();

        start(...call);
        await showStop(true);
        expect(cards()).toEqual([]);
        await end();
    });

    test('ends with the reply when an agent goes on after it and the composer still shows Stop', async () => {
        await write('normal');
        app.isWriting = false;
        listeners.get('ended')();
        expect(cards()).toEqual([]);
        await showStop(true);
        expect(cards()).toEqual([]);
        await showStop(false);
    });

    test.each([['Stop', 'stopped'], ['another chat', 'chat']])('ends with %s, though the request still waits', async (name, event) => {
        await write('normal');
        listeners.get(event)();
        expect(cards()).toEqual([]);
        await end();
    });

    test('stays between two members of a group, until the round is over', async () => {
        await write('normal');
        await showStop(false);
        listeners.get('ended')();
        expect(cards()).toEqual([REPLY]);
        await end('round-over');
        expect(cards()).toEqual([]);
    });

    test('is in the ring only while something lies over the chat', async () => {
        const root = document.documentElement;
        await write('normal');
        expect(store.running.count).toBe(0);
        root.dataset.sbSettingsOpen = 'true';
        await flush();
        expect(store.running.count).toBe(1);
        delete root.dataset.sbSettingsOpen;
        await flush();
        expect(store.running.count).toBe(0);
        await end();
    });
});
