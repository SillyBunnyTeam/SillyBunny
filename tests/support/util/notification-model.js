/* global globalThis */
import { jest } from '@jest/globals';

/**
 * Random sequences of what callers, users and the clock do to the app's messages, and the rules that hold after each step
 * (`docs/lessons/toasts-and-notifications.md` § The rules of a message). A sequence is plain data, so a failure prints as the
 * shortest list of steps that still breaks a rule. The model knows a message by its call and by what stands in the page, and
 * never by the state that the code keeps of it.
 */

/** A small generator with a seed (mulberry32). */
export function createRandom(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let mixed = Math.imul(state ^ (state >>> 15), state | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
}

const TIMES = [0, 20, 100, 200, 300, 1000, 1000, 3000, 4000, 5000, 9000];
/** Longer than any time that the app gives a banner or a toast, with its motion and the longest wait after a hover. */
const LONGEST_TURN = 9000;
const LONG = 60_000;
/** How many entries the list keeps. */
const LIMIT = 50;
/** Values that say nothing about a message. A Symbol and an object cannot stand in a sequence that prints, so they have names. */
const ODD_VALUES = { empty: '', space: '  ', object: {}, symbol: Symbol('about') };

function pickFrom(random) {
    const pick = list => list[Math.floor(random() * list.length)];
    const chance = share => random() < share;
    return { pick, chance };
}

/** @returns {Record<string, any>} One call of toastr, as data. */
function randomCall(random) {
    const { pick, chance } = pickFrom(random);
    const call = { do: 'raise', type: pick(['info', 'success', 'warning', 'error', 'error', 'error']), text: pick(['same', 'same', 'other']) };
    if (chance(0.6)) call.title = pick(['Title', 'Title', 'Another']);
    if (chance(0.4)) call.blocks = true;
    if (chance(0.35)) call.timeOut = pick([0, 0, 0, 1000, LONG]);
    if (chance(0.1)) Object.assign(call, { type: 'info', timeOut: 0 });
    if (chance(0.15)) call.extendedTimeOut = pick([0, 2000, LONG]);
    if (chance(0.3)) call.about = pick(['x', 'x', 'y', 'odd:empty', 'odd:space', 'odd:object', 'odd:symbol']);
    if (chance(0.25)) call.control = pick(['button', 'link', 'field']);
    if (chance(0.1)) call.late = pick(['message', 'card']);
    if (chance(0.1)) call.onclick = true;
    if (chance(0.3)) call.callbacks = pick(['count', 'hidden', 'throw', 'raise']);
    if (chance(0.15)) call.preventDuplicates = true;
    if (chance(0.06)) call.closeOnHover = false;
    if (chance(0.06)) call.priority = 'high';
    if (chance(0.05)) call.closeMethod = 'fadeOut';
    if (chance(0.04)) call.silenced = true;
    if (chance(0.06)) call.kept = false;
    if (call.type === 'info' && call.timeOut === 0) {
        if (chance(0.2)) call.stays = true;
        else if (chance(0.4)) call.isForeign = true;
    }
    // The server kept it until now. Work that goes on is never such a message.
    if (call.timeOut !== 0 && chance(0.1)) call.ago = pick([0, 1000, 5000, LONG]);
    return call;
}

/** @returns {Record<string, any>[]} A sequence. `card` counts the calls and wraps, so it stays valid when steps are left out. */
export function randomSequence(seed, length) {
    const random = createRandom(seed);
    const { pick, chance } = pickFrom(random);
    const card = () => Math.floor(random() * 6);
    const others = [
        [9, () => ({ do: 'wait', ms: pick(TIMES) })],
        [3, () => ({ do: 'hover', card: card() })],
        [3, () => ({ do: 'unhover' })],
        [2, () => ({ do: 'focus', card: card() })],
        [2, () => ({ do: 'blur' })],
        [1, () => ({ do: 'touch', card: card() })],
        [3, () => ({ do: 'swipe', card: card(), way: pick(['aside', 'edge']), how: pick(['fast', 'fast', 'little', 'cancelled', 'holds', 'holds']) })],
        [2, () => ({ do: 'release' })],
        [3, () => ({ do: 'dismiss', card: card() })],
        [1, () => ({ do: 'click', card: card() })],
        [2, () => ({ do: 'press', card: card() })],
        [2, () => ({ do: 'clear', card: card(), ...(chance(0.4) && { force: true }) })],
        [1, () => ({ do: 'remove', card: card() })],
        [2, () => ({ do: 'detach', card: card() })],
        [1, () => ({ do: 'clearAll', ...(chance(0.5) && { force: true }) })],
        [1, () => ({ do: 'removeAll' })],
        [3, () => ({ do: 'open', ...(chance(0.3) && { after: 1 + Math.floor(random() * 3) }) })],
        [3, () => ({ do: 'close' })],
        [3, () => ({ do: 'key', key: pick(['Home', 'End', 'ArrowDown', 'ArrowUp', 'Delete', 'Delete']) })],
        [1, () => ({ do: 'clearList' })],
        [1, () => ({ do: 'quiet', on: chance(0.5) })],
        [1, () => ({ do: 'quietElsewhere', on: chance(0.6) })],
        [1, () => ({ do: 'listener', does: pick(['throws', 'raises', 'takes', 'nothing']) })],
        [1, () => ({ do: 'cancelMotion', card: card() })],
        [0.5, () => ({ do: 'burst', count: 10 + Math.floor(random() * 30), ...(chance(0.3) && { timeOut: 0 }) })],
        [0.5, () => ({ do: 'reduceMotion', on: chance(0.6) })],
        [2, () => ({ do: 'progress', card: card(), share: pick(['0', '0.25', '0.5', '1', 'half']) })],
        [1, () => ({ do: 'width', columns: chance(0.5) })],
        [2, () => ({ do: 'row', row: card(), ...(chance(0.5) && { last: true }) })],
        [3, () => ({ do: 'reply', does: pick(['start', 'start', 'end', 'stop', 'leave', 'agent', 'agent', 'agentEnd', 'quiet']) })],
        [2, () => ({ do: 'typing', who: pick(['Maren', 'Maren', 'Ada']), ...(chance(0.5) && { ends: card() }) })],
        [1, () => ({ do: 'source', key: pick(['a', 'b']), runs: chance(0.6), hasRing: chance(0.5) })],
        [1.5, () => ({ do: 'dialog', open: chance(0.5), ...(chance(0.3) && { torn: true }) })],
        [2, () => ({ do: 'load', ...(chance(0.4) && { isKilled: true }), ...(chance(0.15) && { isRestarted: true }) })],
        [0.4, () => ({ do: 'restart' })],
        [2, () => ({ do: 'otherTab', does: pick(['raises', 'dismisses', 'dismisses']), card: card(), ...(chance(0.3) && { about: 'x' }) })],
    ];
    const total = others.reduce((sum, [weight]) => sum + weight, 0);
    const step = () => {
        if (chance(0.3)) return randomCall(random);
        let at = random() * total;
        return others.find(([weight]) => (at -= weight) < 0)[1]();
    };
    const narrow = () => (chance(0.5) ? { do: 'width', columns: false } : step());
    return Array.from({ length }, (_, index) => (index === 0 ? randomCall(random) : index === 1 ? narrow() : step()));
}

/** What the browser's storage has of a message is in the entries of this account. */
const STORED = 'sb-notification:';
const pageOf = run => ({ handle: 'robin', run: `run-${run}` });

const CONTROLS = {
    button: '<button type="button" class="do">Do it</button>',
    link: '<a href="#" class="do">Do it</a>',
    field: '<label><input type="checkbox" class="do"> Again</label>',
};

/** Calls toastr from a script that has the address of an extension. @param {string} folder */
export const callFrom = folder => window.eval(`(toastr, type, ...call) => {
    const $toast = toastr[type](...call);
    return $toast;
}
//# sourceURL=http://localhost/scripts/extensions/${folder}/index.js`);
export const asExtension = callFrom('third-party/Some-Extension');

/** Observers that watch an element now, so that a rule can ask whether a card that is gone still has one. */
export function trackObservers() {
    const Original = globalThis.MutationObserver;
    const targets = new Map();
    class TrackedObserver extends Original {
        observe(target, options) {
            super.observe(target, options);
            if (!targets.has(this)) targets.set(this, new Set());
            targets.get(this).add(target);
        }

        disconnect() {
            super.disconnect();
            targets.delete(this);
        }
    }
    globalThis.MutationObserver = TrackedObserver;
    window.MutationObserver = TrackedObserver;
    return { watches: element => [...targets.values()].some(set => set.has(element)) };
}

/**
 * @param {object} parts
 * @param {ReturnType<typeof import('./toastr-harness.js').useToastrHarness>} parts.harness
 * @param {{ open: Function, close: Function, isOpen: boolean }} parts.centre The real one.
 * @param {ReturnType<typeof trackObservers>} parts.observers
 * @param {string[]} [parts.ignore] Rules that a run leaves out, to look for others.
 * @param {{ emit: (event: string, ...details: any[]) => void, setGenerating: (is: boolean) => void, setStop: (is: boolean) => void }} parts.app
 *     What script.js says of the reply of the open chat.
 * @param {(who: string) => () => Promise<void>} parts.write A character starts a message in Conversation mode. The answer ends it.
 * @param {() => Promise<void>} parts.told Resolves when the notification centre has heard of who writes, for which it loads a module.
 */
export function createNotificationModel({ harness, centre, observers, app, write, told, ignore = [] }) {
    const { flush } = harness;
    /** @type {any} */
    let world;

    const dialog = () => document.querySelector('dialog[open]');
    const store = () => harness.toastQueue.notificationStore;
    const list = () => document.getElementById('sb-notification-list');

    /** Lets the time pass in steps, and ends each animation when its time is over. */
    async function pass(ms) {
        let left = ms;
        do {
            const slice = Math.min(left, 100);
            jest.advanceTimersByTime(slice);
            left -= slice;
            await flush();
            for (const animation of harness.animations) {
                if (!animation.done && performance.now() - animation.startedAt >= animation.duration) animation.finish();
            }
            await flush();
            look();
            countStarving(slice);
        } while (left > 0);
        harness.animations = harness.animations.filter(animation => !animation.done || (animation.fill === 'forwards' && !animation.cancelled));
    }

    /** How long a critical message has waited for an ordinary banner that nobody holds and that its caller has not made longer. */
    function countStarving(ms) {
        const blocker = world.calls.find(call => world.queues.notifications.shown.includes(call.element));
        const isBlocked = !blocker || isCritical(blocker) || isHeld(blocker) || [blocker.spec.timeOut, blocker.spec.extendedTimeOut].includes(LONG);
        for (const call of world.calls) {
            call.starved = call.place !== 'waiting' || !isCritical(call) || isBlocked ? 0 : call.starved + ms;
            const staysForDialog = call.fromDialog && dialog();
            call.lingered = isWork(call) && call.place === 'screen' && !isHeld(call) && !staysForDialog ? (call.lingered ?? 0) + ms : 0;
        }
    }

    const rows = () => [...document.querySelectorAll('.sb-running-task')].filter(row => !row.style.pointerEvents);
    /** The cards of the running work, the first one first, as the rows stand. */
    const runningCards = () => store().works.map(({ element }) => element).filter(element => store().isRunning(element)).reverse();
    /** The titles of the cards of work without a toast that say this. */
    const findSourceCards = text => [...store().workshop.children].filter(card => card.querySelector('.sb-work-text')?.textContent === text).map(card => card.querySelector('.toast-title').textContent);
    const isNotification = call => Boolean(call.entry) || call.element.classList.contains('sb-form-notification');
    /** Its caller works on something, and ends the message with the work. */
    const isWork = ({ spec }) => spec.type === 'info' && spec.timeOut === 0 && !spec.stays && !spec.silenced && spec.control !== 'field';
    /** It stays on screen until its caller ends it: a question, or a state that is not work. */
    const isProgress = call => (call.spec.type === 'info' || call.spec.type === 'success') && call.spec.timeOut === 0 && !isWork(call);
    const isFailure = ({ spec }) => spec.type === 'error' || spec.type === 'warning';
    const isCritical = ({ spec }) => (spec.type === 'error' || spec.type === 'warning') && spec.timeOut === 0;
    /** A repeat of such a message is another message: each has something of its own that its words do not say. */
    const hasOwn = ({ spec }) => Boolean(spec.control || spec.late || spec.onclick || spec.callbacks || spec.hasOwn);
    const offersPress = ({ spec }) => spec.control === 'button' || Boolean(spec.late || spec.onclick);
    const aboutOf = ({ spec }) => (spec.about?.startsWith('odd:') ? undefined : spec.about);
    const takesPlace = call => !call.spec.silenced && !isProgress(call);

    /** Whether the caller of one message says that it is the same as an older one. */
    const replaces = (newer, older) => takesPlace(newer) && takesPlace(older) && !isWork(newer) && !isWork(older) && isSame(newer, older);

    function isSame(newer, older) {
        if (aboutOf(newer) || aboutOf(older)) return aboutOf(newer) === aboutOf(older);
        // A button that comes after the call comes after its answer.
        return saysTheSame(newer.spec, older.spec) && !hasOwn({ spec: { ...newer.spec, late: undefined } }) && !hasOwn(older) && (isCritical(newer) || !isCritical(older));
    }

    /** What a load of the page leaves of the words of a message. */
    const linesOf = ({ text, blocks, control }) => [text, ...(blocks ? ['More'] : [])].join('\n') + (control === 'link' ? `${blocks ? '\n' : ' '}Do it` : '');
    const saysTheSame = (a, b) => a.type === b.type && a.title === b.title && linesOf(a) === linesOf(b);

    /** The answer to a call can be the card of an earlier one: an ordinary message with the same words, whose banner or toast then stays longer. */
    const mayAnswerWith = (newer, older) => ['screen', 'waiting'].includes(older.place) && older.ended !== 'replaced' && aboutOf(newer) === aboutOf(older)
        && saysTheSame(newer.spec, older.spec) && !hasOwn({ spec: { ...newer.spec, late: undefined } }) && !hasOwn(older)
        && newer.spec.timeOut !== 0 && older.spec.timeOut !== 0;

    /** Where a message is, read from the page. */
    function placeOf({ element, entry }) {
        const { toasts, notifications } = world.queues;
        // An entry from before a load has no card until the list opens.
        if (entry && !element) return store().entries.some(record => record.entry === entry) ? 'list' : 'gone';
        if (!element.isConnected) return 'gone';
        if (toasts.waiting.includes(element) || notifications.waiting.includes(element)) return 'waiting';
        if (store().isListed(element)) return 'list';
        if (store().isRunning(element)) return store().workshop.contains(element) && !list().contains(element) ? 'running' : 'in the wrong place';
        if (store().panel.contains(element) || element.classList.contains('sb-toast-leaving')) return 'leaving';
        return element.style.display === 'none' ? 'hidden' : 'screen';
    }

    function look() {
        world.queues = { toasts: harness.toastQueue.getToastQueue(), notifications: harness.toastQueue.getNotificationQueue() };
        // The oldest entries of a full list go, and never a critical one.
        if (world.calls.length >= LIMIT) world.calls.filter(call => !isCritical(call)).forEach((call) => { call.mayEnd = true; });
        for (const call of world.calls) {
            if (call.entry) Object.assign(call, { element: call.entry.element, $toast: call.entry.$toast });
            const { place } = call;
            call.place = placeOf(call);
            if (place !== call.place) call.changedAt = Date.now();
            if (['screen', 'running'].includes(call.place)) call.wasOnScreen = true;
            if (call.place === 'list') {
                call.wasListed = true;
                if (!call.wasDrawn && centre.isOpen && list().contains(call.element) && !call.element.classList.contains('sb-notification-later')) Object.assign(call, { wasDrawn: true, drawnAt: Date.now() });
            }
        }
    }

    const isHovered = element => Boolean(world?.hovered && (element === world.hovered || element.contains(world.hovered)));
    const isHeld = ({ element, spec }) => element !== null && ((world.hovered === element && spec.closeOnHover !== false) || world.touched === element || element.contains(document.activeElement));

    function raise(spec, { from = 'step' } = {}) {
        const { toastr } = harness;
        const heard = [];
        const call = { spec, heard, published: [], ended: null, starved: 0, number: world.calls.length + 1, from, time: Date.now() - (spec.ago ?? 0) };
        const { about, callbacks } = spec;
        call.fromDialog = Boolean(dialog());
        call.isQuiet = !call.fromDialog && (centre.isOpen || store().doNotDisturb);
        const hear = (what) => () => {
            heard.push(what);
            if (callbacks === 'throw') throw new Error('of the caller');
            if (callbacks === 'raise' && world.nested < 3) {
                world.nested += 1;
                raise({ type: 'error', text: 'nested', title: `Nested ${world.nested}` }, { from: what });
            }
        };
        const options = {
            escapeHtml: false,
            ...Object.fromEntries(['timeOut', 'extendedTimeOut', 'preventDuplicates', 'closeOnHover', 'priority', 'closeMethod'].filter(key => key in spec).map(key => [key, spec[key]])),
            ...(spec.stays && { stays: true }),
            ...(about !== undefined && { about: about.startsWith('odd:') ? ODD_VALUES[about.slice(4)] : about }),
            ...(callbacks && { ...(callbacks !== 'hidden' && { onShown: hear('shown') }), onHidden: hear('hidden') }),
            ...(spec.onclick && { onclick: () => { call.acted = true; } }),
            ...(spec.silenced && { toastClass: 'silenced' }),
            ...(spec.ago !== undefined && { raisedAt: call.time }),
            ...(spec.kept !== undefined && { kept: spec.kept }),
        };
        const words = spec.blocks ? `<div>${spec.text}</div><div>More</div>` : spec.text;
        const message = spec.control ? `<div>${words} ${CONTROLS[spec.control]}</div>` : words;
        const isRefusal = spec.preventDuplicates && !aboutOf(call)
            && world.calls.some(other => other.message === message && ['screen', 'waiting', 'leaving', 'running'].includes(placeOf(other)) && (isCritical(other) || !isCritical(call)));
        call.message = message;
        world.raising.push(call);
        let $toast;
        try {
            $toast = spec.isForeign ? asExtension(toastr, spec.type, message, spec.title, options) : toastr[spec.type](message, spec.title, options);
        } catch (error) {
            world.broken ??= `call ${call.number} threw ${error.message}`;
            return;
        } finally {
            world.raising.pop();
        }
        if (!$toast?.[0]) {
            if (!isRefusal && !call.takenByListener) world.broken ??= `call ${call.number} returned no element`;
            return;
        }
        [call.element] = $toast;
        call.$toast = $toast;
        const older = world.calls.find(({ element }) => element === call.element);
        if (older) {
            if (!mayAnswerWith(call, older)) world.broken ??= `call ${call.number} returned the element of call ${older.number}`;
            if (spec.late) older.spec = { ...older.spec, late: spec.late };
            older.time = Date.now();
            addLate(older.$toast, spec.late);
            return;
        }
        addLate($toast, spec.late);
        if (call.takenByListener) {
            call.ended = 'caller';
        } else {
            // One that is on its way out goes, and a pointer that comes over it can still save it.
            world.calls.filter(other => !other.ended && replaces(call, other)).forEach(other => Object.assign(other, placeOf(other) === 'leaving' ? { mayEnd: true } : { ended: 'replaced' }));
        }
        world.calls.push(call);
    }

    function addLate($toast, where) {
        if (where) (where === 'card' ? $toast : $toast.find('.toast-message')).append(CONTROLS.button);
    }

    /** What script.js does with each message, and a listener of the test that misbehaves. */
    function listen(response) {
        const call = world.raising.at(-1);
        if (response.state === 'visible') {
            world.responses.set(response.toastId, call);
            const $toast = $('#toast-container').children().first();
            $toast.on('focusout', () => setTimeout(() => {
                if (!isHovered($toast[0]) && !$toast[0].contains(document.activeElement)) $toast.triggerHandler('mouseleave');
            }));
        }
        world.responses.get(response.toastId)?.published.push(response.state);
        if (response.state !== 'visible' || !call) return;
        if (world.listener === 'throws') throw new Error('of the caller');
        if (world.listener === 'raises' && world.nested < 3) {
            world.nested += 1;
            raise({ type: 'warning', text: 'nested', title: `Nested ${world.nested}` }, { from: 'listener' });
        }
        if (world.listener === 'takes') {
            call.takenByListener = true;
            document.querySelector('#toast-container > *').remove();
        }
    }

    function movePointer(x, y, type = 'pointermove', target = document.body, pointerType = 'mouse') {
        const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
        Object.defineProperty(event, 'pointerType', { value: pointerType });
        target.dispatchEvent(event);
    }

    /** A finger by its own clock. @param {string} type @param {{ x: number, y: number, time: number }} point */
    function moveFinger(type, { x, y, time }, target = document.body) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
        for (const [name, value] of Object.entries({ pointerType: 'touch', pointerId: 1, isPrimary: true, timeStamp: time })) Object.defineProperty(event, name, { value });
        target.dispatchEvent(event);
    }

    /** The finger lets the card go: aside it is dismissed, and to its edge only its banner goes. */
    function noteSwipe() {
        const { call, way } = world.swipe;
        // Something else can have taken the card out of the hand of the finger.
        if (!call.element.style.transform || (way === 'edge' && call.place !== 'screen')) return;
        if (way === 'aside' && !isWork(call)) endedBy(call, 'user');
        call.isDismissed = true;
    }

    function unhover() {
        const element = world.hovered;
        if (!element) return;
        movePointer(700, 700);
        world.hovered = null;
        if (element.isConnected) element.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 700, clientY: 700 }));
    }

    /** The user or its caller takes a message away, so it may go. A message that is gone stays what it was. */
    const endedBy = (call, who) => { if (call.place !== 'gone') call.ended = who === 'caller' ? who : call.ended ?? who; };

    const steps = {
        raise,
        wait: ({ ms }) => pass(ms),
        hover({ card }) {
            const call = cardOf(card);
            if (!call || world.touched || !['screen', 'leaving'].includes(call.place) || call.place === 'leaving' && !isNotification(call) && call.element.closest('#sb-notification-list')) return;
            unhover();
            world.hovered = call.element;
            world.pointer += 1;
            movePointer(100 + world.pointer % 50, 100);
            call.element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 100 + world.pointer % 50, clientY: 100 }));
        },
        unhover,
        focus({ card }) {
            const call = cardOf(card);
            if (call?.place === 'screen' && !centre.isOpen) call.element.querySelector('.toast-close-button')?.focus();
        },
        blur() {
            if (!store().panel.contains(document.activeElement)) document.activeElement?.blur?.();
        },
        touch({ card }) {
            const call = cardOf(card);
            if (call?.place !== 'screen') return;
            unhover();
            world.touched = call.element;
            movePointer(50, 50, 'pointerdown', call.element, 'touch');
        },
        /** A finger moves a card aside or to its edge. With `holds` it is still there while the next steps come, until `release`. */
        swipe({ card, way, how }) {
            const call = cardOf(card);
            const isInReach = centre.isOpen ? call?.place === 'list' && list().contains(call.element) && !call.element.classList.contains('sb-notification-later') : call?.place === 'screen';
            if (!isInReach || world.touched || !isNotification(call)) return;
            unhover();
            world.touched = call.element;
            const distance = how === 'little' ? 20 : 120;
            const [across, along] = way === 'aside' ? [1, 0] : [0, -1];
            const at = (far, time) => ({ x: 200 + across * far, y: 200 + along * far, time });
            moveFinger('pointerdown', at(0, 0), call.element);
            moveFinger('pointermove', at(10, 16));
            moveFinger('pointermove', at(distance, 60));
            world.swipe = { call, way, at: at(distance, how === 'holds' ? 5000 : 70) };
            if (how === 'holds') return;
            if (how === 'fast') noteSwipe();
            moveFinger(how === 'cancelled' ? 'pointercancel' : 'pointerup', world.swipe.at);
            Object.assign(world, { touched: null, swipe: null });
        },
        release() {
            const { swipe } = world;
            // A finger that rests lets a banner go only when it has moved it out of sight.
            if (swipe?.way === 'edge') noteSwipe();
            Object.assign(world, { touched: null, swipe: null });
            if (swipe) moveFinger('pointerup', swipe.at);
            else movePointer(50, 50, 'pointerup', document.body, 'touch');
        },
        dismiss({ card }) {
            const call = cardOf(card);
            if (!call || !isReachable(call)) return;
            if (isWork(call) && call.place === 'running' && !call.spec.isForeign) return;
            // Dismiss takes the banner of running work away, and the work goes on in the centre.
            if (!isWork(call) || call.place === 'running') endedBy(call, 'user');
            call.isDismissed = true;
            call.element.querySelector('.toast-close-button').click();
        },
        async click({ card }) {
            const call = cardOf(card);
            if (!call || !isReachable(call) || !isNotification(call) || call.place === 'leaving') return;
            const acts = !isWork(call) && (call.spec.onclick || call.place === 'screen');
            call.isDismissed ||= call.place === 'screen';
            call.$toast.trigger('click');
            if (acts) call.mayEnd = true;
            await pass(260);
            // One that is on its way out goes because of the press, or because its time was over just then.
            if (acts && (call.acted || !call.element.isConnected)) endedBy(call, 'user');
        },
        async press({ card }) {
            const call = cardOf(card);
            const control = call?.element?.querySelector('button.do');
            if (!control || !isReachable(call) || call.place === 'leaving') return;
            // The button of a toast ends it, unless it is the app's own work, which goes on until its caller ends it.
            if (isNotification(call) ? !isWork(call) && !isProgress(call) : !isWork(call) || call.spec.isForeign) endedBy(call, 'user');
            control.click();
            await pass(1);
        },
        clear: ({ card, force }) => onOneCard(card, (call) => {
            if (force || isWork(call) || !call.element.contains(document.activeElement)) endedBy(call, 'caller');
            harness.toastr.clear(call.$toast, force ? { force } : undefined);
        }),
        remove: ({ card }) => onOneCard(card, (call) => {
            // toastr's remove() leaves a message that is on screen, and one with the focus.
            const { ended } = call;
            if (isWork(call) || (call.place !== 'screen' && !call.element.contains(document.activeElement))) endedBy(call, 'caller');
            harness.toastr.remove(call.$toast);
            // A card in the open list or on its way out is on screen too.
            if (!isWork(call) && ['list', 'leaving'].includes(placeOf(call))) call.ended = ended;
        }),
        detach: ({ card }) => onOneCard(card, (call) => {
            endedBy(call, 'caller');
            call.$toast.remove();
        }),
        clearAll({ force }) {
            for (const call of world.calls) {
                // toastr forgets `force` when it has no card, and leaves the one with the focus.
                if (!['list', 'gone'].includes(call.place) && (isWork(call) || !call.element.contains(document.activeElement))) endedBy(call, 'caller');
            }
            harness.toastr.clear(undefined, force ? { force } : undefined);
        },
        removeAll() {
            const before = world.calls.map(({ ended }) => ended);
            for (const call of world.calls) {
                if (call.place !== 'list') endedBy(call, 'caller');
            }
            harness.toastr.remove();
            // It leaves what is on screen.
            world.calls.forEach((call, index) => {
                if (!isWork(call) && placeOf(call) !== 'gone') call.ended = before[index] ?? null;
            });
        },
        open({ after = 0 }) {
            if (after > 0) world.opensIn = after;
            else openCentre();
        },
        close: () => centre.close(),
        async key({ key }) {
            if (!centre.isOpen) return;
            const target = document.activeElement;
            const call = world.calls.find(({ element }) => element === target);
            if (key === 'Delete' && call?.place === 'list') endedBy(call, 'user');
            target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        },
        clearList() {
            if (!centre.isOpen) return;
            const button = /** @type {HTMLButtonElement} */ (document.querySelector('.sb-notification-centre__clear'));
            if (button.hidden || button.disabled) return;
            for (const call of world.calls) {
                if (call.place === 'list') call.mayEnd = true;
            }
            button.click();
        },
        quiet: ({ on }) => store().setDoNotDisturb(on),
        quietElsewhere({ on }) {
            localStorage.setItem('sb-do-not-disturb', String(on));
            window.dispatchEvent(new StorageEvent('storage', { key: 'sb-do-not-disturb', newValue: String(on) }));
        },
        listener({ does }) {
            world.listener = does;
        },
        progress({ card, share }) {
            const call = cardOf(card);
            if (!call?.element) return;
            call.share = share;
            call.element.dataset.sbProgress = share;
        },
        /** The window has room for two columns, or not. */
        width: ({ columns }) => harness.setColumns(columns),
        /** Presses a control of a row of running work, which does what the control of its card does. */
        async row({ row: at, last }) {
            // The user presses what a frame has drawn.
            await pass(20);
            const [row, card] = [rows()[at], runningCards()[at]];
            const button = /** @type {HTMLButtonElement|undefined} */ ([...row?.querySelectorAll('.sb-running-task__controls > button') ?? []].at(last ? -1 : 0));
            const call = world.calls.find(({ element }) => element === card);
            if (!centre.isOpen || !button || !call || row.closest('[hidden]') || row.style.pointerEvents) return;
            let target = null;
            card.addEventListener('click', (event) => { target = event.target; }, { capture: true, once: true });
            // A control of its own ends the work only when it is the button of a toast, as in `press()`.
            const own = call.spec.isForeign && last ? null : card.querySelector(':is(button, a).do');
            if (call.spec.isForeign && (!own || (own.matches('button') && !isNotification(call)))) endedBy(call, 'user');
            button.click();
            if (!target?.closest(own ? '.do' : '.toast-close-button')) world.broken ??= `a press in the row of call ${call.number} did not reach its card`;
            await pass(1);
        },
        /** Work without a toast: its source alone says when it ends. */
        source({ key: name, runs, hasRing }) {
            const known = world.sources.get(name);
            if (!runs) {
                known?.end();
                world.sources.delete(name);
                return;
            }
            const card = known?.card ?? Object.assign(document.createElement('div'), { className: 'toast' });
            const source = known ?? { card, ...harness.toastQueue.addWork(card) };
            source.hasRing = hasRing;
            source.update({ hasRing });
            world.sources.set(name, source);
        },
        /** The reply of the open chat, with an agent and a quiet prompt before, during and after it. The composer shows Stop for each. */
        reply({ does }) {
            const { reply, agent } = world;
            if (does === 'start' && !reply && !agent) {
                app.emit('started', 'normal', {}, false);
                world.reply = true;
                app.setGenerating(true);
            } else if (does === 'agent') {
                world.agent = true;
            } else if (does === 'agentEnd') {
                world.agent = false;
            } else if (does === 'quiet') {
                app.emit('started', 'quiet', { isAuxiliaryGeneration: reply }, false);
                if (reply) return;
                app.setStop(true);
                app.setStop(false);
                app.emit('ended');
            } else if (['end', 'stop', 'leave'].includes(does) && reply) {
                world.reply = false;
                if (does === 'stop') app.emit('stopped');
                app.setGenerating(false);
                app.setStop(false);
                if (does !== 'stop') app.emit(does === 'end' ? 'ended' : 'chat');
            }
            app.setStop(world.reply || world.agent);
        },
        /** Messages in Conversation mode, of which one character can write several at once. */
        async typing({ who, ends }) {
            if (ends === undefined) world.typing.push({ who, end: write(who) });
            else if (world.typing.length > 0) await world.typing.splice(ends % world.typing.length, 1)[0].end();
            await told();
        },
        /** A dialog can be closed first or taken out of the page as it is, with the messages that are in it. */
        async dialog({ open, torn }) {
            const shown = dialog();
            if (open && !shown) {
                centre.close();
                const node = document.createElement('dialog');
                node.setAttribute('data-sb-modal', '');
                document.body.append(node);
                node.setAttribute('open', '');
            } else if (!open && shown) {
                if (!torn) shown.setAttribute('closing', '');
                await flush();
                shown.remove();
                harness.toastQueue.placeToastContainers();
            }
        },
        burst({ count, timeOut }) {
            for (let index = 0; index < count; index += 1) {
                raise({ type: 'error', text: `Burst ${world.calls.length}`, title: 'Title', ...(timeOut === 0 && { timeOut }) });
            }
        },
        reduceMotion({ on }) {
            harness.reducedMotion = on;
        },
        /** Another load of the page: a reload, a tab that was closed, or a browser that was killed, which gives the page no chance to write. */
        async load({ isKilled = false, isRestarted = false }) {
            if (isKilled) {
                do {
                    await pass(200);
                } while (isWriteDue());
            }
            look();
            world.run += Number(isRestarted);
            const expected = isRestarted ? [] : [...world.calls.filter(isStorable), ...world.elsewhere.filter(({ isOfOldRun }) => !isOfOldRun)].sort((a, b) => b.time - a.time);
            harness.load(pageOf(world.run), { isKilled });
            await clearPage();
            Object.assign(world, { hovered: null, touched: null, swipe: null, opensIn: 0, elsewhere: [], calls: takeOver(expected) });
        },
        /** The server starts again while the page is open. */
        restart() {
            world.run += 1;
            store().follow(pageOf(world.run));
            [...world.calls, ...world.elsewhere].forEach((call) => { call.isOfOldRun = true; });
        },
        /** Another tab of this browser raises a message, or ends an entry that this tab has too. */
        otherTab({ does, card, about }) {
            if (does === 'raises') {
                const call = { spec: { type: 'error', title: 'Elsewhere', text: `Tab ${world.number += 1}`, ...(about && { about }) }, time: Date.now(), number: `${world.number} of another tab` };
                world.elsewhere.push(call);
                const { type, title, text } = call.spec;
                localStorage.setItem(`${STORED}run-${world.run}:robin@:tab-${world.number}`, JSON.stringify({ type, title, text, time: call.time, about }));
                return;
            }
            const call = cardOf(card);
            const [key, ...others] = call && isStorable(call) ? storedKeys().filter(name => isCopyOf(readStored(name), call)) : [];
            if (!key || others.length > 0) return;
            localStorage.removeItem(key);
            call.isEndedElsewhere = true;
        },
        cancelMotion({ card }) {
            const call = cardOf(card);
            const animation = harness.animations.find(({ element, done }) => element === call?.element && !done);
            if (!animation) return;
            animation.cancel();
            animation.oncancel?.();
        },
    };

    const cardOf = index => (world.calls.length > 0 ? world.calls[world.calls.length - 1 - (index % world.calls.length)] : undefined);
    /** The user can press the parts of a message that is on screen, on its way out, or in the open list. */
    const isReachable = ({ place, element }) => element !== null && (place === 'screen' || (centre.isOpen ? ['list', 'running'].includes(place) : place === 'leaving'));

    function openCentre() {
        // It lies over the title.
        if (dialog()) return;
        world.hasOpened = true;
        if (!centre.isOpen) centre.open({ keyboard: true });
        look();
    }

    /** Runs what acts on one card, and notes when another one goes with it. */
    async function onOneCard(index, act) {
        const call = cardOf(index);
        // Nobody holds the card of a message from before a load.
        if (!call || call.entry) return;
        const before = world.calls.map(({ place }) => place);
        act(call);
        await flush();
        look();
        const alive = ['screen', 'waiting', 'list', 'running', 'hidden'];
        world.calls.forEach((other, at) => {
            if (other !== call && !other.mayEnd && at < before.length && alive.includes(before[at]) && !alive.includes(other.place)) {
                world.broken ??= `the card of call ${other.number} went with the card of call ${call.number}`;
            }
        });
    }

    // What the browser's storage has

    const storedKeys = () => Object.keys(localStorage).filter(key => key.startsWith(`${STORED}run-${world.run}:`));
    /** The app writes a moment after a change, and a message can bring another one while the time passes. */
    const isWriteDue = () => world.calls.some(({ time, drawnAt = 0, changedAt = 0 }) => Date.now() - Math.max(time, drawnAt, changedAt) < 150);
    const readStored = key => JSON.parse(localStorage.getItem(key));
    const isCopyOf = ({ type, title, text, time, about, critical = false, hasOwn: isOwn = false }, call) => type === call.spec.type && title === (call.spec.title ?? '') && text === linesOf(call.spec)
        && time === call.time && about === aboutOf(call) && critical === isCritical(call) && isOwn === hasOwn(call);
    /** It asks for nothing, so it goes with its banner. */
    const isRoutine = call => !isFailure(call) && call.spec.timeOut !== 0 && !offersPress(call);
    /** The next load of the page has it. */
    const isStorable = call => isNotification(call) && takesPlace(call) && !isWork(call) && !call.ended && !call.isEndedElsewhere && !call.isOfOldRun && call.spec.kept !== false
        && (call.place === 'list' || (!isRoutine(call) && ['screen', 'waiting', 'leaving'].includes(call.place)));

    /** The entries that the page found, each with the message that it was. @param {any[]} expected The newest first. */
    function takeOver(expected) {
        const critical = expected.filter(isCritical).length;
        // A list that is full lets its oldest entries go, and one of two that are about the same stays.
        if (expected.length > LIMIT) expected.filter(call => !isCritical(call)).forEach((call) => { call.mayEnd = true; });
        expected.filter((call, index) => expected.some((other, at) => at !== index && (at < index || other.time === call.time) && isSame(other, call))).forEach((call) => { call.mayEnd = true; });
        const found = store().entries.map(({ entry, time, seen }) => {
            const { title, text } = entry.texts();
            const copies = expected.filter(call => !call.isFound && isCopyOf({ type: entry.type, title, text, time, about: entry.about, critical: entry.critical, hasOwn: entry.words === null }, call));
            // Several can be of one moment and say the same.
            const call = copies.find(({ wasDrawn }) => Boolean(wasDrawn) === Boolean(seen)) ?? copies[0];
            if (!call) {
                world.broken ??= `“${title}: ${text}” is back after it was over`;
                return null;
            }
            call.isFound = true;
            if (Boolean(seen) !== Boolean(call.wasDrawn)) world.broken ??= `call ${call.number} is ${seen ? 'seen' : 'unseen'} after the load`;
            const spec = { type: entry.type, title: call.spec.title, text, hasOwn: hasOwn(call), ...(isCritical(call) && { timeOut: 0 }), ...(aboutOf(call) && { about: aboutOf(call) }) };
            return { spec, entry, element: null, $toast: null, heard: [], published: [], ended: null, starved: 0, place: 'list', wasListed: true, wasDrawn: call.wasDrawn, time, number: call.number };
        }).filter(Boolean);
        const lost = expected.find(call => !call.isFound && !call.mayEnd);
        if (lost) world.broken ??= `call ${lost.number} is lost with the load`;
        if (found.length > Math.max(LIMIT, critical + 1)) world.broken ??= `the load found ${found.length} entries`;
        return found.reverse();
    }

    // The rules

    const rules = {
        'a call returns its own element': () => world.broken,
        'no error but the caller\'s': () => world.errors.find(message => message !== 'of the caller'),
        'a critical message is there until someone ends it': () => {
            const lost = world.calls.find(call => isCritical(call) && !call.spec.silenced && !call.ended && !call.mayEnd
                && !['screen', 'waiting', 'list'].includes(call.place) && !(call.isDismissed && call.place === 'leaving'));
            return lost && `call ${lost.number} is ${lost.place}`;
        },
        'a failure is kept until someone ends it': () => {
            const lost = world.calls.find(call => isFailure(call) && isNotification(call) && !call.spec.silenced && !call.ended && !call.mayEnd && call.place === 'gone');
            return lost && `call ${lost.number} is gone`;
        },
        'work in progress is there until someone ends it': () => {
            const lost = world.calls.find(call => isProgress(call) && !call.spec.silenced && !call.ended && !call.mayEnd && call.place !== 'screen');
            return lost && `call ${lost.number} is ${lost.place}`;
        },
        'a full list lets its oldest entry go': () => {
            const listed = world.calls.filter(({ place }) => place === 'list');
            return listed.length > Math.max(LIMIT, listed.filter(isCritical).length + 1) && `it holds ${listed.length}`;
        },
        'running work is there until someone ends it': () => {
            const lost = world.calls.find(call => isWork(call) && !call.ended && !['screen', 'waiting', 'leaving', 'running'].includes(call.place));
            return lost && `call ${lost.number} is ${lost.place}`;
        },
        'the end of running work wins': () => {
            const stale = !world.isMoving && world.calls.find(call => isWork(call) && call.ended && call.place !== 'gone');
            return stale && `call ${stale.number}, ended by its ${stale.ended}, is ${stale.place}`;
        },
        'work without a toast has its card for as long as its source says': () => {
            const lost = [...world.sources].find(([, { card }]) => !store().workshop.contains(card));
            return lost && `the card of ${lost[0]} is not there`;
        },
        'the reply has its card from its start to its end, whatever works beside it': () => {
            const count = findSourceCards('Writing a reply…').length;
            return !world.isMoving && count !== Number(world.reply) && `it has ${count}`;
        },
        'a character that writes has one card until its last message is there': () => {
            const [shown, wanted] = [findSourceCards('Writing a message…'), [...new Set(world.typing.map(({ who }) => who))]].map(names => names.sort().join());
            return !world.isMoving && shown !== wanted && `the cards are of ${shown || 'nobody'}, not of ${wanted || 'nobody'}`;
        },
        'the open centre has a row for each piece of running work, in the order that they started': () => {
            if (!world.isSettled || !centre.isOpen) return null;
            const [drawn, wanted] = [rows(), runningCards()].map(cards => cards.map(card => card.querySelector('.toast-title, .sb-running-task__title')?.textContent || card.textContent.trim()));
            return drawn.length !== wanted.length && `it has ${drawn.length} rows, not ${wanted.length}`;
        },
        'the banner of running work leaves by itself': () => {
            const stuck = world.calls.find(({ lingered }) => lingered > LONGEST_TURN);
            return stuck && `call ${stuck.number} has been on screen for ${stuck.lingered} ms`;
        },
        'running work that starts under Do Not Disturb or an open list has no banner': () => {
            const loud = world.calls.find(call => isWork(call) && call.isQuiet && ['screen', 'waiting'].includes(call.place));
            return loud && `call ${loud.number} is ${loud.place}`;
        },
        'the ring stands for the work that runs, and for how far it is': () => {
            if (world.isMoving) return null;
            const works = [...world.calls.filter(call => isWork(call) && call.place !== 'gone'), ...[...world.sources.values()].filter(({ hasRing }) => hasRing)];
            const shares = works.map(({ share }) => Number(share ?? NaN));
            const share = works.length > 0 && !shares.some(Number.isNaN) ? shares.reduce((sum, value) => sum + value, 0) / works.length : null;
            const { running } = store();
            return (running.count !== works.length || running.share !== share) && `it says ${JSON.stringify(running)}, not ${works.length} and ${share}`;
        },
        'only the row of a third-party extension has Dismiss': () => {
            const wrong = world.calls.find(({ place, element, spec }) => place === 'running' && element.querySelector('.toast-close-button').hidden === Boolean(spec.isForeign));
            if (wrong) return `call ${wrong.number}`;
            if (!world.isSettled || !centre.isOpen) return null;
            // It stands beside the buttons of the message, which can belong to something else.
            const cards = runningCards();
            const row = rows().findIndex((node, index) => Boolean(node.querySelector('button[title="Dismiss"]')) !== Boolean(world.calls.find(({ element }) => element === cards[index])?.spec.isForeign));
            return row >= 0 && `row ${row + 1}`;
        },
        'a queue moves on': () => {
            const { toasts, notifications } = world.queues;
            const isLeaving = world.calls.some(call => call.place === 'leaving' && isNotification(call) && takesPlace(call) && !store().panel.contains(call.element));
            if (notifications.waiting.length > 0 && notifications.shown.length === 0 && !isLeaving) return 'a notification waits for nothing';
            if (toasts.waiting.length > 0 && !toasts.current) return 'a toast waits for nothing';
            return notifications.shown.length > 1 && 'two banners are on screen';
        },
        'a critical message gets its turn': () => {
            const starved = world.calls.find(call => call.starved > LONGEST_TURN);
            return starved && `call ${starved.number} waited ${starved.starved} ms for an ordinary banner that nobody holds`;
        },
        'the dot stands for what the user has not seen': () => {
            if (centre.isOpen || store().doNotDisturb) return null;
            // A message that waits is none of them: as in GNOME Shell's `MessagesIndicator`, its banner is still to come.
            const unseen = world.calls.find(call => call.place === 'list' && !call.wasDrawn);
            const { indicator } = store();
            if (unseen && indicator !== 'unseen') return `call ${unseen.number} is unseen, and there is no dot`;
            return !unseen && indicator === 'unseen' && 'there is a dot, and nothing is unseen';
        },
        'an action that was never offered is not lost': () => {
            const lost = world.calls.find(call => offersPress(call) && !call.spec.silenced && !call.ended && !call.mayEnd && call.place === 'gone' && !call.wasOnScreen && !call.wasListed);
            return lost && `call ${lost.number} went without a trace`;
        },
        'a notification with an action goes into the list': () => {
            const lost = world.calls.find(call => offersPress(call) && isNotification(call) && takesPlace(call) && !call.ended && !call.mayEnd && call.place === 'gone' && !call.wasListed);
            return lost && `call ${lost.number} went with its banner`;
        },
        'a message that the server kept shows no banner': () => {
            const shown = world.calls.find(call => call.spec.ago !== undefined && isNotification(call) && !call.spec.silenced && ['screen', 'waiting'].includes(call.place));
            return shown && `call ${shown.number} is ${shown.place}`;
        },
        'the list is in the order of time': () => {
            const listed = [...store().list.querySelectorAll('.toast')].map(card => world.calls.find(({ element }) => element === card)).filter(call => call?.place === 'list');
            const wrong = listed.find((call, index) => index > 0 && call.time > listed[index - 1].time);
            return wrong && `call ${wrong.number} stands below an older one`;
        },
        'a banner that the user holds stays': () => {
            const { heldBefore } = world;
            const taken = heldBefore && !heldBefore.ended && !heldBefore.mayEnd && !heldBefore.isDismissed && !centre.isOpen && !world.hasOpened && !isCritical(heldBefore) && isHeld(heldBefore) && ['leaving', 'gone', 'list', 'running'].includes(heldBefore.place);
            return taken && `call ${heldBefore.number} is ${heldBefore.place}`;
        },
        'a card that no finger has is in its place': () => {
            const astray = world.calls.find(({ element }) => element?.isConnected && element !== world.touched && ['transform', 'opacity'].some(name => element.style.getPropertyValue(name)));
            return astray && `call ${astray.number} has the style ${astray.element.getAttribute('style')}`;
        },
        'a replaced banner goes once it is let go': () => {
            const old = world.calls.find(call => call.ended === 'replaced' && call.place === 'screen' && !isHeld(call) && !isHovered(call.element) && !world.isMoving);
            return old && `call ${old.number} is still on screen`;
        },
        'a card that is drawn has no motion left that hides it': () => {
            const hidden = world.calls.find(call => ['screen', 'list', 'running'].includes(call.place)
                && harness.animations.some(({ element, done, fill, cancelled }) => element === call.element && done && fill === 'forwards' && !cancelled));
            return hidden && `call ${hidden.number} (${hidden.place})`;
        },
        'onShown comes before onHidden, and each at most once': () => {
            const wrong = world.calls.find(({ heard, published }) => !['', 'shown', 'hidden', 'shown,hidden'].includes(heard.join()) || !['', 'visible', 'visible,hidden'].includes(published.join()));
            return wrong && `call ${wrong.number} heard ${wrong.heard.join() || 'nothing'}, published ${wrong.published.join()}`;
        },
        'a card that is gone has no observer': () => {
            // One that its caller removes on its way out of the list has the motion of the list before it.
            const watched = !world.isMoving && world.calls.find(({ place, element }) => place === 'gone' && observers.watches(element));
            return watched && `call ${watched.number}`;
        },
        'the storage has what the next load needs, and nothing else': () => {
            if (world.isMoving || isWriteDue()) return null;
            const left = storedKeys().map(readStored);
            const take = (call) => {
                const at = left.findIndex(entry => isCopyOf(entry, call));
                return at >= 0 && left.splice(at, 1);
            };
            const isUncertain = ({ place, mayEnd }) => place === 'leaving' && mayEnd;
            const missing = [...world.calls.filter(isStorable), ...world.elsewhere.filter(({ isOfOldRun }) => !isOfOldRun)].filter(call => !take(call)).find(call => !isUncertain(call));
            if (missing) return `it lacks call ${missing.number}`;
            return left.length > 0 && `it has ${JSON.stringify(left[0])}, which is over`;
        },
        'the focus stays in the open list': () => {
            if (!world.isSettled || !centre.isOpen) return null;
            if (document.activeElement === document.body) return 'it is on the page';
            return document.activeElement.closest('[hidden]') && 'it is on something hidden';
        },
    };

    function check() {
        look();
        for (const [name, rule] of Object.entries(rules)) {
            const broken = !ignore.includes(name) && rule();
            if (broken) return `${name}: ${broken}`;
        }
        return null;
    }

    /** After the last step nobody holds anything, and every message comes to its end. */
    async function drain() {
        unhover();
        steps.release();
        document.activeElement?.blur?.();
        world.listener = 'nothing';
        world.nested = Infinity;
        world.isMoving = false;
        centre.close();
        await steps.dialog({ open: false });
        store().setDoNotDisturb(false);
        let failure = null;
        for (let round = 0; round < 400 && failure === null; round += 1) {
            await pass(LONGEST_TURN);
            failure = check();
            const { toasts, notifications } = world.queues;
            const staying = world.calls.filter(call => call.place === 'screen' && takesPlace(call) && (isCritical(call) || call.spec.timeOut === LONG));
            for (const call of staying) {
                endedBy(call, 'user');
                call.element.querySelector('.toast-close-button').click();
            }
            if (staying.length === 0 && toasts.waiting.length + notifications.waiting.length === 0 && !toasts.current && notifications.shown.length === 0) break;
        }
        if (failure) return failure;
        await pass(1000);
        look();
        const stuck = world.calls.find(call => takesPlace(call) && ['screen', 'waiting', 'leaving', 'hidden'].includes(call.place));
        if (stuck) return `every message comes to its end: call ${stuck.number} is ${stuck.place}`;

        for (const key of ['a', 'b']) steps.source({ key, runs: false });
        await endSources();
        for (const call of world.calls.filter(({ element, place }) => (element ? element.isConnected : place === 'list'))) {
            endedBy(call, call.place === 'list' ? 'user' : 'caller');
            if (call.place === 'list') (call.entry ?? store().entries.find(({ entry }) => entry.element === call.element)?.entry)?.dismiss();
            else harness.toastr.clear(call.$toast, { force: true });
        }
        await pass(1000);
        failure = check();
        if (failure) return failure;
        const silent = world.calls.find(({ spec, ended, heard, wasOnScreen, wasListed, takenByListener }) => spec.callbacks && !takenByListener
            && ((heard.filter(what => what === 'hidden').length !== 1 && !(ended === 'caller' && spec.timeOut === 0))
                || ((wasOnScreen || wasListed) && spec.callbacks !== 'hidden' && !heard.includes('shown'))));
        if (silent && !ignore.includes('told')) return `its caller hears of its end: call ${silent.number} (${silent.ended}) heard ${silent.heard.join() || 'nothing'}`;
        const left = document.querySelectorAll('.toast, .silenced');
        if (left.length > 0) return `a message that is over leaves nothing: ${left.length} elements are in the page`;
        if (jest.getTimerCount() > 0 && !ignore.includes('timers')) return `a message that is over leaves nothing: ${jest.getTimerCount()} timers run`;
        return null;
    }

    /** The app ends its own work. */
    async function endSources() {
        steps.reply({ does: 'end' });
        steps.reply({ does: 'agentEnd' });
        while (world.typing.length > 0) await steps.typing({ ends: 0 });
    }

    /** Takes everything off the page, and out of what the app holds. */
    async function clearPage() {
        world.sources.forEach(({ end }) => end());
        world.sources.clear();
        await endSources();
        document.activeElement?.blur?.();
        document.querySelectorAll('dialog').forEach(node => node.remove());
        centre.close({ animate: false });
        harness.animations.forEach(animation => animation.done || animation.finish());
        await flush();
        harness.animations = [];
        document.querySelectorAll('.toast, .silenced').forEach(node => node.remove());
        movePointer(700, 700);
    }

    async function reset() {
        if (world) {
            world.sources.forEach(({ end }) => end());
            await endSources();
        }
        world = { run: 1, number: 0, elsewhere: [], calls: [], sources: new Map(), typing: [], reply: false, agent: false, raising: [], responses: new Map(), errors: [], broken: null, listener: 'nothing', nested: Infinity, hovered: null, touched: null, swipe: null, pointer: 0, opensIn: 0, queues: { toasts: { waiting: [] }, notifications: { shown: [], waiting: [] } } };
        moveFinger('pointerup', { x: 50, y: 50, time: 0 });
        document.querySelectorAll('dialog').forEach(node => node.remove());
        harness.toastQueue.placeToastContainers();
        centre.close({ animate: false });
        harness.toastr.clear(undefined, { force: true });
        store().clear();
        await flush();
        harness.animations.forEach(animation => animation.done || animation.finish());
        await flush();
        harness.toastr.remove();
        harness.toastQueue.resetToastQueue();
        document.querySelectorAll('#toast-container, #sb-toast-overlay').forEach(node => node.remove());
        await pass(1000);
        jest.clearAllTimers();
        localStorage.clear();
        store().follow(pageOf(world.run));
        store().setDoNotDisturb(false);
        harness.animations = [];
        movePointer(700, 700);
        world.nested = 0;
        harness.reducedMotion = false;
        harness.setColumns(true);
        // An entry can be drawn and the list closed in one step.
        const { requestAnimationFrame } = window;
        if (!requestAnimationFrame.looks) {
            window.requestAnimationFrame = Object.assign(run => requestAnimationFrame((time) => {
                run(time);
                look();
            }), { looks: true });
        }
    }

    /** @returns {Promise<string|null>} The rule that a sequence breaks, with the step. */
    async function run(sequence) {
        await reset();
        for (const [index, step] of sequence.entries()) {
            const held = world.calls.find(call => call.place === 'screen' && isNotification(call) && takesPlace(call) && isHeld(call));
            world.heldBefore = held;
            const wasOpen = centre.isOpen;
            world.hasOpened = false;
            if (world.opensIn > 0 && (world.opensIn -= 1) === 0) openCentre();
            await steps[step.do](step);
            await flush();
            const isOver = step.do === 'wait' && step.ms >= 300;
            world.isSettled = isOver && wasOpen;
            world.isMoving = !isOver;
            const broken = check();
            if (broken) return `step ${index + 1} (${step.do}) breaks a rule. ${broken}`;
        }
        const broken = await drain();
        return broken && `at the end: ${broken}`;
    }

    /** Leaves out steps for as long as the sequence still breaks the same rule. @returns {Promise<Record<string, any>[]>} */
    async function shrink(sequence) {
        const rule = broken => broken?.replace(/^.*? breaks a rule\. |^at the end: /, '').split(':')[0];
        const broken = rule(await run(sequence));
        const stillBreaks = async candidate => rule(await run(candidate)) === broken;
        let current = sequence;
        for (let size = Math.ceil(current.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
            for (let at = 0; at < current.length;) {
                const shorter = [...current.slice(0, at), ...current.slice(at + size)];
                if (shorter.length > 0 && await stillBreaks(shorter)) current = shorter;
                else at += size;
            }
        }
        // The options of each call that do not matter go too.
        for (const [index, step] of current.entries()) {
            for (const key of Object.keys(step)) {
                if (['do', 'type', 'text', 'ms', 'card', 'key', 'on', 'does', 'count', 'open', 'runs', 'who', 'way', 'how'].includes(key)) continue;
                const candidate = current.with(index, Object.fromEntries(Object.entries(current[index]).filter(([name]) => name !== key)));
                if (await stillBreaks(candidate)) current = candidate;
            }
        }
        return current;
    }

    // The focus can go to an entry as the list closes.
    document.addEventListener('focusin', () => world && look());

    return {
        run,
        shrink,
        listen,
        noteError: message => world.errors.push(message),
        isHovered,
    };
}
