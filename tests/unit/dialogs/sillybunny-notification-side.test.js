/**
 * @jest-environment jsdom
 */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { asExtension } from '../../support/util/notification-model.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// What is going on now: a row is drawn from the live card of each piece of running work, and the open chat has a card.
let openChat = null;
let chatChanged;
const showOpenChat = jest.fn();
const openShellTarget = jest.fn();
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
jest.unstable_mockModule('../../../public/scripts/sillybunny-open-chat.js', () => ({ followOpenChat: (listener) => { chatChanged = listener; }, readOpenChat: () => openChat, showOpenChat }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-notification-picture.js', () => ({ createPicture: from => Object.assign(document.createElement('span'), { className: 'sb-notification-picture', title: JSON.stringify(from) }) }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-home/shell-targets.js', () => ({ openShellTarget }));

const harness = useToastrHarness();
const { advance, finishAnimations } = harness;
const runs = { timeOut: 0, extendedTimeOut: 0, escapeHtml: false };
let createNotificationSide;
let toastr;
let store;
let side;
let close;

beforeAll(async () => {
    ({ createNotificationSide } = await import('../../../public/scripts/sillybunny-notification-side.js'));
});

beforeEach(() => {
    jest.clearAllMocks();
    openChat = null;
    toastr = harness.toastr;
    store = harness.toastQueue.notificationStore;
    store.setDoNotDisturb(true);
    close = jest.fn();
    side = createNotificationSide({ store, close, motion: { height: () => 0, arrive() {}, leave: (_rows, _from, remove) => remove(), fold() {}, changed() {} } });
    side.start();
});

const settle = () => advance(50);
/** Title, details, how far it is, and the controls of each row. */
const rows = () => [...side.rows.children].map(row => [
    row.querySelector('.sb-running-task__title').textContent,
    row.querySelector('.sb-running-task__state > span:last-child').textContent,
    row.querySelector('[role="progressbar"]:not(.sb-spinner)')?.getAttribute('aria-valuenow') ?? (row.querySelector('.sb-spinner') ? 'spinner' : null),
    [...row.querySelectorAll('button')].map(button => button.textContent || button.title),
]);

describe('a row of running work', () => {
    test.each([
        ['a title and a text', () => toastr.info('Generating an image...', 'Image Generation', runs), ['Image Generation', 'Generating an image…', 'spinner', []]],
        ['a text alone', () => toastr.info('<div>Refining prompt…</div><div>More</div>', '', runs), ['Refining prompt…', '', 'spinner', []]],
        ['lines of which the first one says what happens', () => toastr.info('<div>Running rewrite…</div><div>Order 100 | Model: kimi</div>', 'Prose Polisher', runs), ['Prose Polisher', 'Running rewrite…', 'spinner', []]],
        ['how far it is', () => toastr.info('13/40 (33%)', 'Reading a file', runs), ['Reading a file', '13/40 (33%)', '33', []]],
        ['a button with words of its own', () => toastr.info('<div>Writing</div><button type="button">Skip Changes</button>', 'Agent', runs), ['Agent', 'Writing', 'spinner', ['Skip Changes']]],
        ['a stop sign, for which it has the word', () => toastr.info('Working <i class="fa-solid fa-stop-circle menu_button" title="Abort"></i>', 'Loader', runs), ['Loader', 'Working', 'spinner', ['Stop']]],
        ['another sign, which keeps its name', () => toastr.info('Working <button type="button" title="Pause"><i class="fa-solid fa-pause"></i></button>', 'Player', runs), ['Player', 'Working', 'spinner', ['Pause']]],
        ['a button and Dismiss, for work whose end nobody knows', () => toastr.info('Working <button type="button">Stop</button>', 'My script', { ...runs, canDismiss: true }), ['My script', 'Working', 'spinner', ['Stop', 'Dismiss']]],
        ['nothing to press, from an extension', () => asExtension(toastr, 'info', 'Reading', 'Timelines', runs), ['Timelines', 'Reading', 'spinner', ['Dismiss']]],
    ])('shows %s', async (_name, start, row) => {
        start();
        await settle();
        expect(rows()).toEqual([row]);
        expect(side.work.querySelector('.sb-running-work__idle').hidden).toBe(true);
    });

    test('follows its card, keeps its elements, and presses what its card has', async () => {
        const stop = jest.fn();
        const $card = toastr.info('<div>One</div><button type="button">Stop</button>', 'Work', runs);
        $card.find('.toast-message button').on('click', stop);
        await settle();
        const [row] = side.rows.children;
        const button = row.querySelector('button');
        $card.find('.toast-message div').first().text('Two');
        $card.attr('data-sb-progress', 0.5);
        await settle();
        expect(rows()).toEqual([['Work', 'Two', '50', ['Stop']]]);
        expect([side.rows.children[0], row.querySelector('button')]).toEqual([row, button]);
        button.click();
        expect(stop).toHaveBeenCalledTimes(1);
        toastr.clear($card);
        await settle();
        expect(rows()).toEqual([]);
        expect(side.work.querySelector('.sb-running-work__idle').hidden).toBe(false);
    });

    test('stands where its work started, and goes with Dismiss of an extension\'s card', async () => {
        toastr.info('A', 'First', runs);
        asExtension(toastr, 'info', 'B', 'Second', runs);
        toastr.info('C', 'Third', runs);
        await settle();
        expect(rows().map(([title]) => title)).toEqual(['First', 'Second', 'Third']);
        side.rows.children[1].querySelector('button').click();
        await finishAnimations();
        await settle();
        expect(rows().map(([title]) => title)).toEqual(['First', 'Third']);
    });

    test('has the action of its work: a message closes the centre itself, and a source has it closed', async () => {
        const onclick = jest.fn();
        harness.toastQueue.addWork(Object.assign(document.createElement('div'), { className: 'toast', innerHTML: '<div class="toast-title">Maren</div>' }), { isMedia: true, onclick });
        await settle();
        expect(rows()).toEqual([['Maren', '', null, []]]);
        expect(side.rows.children[0].classList.contains('interactable')).toBe(true);
        side.rows.children[0].click();
        expect([close, onclick].map(({ mock }) => mock.calls.length)).toEqual([1, 1]);
    });
});

describe('below the list', () => {
    const head = () => [side.head.localName, side.head.getAttribute('aria-expanded'), side.head.textContent, side.rows.hidden];

    test('nothing stands for "nothing runs", one task has its row, and two fold into the heading until a press', async () => {
        side.setStacked(true);
        expect([side.element.hidden, side.work.hidden]).toEqual([true, true]);
        const $first = toastr.info('A', 'First', runs).attr('data-sb-progress', 0.2);
        await settle();
        expect(side.element.hidden).toBe(false);
        expect(head()).toEqual(['div', null, 'In Progress', false]);
        toastr.info('B', 'Second', runs).attr('data-sb-progress', 0.6);
        await settle();
        expect(head()).toEqual(['button', 'false', 'In Progress2', true]);
        expect(side.items).toEqual([]);
        // One sign for both: how far they are together.
        expect(side.head.querySelector('.sb-running-work__sign').style.getPropertyValue('--sb-work-share')).toBe('40%');
        side.head.click();
        expect(head()).toEqual(['button', 'true', 'In Progress2', false]);
        expect(side.items).toHaveLength(2);
        toastr.clear($first);
        await settle();
        expect(head()).toEqual(['div', null, 'In Progress', false]);
    });

    test('has the spinner as its sign when one of the tasks does not say how far it is', async () => {
        side.setStacked(true);
        toastr.info('A', 'First', runs).attr('data-sb-progress', 0.2);
        toastr.info('B', 'Second', runs);
        await settle();
        expect(side.head.querySelector('.sb-spinner')).not.toBeNull();
    });

    test('is never folded beside the list', async () => {
        ['A', 'B', 'C'].forEach(name => toastr.info(name, name, runs));
        await settle();
        expect(head()).toEqual(['div', null, 'In Progress', false]);
    });
});

describe('the card of the open chat', () => {
    const chat = { name: 'Maren Holt', from: { avatar: 'maren.png' }, persona: 'Robin', model: 'anthropic/claude-sonnet-5.6', connection: 'online', isCovered: false };
    const card = () => ({
        text: [...side.chat.querySelectorAll('.sb-running-task__title, .sb-notification-chat__state > span:not([hidden])')].map(node => node.textContent),
        model: side.chat.querySelector('.sb-notification-chat__state > span:last-child').title,
        buttons: [...side.chat.querySelectorAll('button:not([hidden])')].map(button => button.lastElementChild ? 'back' : button.textContent),
    });
    const show = (state) => {
        openChat = state && { ...chat, ...state };
        chatChanged();
        return settle();
    };

    test.each([
        ['says who, as whom and with which model, whose whole name is its tooltip', {}, { text: ['Maren Holt', 'As Robin', 'claude-sonnet-5.6'], model: 'anthropic/claude-sonnet-5.6', buttons: [] }],
        ['says what is wrong with the connection, with Connect', { connection: 'offline', model: '' }, { text: ['Maren Holt', 'As Robin', 'Not connected'], model: '', buttons: ['Connect'] }],
        ['says that the connection is being made', { connection: 'connecting' }, { text: ['Maren Holt', 'As Robin', 'Connecting'], model: '', buttons: [] }],
        ['is a button while a page lies over the chat', { isCovered: true }, { text: ['Maren Holt', 'As Robin', 'claude-sonnet-5.6'], model: 'anthropic/claude-sonnet-5.6', buttons: ['back'] }],
        ['leaves out a model that nobody knows', { model: '' }, { text: ['Maren Holt', 'As Robin'], model: '', buttons: [] }],
    ])('%s', async (_name, state, expected) => {
        await show(state);
        expect(card()).toEqual(expected);
        expect(side.items.includes(side.chat)).toBe(expected.buttons.length > 0);
    });

    test('returns to the chat, and Connect opens Connections, each after the centre has closed', async () => {
        await show({ isCovered: true, connection: 'offline' });
        const [back, connect] = side.chat.querySelectorAll('button');
        back.querySelector('.sb-running-task__title').click();
        expect([close.mock.calls.length, showOpenChat.mock.calls.length, openShellTarget.mock.calls.length]).toEqual([1, 1, 0]);
        connect.click();
        expect(openShellTarget).toHaveBeenCalledWith('connections');
        expect(showOpenChat).toHaveBeenCalledTimes(1);
    });

    test('is not there without a chat, and below the list only while a page lies over the chat', async () => {
        expect(side.chat.hidden).toBe(true);
        await show({});
        expect(side.chat.hidden).toBe(false);
        side.setStacked(true);
        expect(side.chat.hidden).toBe(true);
        await show({ isCovered: true });
        expect(side.chat.hidden).toBe(false);
        await show(null);
        expect(side.chat.hidden).toBe(true);
    });

    test('changes its picture with the chat only', async () => {
        await show({});
        const picture = () => side.chat.querySelector('.sb-notification-picture');
        const first = picture();
        await show({ isCovered: true });
        expect(picture()).toBe(first);
        await show({ from: { group: '7' }, name: 'The Harbour' });
        expect(picture()).not.toBe(first);
        expect(side.chat.querySelectorAll('.sb-notification-picture')).toHaveLength(1);
    });
});
