/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { loadTypingModule } from '../../support/util/conversation-typing-module.js';
import { createNotificationModel, randomSequence, trackObservers } from '../../support/util/notification-model.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// Random sequences against the real queue, the real store and the real list. The suite runs a small, fixed set. For a long run:
//   SB_NOTIFICATION_SEEDS=1000:3000 npm run test:unit -- unit/dialogs/sillybunny-notification-model.test.js
// A failure prints its seed and the shortest sequence that breaks the rule. Put that sequence into FOUND with the fix. The variables
// SB_NOTIFICATION_STEPS, SB_NOTIFICATION_STOP and SB_NOTIFICATION_IGNORE set the length, how many failures it shows, and the rules it leaves out.
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
jest.unstable_mockModule('../../../public/scripts/sillybunny-open-chat.js', () => ({ followChatCover() {}, followOpenChat() {}, isChatCovered: () => false, isShownInConversation: () => false, readOpenChat: () => null, showOpenChat() {} }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-notification-picture.js', () => ({ createPicture: () => document.createElement('span'), getExtensionName: () => '' }));

// What the card of a reply reads of the app.
const listeners = new Map();
let isGenerating = false;
const composer = Object.assign(document.createElement('form'), { id: 'send_form' });
const event_types = { GENERATION_STARTED: 'started', GENERATION_ENDED: 'ended', GENERATION_STOPPED: 'stopped', GROUP_WRAPPER_FINISHED: 'round-over', CHAT_CHANGED: 'chat' };
jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: [], event_types, eventSource: { on: (event, listener) => listeners.set(event, listener) },
    isGenerating: () => isGenerating, name1: 'User', name2: 'Nova', stopGeneration() {}, this_chid: undefined,
}));
jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({ user_avatar: 'user.png' }));

const [FIRST, LAST] = (process.env.SB_NOTIFICATION_SEEDS ?? '1:120').split(':').map(Number);
const LENGTH = Number(process.env.SB_NOTIFICATION_STEPS ?? 25);
const IGNORE = (process.env.SB_NOTIFICATION_IGNORE ?? '').split(';').filter(Boolean);
const STOP_AT = Number(process.env.SB_NOTIFICATION_STOP ?? 3);

/** Sequences that broke a rule once, by what was wrong. */
const FOUND = {
    'a held banner that a newer message replaced stayed for good': [
        { do: 'raise', type: 'error', text: 'same', timeOut: 0, about: 'x' }, { do: 'wait', ms: 1000 }, { do: 'hover', card: 0 }, { do: 'wait', ms: 1000 },
        { do: 'raise', type: 'error', text: 'other', timeOut: 0, about: 'x' }, { do: 'unhover' }, { do: 'wait', ms: 5000 },
    ],
    'the message that came again was answered with a card that a newer one had replaced': [
        { do: 'raise', type: 'error', text: 'same', title: 'Title', about: 'x' }, { do: 'wait', ms: 1000 }, { do: 'hover', card: 0 }, { do: 'wait', ms: 1000 },
        { do: 'raise', type: 'error', text: 'other', title: 'Title', about: 'x' }, { do: 'raise', type: 'error', text: 'same', title: 'Title', about: 'x' },
        { do: 'unhover' }, { do: 'wait', ms: 5000 },
    ],
    'a banner that was repeated held back a critical message for good': [
        { do: 'raise', type: 'error', text: 'same', title: 'Title' }, { do: 'raise', type: 'error', text: 'other', timeOut: 0 },
        ...Array.from({ length: 5 }, () => [{ do: 'wait', ms: 3000 }, { do: 'raise', type: 'error', text: 'same', title: 'Title' }]).flat(),
    ],
    'preventDuplicates refused a critical message that was over': [
        { do: 'raise', type: 'error', text: 'same', timeOut: 0, preventDuplicates: true }, { do: 'raise', type: 'success', text: 'other' }, { do: 'wait', ms: 300 },
        { do: 'dismiss', card: 1 }, { do: 'wait', ms: 9000 }, { do: 'raise', type: 'error', text: 'same', timeOut: 0, preventDuplicates: true },
    ],
    'two messages with a link were one': [
        { do: 'raise', type: 'warning', text: 'same', title: 'Title', control: 'link' }, { do: 'raise', type: 'warning', text: 'same', title: 'Title', control: 'link' },
    ],
    'a caller that waits for its message never heard of its end': [
        { do: 'raise', type: 'warning', text: 'same', title: 'Title', callbacks: 'hidden' }, { do: 'raise', type: 'warning', text: 'same', title: 'Title', callbacks: 'hidden' },
    ],
    'a listener that raises a message turned the queue off': [{ do: 'listener', does: 'raises' }, { do: 'raise', type: 'error', text: 'same' }],
    'clear() of a card with the focus took every message away': [
        { do: 'raise', type: 'error', text: 'same', timeOut: 0 }, { do: 'raise', type: 'success', text: 'other', timeOut: 60_000 }, { do: 'wait', ms: 300 },
        { do: 'focus', card: 1 }, { do: 'clear', card: 1 },
    ],
    'a toast for work that goes on left after a hover': [
        { do: 'raise', type: 'info', text: 'same', timeOut: 0 }, { do: 'wait', ms: 1000 }, { do: 'hover', card: 0 }, { do: 'wait', ms: 1000 }, { do: 'unhover' }, { do: 'wait', ms: 9000 },
    ],
    'onShown ran after onHidden': [
        { do: 'raise', type: 'error', text: 'same', title: 'Title', callbacks: 'count' }, { do: 'detach', card: 0 }, { do: 'wait', ms: 1000 },
    ],
    'a banner that was gone kept its timer': [{ do: 'raise', type: 'error', text: 'same', title: 'Title', timeOut: 60_000 }, { do: 'detach', card: 0 }],
    'a toast that its caller had removed kept its timer': [{ do: 'raise', type: 'success', text: 'same', timeOut: 60_000 }, { do: 'detach', card: 0 }],
    'an entry of the list was invisible': [
        { do: 'raise', type: 'error', text: 'same', title: 'Title' }, { do: 'wait', ms: 4000 }, { do: 'cancelMotion', card: 0 }, { do: 'wait', ms: 300 },
    ],
    'a button that came after the call went with its banner': [{ do: 'raise', type: 'info', text: 'same', blocks: true, late: 'card' }],
    'two messages about nothing were one': [
        { do: 'raise', type: 'error', text: 'same', timeOut: 0, about: 'odd:object' }, { do: 'raise', type: 'error', text: 'other', timeOut: 0, about: 'odd:object' },
    ],
    'an entry that came as the list closed had no dot': [{ do: 'open' }, { do: 'raise', type: 'error', text: 'same', timeOut: 0 }, { do: 'close' }],
    'Home went to an entry on its way out, and the focus with it': [
        { do: 'raise', type: 'error', text: 'same', title: 'Title' }, { do: 'raise', type: 'error', text: 'other', title: 'Title' }, { do: 'open' }, { do: 'wait', ms: 300 },
        { do: 'key', key: 'Delete' }, { do: 'key', key: 'Home' }, { do: 'wait', ms: 300 },
    ],
    'the list opened with the focus on an entry that was not drawn yet': [
        { do: 'open' }, { do: 'raise', type: 'error', text: 'same', timeOut: 0 }, { do: 'wait', ms: 5000 },
    ],
    'a list that opened again as it closed had the focus on one entry and its place on another': [
        { do: 'raise', type: 'error', text: 'same', title: 'Title' }, { do: 'open' }, { do: 'raise', type: 'success', text: 'same', blocks: true },
        { do: 'raise', type: 'success', text: 'same' }, { do: 'click', card: 1 }, { do: 'raise', type: 'error', text: 'same' }, { do: 'raise', type: 'error', text: 'other' },
        { do: 'close' }, { do: 'open' }, { do: 'wait', ms: 3000 }, { do: 'detach', card: 4 }, { do: 'wait', ms: 9000 },
    ],
    'a banner under a finger left once the focus had gone from it': [
        { do: 'raise', type: 'error', text: 'same', onclick: true }, { do: 'touch', card: 0 }, { do: 'focus', card: 0 }, { do: 'blur' }, { do: 'wait', ms: 9000 },
    ],
    'a replaced banner stayed once a dialog had taken the focus from it': [
        { do: 'raise', type: 'error', text: 'other', timeOut: 60_000, about: 'x' }, { do: 'focus', card: 0 }, { do: 'raise', type: 'error', text: 'same', about: 'x' },
        { do: 'dialog', open: true }, { do: 'wait', ms: 300 },
    ],
    'the caller got a card back that had its button already': [
        { do: 'raise', type: 'error', text: 'same', about: 'x', late: 'message' }, { do: 'raise', type: 'error', text: 'same', about: 'x' },
    ],
    'the last task ended as the window grew, and the focus went to the page': [
        { do: 'width', columns: false }, { do: 'raise', type: 'info', text: 'same', timeOut: 0 }, { do: 'open' }, { do: 'wait', ms: 9000 }, { do: 'removeAll' },
        { do: 'width', columns: true }, { do: 'wait', ms: 3000 },
    ],
    'a second task folded the first one with the focus in it': [
        { do: 'width', columns: false }, { do: 'raise', type: 'info', text: 'same', timeOut: 0 }, { do: 'open' }, { do: 'wait', ms: 9000 },
        { do: 'raise', type: 'info', text: 'other', timeOut: 0 }, { do: 'wait', ms: 3000 },
    ],
    'a replaced toast came back once a message of high priority had pushed it aside': [
        { do: 'raise', type: 'error', text: 'same' }, { do: 'hover', card: 0 }, { do: 'raise', type: 'error', text: 'same', timeOut: 0 },
        { do: 'raise', type: 'info', text: 'same', priority: 'high' },
    ],
    'the reply lost its card to an agent before it': [
        { do: 'reply', does: 'start' }, { do: 'reply', does: 'agent' }, { do: 'wait', ms: 300 }, { do: 'reply', does: 'agentEnd' }, { do: 'wait', ms: 300 },
    ],
    'the reply lost its card to a quiet prompt inside it': [{ do: 'reply', does: 'start' }, { do: 'reply', does: 'quiet' }, { do: 'wait', ms: 300 }],
    'the first of two messages of one character to end took the card of both': [
        { do: 'typing', who: 'Maren' }, { do: 'typing', who: 'Maren' }, { do: 'typing', who: 'Maren', ends: 0 }, { do: 'wait', ms: 300 },
    ],
    'a character had its card for good after three messages': [
        { do: 'typing', who: 'Maren' }, { do: 'typing', who: 'Maren' }, { do: 'typing', who: 'Ada' }, { do: 'typing', ends: 0 }, { do: 'typing', ends: 0 }, { do: 'typing', ends: 0 }, { do: 'wait', ms: 300 },
    ],
    'work of an extension with a button had no Dismiss': [
        { do: 'raise', type: 'info', text: 'same', timeOut: 0, control: 'button', isForeign: true }, { do: 'open' }, { do: 'wait', ms: 300 }, { do: 'row', row: 0, last: true },
    ],
    'a question with a field left the screen, and the field with it': [{ do: 'raise', type: 'info', text: 'same', timeOut: 0, control: 'field' }, { do: 'wait', ms: 9000 }],
    'the row of a task had no place for a button beside its text': [
        { do: 'raise', type: 'info', text: 'other', timeOut: 0, late: 'card', isForeign: true }, { do: 'open' }, { do: 'row', row: 0 },
    ],
    'a held banner that a newer message replaced came back with the next load': [
        { do: 'raise', type: 'error', text: 'other', timeOut: 0, about: 'y' }, { do: 'focus', card: 0 }, { do: 'wait', ms: 1000 },
        { do: 'raise', type: 'error', text: 'other', about: 'y' }, { do: 'wait', ms: 5000 }, { do: 'load' },
    ],
    'an entry that got its button after the call gave its place to a message with its words, after a load': [
        { do: 'raise', type: 'error', text: 'same', blocks: true, late: 'card' }, { do: 'load' }, { do: 'raise', type: 'error', text: 'same', blocks: true },
    ],
    'a message that came before another start of the server was kept with the ones after it': [
        { do: 'raise', type: 'error', text: 'same', control: 'field' }, { do: 'raise', type: 'info', text: 'same', blocks: true }, { do: 'restart' }, { do: 'quiet', on: true }, { do: 'wait', ms: 300 }, { do: 'load' },
    ],
};

const observers = trackObservers();
const harness = useToastrHarness();
let model;

beforeAll(async () => {
    globalThis.ResizeObserver = class {
        observe() {}

        unobserve() {}

        disconnect() {}
    };
    const { matches } = Element.prototype;
    Element.prototype.matches = function (selector) {
        return selector === ':hover' ? model.isHovered(this) : matches.call(this, selector);
    };
    // The list asks where an entry is: every entry is in view.
    Element.prototype.getBoundingClientRect = function () {
        const height = this.closest('#sb-notification-centre') ? 40 : 0;
        return { x: 0, y: 0, left: 0, top: 0, right: height, bottom: height, width: height, height };
    };
    // A swipe asks for the size of a card, and gives the card the finger.
    const sizeOf = size => ({ get() { return this.getClientRects().length > 0 ? size : 0; } });
    Object.defineProperties(HTMLElement.prototype, { offsetWidth: sizeOf(300), offsetHeight: sizeOf(40), setPointerCapture: { value() {} }, hasPointerCapture: { value: () => true } });
    document.head.insertAdjacentHTML('beforeend', '<style>.silenced { display: none !important; }</style>');
    document.body.innerHTML = '<div id="bar"><div id="anchor"><button id="title" type="button">Title</button></div></div>';
    document.body.append(composer);
    const { createNotificationCentre } = await import('../../../public/scripts/sillybunny-notification-centre.js');
    const [trigger, anchor, bar] = ['title', 'anchor', 'bar'].map(id => document.getElementById(id));
    const { withTypingParticipant } = await loadTypingModule();
    (await import('../../../public/scripts/sillybunny-running-work.js')).followReplies('normal');
    model = createNotificationModel({
        harness, centre: createNotificationCentre({ trigger, anchor, bar }), observers, ignore: IGNORE,
        app: {
            emit: (event, ...details) => listeners.get(event)(...details),
            setGenerating: (is) => { isGenerating = is; },
            setStop: is => composer.classList.toggle('sb-generating-controls', is),
        },
        write: (name) => {
            const { promise, resolve } = Promise.withResolvers();
            const message = withTypingParticipant({ avatar: `${name}.png`, name }, () => promise);
            return () => {
                resolve();
                return message;
            };
        },
        // The same import again comes after the ones before it.
        told: () => import('../../../public/scripts/sillybunny-running-work.js').then(() => {}),
    });
});

beforeEach(() => {
    // The harness empties the page for each test.
    document.body.append(composer);
    window.reportError = globalThis.reportError = error => model.noteError(error.message);
    window.addEventListener('error', ({ message }) => model.noteError(message));
    harness.toastr.subscribe(response => model.listen(response));
});

const print = sequence => sequence.map(step => `  ${JSON.stringify(step)},`).join('\n');

test(`every rule of a message holds in ${LAST - FIRST + 1} random sequences`, async () => {
    const failures = [];
    for (let seed = FIRST; seed <= LAST && failures.length < STOP_AT; seed += 1) {
        const sequence = randomSequence(seed, LENGTH);
        if (await model.run(sequence)) {
            const shortest = await model.shrink(sequence);
            failures.push(`seed ${seed}: ${await model.run(shortest)}\n${print(shortest)}`);
        }
    }
    expect(failures.join('\n\n')).toBe('');
}, 3_600_000);

test.each(Object.entries(FOUND))('it does not happen again that %s', async (name, sequence) => {
    expect(await model.run(sequence)).toBeNull();
});
