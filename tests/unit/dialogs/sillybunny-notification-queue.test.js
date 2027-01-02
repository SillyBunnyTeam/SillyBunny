/**
 * @jest-environment jsdom
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const harness = useToastrHarness();
const { advance, finishAnimations, flush, inNotifications, inOverlay, leavingOrGone, shown } = harness;

let toastr;
let store;

beforeEach(() => {
    toastr = harness.toastr;
    store = harness.toastQueue.notificationStore;
});

/** An error or a warning with a title is an ordinary notification. */
const notice = (type, name, options) => toastr[type](`${name} message`, name, options);
/** An info or success message is a notification when it does not fit on one line, and routine when it has no action. */
const routine = (type, name, options) => toastr[type]('<div>One</div><div>Two</div>', name, { escapeHtml: false, ...options });
const stays = { timeOut: 0, extendedTimeOut: 0 };
const banner = () => harness.toastQueue.getNotificationQueue().shown[0] ?? null;
const waiting = () => harness.toastQueue.getNotificationQueue().waiting;
const titles = () => store.entries.map(({ entry }) => entry.element.querySelector('.toast-title')?.textContent);
const isListed = $toast => store.isListed($toast[0]);
const closeButton = $toast => $toast.children('.toast-close-button');
const view = () => ({ arrive: record => store.placeInOrder(record), leave: (element, remove) => remove(), close: jest.fn(() => store.close()) });

/** Lets a banner leave by its time, and its leave animation end. */
async function letGo(ms = 4000) {
    await advance(ms);
    await finishAnimations();
}

describe('the timing rule', () => {
    test.each(['error', 'warning'])('an %s leaves after 4 seconds and is in the list', async (type) => {
        const $toast = notice(type, 'Failed');
        await advance(3999);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
        await finishAnimations();
        expect($toast[0].isConnected).toBe(true);
        expect(inNotifications($toast)).toBe(false);
        expect(isListed($toast)).toBe(true);
    });

    test('an info message with an action leaves after 4 seconds and is in the list', async () => {
        const $toast = toastr.info('Open it', 'A message came', { onclick: () => {} });
        await letGo();
        expect(isListed($toast)).toBe(true);
    });

    test('a global timeout is not the call\'s own, and the call\'s own replaces the 4 seconds', async () => {
        toastr.options = { ...toastr.options, timeOut: 9000 };
        const $first = notice('error', 'Failed');
        await advance(4000);
        expect(leavingOrGone($first)).toBe(true);
        toastr.options = { ...toastr.options, timeOut: 5000 };
        await finishAnimations();

        const $second = notice('error', 'Failed again', { timeOut: 9000 });
        await advance(8999);
        expect(leavingOrGone($second)).toBe(false);
        await advance(1);
        expect(leavingOrGone($second)).toBe(true);
    });

    test.each([['both timeouts', stays], ['only timeOut', { timeOut: 0 }]])('a critical error, with %s of 0, stays on screen, also after a hover', async (name, options) => {
        const $toast = notice('error', 'Draft lost', options);
        await advance(60_000);
        $toast.trigger('mouseenter');
        $toast.trigger('mouseleave');
        await advance(60_000);
        expect(banner()).toBe($toast[0]);
        expect(isListed($toast)).toBe(false);
    });

    test.each([['a success message', 'success', {}], ['an info message whose call says so', 'info', { stays: true }]])('%s with a timeOut of 0 stays, takes no place and never enters the list', async (name, type, options) => {
        const $progress = notice(type, 'Working', { ...stays, ...options });
        const $error = notice('error', 'Failed');
        expect(shown($progress) && shown($error)).toBe(true);
        expect(banner()).toBe($error[0]);
        await advance(60_000);
        expect(leavingOrGone($progress)).toBe(false);

        store.open(view());
        expect(store.has($progress[0])).toBe(false);
        toastr.clear($progress);
        await finishAnimations();
        expect($progress[0].isConnected).toBe(false);
        expect(titles()).toEqual(['Failed']);
    });
});

describe('a routine message', () => {
    test('that fits on one line is a toast, whatever its title says', () => {
        const $toast = toastr.success('The chat was saved', 'Chat saved');
        expect(inOverlay($toast)).toBe(true);
        expect($toast.children('.toast-title')[0].hidden).toBe(true);
        expect($toast.children('.toast-title').text()).toBe('Chat saved');
    });

    test('that does not fit is a banner that goes with its time and leaves no entry', async () => {
        const onHidden = jest.fn();
        const $toast = routine('success', 'Import finished', { onHidden });
        expect(banner()).toBe($toast[0]);
        await letGo();
        expect($toast[0].isConnected).toBe(false);
        expect(store.has($toast[0])).toBe(false);
        expect(onHidden).toHaveBeenCalledTimes(1);
    });

    test('that never had a banner enters the list', () => {
        store.setDoNotDisturb(true);
        const $toast = routine('info', 'Import finished');
        expect(isListed($toast)).toBe(true);
        expect(store.indicator).toBe('dnd');
    });
});

describe('the banner queue', () => {
    test('shows one banner, lets two wait, and puts the next message into the list at once', () => {
        const [first, second, third, fourth] = ['A', 'B', 'C', 'D'].map(name => notice('error', name));
        expect(banner()).toBe(first[0]);
        expect(waiting()).toEqual([second[0], third[0]]);
        expect(isListed(fourth)).toBe(true);
        expect(store.indicator).toBe('unseen');
    });

    test('shows the next banner once the one before it has gone', async () => {
        const [first, second] = ['A', 'B'].map(name => notice('error', name));
        await advance(4000);
        expect(leavingOrGone(first)).toBe(true);
        expect(shown(second)).toBe(false);
        await finishAnimations();
        expect(banner()).toBe(second[0]);
        // Its own 4 seconds start as it shows.
        await advance(3999);
        expect(leavingOrGone(second)).toBe(false);
        await advance(1);
        expect(leavingOrGone(second)).toBe(true);
    });

    test('a banner that is leaving still holds its place', async () => {
        notice('error', 'A');
        await advance(4000);
        const [next, third, fourth] = ['B', 'C', 'D'].map(name => notice('error', name));
        expect(shown(next)).toBe(false);
        expect(waiting()).toEqual([next[0], third[0]]);
        expect(isListed(fourth)).toBe(true);
        await finishAnimations();
        expect(banner()).toBe(next[0]);
    });

    test('a message that its caller kept on screen holds no place as it leaves', () => {
        const progress = notice('success', 'Working', stays);
        toastr.clear(progress);
        expect(leavingOrGone(progress)).toBe(true);
        const next = notice('error', 'Failed');
        expect(banner()).toBe(next[0]);
    });

    test('a critical message waits ahead of the others, then one of high priority, and always gets its turn', () => {
        const first = notice('error', 'First');
        const ordinary = notice('error', 'Ordinary');
        const high = notice('error', 'High', { priority: 'high' });
        const critical = notice('error', 'Critical', stays);
        expect(banner()).toBe(first[0]);
        expect(waiting()).toEqual([critical[0], high[0], ordinary[0]]);
    });

    test('a critical banner holds back the messages behind it', async () => {
        const critical = notice('warning', 'Draft lost', stays);
        const next = notice('error', 'Failed');
        await advance(60_000);
        expect(banner()).toBe(critical[0]);
        closeButton(critical)[0].click();
        await finishAnimations();
        expect(banner()).toBe(next[0]);
    });

    test('a message that a class hides shows outside the queue and never enters the list', async () => {
        document.head.insertAdjacentHTML('beforeend', '<style id="hides">.displayNone { display: none !important; }</style>');
        const hidden = notice('error', 'Silenced', { toastClass: 'displayNone' });
        const real = notice('error', 'Failed');
        document.getElementById('hides').remove();
        expect(banner()).toBe(real[0]);
        expect(store.has(hidden[0])).toBe(false);
        await letGo();
        expect(hidden[0].isConnected).toBe(false);
        expect(titles()).toEqual(['Failed']);
    });
});

describe('after a hover', () => {
    const point = (type, target, { x, y, pointerType = 'mouse' }) => {
        const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
        Object.defineProperty(event, 'pointerType', { value: pointerType });
        target.dispatchEvent(event);
    };
    const move = (x, y, pointerType) => point('pointermove', document.body, { x, y, pointerType });
    /** What a browser sends when the pointer crosses the edge of the card, which jQuery turns into mouseenter and mouseleave. */
    const enter = ($toast, x, y, pointerType) => {
        move(x, y, pointerType);
        point('mouseover', $toast[0], { x, y });
    };
    const leave = ($toast, x, y, pointerType) => {
        move(x, y, pointerType);
        point('mouseout', $toast[0], { x, y });
    };

    beforeEach(() => {
        document.elementFromPoint = () => document.body;
        move(500, 500);
    });

    test('a banner stays under the pointer, and leaves 200ms after a pointer that went away', async () => {
        const $toast = notice('error', 'Failed');
        enter($toast, 100, 100);
        await advance(60_000);
        expect(leavingOrGone($toast)).toBe(false);
        leave($toast, 100, 90);
        move(400, 400);
        await advance(199);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
        await finishAnimations();
        expect(isListed($toast)).toBe(true);
    });

    test('it waits 600ms more, once, for a pointer that stayed near', async () => {
        const $toast = notice('error', 'Failed');
        enter($toast, 100, 100);
        await advance(300);
        leave($toast, 100, 90);
        move(110, 75);
        await advance(200);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(599);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('a pointer that enters with its first move is a hover, though WebKit reports the move last', async () => {
        const $toast = notice('error', 'Failed');
        point('pointerover', $toast[0], { x: 100, y: 100 });
        point('mouseover', $toast[0], { x: 100, y: 100 });
        move(100, 100);
        await advance(60_000);
        expect(leavingOrGone($toast)).toBe(false);
    });

    test('a pointer that only passes leaves the banner the time that it had left, and its progress bar goes on', async () => {
        const $toast = notice('error', 'Failed', { extendedTimeOut: 1500, progressBar: true });
        const bars = () => harness.animations.filter(({ keyframes }) => keyframes[0].width === '100%');
        await advance(1000);
        enter($toast, 100, 100);
        expect(bars().map(({ paused }) => paused)).toEqual([true]);
        await advance(299);
        leave($toast, 100, 90);
        expect(bars().map(({ paused }) => paused)).toEqual([false]);
        move(400, 20);
        await advance(2999);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('once the pointer has stayed, a pass is an exit like any other', async () => {
        const $toast = notice('error', 'Failed');
        enter($toast, 100, 100);
        await advance(300);
        leave($toast, 100, 90);
        enter($toast, 100, 100);
        leave($toast, 100, 90);
        move(400, 20);
        await advance(200);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('a banner that appeared under a pointer on its way keeps its time', async () => {
        const $toast = notice('error', 'Failed');
        document.elementFromPoint = () => $toast[0];
        point('mouseover', $toast[0], { x: 500, y: 500 });
        await advance(200);
        leave($toast, 500, 20);
        await advance(3799);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('a banner that appeared under a resting pointer still leaves after its time', async () => {
        const $toast = notice('error', 'Failed');
        // The pointer has not moved, so the card came to it, whatever is at that place while the card still slides in.
        point('mouseover', $toast[0], { x: 500, y: 500 });
        await advance(4000);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('a pointer that moves on such a banner keeps it, and the banner leaves 600ms after it', async () => {
        const $toast = notice('error', 'Failed');
        document.elementFromPoint = () => $toast[0];
        point('mouseover', $toast[0], { x: 500, y: 500 });
        move(510, 500);
        await advance(4000);
        expect(leavingOrGone($toast)).toBe(false);
        leave($toast, 500, 400);
        move(100, 100);
        await advance(599);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('the call\'s own time after a hover replaces Shell\'s', async () => {
        const $toast = notice('error', 'Failed', { timeOut: 9000, extendedTimeOut: 1500 });
        enter($toast, 100, 100);
        await advance(300);
        leave($toast, 100, 90);
        move(400, 400);
        await advance(1499);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('the mouse events of a tap are not a hover', async () => {
        const $toast = notice('error', 'Failed');
        enter($toast, 100, 100, 'touch');
        await advance(2000);
        leave($toast, 100, 300, 'touch');
        await advance(1999);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('a finger holds a banner, which then stays for its whole time again', async () => {
        const $toast = notice('error', 'Failed');
        point('pointerdown', $toast[0], { x: 100, y: 100, pointerType: 'touch' });
        await advance(60_000);
        expect(leavingOrGone($toast)).toBe(false);
        point('pointerup', $toast[0], { x: 100, y: 100, pointerType: 'touch' });
        await advance(3999);
        expect(leavingOrGone($toast)).toBe(false);
        await advance(1);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('a pointer that comes back while the banner leaves saves it', async () => {
        const $toast = notice('error', 'Failed');
        await advance(4000);
        expect(leavingOrGone($toast)).toBe(true);
        enter($toast, 100, 100);
        await finishAnimations();
        expect(leavingOrGone($toast)).toBe(false);
        expect(banner()).toBe($toast[0]);
        expect(isListed($toast)).toBe(false);
    });

    test('a banner that slides from under a resting pointer goes, though the browser reports the pointer again', async () => {
        const $toast = notice('error', 'Failed');
        await advance(4000);
        expect(leavingOrGone($toast)).toBe(true);
        point('mouseover', $toast[0], { x: 500, y: 500 });
        expect(leavingOrGone($toast)).toBe(true);
        await finishAnimations();
        expect(isListed($toast)).toBe(true);
    });

    test('a hover over an entry of the list does nothing', async () => {
        const $toast = notice('error', 'Failed');
        await letGo();
        enter($toast, 100, 100);
        leave($toast, 100, 90);
        $toast.triggerHandler('mouseleave');
        await letGo(60_000);
        expect(isListed($toast)).toBe(true);
    });
});

describe('a banner that the user is in', () => {
    test('stays while the focus is inside', async () => {
        const $toast = toastr.error('<div>Failed <button type="button">Retry</button></div>', 'Title', { escapeHtml: false });
        $toast.find('.toast-message button')[0].focus();
        await advance(60_000);
        expect(leavingOrGone($toast)).toBe(false);
        document.activeElement.blur();
        await advance(4000);
        expect(leavingOrGone($toast)).toBe(true);
    });

    test('stays while text in it is selected', async () => {
        const $toast = notice('error', 'Failed');
        const selection = window.getSelection();
        selection.selectAllChildren($toast.children('.toast-message')[0]);
        await advance(60_000);
        expect(leavingOrGone($toast)).toBe(false);
        selection.removeAllRanges();
        await advance(1000);
        expect(leavingOrGone($toast)).toBe(true);
    });
});

describe('what takes a message out of the list', () => {
    /** A message in the list, with its banner over. */
    async function listed(create) {
        const $toast = create();
        await letGo();
        expect(isListed($toast)).toBe(true);
        return $toast;
    }

    test('Dismiss on the banner deletes it, also while the banner is leaving', async () => {
        const $first = notice('error', 'First');
        closeButton($first)[0].click();
        await finishAnimations();
        expect($first[0].isConnected).toBe(false);

        const $second = notice('error', 'Second');
        await advance(4000);
        closeButton($second)[0].click();
        await finishAnimations();
        expect($second[0].isConnected).toBe(false);

        // jQuery's trigger() runs toastr's handler before the page sees a click.
        const $third = notice('error', 'Third');
        closeButton($third).trigger('click');
        await finishAnimations();
        expect($third[0].isConnected).toBe(false);
        expect(store.entries).toEqual([]);
    });

    test('Dismiss on the entry deletes it and runs the call\'s onCloseClick', async () => {
        const onCloseClick = jest.fn();
        const $toast = await listed(() => notice('error', 'Failed', { onCloseClick }));
        closeButton($toast)[0].click();
        await flush();
        expect($toast[0].isConnected).toBe(false);
        expect(store.entries).toEqual([]);
        expect(onCloseClick).toHaveBeenCalledTimes(1);
    });

    test('its caller withdraws it, with clear(), with remove(), or by hand', async () => {
        const $cleared = await listed(() => notice('error', 'A'));
        const $removed = await listed(() => notice('error', 'B'));
        const $byHand = await listed(() => notice('error', 'C'));
        toastr.clear($cleared, { force: true });
        toastr.remove($removed);
        $byHand.remove();
        await flush();
        expect(store.entries).toEqual([]);
        expect([$cleared, $removed, $byHand].some($toast => $toast[0].isConnected)).toBe(false);
    });

    test('clear() and remove() without a message take the banners and leave the list', async () => {
        await listed(() => notice('error', 'Listed'));
        const $banner = notice('error', 'Banner');
        const $waiting = notice('error', 'Waiting');
        toastr.clear();
        await finishAnimations();
        expect($banner[0].isConnected || $waiting[0].isConnected).toBe(false);
        toastr.remove();
        expect(titles()).toEqual(['Listed']);
    });

    test('a button of the message runs its caller\'s handler, then the entry goes and the list closes', async () => {
        const action = jest.fn();
        const $toast = await listed(() => toastr.error('<div>Failed <button type="button">Retry</button></div>', 'Title', { escapeHtml: false }));
        // A caller can bind its handler after the call, and an ancestor can stop the click.
        $toast.find('.toast-message button').on('click', (event) => {
            event.stopPropagation();
            action();
        });
        const open = view();
        store.open(open);
        $toast.find('.toast-message button')[0].click();
        expect(action).toHaveBeenCalledTimes(1);
        await advance(0);
        expect($toast[0].isConnected).toBe(false);
        expect(open.close).toHaveBeenCalledTimes(1);
    });

    test('a link that takes its message away closes the list, and a link that does not leaves both', async () => {
        const link = '<div>Lost <a href="#">Regenerate</a></div>';
        const $keeps = await listed(() => toastr.warning(link, 'A', { escapeHtml: false }));
        const $clears = await listed(() => toastr.warning(link, 'B', { escapeHtml: false }));
        $clears.find('a').on('click', () => toastr.clear($clears, { force: true }));
        const open = view();
        store.open(open);
        $keeps.find('a')[0].click();
        await advance(0);
        expect(isListed($keeps)).toBe(true);
        expect(open.close).not.toHaveBeenCalled();
        $clears.find('a')[0].click();
        await advance(0);
        expect(isListed($clears)).toBe(false);
        expect(open.close).toHaveBeenCalledTimes(1);
    });

    test('a click runs the click action, then the entry goes and the list closes', async () => {
        const onclick = jest.fn();
        const $toast = await listed(() => notice('error', 'Failed', { onclick }));
        const open = view();
        store.open(open);
        $toast.trigger('click');
        await advance(250);
        expect(onclick).toHaveBeenCalledTimes(1);
        expect($toast[0].isConnected).toBe(false);
        expect(open.close).toHaveBeenCalledTimes(1);
    });

    test('a click on an entry without an action does nothing, and the entry does not look like a button', async () => {
        const $toast = notice('error', 'Failed');
        $toast.attr('title', 'Tap to close');
        expect($toast.hasClass('interactable')).toBe(true);
        await letGo();
        expect($toast.hasClass('interactable')).toBe(false);
        expect($toast.attr('title')).toBeUndefined();
        $toast.trigger('click');
        await advance(1000);
        expect(isListed($toast)).toBe(true);
    });

    test('a click that will act is shown on the card until it does, and one that will not act is not', async () => {
        const acting = $toast => $toast[0].hasAttribute('data-sb-acting');
        const $toast = notice('error', 'Failed');
        $toast.trigger('click');
        expect(acting($toast)).toBe(true);
        await advance(249);
        expect(acting($toast)).toBe(true);
        await advance(1);
        expect(acting($toast)).toBe(false);
        await finishAnimations();

        const $double = notice('error', 'Again');
        $double.trigger('click');
        $double.trigger($.Event('click', { detail: 2 }));
        expect(acting($double)).toBe(false);
        harness.toastQueue.notificationStore.open(view());
        $double.trigger('click');
        expect(acting($double)).toBe(false);
    });

    test('a click on a banner without an action still dismisses it', async () => {
        const $toast = notice('error', 'Failed');
        $toast.trigger('click');
        await advance(250);
        await finishAnimations();
        expect($toast[0].isConnected).toBe(false);
        expect(store.entries).toEqual([]);
    });

    test('a button leaves a progress message, and one whose caller set tapToDismiss to false', async () => {
        const markup = '<div>Working <button type="button">Stop</button></div>';
        const $progress = toastr.success(markup, 'Progress', { escapeHtml: false, ...stays });
        const $resident = toastr.error(markup, 'Resident', { escapeHtml: false, tapToDismiss: false });
        const pressed = [];
        for (const $toast of [$progress, $resident]) {
            expect(shown($toast)).toBe(true);
            $toast.find('.toast-message button').on('click', () => pressed.push($toast)).trigger('click');
        }
        await advance(0);
        expect(pressed).toEqual([$progress, $resident]);
        expect(leavingOrGone($progress) || leavingOrGone($resident)).toBe(false);
    });
});

describe('a repeated message', () => {
    test('keeps its one banner for its whole time again, and lights it once', async () => {
        const $first = notice('error', 'Failed');
        await advance(3000);
        harness.animations = [];
        expect(notice('error', 'Failed')[0]).toBe($first[0]);
        expect(harness.animations.map(({ element, duration }) => [element, duration])).toEqual([[$first[0], 900]]);
        await advance(3999);
        expect(leavingOrGone($first)).toBe(false);
        await advance(1);
        expect(leavingOrGone($first)).toBe(true);
        await finishAnimations();
        expect(titles()).toEqual(['Failed']);
    });

    test('of the banner on screen is newer than a message that came between', () => {
        notice('error', 'Failed');
        notice('error', 'Other');
        notice('error', 'Failed');
        store.open(view());
        expect(titles()).toEqual(['Failed', 'Other']);
    });

    test('takes the place of its entry, at the top, and shows its banner again', async () => {
        const $first = notice('error', 'Failed');
        await letGo();
        notice('error', 'Other');
        await letGo();
        const $again = notice('error', 'Failed');
        expect($first[0].isConnected).toBe(false);
        expect(banner()).toBe($again[0]);
        await letGo();
        expect(titles()).toEqual(['Failed', 'Other']);
    });

    test('makes one entry of a critical failure, and the newest card stays', async () => {
        const raise = () => notice('error', 'Reply lost', stays);
        const cards = [raise(), raise(), raise()];
        await finishAnimations();
        await finishAnimations();
        expect(cards.map($toast => $toast[0].isConnected)).toEqual([false, false, true]);
        expect(banner()).toBe(cards[2][0]);
        expect(waiting()).toEqual([]);
    });

    test('does not take away a banner that the user holds', () => {
        const $first = notice('error', 'Reply lost', stays);
        closeButton($first)[0].focus();
        const $second = notice('error', 'Reply lost', stays);
        expect(banner()).toBe($first[0]);
        expect(waiting()).toEqual([$second[0]]);
    });

    test('with preventDuplicates is refused while its banner shows, and comes again once the banner is over', async () => {
        const options = { preventDuplicates: true };
        const $first = notice('error', 'Offline', options);
        expect(notice('error', 'Offline', options)).toBeUndefined();
        await letGo();
        const $again = notice('error', 'Offline', options);
        expect(banner()).toBe($again[0]);
        expect($first[0].isConnected).toBe(false);
    });
});

describe('onHidden', () => {
    test('runs once, when the banner is over, and not again when the entry goes', async () => {
        const onHidden = jest.fn();
        const $toast = notice('error', 'Failed', { onHidden });
        await advance(4000);
        expect(onHidden).not.toHaveBeenCalled();
        await finishAnimations();
        expect(onHidden).toHaveBeenCalledTimes(1);
        closeButton($toast)[0].click();
        await flush();
        expect(onHidden).toHaveBeenCalledTimes(1);
    });

    test('runs after the call for a message that gets no banner, so that a script that waits for it goes on', async () => {
        store.setDoNotDisturb(true);
        const onHidden = jest.fn();
        notice('error', 'Failed', { onHidden });
        expect(onHidden).not.toHaveBeenCalled();
        await flush();
        expect(onHidden).toHaveBeenCalledTimes(1);
    });

    test('of a critical message waits until it is dismissed, also in the list', async () => {
        const onHidden = jest.fn();
        const $toast = notice('error', 'Draft lost', { ...stays, onHidden });
        store.open(view());
        await finishAnimations();
        expect(isListed($toast)).toBe(true);
        expect(onHidden).not.toHaveBeenCalled();
        closeButton($toast)[0].click();
        await flush();
        expect(onHidden).toHaveBeenCalledTimes(1);
    });
});

describe('no banner shows', () => {
    test('under Do Not Disturb, except for a critical message, and toasts are not changed', () => {
        store.setDoNotDisturb(true);
        const $ordinary = notice('error', 'Failed');
        const $critical = notice('error', 'Draft lost', stays);
        const $toast = toastr.info('Copied');
        expect(isListed($ordinary)).toBe(true);
        expect(banner()).toBe($critical[0]);
        expect(shown($toast)).toBe(true);
    });

    test('while the list is open: it takes the banner on screen, one that is leaving and the ones that wait', async () => {
        const $leaving = notice('error', 'Leaving');
        await advance(4000);
        const $critical = notice('error', 'Critical', stays);
        const $waiting = notice('error', 'Waiting');
        store.open(view());
        await finishAnimations();
        expect(titles()).toEqual(['Waiting', 'Critical', 'Leaving']);
        expect([$leaving, $critical, $waiting].every($toast => $toast[0].style.display !== 'none' && !leavingOrGone($toast))).toBe(true);
        expect(banner()).toBeNull();

        notice('error', 'New');
        expect(titles()[0]).toBe('New');
        expect(banner()).toBeNull();
        store.close();
        await flush();
        expect(banner()).toBeNull();
    });
});

describe('a message that the server kept', () => {
    const kept = (name, minutesAgo) => notice('error', name, { raisedAt: Date.now() - minutesAgo * 60_000 });

    test('goes into the list without a banner, at the place of the time when it happened', async () => {
        notice('error', 'Now');
        await letGo();
        kept('Older', 30);
        kept('Oldest', 60);
        kept('Newer', 10);
        await flush();

        expect(banner()).toBeNull();
        expect(titles()).toEqual(['Now', 'Newer', 'Older', 'Oldest']);
        expect(store.indicator).toBe('unseen');
    });

    test('is not said as news, which a message without a banner is', async () => {
        const said = () => [...document.querySelectorAll('body > .sr-only[aria-live]')].map(voice => voice.textContent).filter(Boolean);
        store.setDoNotDisturb(true);
        kept('Older', 30);
        await advance(1000);
        expect(said()).toEqual([]);
        notice('error', 'Failed');
        await advance(1000);
        expect(said()).toEqual([expect.stringContaining('Failed message')]);
    });

    test('and the next ones are said in the same place, because an element that moves in the page restyles all of it', async () => {
        const voices = () => [...document.querySelectorAll('.sr-only[aria-live]')];
        store.setDoNotDisturb(true);
        notice('error', 'First');
        await advance(1000);
        const moved = [];
        const observer = new MutationObserver(records => moved.push(...records.flatMap(({ addedNodes }) => [...addedNodes]).filter(node => voices().includes(node))));
        observer.observe(document.body, { childList: true });
        ['Second', 'Third'].forEach(name => notice('error', name));
        await advance(1000);
        observer.disconnect();
        expect(moved).toEqual([]);
        expect(voices().map(voice => voice.textContent).filter(Boolean)).toEqual([expect.stringContaining('Third message')]);

        // A modal dialog silences everything outside it.
        const dialog = document.createElement('dialog');
        dialog.setAttribute('data-sb-modal', '');
        dialog.setAttribute('open', '');
        document.body.append(dialog);
        notice('error', 'Fourth');
        await advance(1000);
        expect(dialog.querySelector('.sr-only[aria-live]').textContent).toContain('Fourth message');
        dialog.remove();
    });

    test('lights the dot until it is loaded, which takes longer than the opening of the list', () => {
        store.expectUnloaded()(true);
        expect(store.indicator).toBe('unseen');
        store.open(view());
        expect(store.indicator).toBe('unseen');
        store.expectUnloaded()(false);
        expect(store.indicator).toBe('none');
    });

    test('lights the dot as the list closes before it has drawn an entry, and the title hears of it', () => {
        store.open(view());
        notice('error', 'Came in');
        expect(store.indicator).toBe('none');
        const seen = [];
        store.subscribe(() => seen.push(store.indicator));
        store.close();
        expect(seen).toEqual(['unseen']);
    });

    test('lights no dot from an answer that a later one has overtaken', () => {
        const settleFirst = store.expectUnloaded();
        const settleSecond = store.expectUnloaded();
        settleSecond(false);
        settleFirst(true);
        expect(store.indicator).toBe('none');
    });
});
