/**
 * @jest-environment jsdom
 */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// Work that has no toast: a source says what runs now, and one card for each stands with the other running work.
const listeners = new Map();
const showOpenChat = jest.fn();
const app = {
    characters: [{ name: 'Nova', avatar: 'nova.png' }, { name: 'Maren Holt', avatar: 'other.png' }, { name: 'Maren Holt', avatar: 'maren.png' }],
    this_chid: 2,
    name1: 'Ada',
    name2: 'Maren Holt',
    stopGeneration: jest.fn(),
    event_types: { GENERATION_STARTED: 'started' },
    eventSource: { on: (event, listener) => listeners.set(event, listener) },
};
jest.unstable_mockModule('../../../public/script.js', () => app);
jest.unstable_mockModule('../../../public/scripts/sillybunny-open-chat.js', () => ({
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
    expect(cards()).toEqual([['Maren', 'Writing a message', []], ['Ada', 'Writing a message', []]]);
    expect(store.running.count).toBe(0);
    expect(store.works.map(({ from }) => from)).toEqual([{ avatar: 'ada.png' }, { avatar: 'maren.png' }]);
    running.syncTyping('maren:1', null);
    running.syncTyping('ada:2', null);
    expect(cards()).toEqual([]);
});

describe('the reply of the open chat', () => {
    const generating = async (isOn) => {
        if (isOn) document.body.dataset.generating = 'true';
        else delete document.body.dataset.generating;
        await flush();
    };
    const start = (type, options = {}, isDryRun = false) => listeners.get('started')(type, options, isDryRun);

    beforeAll(() => {
        document.body.insertAdjacentHTML('beforeend', '<div id="sheld"></div><div id="right-nav-panel"></div>');
        running.followReplies('normal');
    });

    test('has a card with Stop for as long as the generation holds the chat', async () => {
        await generating(true);
        expect(cards()).toEqual([['Maren Holt', 'Writing a reply', ['Stop']]]);
        // Two characters can have one name.
        expect(store.works[0].from).toEqual({ avatar: 'maren.png' });
        store.workshop.querySelector('button').click();
        expect(app.stopGeneration).toHaveBeenCalledTimes(1);
        await generating(false);
        expect(cards()).toEqual([]);
        start('swipe');
        expect(cards()).toEqual([]);
        await generating(true);
        expect(cards()).toHaveLength(1);
        await generating(false);
    });

    test('is the user\'s own message when the model writes that', async () => {
        start('impersonate');
        await generating(true);
        expect(cards()).toEqual([['Ada', 'Writing your message', ['Stop']]]);
        expect(store.works[0].from).toEqual({ persona: 'ada.png' });
        await generating(false);
    });

    test.each([
        ['a quiet prompt', ['quiet']],
        ['the job of an agent', ['normal', { isAuxiliaryGeneration: true }]],
    ])('is not %s, though it holds the chat too', async (name, call) => {
        start(...call);
        await generating(true);
        expect(cards()).toEqual([]);
        await generating(false);
    });

    test('is not ended by a preview of the prompt', async () => {
        start('normal');
        await generating(true);
        start('normal', {}, true);
        expect(cards()).toHaveLength(1);
        await generating(false);
    });

    test('is in the ring only while something lies over the chat', async () => {
        const root = document.documentElement;
        start('normal');
        await generating(true);
        expect(store.running.count).toBe(0);
        root.dataset.sbSettingsOpen = 'true';
        await flush();
        expect(store.running.count).toBe(1);
        delete root.dataset.sbSettingsOpen;
        await flush();
        expect(store.running.count).toBe(0);
        await generating(false);
    });
});
