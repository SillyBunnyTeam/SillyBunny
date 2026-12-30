/**
 * @jest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// A message has one life: it waits, shows, leaves, is listed and is gone. These tests take it through the ways that
// cut across each other, and count what its caller hears.
const harness = useToastrHarness();
const { advance, finishAnimations, flush, inOverlay, leavingOrGone, shown } = harness;

let toastr;
let store;
let errors;

beforeEach(() => {
    toastr = harness.toastr;
    store = harness.toastQueue.notificationStore;
    errors = [];
    // jsdom has no reportError().
    window.reportError = error => errors.push(error.message);
    movePointer(700, 700);
});

afterEach(() => {
    toastr.subscribe(() => {});
    delete window.reportError;
});

const stays = { timeOut: 0, extendedTimeOut: 0 };
const notice = (type, name, options) => toastr[type](`${name} message`, name, options);
const routine = (name, options) => toastr.info('<div>One</div><div>Two</div>', name, { escapeHtml: false, ...options });
const banner = () => harness.toastQueue.getNotificationQueue().shown[0] ?? null;
const waiting = () => harness.toastQueue.getNotificationQueue().waiting;
const titles = () => store.entries.map(({ entry }) => entry.element.querySelector('.toast-title')?.textContent);
const isListed = $toast => store.isListed($toast[0]);
const dismiss = $toast => $toast.children('.toast-close-button')[0].click();
const view = () => ({ arrive: record => store.placeInOrder(record), leave: (element, remove) => remove(), close: jest.fn() });

async function letGo(ms = 4000) {
    await advance(ms);
    await finishAnimations();
}

function movePointer(clientX, clientY) {
    const event = new MouseEvent('pointermove', { bubbles: true, clientX, clientY });
    Object.defineProperty(event, 'pointerType', { value: 'mouse' });
    document.body.dispatchEvent(event);
}

/** Moves the pointer over the card, as a browser reports it. */
function hover($toast) {
    movePointer(100, 100);
    $toast[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 100, clientY: 100 }));
}

/** The pointer leaves the card and goes far away. */
function unhover($toast) {
    movePointer(100, 200);
    $toast[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 100, clientY: 200 }));
    movePointer(700, 700);
}

/** Each way that a message can end, from the call to its last moment. */
const WAYS = {
    'its time': async () => letGo(),
    'Dismiss': async ($toast) => {
        dismiss($toast);
        await finishAnimations();
    },
    'Dismiss while its time is over and it leaves': async ($toast) => {
        await advance(4000);
        dismiss($toast);
        await finishAnimations();
    },
    'Dismiss twice': async ($toast) => {
        dismiss($toast);
        dismiss($toast);
        await finishAnimations();
    },
    'Dismiss of its entry': async ($toast) => {
        await letGo();
        dismiss($toast);
        await flush();
    },
    'the list that opens while it comes in': async () => {
        store.open(view());
        await finishAnimations();
    },
    'the list that opens while it leaves': async () => {
        await advance(4000);
        store.open(view());
        await finishAnimations();
    },
    'clear() from its caller': async ($toast) => {
        toastr.clear($toast);
        await finishAnimations();
        await advance(10_000);
    },
    'clear() from its caller while it leaves': async ($toast) => {
        await advance(4000);
        toastr.clear($toast);
        await finishAnimations();
    },
    'its caller that removes the card': async ($toast) => {
        $toast.remove();
        await flush();
        await advance(10_000);
        await finishAnimations();
    },
    'its caller that removes the card while it leaves': async ($toast) => {
        await advance(4000);
        $toast.remove();
        await flush();
        await finishAnimations();
    },
    'the same message again': async () => {
        await letGo();
        notice('error', 'Failed');
        await flush();
    },
};

describe('its caller hears once', () => {
    test.each(Object.keys(WAYS))('that a banner was shown and is over, ended by %s', async (way) => {
        const heard = [];
        toastr.subscribe(({ state, toastId }) => heard.push([toastId, state]));
        const [onShown, onHidden] = [jest.fn(), jest.fn()];
        const $toast = notice('error', 'Failed', { onShown: () => onShown(), onHidden: () => onHidden() });
        await WAYS[way]($toast);
        await flush();
        // Whatever happens to the card later is not news.
        toastr.clear($toast, { force: true });
        await finishAnimations();
        await advance(10_000);
        const states = heard.filter(([id]) => id === heard[0][0]).map(([, state]) => state);
        expect({ shown: onShown.mock.calls.length, hidden: onHidden.mock.calls.length, states }).toEqual({ shown: 1, hidden: 1, states: ['visible', 'hidden'] });
    });

    test.each([
        ['under Do Not Disturb', () => store.setDoNotDisturb(true)],
        ['while the list is open', () => store.open(view())],
        ['beyond the queue', () => ['A', 'B', 'C'].forEach(name => notice('error', name))],
    ])('of a message without a banner, %s: onShown first, with the card, so that its handlers are bound', async (name, arrange) => {
        arrange();
        const heard = [];
        const onShown = jest.fn(() => heard.push('shown'));
        const $toast = notice('error', 'Failed', { onShown, onHidden: () => heard.push('hidden') });
        expect(isListed($toast)).toBe(true);
        expect(heard).toEqual([]);
        await flush();
        expect(heard).toEqual(['shown', 'hidden']);
        expect(onShown.mock.contexts[0]).toBe($toast[0]);
    });

    test('with the options as the receiver of onHidden, as toastr calls it', async () => {
        const onHidden = jest.fn();
        const mark = { onHidden, mark: 'mine' };
        store.setDoNotDisturb(true);
        notice('error', 'Listed', mark);
        await flush();
        store.setDoNotDisturb(false);
        notice('error', 'Shown', mark);
        await letGo();
        expect(onHidden.mock.contexts.map(options => options.mark)).toEqual(['mine', 'mine']);
    });

    test.each(['onShown', 'onHidden', 'onCloseClick'])('of its own message: two calls with the same words are two messages when each has its own %s', (name) => {
        const [$first, $second] = [1, 2].map(() => notice('error', 'Failed', { [name]: () => {} }));
        expect($second[0]).not.toBe($first[0]);
        store.open(view());
        expect(store.entries.map(({ entry }) => entry.element)).toEqual([$second[0], $first[0]]);
    });

    test('that it was shown before it hears of its end, when it is taken out of the page as it comes in', async () => {
        const heard = [];
        const $toast = notice('error', 'Failed', { onShown: () => heard.push('shown'), onHidden: () => heard.push('hidden') });
        $toast.remove();
        await finishAnimations();
        await advance(1000);
        expect(heard).toEqual(['shown', 'hidden']);
    });

    test('of a press on Dismiss, with the options as the receiver, as toastr calls it', () => {
        const onCloseClick = jest.fn();
        notice('error', 'Failed', { onCloseClick, mark: 'mine' }).children('.toast-close-button')[0].click();
        expect(onCloseClick.mock.contexts[0].mark).toBe('mine');
    });

    test('the published `hidden` as its banner goes into the list, with the response that was `visible`', async () => {
        const heard = [];
        toastr.subscribe(response => heard.push([response.state, response.toastId, response.endTime instanceof Date]));
        const $toast = notice('error', 'Failed');
        await letGo();
        const [[, id]] = heard;
        expect(heard).toEqual([['visible', id, false], ['hidden', id, true]]);
        dismiss($toast);
        await flush();
        expect(heard).toHaveLength(2);
    });

    test('nothing of a message that never leaves by itself, when it takes that message away, as in toastr', async () => {
        const onHidden = jest.fn();
        const $critical = notice('error', 'Lost', { ...stays, onHidden });
        toastr.clear($critical);
        await finishAnimations();
        const $progress = toastr.info('Working', '', { ...stays, onHidden });
        toastr.clear($progress);
        await finishAnimations();
        expect($critical[0].isConnected || $progress[0].isConnected).toBe(false);
        expect(onHidden).not.toHaveBeenCalled();
    });

    test('of a toast, with its time, with Dismiss and without hover handlers', async () => {
        for (const [options, end] of [
            [{}, () => advance(5000)],
            [{}, $toast => dismiss($toast)],
            [{ closeOnHover: false }, () => advance(5000)],
            [{ hideMethod: 'fadeOut', closeMethod: 'slideUp', closeClass: 'mine' }, () => advance(5000)],
            [{ hideMethod: 'fadeOut', closeMethod: 'slideUp', closeClass: 'mine' }, $toast => dismiss($toast)],
        ]) {
            const [onShown, onHidden] = [jest.fn(), jest.fn()];
            const $toast = toastr.info('Saved', '', { ...options, onShown, onHidden });
            expect(inOverlay($toast)).toBe(true);
            await end($toast);
            await finishAnimations();
            await advance(10_000);
            expect([onShown.mock.calls.length, onHidden.mock.calls.length]).toEqual([1, 1]);
        }
    });
});

describe('an error in a callback of the caller', () => {
    const fail = (name) => () => {
        throw new Error(name);
    };

    test.each([
        ['onShown', { onShown: fail('mine') }],
        ['onHidden', { onHidden: fail('mine') }],
    ])('in %s is reported, and the next banner shows', async (name, options) => {
        const $first = notice('error', 'First', options);
        await finishAnimations();
        dismiss($first);
        await finishAnimations();
        expect(errors).toEqual(['mine']);
        const $second = notice('error', 'Second');
        expect(banner()).toBe($second[0]);
    });

    test('in the listener of toastr.subscribe() leaves the message as it is', async () => {
        toastr.subscribe(fail('listener'));
        const $first = notice('error', 'First');
        const $second = notice('error', 'Second');
        await letGo();
        expect(banner()).toBe($second[0]);
        expect(titles()).toEqual(['First']);
        expect(new Set(errors)).toEqual(new Set(['listener']));
        expect($first[0].isConnected).toBe(true);
    });

    test('in onclick or onCloseClick still takes the message away', async () => {
        const $clicked = notice('error', 'Clicked', { onclick: fail('click') });
        $clicked.trigger('click');
        await advance(250);
        await finishAnimations();
        const $closed = notice('error', 'Closed', { onCloseClick: fail('close') });
        dismiss($closed);
        await finishAnimations();
        expect($clicked[0].isConnected || $closed[0].isConnected).toBe(false);
        expect(errors).toEqual(['click', 'close']);
    });
});

describe('a banner that leaves', () => {
    test('goes into the list whatever methods the call names', async () => {
        for (const options of [{ closeMethod: 'fadeOut' }, { hideMethod: 'slideUp' }, { showMethod: 'fadeIn', closeMethod: 'hide', hideMethod: 'hide', closeDuration: 10, closeEasing: 'swing' }]) {
            const $toast = notice('error', JSON.stringify(options), options);
            await letGo();
            expect(isListed($toast)).toBe(true);
            expect($toast[0].style.opacity).toBe('');
        }
    });

    test('because its caller clears it goes whatever method the call names', async () => {
        const $toast = notice('error', 'Failed', { hideMethod: 'slideUp' });
        await advance(1000);
        toastr.clear($toast);
        expect(leavingOrGone($toast)).toBe(true);
        await finishAnimations();
        expect($toast[0].isConnected).toBe(false);
    });

    test('of a routine message that a pointer saves has its time again, and does not hold back the next', async () => {
        const $toast = routine('Import finished');
        await advance(4000);
        expect(leavingOrGone($toast)).toBe(true);
        hover($toast);
        await finishAnimations();
        expect(banner()).toBe($toast[0]);
        const $next = notice('error', 'Failed');
        await advance(60_000);
        expect(leavingOrGone($toast)).toBe(false);
        unhover($toast);
        await advance(200);
        expect(leavingOrGone($toast)).toBe(true);
        await finishAnimations();
        expect($toast[0].isConnected).toBe(false);
        expect(store.has($toast[0])).toBe(false);
        expect(banner()).toBe($next[0]);
    });

    test('comes back for a finger that presses it where the pointer already was', async () => {
        movePointer(100, 100);
        const $toast = notice('error', 'Failed');
        await advance(4000);
        expect(leavingOrGone($toast)).toBe(true);
        const press = new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 });
        Object.defineProperty(press, 'pointerType', { value: 'touch' });
        $toast[0].dispatchEvent(press);
        await finishAnimations();
        expect(banner()).toBe($toast[0]);
        document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    });

    test('and that the user dismisses does not come back under the pointer', async () => {
        const $toast = notice('error', 'Failed');
        await advance(4000);
        dismiss($toast);
        hover($toast);
        await finishAnimations();
        expect($toast[0].isConnected).toBe(false);
        expect(titles()).toEqual([]);
    });

    test.each([
        ['$toast.remove()', $toast => $toast.remove()],
        ['the element\'s remove()', $toast => $toast[0].remove()],
        ['toastr.remove()', () => toastr.remove()],
    ])('and that its caller removes with %s does not come into the list, and the next one shows', async (name, remove) => {
        const $toast = notice('error', 'Failed');
        const $next = notice('error', 'Next');
        await advance(4000);
        remove($toast);
        await flush();
        await finishAnimations();
        expect($toast[0].isConnected).toBe(false);
        expect(titles()).toEqual([]);
        expect(store.has($toast[0])).toBe(false);
        const $later = notice('error', 'Later');
        expect(banner()).toBe($next[0].isConnected ? $next[0] : $later[0]);
    });

    test('and whose animation something else cancels still ends, and the next one shows', async () => {
        const $toast = notice('error', 'Failed');
        const $next = notice('error', 'Next');
        await advance(4000);
        const playing = harness.animations.filter(animation => animation.element === $toast[0] && !animation.done);
        playing.forEach(animation => animation.oncancel?.());
        await flush();
        expect(isListed($toast)).toBe(true);
        expect(banner()).toBe($next[0]);
    });
});

test('a message that is over gives its place back, however many there were', async () => {
    for (let index = 0; index < 5; index += 1) {
        const $toast = notice('error', `Failure ${index}`);
        expect(banner()).toBe($toast[0]);
        dismiss($toast);
        await finishAnimations();
    }
});

describe('a message on its way out for good', () => {
    test('is not kept by its timer, which runs out while it leaves, and a pointer does not save it then', async () => {
        const $toast = notice('error', 'Failed');
        await advance(3900);
        dismiss($toast);
        await advance(150);
        // The timer does not cut its way out short either.
        expect($toast[0].isConnected).toBe(true);
        hover($toast);
        expect(leavingOrGone($toast)).toBe(true);
        await finishAnimations();
        expect($toast[0].isConnected).toBe(false);
        expect(titles()).toEqual([]);
    });

    test('is over for the store at once, and one that goes into the list is not', async () => {
        const $kept = notice('error', 'Kept');
        await advance(4000);
        expect(leavingOrGone($kept)).toBe(true);
        expect(store.has($kept[0])).toBe(true);
        dismiss($kept);
        expect(store.has($kept[0])).toBe(false);
    });

    test('from the open list is no entry while the list plays its motion, and a pointer does not bring it back', async () => {
        const $toast = notice('error', 'Failed');
        await letGo();
        const removals = [];
        store.open({ ...view(), leave: (element, remove) => removals.push(remove) });
        const heard = jest.fn();
        store.subscribe(heard);
        dismiss($toast);
        expect([isListed($toast), store.has($toast[0]), titles()]).toEqual([false, false, []]);
        hover($toast);
        expect(isListed($toast)).toBe(false);
        expect(banner()).toBeNull();
        heard.mockClear();
        removals.forEach(remove => remove());
        expect($toast[0].isConnected).toBe(false);
        // The store says that it has gone.
        expect(heard).toHaveBeenCalled();
    });

    test('does not come into a list that opens while it leaves', async () => {
        const $toast = notice('error', 'Failed');
        dismiss($toast);
        store.open(view());
        await finishAnimations();
        expect(titles()).toEqual([]);
        expect($toast[0].isConnected).toBe(false);
    });

    test('that its caller withdrew in the handler of its button stays the caller\'s end', async () => {
        const onHidden = jest.fn();
        const $toast = toastr.error('<div>Lost <button type="button">Retry</button></div>', 'Reply lost', { ...stays, escapeHtml: false, onHidden });
        $toast.find('.toast-message button').on('click', () => toastr.clear($toast, { force: true }));
        store.open(view());
        $toast.find('.toast-message button')[0].click();
        await advance(10);
        expect($toast[0].isConnected).toBe(false);
        expect(onHidden).not.toHaveBeenCalled();
    });
});

describe('a card that its caller removes', () => {
    test('from the open list is taken out by the list, which passes on its focus', async () => {
        const $first = notice('error', 'First');
        await letGo();
        const $second = notice('error', 'Second');
        await letGo();
        const open = { ...view(), leave: jest.fn((element, remove) => remove()) };
        store.open(open);
        $second.remove();
        await flush();
        expect(open.leave.mock.calls.map(([element, , { next }]) => [element, next])).toEqual([[$second[0], $first[0]]]);
        expect(titles()).toEqual(['First']);
    });

    test('while it is critical is the caller\'s own end, and not when the user had dismissed it', async () => {
        const onHidden = jest.fn();
        const $removed = notice('error', 'Removed', { ...stays, onHidden });
        $removed.remove();
        await flush();
        expect(onHidden).not.toHaveBeenCalled();
        const $dismissed = notice('error', 'Dismissed', { ...stays, onHidden });
        dismiss($dismissed);
        $dismissed.remove();
        await flush();
        expect(onHidden).toHaveBeenCalledTimes(1);
    });

    test('lets the next banner go before a new message', async () => {
        const [$first, $second] = [notice('error', 'First'), notice('error', 'Second')];
        $first.remove();
        const $third = notice('error', 'Third');
        await flush();
        expect(banner()).toBe($second[0]);
        expect(waiting()).toEqual([$third[0]]);
    });
});

describe('a message that a listener takes away as it is made', () => {
    test.each([['an ordinary error', 'Title'], ['a toast', '']])('does not come back: %s', async (name, title) => {
        const [onShown, onHidden] = [jest.fn(), jest.fn()];
        toastr.subscribe(({ state }) => {
            if (state === 'visible') {
                document.querySelector('#toast-container > .toast').remove();
            }
        });
        const $toast = toastr.error('Unwanted', title, { onShown, onHidden });
        toastr.subscribe(() => {});
        await letGo();
        expect($toast[0].isConnected).toBe(false);
        expect(titles()).toEqual([]);
        expect(banner()).toBeNull();
        expect(harness.toastQueue.getToastQueue().current).toBeNull();
        expect(onShown).not.toHaveBeenCalled();
    });
});

describe('a repeat', () => {
    test('that is ordinary does not take the place of a critical message', async () => {
        const $critical = notice('error', 'Draft lost', stays);
        const $ordinary = notice('error', 'Draft lost');
        await finishAnimations();
        expect(banner()).toBe($critical[0]);
        expect(waiting()).toEqual([$ordinary[0]]);

        store.open(view());
        store.close();
        notice('error', 'Draft lost');
        await letGo();
        expect(isListed($critical)).toBe(true);
        expect(titles()).toEqual(['Draft lost', 'Draft lost']);
    });

    test('that is critical takes the place of every older one', async () => {
        store.setDoNotDisturb(true);
        notice('error', 'Draft lost');
        const $first = notice('error', 'Draft lost', stays);
        store.open(view());
        store.close();
        notice('error', 'Draft lost');
        expect(titles()).toHaveLength(2);
        expect(isListed($first)).toBe(true);
        const $second = notice('error', 'Draft lost', stays);
        await flush();
        expect(titles()).toEqual([]);
        expect(banner()).toBe($second[0]);
    });

    test.each([
        ['a button', '<div>The reply was lost. <button type="button">Regenerate</button></div>'],
        ['a link that runs code', '<div>The reply was lost. <a href="javascript:void(0)">Regenerate</a></div>'],
        ['a link without an address', '<div>The reply was lost. <a class="retry">Regenerate</a></div>'],
        ['a field', '<div>The reply was lost. <label><input type="checkbox"> Again</label></div>'],
    ])('is no repeat when the message offers something to do, with %s: each can be about another chat', async (name, markup) => {
        const raise = () => toastr.warning(markup, 'Reply lost', { ...stays, escapeHtml: false });
        const cards = [raise(), raise()];
        await finishAnimations();
        expect(cards.every($toast => $toast[0].isConnected)).toBe(true);
        store.open(view());
        expect(titles()).toEqual(['Reply lost', 'Reply lost']);
    });

    test('of a message that got its button after the call leaves that message alone', async () => {
        const $first = notice('error', 'Reply lost');
        $first.find('.toast-message').append('<button type="button">Regenerate</button>');
        const $second = notice('error', 'Reply lost');
        expect($second[0]).not.toBe($first[0]);
        await letGo();
        notice('error', 'Reply lost');
        expect(isListed($first)).toBe(true);
    });

    test('compares the title also when the call gives it several classes', async () => {
        store.setDoNotDisturb(true);
        const options = { titleClass: 'toast-title custom', messageClass: 'toast-message custom' };
        for (const title of ['Chat A', 'Chat B', 'Chat B']) {
            toastr.error('Not saved', title, options);
        }
        await flush();
        expect(titles()).toEqual(['Chat B', 'Chat A']);
    });
});

describe('a message whose call says what it is about', () => {
    const button = '<div>The server restarted. <button type="button">Regenerate</button></div>';
    const chat = (about, options) => ({ about, escapeHtml: false, ...options });

    test('is another one than a message with the same words about something else, on screen, waiting and in the list', async () => {
        const [$first, $second] = ['chat:1', 'chat:2'].map(about => notice('error', 'Not saved', { about }));
        const $third = notice('error', 'Not saved');
        expect(banner()).toBe($first[0]);
        expect(waiting()).toEqual([$second[0], $third[0]]);
        store.open(view());
        expect(titles()).toEqual(['Not saved', 'Not saved', 'Not saved']);
    });

    test('also when the page has preventDuplicates on, which knows the words only', () => {
        const saved = toastr.options;
        toastr.options = { ...saved, preventDuplicates: true };
        const cards = ['chat:1', 'chat:2'].map(about => notice('error', 'Not saved', { about }));
        toastr.options = saved;
        expect(cards.every($toast => $toast?.[0].isConnected)).toBe(true);
    });

    test.each([
        ['with other words', () => toastr.warning('Three messages are not saved', 'Chat of Maren', chat('chat:1'))],
        ['with a button', () => toastr.error(button, 'Reply lost', chat('chat:1'))],
        ['of another kind and with a click action', () => toastr.info('It is back', 'Connected', chat('chat:1', { onclick: () => {} }))],
        ['that is critical', () => toastr.error('It is worse', 'Not saved', chat('chat:1', stays))],
    ])('takes the place of the entry about the same, %s', async (name, raise) => {
        const $first = toastr.error(button, 'Reply lost', chat('chat:1'));
        const $other = notice('error', 'Other', { about: 'chat:2' });
        store.open(view());
        store.close();
        const $second = raise();
        await finishAnimations();
        expect($first[0].isConnected).toBe(false);
        store.open(view());
        expect(store.entries.map(({ entry }) => entry.element)).toEqual([$second[0], $other[0]]);
    });

    test('is one entry while its state goes on and off critical, because its caller speaks of the same state', async () => {
        const $critical = notice('error', 'Not saved', { about: 'chat:1', ...stays });
        const $ordinary = notice('warning', 'Saved again', { about: 'chat:1' });
        await finishAnimations();
        expect($critical[0].isConnected).toBe(false);
        expect(banner()).toBe($ordinary[0]);
    });

    test('is the banner on screen again when it says the same words about the same', () => {
        const $first = notice('error', 'Not saved', { about: 'chat:1' });
        expect(notice('error', 'Not saved', { about: 'chat:1' })[0]).toBe($first[0]);
        // A caller that adds a button to its card would add a second one to the first card.
        $first.find('.toast-message').append('<button type="button">Retry</button>');
        expect(notice('error', 'Not saved', { about: 'chat:1' })[0]).not.toBe($first[0]);
    });

    test('takes the place of an older one about the same thing in either form', async () => {
        const $lost = notice('error', 'Reply lost', { about: 'reply:1' });
        await letGo();
        expect(isListed($lost)).toBe(true);
        const $back = toastr.success('Reply restored', '', { about: 'reply:1' });
        expect($lost[0].isConnected).toBe(false);
        const $again = notice('error', 'Reply lost', { about: 'reply:1' });
        await finishAnimations();
        expect($back[0].isConnected).toBe(false);
        expect(banner()).toBe($again[0]);
    });

    test.each([['', false], ['  ', false], [{}, false], [Symbol('about'), false], [undefined, false], ['chat:1', true]])('about %p is one entry: %s', (about, isOne) => {
        store.open(view());
        ['One', 'Two'].forEach(title => notice('error', title, { about }));
        expect(titles()).toEqual(isOne ? ['Two'] : ['Two', 'One']);
    });
});

describe('a repeat of a banner that the user holds', () => {
    /** Two calls that say the same, and the second is not the first again. */
    const CASES = [
        ['by its words', [stays, stays]],
        ['by what it is about', [{ about: 'chat:1', ...stays }, { about: 'chat:1', timeOut: 9000 }]],
    ];

    test.each(CASES)('waits behind it, and shows as soon as the user lets go of it, %s', async (name, [first, second]) => {
        const $first = notice('error', 'Not saved', first);
        $first.children('.toast-close-button')[0].focus();
        const $second = notice('error', 'Not saved', second);
        await letGo(5000);
        expect(banner()).toBe($first[0]);
        expect(waiting()).toEqual([$second[0]]);
        document.activeElement.blur();
        await letGo(0);
        expect($first[0].isConnected).toBe(false);
        expect(banner()).toBe($second[0]);
    });

    test('stays while one of two holds is left: the pointer goes, and the focus is still inside', async () => {
        const $first = notice('error', 'Not saved', stays);
        hover($first);
        $first.children('.toast-close-button')[0].focus();
        const $second = notice('error', 'Not saved', stays);
        unhover($first);
        await letGo(5000);
        expect(banner()).toBe($first[0]);
        document.activeElement.blur();
        await letGo(0);
        expect(banner()).toBe($second[0]);
    });

    test('goes at a clear() with force that names it, also with the focus inside', async () => {
        const $first = notice('error', 'Not saved', stays);
        $first.children('.toast-close-button')[0].focus();
        toastr.clear($first);
        await finishAnimations();
        expect(banner()).toBe($first[0]);
        toastr.clear($first, { force: true });
        await finishAnimations();
        expect($first[0].isConnected).toBe(false);
    });

    test('is replaced too when its first message comes again', () => {
        const [first, second] = [{ about: 'chat:1' }, { about: 'chat:1', ...stays }];
        const $first = notice('error', 'Not saved', first);
        $first.children('.toast-close-button')[0].focus();
        const $second = notice('error', 'Lost', second);
        const $third = notice('error', 'Not saved', first);
        expect($third[0]).not.toBe($first[0]);
        expect($second[0].isConnected).toBe(false);
        expect(waiting()).toEqual([$third[0]]);
    });

    test('is the one entry of a list that opens then', () => {
        notice('error', 'Not saved', stays).children('.toast-close-button')[0].focus();
        const $second = notice('error', 'Not saved', stays);
        store.open(view());
        expect(store.entries.map(({ entry }) => entry.element)).toEqual([$second[0]]);
    });
});

describe('a routine message', () => {
    test('goes as the list closes when its banner had shown, and stays when it never had one', async () => {
        const [$shown, $waited] = [routine('Shown'), routine('Waited')];
        store.open(view());
        expect(titles()).toEqual(['Waited', 'Shown']);
        store.close();
        expect($shown[0].isConnected).toBe(false);
        expect(isListed($waited)).toBe(true);
    });
});

describe('an entry of the list', () => {
    test('has no timer, also under the pointer', async () => {
        const $toast = notice('error', 'Failed');
        expect(jest.getTimerCount()).toBeGreaterThan(0);
        store.open(view());
        expect(isListed($toast)).toBe(true);
        await finishAnimations();
        hover($toast);
        unhover($toast);
        expect(jest.getTimerCount()).toBe(0);
    });
});

describe('a critical message', () => {
    test('stays when the list is full, and the oldest ordinary one goes', async () => {
        const $critical = notice('error', 'Critical', stays);
        for (let index = 0; index < 52; index += 1) {
            notice('error', `Ordinary ${index}`);
        }
        store.open(view());
        await finishAnimations();
        expect(isListed($critical)).toBe(true);
        expect(titles()).toHaveLength(50);
        expect(titles().slice(-2)).toEqual(['Ordinary 3', 'Critical']);
    });

    test('takes the place of an ordinary one that is the oldest as it comes in, whose caller still hears of it in order', async () => {
        const heard = [];
        const spy = { onShown: () => heard.push('shown'), onHidden: () => heard.push('hidden') };
        notice('error', 'First', stays);
        const $second = notice('error', 'Second', spy);
        for (let index = 0; index < 52; index += 1) {
            notice('error', `Ordinary ${index}`);
        }
        store.open(view());
        await flush();
        expect($second[0].isConnected).toBe(false);
        expect(heard).toEqual(['shown', 'hidden']);
    });

    test('leaves room for the newest ordinary one, however many there are', async () => {
        store.open(view());
        for (let index = 0; index < 51; index += 1) {
            notice('error', `Critical ${index}`, stays);
        }
        notice('error', 'Old');
        notice('error', 'New');
        expect(titles()).toHaveLength(52);
        expect(titles().filter(title => !title.startsWith('Critical'))).toEqual(['New']);
    });

    test.each(['error', 'warning'])('without a title is a notification too: an %s with a timeOut of 0, whatever its length', async (type) => {
        const $toast = toastr[type]('Failed', '', { timeOut: 0 });
        expect(inOverlay($toast)).toBe(false);
        expect(banner()).toBe($toast[0]);
        $toast.trigger('mouseenter');
        $toast.trigger('mouseleave');
        await letGo(60_000);
        expect(banner()).toBe($toast[0]);
        store.open(view());
        expect(isListed($toast)).toBe(true);
    });

    test('is not what a global timeout of 0 makes of an ordinary error', () => {
        const saved = toastr.options;
        toastr.options = { ...saved, timeOut: 0 };
        const $toast = toastr.error('Failed');
        toastr.options = saved;
        expect(inOverlay($toast)).toBe(true);
    });
});

describe('Do Not Disturb that another tab switches on', () => {
    const switchOn = () => {
        localStorage.setItem('sb-do-not-disturb', 'true');
        window.dispatchEvent(new StorageEvent('storage', { key: 'sb-do-not-disturb', newValue: 'true' }));
    };

    test('takes the ordinary banner on screen and the ones that wait, and leaves a critical one', async () => {
        const $shown = notice('error', 'Shown');
        const $waiting = notice('error', 'Waiting');
        const $critical = notice('error', 'Critical', stays);
        switchOn();
        expect(isListed($waiting)).toBe(true);
        expect(leavingOrGone($shown)).toBe(true);
        await finishAnimations();
        expect(titles()).toEqual(['Waiting', 'Shown']);
        expect(banner()).toBe($critical[0]);
        dismiss($critical);
        await finishAnimations();
        expect(banner()).toBeNull();
    });

    test('leaves a banner that the user holds until they let go of it', async () => {
        const $held = notice('error', 'Held');
        $held.children('.toast-close-button')[0].focus();
        switchOn();
        expect(leavingOrGone($held)).toBe(false);
        document.activeElement.blur();
        await letGo();
        expect(isListed($held)).toBe(true);
    });
});

describe('a toast without hover handlers', () => {
    test('has one hide timer, whatever waited behind it', async () => {
        const $toast = toastr.info('Saved', '', { closeOnHover: false });
        const $second = toastr.info('Second');
        toastr.clear($second);
        await advance(4999);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('that a toast with a button pushes back has no timer until it shows again', async () => {
        const $toast = toastr.info('Saved', '', { closeOnHover: false });
        await advance(4000);
        const $undo = toastr.info('Removed <button type="button">Undo</button>', '', { escapeHtml: false });
        await letGo(2000);
        expect($toast[0].isConnected).toBe(true);
        expect(shown($toast)).toBe(false);
        await advance(3000);
        await finishAnimations();
        expect($undo[0].isConnected).toBe(false);
        expect(shown($toast)).toBe(true);
        await advance(4999);
        expect(leavingOrGone($toast)).toBe(false);
    });
});

describe('a toast on its way out', () => {
    test('is not what a repeat of it finds', async () => {
        const $first = toastr.info('Saved');
        await advance(5000);
        const $again = toastr.info('Saved');
        expect($again[0]).not.toBe($first[0]);
        await finishAnimations();
        expect(harness.toastQueue.getToastQueue().current).toBe($again[0]);
    });

    test('and that a pointer saves is on screen with the next one, and a button pushes both back in their order', async () => {
        const [$first, $second] = [toastr.info('First'), toastr.info('Second')];
        await advance(5000);
        hover($first);
        expect(shown($first) && shown($second)).toBe(true);
        const $undo = toastr.info('Removed <button type="button">Undo</button>', '', { escapeHtml: false });
        expect(harness.toastQueue.getToastQueue()).toEqual({ current: $undo[0], waiting: [$first[0], $second[0]] });
    });
});

describe('a toast that a button pushes back', () => {
    test('is not dropped when too many wait behind it', async () => {
        const $first = toastr.info('First');
        toastr.info('Removed <button type="button">Undo</button>', '', { escapeHtml: false });
        for (let index = 0; index < 8; index += 1) {
            toastr.info(`Step ${index}`);
        }
        await flush();
        const { waiting: elements } = harness.toastQueue.getToastQueue();
        expect(elements).toHaveLength(6);
        expect(elements[0]).toBe($first[0]);
    });

    test('waits, though the pointer is over it as it leaves', async () => {
        const $first = toastr.info('First');
        const $undo = toastr.info('Removed <button type="button">Undo</button>', '', { escapeHtml: false });
        $first.trigger('mouseenter');
        $first.trigger('mouseleave');
        await finishAnimations();
        expect(shown($first)).toBe(false);
        expect(harness.toastQueue.getToastQueue()).toEqual({ current: $undo[0], waiting: [$first[0]] });
        await advance(5000);
        await finishAnimations();
        expect(harness.toastQueue.getToastQueue().current).toBe($first[0]);
    });
});
