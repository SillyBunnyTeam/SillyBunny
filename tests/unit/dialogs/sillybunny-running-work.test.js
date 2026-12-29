/**
 * @jest-environment jsdom
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readShare } from '../../../public/scripts/sillybunny-toast-notification.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// An info message with a timeOut of 0 stands for work that its caller ends. Its banner leaves as any other, and its card stays in the
// notification centre, apart from the list, for as long as the work runs.
const harness = useToastrHarness();
const { advance, finishAnimations, flush, shown } = harness;

let toastr;
let store;

beforeEach(() => {
    toastr = harness.toastr;
    store = harness.toastQueue.notificationStore;
});

const runs = { timeOut: 0, extendedTimeOut: 0 };
const work = (name = 'Vectorizing', options = {}) => toastr.info(`${name} the file`, name, { ...runs, ...options });
const pill = (options = {}) => toastr.info('Working…', '', { ...runs, ...options });
const isRunning = $toast => store.isRunning($toast[0]);
const isGone = $toast => !$toast[0].isConnected;
const dismiss = $toast => $toast.children('.toast-close-button')[0];
const view = () => ({ arrive: record => store.placeInOrder(record), start: jest.fn(), leave: (element, remove) => remove(), close: jest.fn() });

async function letGo(ms = 4000) {
    await advance(ms);
    await finishAnimations();
}

function openDialog() {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('data-sb-modal', '');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    return dialog;
}

describe('the banner of running work', () => {
    test('leaves after the time that any other has, and its card stays in the centre, not in the list', async () => {
        const $card = work();
        expect(shown($card)).toBe(true);
        await advance(3999);
        expect($card.hasClass('sb-toast-leaving')).toBe(false);
        await advance(1);
        await finishAnimations();
        expect(isRunning($card)).toBe(true);
        expect(store.workshop.contains($card[0])).toBe(true);
        expect(store.list.contains($card[0])).toBe(false);
        expect(store.entries).toEqual([]);
        expect(store.indicator).toBe('none');
    });

    test('is a toast for a short text, which does the same', async () => {
        const $toast = pill();
        expect(harness.inOverlay($toast)).toBe(true);
        await letGo(5000);
        expect(isRunning($toast)).toBe(true);
    });

    test('goes with Dismiss, and the work goes on without a word to its caller', async () => {
        const onHidden = jest.fn();
        const $card = work('Vectorizing', { onHidden });
        dismiss($card).click();
        await finishAnimations();
        expect(isRunning($card)).toBe(true);
        expect(onHidden).not.toHaveBeenCalled();
    });

    test('takes its turn, and does not hold back the message behind it', async () => {
        const [$first, $second] = [work('First'), work('Second')];
        const $failure = toastr.error('Not saved', 'Failure');
        expect([$first, $second, $failure].map(shown)).toEqual([true, false, false]);
        await letGo();
        expect(shown($second)).toBe(true);
        await letGo();
        expect(shown($failure)).toBe(true);
    });

    test('does not come while the list is open, under Do Not Disturb or behind a full queue, and the work is in the centre at once', () => {
        store.setDoNotDisturb(true);
        expect([work(), pill()].map(isRunning)).toEqual([true, true]);
        store.setDoNotDisturb(false);
        store.open(view());
        expect([work(), pill()].map(isRunning)).toEqual([true, true]);
        store.close();
        ['A', 'B', 'C'].forEach(name => toastr.error(name, name));
        expect(isRunning(work())).toBe(true);
    });

    test('goes to the centre when the list opens and when Do Not Disturb comes on', () => {
        const $first = work();
        store.setDoNotDisturb(true);
        expect($first.hasClass('sb-toast-leaving')).toBe(true);
        store.setDoNotDisturb(false);
        const $second = work('Second');
        store.open(view());
        expect([$first, $second].map(isRunning)).toEqual([true, true]);
    });

    test('stays while a dialog covers the title for work that starts in one, also under Do Not Disturb, and leaves after it', async () => {
        const dialog = openDialog();
        store.setDoNotDisturb(true);
        const [$first, $second] = [work(), work('Second')];
        await letGo(30_000);
        expect([$first, $second].map(shown)).toEqual([true, true]);
        dialog.setAttribute('closing', '');
        await letGo(5000);
        expect([$first, $second].map(isRunning)).toEqual([true, true]);
        dialog.remove();
    });

    test('stays when its call says so, because it asks something or covers the page', async () => {
        const $question = work('Unsaved changes', { stays: true });
        await letGo(60_000);
        expect(shown($question)).toBe(true);
        expect(store.running.count).toBe(0);
        store.setDoNotDisturb(true);
        store.open(view());
        expect($question[0].closest('#toast-container')).not.toBeNull();
    });
});

describe('the end of running work', () => {
    const ENDS = {
        'clear()': $card => toastr.clear($card),
        'clear() with force': $card => toastr.clear($card, { force: true }),
        'remove()': $card => toastr.remove($card),
        'clear() without a card': () => toastr.clear(),
        'remove() without a card': () => toastr.remove(),
        'its own removal from the page': $card => $card.remove(),
    };
    const MOMENTS = {
        'as it is made': () => {},
        'while its banner shows': () => advance(1000),
        'while its banner has the focus': $card => dismiss($card).focus(),
        'while its banner leaves': () => advance(4000),
        'while its banner leaves after Dismiss': $card => dismiss($card).click(),
        'while it waits for its turn': async ($card, { behind }) => expect(shown(behind)).toBe(false),
        'in the centre': () => letGo(),
        'in the open list, with the focus on its Stop': async ($card) => {
            await letGo();
            store.open(view());
            $card.find('button.stop')[0].focus();
        },
    };
    const CASES = Object.keys(ENDS).flatMap(end => Object.keys(MOMENTS).map(moment => [end, moment]));

    test.each(CASES)('%s wins %s', async (end, moment) => {
        const onHidden = jest.fn();
        const options = { escapeHtml: false, hasStop: true, onHidden };
        const waits = moment === 'while it waits for its turn';
        const $first = waits ? toastr.error('First', 'First') : null;
        const $card = toastr.info('Working <button type="button" class="stop">Stop</button>', 'Work', { ...runs, ...options });
        await MOMENTS[moment]($card, { behind: waits ? $card : $first });
        ENDS[end]($card);
        await flush();
        await finishAnimations();
        expect(isGone($card)).toBe(true);
        expect(store.running).toEqual({ count: 0, share: null });
        // As in toastr, a caller that takes its own message away does not hear of it.
        expect(onHidden).not.toHaveBeenCalled();
        await letGo(10_000);
        expect(isGone($card)).toBe(true);
    });

    test('is Dismiss of its card in the centre, which its caller hears of, and what the caller does then has no effect', async () => {
        const onHidden = jest.fn();
        const $card = work('Vectorizing', { onHidden });
        await letGo();
        expect(dismiss($card).hidden).toBe(false);
        dismiss($card).click();
        await finishAnimations();
        expect(isGone($card)).toBe(true);
        expect(store.running.count).toBe(0);
        expect(onHidden).toHaveBeenCalledTimes(1);
        expect(() => toastr.clear($card)).not.toThrow();
    });

    test('is its own Stop when it has one, which takes the place of Dismiss in the centre', async () => {
        const stop = jest.fn();
        const $card = toastr.info('Working <button type="button" class="stop">Stop</button>', 'Work', { ...runs, escapeHtml: false, hasStop: true });
        $card.find('.stop').on('click', stop);
        expect(dismiss($card).hidden).toBe(false);
        await letGo();
        expect(dismiss($card).hidden).toBe(true);
        $card.find('.stop').trigger('click');
        await advance(0);
        expect(stop).toHaveBeenCalledTimes(1);
        // The work goes on until its caller says that it is over.
        expect(isRunning($card)).toBe(true);
    });

    test('is not Clear, a full list or a message that says the same', async () => {
        const $works = [work('Same'), work('Same'), work('Other', { about: 'file:1' })];
        const $failure = toastr.error('Failed', 'Failed', { about: 'file:1' });
        store.open(view());
        for (let index = 0; index < 60; index += 1) toastr.error(`${index}`, `Failure ${index}`);
        expect($works.map(isRunning)).toEqual([true, true, true]);
        expect(store.entries).toHaveLength(50);
        store.clear();
        expect(isGone($failure)).toBe(true);
        expect($works.map(isRunning)).toEqual([true, true, true]);
    });

    test('lets the same work start again though its call has preventDuplicates', async () => {
        const once = { preventDuplicates: true };
        const $first = work('Vectorizing', once);
        await letGo();
        expect(work('Vectorizing', once)).toBeUndefined();
        toastr.clear($first);
        await finishAnimations();
        expect(isRunning(work('Vectorizing', once))).toBe(false);
        expect(store.running.count).toBe(1);
    });
});

describe('how far running work is', () => {
    test('comes from the number that the caller writes on the card, and tells who listens', async () => {
        const listener = jest.fn();
        const $card = work();
        store.subscribe(listener);
        expect(store.running).toEqual({ count: 1, share: null });
        $card.attr('data-sb-progress', 0.25);
        await flush();
        expect(store.running).toEqual({ count: 1, share: 0.25 });
        expect(listener).toHaveBeenCalledTimes(1);
        $card.find('.toast-message').text('The words change, and the number does not');
        await flush();
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test('of several is their mean, and unknown when one does not say', () => {
        const [$first, $second] = [work('First'), work('Second')];
        $first.attr('data-sb-progress', 0.5);
        expect(store.running).toEqual({ count: 2, share: null });
        $second.attr('data-sb-progress', 1);
        expect(store.running).toEqual({ count: 2, share: 0.75 });
    });

    test.each([
        ['13/40 (33%)', undefined, 13 / 40],
        ['33 %', undefined, 0.33],
        ['0 / 6', undefined, 0],
        ['Working', undefined, null],
        ['2026/12', undefined, null],
        ['7/0', undefined, null],
        ['250%', undefined, null],
        ['13/40', '0.5', 0.5],
        ['13/40', 'soon', null],
        ['', '3', 1],
        ['', '-1', 0],
    ])('is read from the text %p for a caller that says no number, and from %p for one that does: %p', (text, number, share) => {
        const card = document.createElement('div');
        card.innerHTML = '<div class="toast-title">1/2</div><div class="toast-message"></div>';
        card.lastElementChild.textContent = text;
        if (number !== undefined) card.dataset.sbProgress = number;
        expect(readShare(card)).toBe(share);
    });
});
