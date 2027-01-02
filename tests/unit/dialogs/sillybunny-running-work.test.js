/**
 * @jest-environment jsdom
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readCaller } from '../../../public/scripts/sillybunny-toast-form.js';
import { asExtension, callFrom } from '../../support/util/notification-model.js';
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
const view = () => ({ arrive: record => store.placeInOrder(record), leave: (element, remove) => remove(), close: jest.fn() });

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

    test('takes its turn though it has a button, which would bring another toast to the front', () => {
        const $first = toastr.info('First');
        const $work = toastr.info('Working <button type="button">Stop</button>', '', { ...runs, escapeHtml: false });
        expect([$first, $work].map(shown)).toEqual([true, false]);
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
        store.setDoNotDisturb(false);
        store.setDoNotDisturb(true);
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

describe('an info message with a timeOut of 0 and a field', () => {
    test.each([
        ['a text', '<input>', true],
        ['a choice', '<select><option>One</option></select>', true],
        ['a longer text', '<textarea></textarea>', true],
        ['an editable text', '<div contenteditable="true">Name</div>', true],
        ['a value that the user does not see', '<input type="hidden">', false],
        ['a button that is written as an input', '<input type="button" value="Stop">', false],
        ['a text that is not editable', '<div contenteditable="false">Name</div>', false],
    ])('asks for %s: %s', async (name, field, asks) => {
        const $toast = asExtension(toastr, 'info', `Name it ${field}`, 'Memory', { ...runs, escapeHtml: false });
        await letGo(60_000);
        expect([shown($toast), isRunning($toast)]).toEqual([asks, !asks]);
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
        const options = { escapeHtml: false, onHidden };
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

    test('is Dismiss for a third-party extension, which hears of it, and what it does then has no effect', async () => {
        const onHidden = jest.fn();
        const $card = asExtension(toastr, 'info', 'Working', 'Work', { ...runs, onHidden });
        await letGo();
        expect(dismiss($card).hidden).toBe(false);
        dismiss($card).click();
        await finishAnimations();
        expect(isGone($card)).toBe(true);
        expect(store.running.count).toBe(0);
        expect(onHidden).toHaveBeenCalledTimes(1);
        expect(() => toastr.clear($card)).not.toThrow();
    });

    test('is Dismiss for a caller that the browser does not name, and not for a bundled extension', async () => {
        const { stackTraceLimit } = Error;
        // WebKit leaves out a caller whose call is the last thing that it does.
        Error.stackTraceLimit = 1;
        const $unknown = work('Unknown');
        Error.stackTraceLimit = stackTraceLimit;
        const $bundled = callFrom('vectors')(toastr, 'info', 'Working', 'Bundled', runs);
        store.setDoNotDisturb(true);
        await letGo();
        expect([$unknown, $bundled].map($card => dismiss($card).hidden)).toEqual([false, true]);
        expect(store.works.map(({ from }) => from)).toEqual([{ extension: 'vectors' }, null]);
    });

    test('is not a press on its card, which can have an action of its own', async () => {
        const onclick = jest.fn();
        const $card = work('Vectorizing', { onclick });
        await letGo();
        $card.trigger('click');
        await advance(1000);
        expect(onclick).toHaveBeenCalledTimes(1);
        expect(isRunning($card)).toBe(true);
    });

    test('takes it from the ring at once, and the open list hears of entries only', async () => {
        const $banner = work('Banner');
        toastr.clear($banner);
        expect(store.running.count).toBe(0);
        const $first = work('First');
        const leave = jest.fn((element, remove) => remove());
        store.open({ ...view(), leave });
        toastr.clear($first);
        expect(leave).not.toHaveBeenCalled();
        expect(isGone($first)).toBe(true);
    });

    test('is Dismiss when its call says that nobody knows whether it ends', async () => {
        const $card = work('Loader', { canDismiss: true });
        await letGo();
        expect(dismiss($card).hidden).toBe(false);
    });

    test.each(['Work', ''])('is only its Stop or its caller for work of the app, whose card in the centre has no Dismiss: titled %p', async (title) => {
        const stop = jest.fn();
        const $card = toastr.info('Working <button type="button" class="stop">Stop</button>', title, { ...runs, escapeHtml: false });
        $card.find('.stop').on('click', stop);
        expect(dismiss($card).hidden).toBe(false);
        await letGo(5000);
        expect(dismiss($card).hidden).toBe(true);
        $card.find('.stop').trigger('click');
        await advance(0);
        expect(stop).toHaveBeenCalledTimes(1);
        // The work goes on until its caller says that it is over.
        expect(isRunning($card)).toBe(true);
    });

    test.each([['on screen', 0], ['in the centre', 5000]])('comes with the button of an extension\'s toast, as with any toast: %s', async (_place, ms) => {
        const $toast = asExtension(toastr, 'info', 'Removed <button type="button">Undo</button>', '', { ...runs, escapeHtml: false });
        await letGo(ms);
        $toast.find('.toast-message button').trigger('click');
        await advance(0);
        await finishAnimations();
        expect(isGone($toast)).toBe(true);
    });

    test('that its caller has said is not taken back by a Dismiss while the banner leaves', async () => {
        const $card = work();
        await advance(1000);
        toastr.clear($card);
        dismiss($card).click();
        await finishAnimations();
        expect(isGone($card)).toBe(true);
        expect(store.running.count).toBe(0);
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

describe('who calls', () => {
    const at = (...paths) => ['Error', ...paths.map(path => `    at call (https://my.home:8000/${path}:10:5)`)].join('\n');

    test.each([
        ['the app', at('scripts/sillybunny-toast-motion.js', 'scripts/backgrounds.js'), null],
        ['the bundle', at('chunks/app-1a2b.js', 'chunks/app-1a2b.js'), null],
        ['a bundled extension', at('chunks/app-1a2b.js', 'frontend-assets/scripts/extensions/vectors/index-0a1b2c.js'), 'vectors'],
        ['the app through a file that all extensions share', at('scripts/sillybunny-toast-motion.js', 'scripts/extensions/shared.js'), null],
        ['an extension', at('chunks/app-1a2b.js', 'scripts/extensions/third-party/Some%20Extension/src/index.js'), 'third-party/Some Extension'],
        ['an extension through the app\'s loader', at('chunks/a.js', 'scripts/action-loader.js', 'scripts/extensions/third-party/ST-Tool/index.js'), 'third-party/ST-Tool'],
        ['an extension in WebKit\'s words', 'info@https://my.home/chunks/a.js:1:2\nrun@https://my.home/scripts/extensions/third-party/ST-Tool/index.js:3:4', 'third-party/ST-Tool'],
        ['nobody that the browser names', at('scripts/sillybunny-toast-motion.js'), undefined],
        ['a browser without a stack', undefined, undefined],
    ])('%s', (name, stack, caller) => {
        expect(readCaller(stack)).toBe(caller);
    });
});

describe('who or what a message is about', () => {
    const about = () => store.entries.map(({ entry }) => entry.from);

    test('is what its call says, or the extension that calls, or nothing', () => {
        toastr.error('One', 'Persona', { from: { persona: 'ada.png' } });
        asExtension(toastr, 'error', 'Two', 'Extension');
        asExtension(toastr, 'error', 'Three', 'Extension with a source', { from: { page: 'connections' } });
        toastr.error('Four', 'Nothing');
        store.open({ arrive() {}, leave: (_card, remove) => remove(), close() {} });
        expect(about()).toEqual([null, { page: 'connections' }, { extension: 'third-party/Some-Extension' }, { persona: 'ada.png' }]);
        store.close();
    });

    test('is known for running work too', () => {
        work('Reading', { from: { extension: 'vectors' } });
        expect(store.works.map(({ from }) => from)).toEqual([{ extension: 'vectors' }]);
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
        // A title never says how far it is.
        const $card = toastr.info(text || 'x', '1/2', runs);
        if (number !== undefined) $card.attr('data-sb-progress', number);
        expect(store.running).toEqual({ count: 1, share });
    });
});
