/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Jest tests. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const {
    MAX_HOLD_BEFORE_PULL_MS,
    MAX_OVERSHOOT_PX,
    RELOAD_THRESHOLD_PX,
    TOP_EDGE_GUARD_PX,
    TRACKING_START_PX,
    createPullGesture,
    getArmingBlocker,
    getPullBlocker,
    getStateBlocker,
    getTouchStartBlocker,
    initPullToReload,
    resistedPull,
} = await import('../../../public/scripts/sillybunny-pull-to-reload.js');

/** The finger travel that gives exactly `pull` px of resisted pull (inside the linear part). */
const fingerFor = pull => TRACKING_START_PX + pull / 0.5;

describe('resistedPull', () => {
    test('follows half of the finger travel up to the threshold', () => {
        expect(resistedPull(0)).toBe(0);
        expect(resistedPull(100)).toBe(50);
        expect(resistedPull(2 * RELOAD_THRESHOLD_PX)).toBe(RELOAD_THRESHOLD_PX);
    });

    test('slows down past the threshold and never passes it by more than the overshoot', () => {
        const near = resistedPull(2 * RELOAD_THRESHOLD_PX + 40);
        const far = resistedPull(10_000);
        expect(near).toBeGreaterThan(RELOAD_THRESHOLD_PX);
        expect(near).toBeLessThan(RELOAD_THRESHOLD_PX + 20);
        expect(far).toBeLessThanOrEqual(RELOAD_THRESHOLD_PX + MAX_OVERSHOOT_PX);
        expect(far).toBeGreaterThan(RELOAD_THRESHOLD_PX + MAX_OVERSHOOT_PX - 0.5);
    });

    test('ignores a negative travel', () => {
        expect(resistedPull(-30)).toBe(0);
    });
});

describe('createPullGesture', () => {
    function setup() {
        const log = [];
        const gesture = createPullGesture({
            onTrack: () => log.push('track'),
            onPull: (pull, ready) => log.push(['pull', Math.round(pull), ready]),
            onReady: () => log.push('ready'),
            onRelease: reached => log.push(['release', reached]),
            onCancel: reason => log.push(['cancel', reason]),
        });
        const at = (y, { x = 100, time = 50, touches = 1, defaultPrevented = false } = {}) => ({ x, y: 200 + y, time, touches, defaultPrevented });
        gesture.begin({ x: 100, y: 200, time: 0 });
        return { gesture, log, at };
    }

    test('starts tracking after 10px of downward travel and reports the resisted pull', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(9));
        expect(gesture.phase).toBe('armed');
        gesture.move(at(TRACKING_START_PX));
        expect(gesture.phase).toBe('pulling');
        gesture.move(at(TRACKING_START_PX + 60));
        expect(log).toEqual(['track', ['pull', 0, false], ['pull', 30, false]]);
    });

    test('announces the threshold once, and a release past it is a reach', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(fingerFor(RELOAD_THRESHOLD_PX)));
        gesture.move(at(fingerFor(RELOAD_THRESHOLD_PX) + 30));
        gesture.move(at(fingerFor(RELOAD_THRESHOLD_PX) - 20));
        gesture.move(at(fingerFor(RELOAD_THRESHOLD_PX) + 10));
        expect(log.filter(entry => entry === 'ready')).toHaveLength(1);
        gesture.release();
        expect(log.at(-1)).toEqual(['release', true]);
    });

    test('a release before the threshold reports no reach', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(fingerFor(RELOAD_THRESHOLD_PX - 10)));
        gesture.release();
        expect(log).not.toContain('ready');
        expect(log.at(-1)).toEqual(['release', false]);
    });

    test('a pull that went back under the threshold is not a reach', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(fingerFor(RELOAD_THRESHOLD_PX + 10)));
        gesture.move(at(fingerFor(RELOAD_THRESHOLD_PX - 30)));
        gesture.release();
        expect(log.at(-1)).toEqual(['release', false]);
    });

    test('a mostly horizontal move lets go for good', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(TRACKING_START_PX, { x: 100 + 20 }));
        expect(gesture.phase).toBe('idle');
        gesture.move(at(200, { x: 100 + 20 }));
        gesture.release();
        expect(log).toEqual([]);
    });

    test('a sideways move before any downward travel lets go for good', () => {
        const { gesture, at } = setup();
        gesture.move(at(2, { x: 100 + TRACKING_START_PX }));
        expect(gesture.phase).toBe('idle');
        gesture.move(at(120));
        expect(gesture.phase).toBe('idle');
    });

    test('an upward move lets go for good', () => {
        const { gesture, at } = setup();
        gesture.move(at(-TRACKING_START_PX));
        expect(gesture.phase).toBe('idle');
        gesture.move(at(100));
        expect(gesture.phase).toBe('idle');
    });

    test('a vertical to horizontal ratio under 1.5 is not a pull', () => {
        const { gesture, at } = setup();
        gesture.move(at(30, { x: 100 + 21 }));
        expect(gesture.phase).toBe('idle');
        const { gesture: second, at: secondAt } = setup();
        second.move(secondAt(30, { x: 100 + 20 }));
        expect(second.phase).toBe('pulling');
    });

    test('a finger that waited before it moved is a press and not a pull', () => {
        const { gesture, at } = setup();
        gesture.move(at(TRACKING_START_PX, { time: MAX_HOLD_BEFORE_PULL_MS + 1 }));
        expect(gesture.phase).toBe('idle');
    });

    test('a turn to the side during the pull cancels it', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(60));
        gesture.move(at(60, { x: 100 + 50 }));
        expect(log.at(-1)).toEqual(['cancel', 'horizontal']);
        expect(gesture.phase).toBe('idle');
    });

    test('the finger going back above where it started cancels the pull', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(40));
        gesture.move(at(-1));
        expect(log.at(-1)).toEqual(['cancel', 'reversed']);
    });

    test('a second finger cancels the pull', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(40));
        gesture.move(at(60, { touches: 2 }));
        expect(log.at(-1)).toEqual(['cancel', 'multi-touch']);
    });

    test('a touchmove that the page claimed cancels the pull', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(40));
        gesture.move(at(60, { defaultPrevented: true }));
        expect(log.at(-1)).toEqual(['cancel', 'claimed']);
    });

    test('cancel() ends a pull without a release, and ignores an idle gesture', () => {
        const { gesture, log, at } = setup();
        gesture.move(at(40));
        gesture.cancel('scrolled');
        gesture.cancel('scrolled');
        gesture.release();
        expect(log.filter(entry => Array.isArray(entry) && entry[0] === 'cancel')).toEqual([['cancel', 'scrolled']]);
        expect(log.some(entry => Array.isArray(entry) && entry[0] === 'release')).toBe(false);
    });

    test('a tap that never moved ends with no callback', () => {
        const { gesture, log } = setup();
        gesture.release();
        expect(log).toEqual([]);
    });
});

/** The page, as far as the arming rules read it. */
function buildPage() {
    document.body.innerHTML = `
        <div id="top-bar"><button id="bar-button">Menu</button></div>
        <div id="sheld">
            <div id="chat"><div class="mes"><div id="mes-text">Hello</div></div></div>
            <div id="form_sheld"><textarea id="send_textarea"></textarea></div>
        </div>
        <section id="sb-settings-page"><div id="scroller" style="overflow:auto"><div id="row">A row</div></div></section>
        <section id="timeline-host"><div id="sb_conversation_timeline" class="sb-conversation-timeline"><div id="bubble">Hi</div></div></section>
    `;
    document.documentElement.removeAttribute('data-sb-pull-to-reload');
}

function touchStartEvent(target, { y = 200, x = 100, count = 1, defaultPrevented = false } = {}) {
    return {
        target,
        defaultPrevented,
        touches: Array.from({ length: count }, (_, index) => ({ clientX: x + index * 40, clientY: y })),
    };
}

describe('getArmingBlocker', () => {
    const env = () => ({ win: window, doc: document, isReplyPending: () => false });
    const arm = (target, options) => getArmingBlocker(touchStartEvent(target, options), env());

    beforeEach(() => {
        buildPage();
        window.matchMedia = query => ({ matches: query === '(pointer: coarse)' });
    });
    afterEach(() => {
        document.body.innerHTML = '';
    });

    test('a touch start reads no page-wide state: unsent work and layers are checked once the touch is a pull', () => {
        const isReplyPending = jest.fn(() => true);
        const row = document.getElementById('row');
        expect(getTouchStartBlocker(touchStartEvent(row), { ...env(), isReplyPending })).toBeNull();
        expect(isReplyPending).not.toHaveBeenCalled();
        expect(getPullBlocker({ ...env(), isReplyPending })).toBe('generating');
        expect(isReplyPending).toHaveBeenCalled();
    });

    test('arms for a plain touch on a page that sits at its top', () => {
        expect(arm(document.getElementById('row'))).toBeNull();
    });

    test('stays off while the switch is off, and on for any other value', () => {
        document.documentElement.setAttribute('data-sb-pull-to-reload', 'false');
        expect(arm(document.getElementById('row'))).toBe('switch-off');
        document.documentElement.setAttribute('data-sb-pull-to-reload', 'true');
        expect(arm(document.getElementById('row'))).toBeNull();
    });

    test('needs exactly one touch', () => {
        expect(arm(document.getElementById('row'), { count: 2 })).toBe('multi-touch');
    });

    test('keeps out of the top edge zone that the Android title bar owns', () => {
        expect(arm(document.getElementById('row'), { y: TOP_EDGE_GUARD_PX - 1 })).toBe('top-edge');
        expect(arm(document.getElementById('row'), { y: TOP_EDGE_GUARD_PX })).toBeNull();
    });

    test('keeps out of the top bar', () => {
        expect(arm(document.getElementById('bar-button'), { y: 120 })).toBe('excluded-surface');
    });

    test('keeps out of a Roleplay chat and out of a Conversation timeline', () => {
        expect(arm(document.getElementById('mes-text'))).toBe('not-a-page');
        expect(arm(document.getElementById('bubble'))).toBe('excluded-surface');
    });

    test('a toast or any other element over the chat belongs to the chat, and is not a page', () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="toast-container"><div id="toast">Saved</div></div>');
        expect(arm(document.getElementById('toast'))).toBe('not-a-page');
    });

    test('the Characters page and the Settings page are pages', () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="right-nav-panel"><div id="character-row">A character</div></div>');
        expect(arm(document.getElementById('character-row'))).toBeNull();
        expect(arm(document.getElementById('row'))).toBeNull();
    });

    test('Home is drawn inside the chat, and stays pullable', () => {
        document.getElementById('sheld').setAttribute('data-sb-home', 'on');
        expect(arm(document.getElementById('mes-text'))).toBeNull();
    });

    test('keeps out of the composer and out of a dialog', () => {
        expect(arm(document.getElementById('send_textarea'))).toBe('excluded-surface');
        document.body.insertAdjacentHTML('beforeend', '<dialog open><p id="in-dialog">Hello</p></dialog>');
        expect(arm(document.getElementById('in-dialog'))).toBe('excluded-surface');
    });

    test('a text node target counts as its parent element', () => {
        expect(arm(document.getElementById('mes-text').firstChild)).toBe('not-a-page');
        expect(arm(document.getElementById('row').firstChild)).toBeNull();
    });

    test('needs every scrolled ancestor at its top', () => {
        const scroller = document.getElementById('scroller');
        scroller.scrollTop = 40;
        expect(arm(document.getElementById('row'))).toBe('scrolled');
        scroller.scrollTop = 0;
        document.getElementById('sb-settings-page').scrollTop = 5;
        expect(arm(document.getElementById('row'))).toBe('scrolled');
        document.getElementById('sb-settings-page').scrollTop = 0;
        document.documentElement.scrollTop = 12;
        expect(arm(document.getElementById('row'))).toBe('scrolled');
        document.documentElement.scrollTop = 0;
        expect(arm(document.getElementById('row'))).toBeNull();
    });

    test('keeps out of a target that handles the gesture itself', () => {
        const row = document.getElementById('row');
        const computed = window.getComputedStyle;
        // jsdom does not know `touch-action`, so the computed value is stubbed for the one element.
        window.getComputedStyle = element => (element === row ? { getPropertyValue: () => 'none' } : computed(element));
        try {
            expect(arm(row)).toBe('touch-action-none');
        } finally {
            window.getComputedStyle = computed;
        }
        expect(arm(row, { defaultPrevented: true })).toBe('claimed');
    });

    describe('what a reload would drop', () => {
        const state = isReplyPending => getStateBlocker({ doc: document, isReplyPending });

        test('is nothing on a clean page', () => {
            expect(state(() => false)).toBeNull();
        });

        test('a focused text entry blocks, and a focused button does not', () => {
            document.body.insertAdjacentHTML('beforeend', '<input id="name" type="text"><button id="plain">x</button>');
            document.getElementById('plain').focus();
            expect(state(() => false)).toBeNull();
            document.getElementById('name').focus();
            expect(state(() => false)).toBe('typing');
        });

        test('a reply that is being generated blocks, whichever flag says so', () => {
            expect(state(() => true)).toBe('generating');
            expect(getArmingBlocker(touchStartEvent(document.getElementById('row')), { ...env(), isReplyPending: () => true })).toBe('generating');
        });

        test('an inline message edit blocks', () => {
            document.getElementById('sheld').setAttribute('data-sb-message-editing', '');
            expect(state(() => false)).toBe('editing');
            document.getElementById('sheld').removeAttribute('data-sb-message-editing');
            document.getElementById('sheld').setAttribute('data-sb-conversation-editing', '');
            expect(state(() => false)).toBe('editing');
            document.getElementById('sheld').removeAttribute('data-sb-conversation-editing');
            document.getElementById('chat').insertAdjacentHTML('beforeend', '<textarea class="edit_textarea"></textarea>');
            expect(state(() => false)).toBe('editing');
        });

        test('text in either composer blocks, and blank space does not', () => {
            const roleplay = document.getElementById('send_textarea');
            roleplay.value = '   ';
            expect(state(() => false)).toBeNull();
            roleplay.value = 'unsent';
            expect(state(() => false)).toBe('unsent-text');
            roleplay.value = '';
            document.body.insertAdjacentHTML('beforeend', '<textarea id="sb_conversation_input"></textarea>');
            document.getElementById('sb_conversation_input').value = 'hi';
            expect(state(() => false)).toBe('unsent-text');
        });

        test('an attachment or a reply that waits in the Conversation composer blocks', () => {
            document.body.insertAdjacentHTML('beforeend', '<div id="sb_conversation_attachment_preview" hidden></div>');
            expect(state(() => false)).toBeNull();
            document.getElementById('sb_conversation_attachment_preview').hidden = false;
            expect(state(() => false)).toBe('unsent-text');
        });

        test('an editor that shows its unsaved mark blocks, and a hidden mark does not', () => {
            document.body.insertAdjacentHTML('beforeend', '<span class="sb-editor-dirty" hidden></span>');
            expect(state(() => false)).toBeNull();
            document.querySelector('.sb-editor-dirty').hidden = false;
            expect(state(() => false)).toBe('unsaved-editor');
        });

        test('a visible connection profile unsaved mark does not block pull-to-reload', () => {
            document.body.insertAdjacentHTML('beforeend', '<span class="sb-editor-dirty sb-connections-profile-dirty"></span>');
            expect(state(() => false)).toBeNull();
        });

        test('the config editor that has unsaved changes blocks', () => {
            document.body.insertAdjacentHTML('beforeend', '<span class="sb-server-inline-state" data-state="saved"></span>');
            expect(state(() => false)).toBeNull();
            document.querySelector('.sb-server-inline-state').dataset.state = 'dirty';
            expect(state(() => false)).toBe('unsaved-editor');
        });
    });

    describe('layers that sit on top of the page', () => {
        const rectsOf = Element.prototype.getClientRects;
        beforeEach(() => {
            // jsdom has no layout, so every element reports no box and the Back stack would see no layer.
            Element.prototype.getClientRects = () => [{}];
        });
        afterEach(() => {
            Element.prototype.getClientRects = rectsOf;
        });

        test('an open popover or menu blocks a pull on the page behind it', () => {
            document.body.insertAdjacentHTML('beforeend', '<div class="sb-action-popover"></div>');
            expect(arm(document.getElementById('row'))).toBe('layer:popup-layer');
        });

        test('Universal Search blocks a pull on the page behind it', () => {
            document.body.insertAdjacentHTML('beforeend', '<div id="sb-universal-search" class="is-open"></div>');
            expect(arm(document.getElementById('row'))).toBe('layer:universal-search');
        });

        test('the Settings page is a page, so a pull on it stays possible', () => {
            expect(arm(document.getElementById('row'))).toBeNull();
        });
    });
});

describe('initPullToReload', () => {
    let queue;
    let reload;
    let buzz;
    let instance;
    let blocked;

    const schedule = callback => {
        queue.push(callback);
        return queue.length;
    };
    const flushFrames = () => {
        while (queue.length) queue.shift()();
    };

    function fire(type, target, { touches = [], timeStamp = 10, defaultPrevented = false } = {}) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
            touches: { value: touches.map(([clientX, clientY]) => ({ clientX, clientY })) },
            changedTouches: { value: touches.map(([clientX, clientY]) => ({ clientX, clientY })) },
            timeStamp: { value: timeStamp },
            defaultPrevented: { value: defaultPrevented },
        });
        target.dispatchEvent(event);
        return event;
    }

    /** A pull that ends with the finger lifted at `travel` px below where it started. */
    function pullAndRelease(target, travel, { x = 100, y = 200, steps = 6 } = {}) {
        fire('touchstart', target, { touches: [[x, y]], timeStamp: 0 });
        for (let step = 1; step <= steps; step += 1) {
            fire('touchmove', target, { touches: [[x, y + (travel * step) / steps]], timeStamp: step * 8 });
        }
        fire('touchend', target, { touches: [], timeStamp: steps * 8 + 8 });
        flushFrames();
    }

    beforeEach(() => {
        buildPage();
        window.matchMedia = query => ({ matches: query === '(pointer: coarse)' });
        queue = [];
        blocked = false;
        reload = jest.fn();
        buzz = jest.fn();
        instance = initPullToReload({ win: window, doc: document, reload, buzz, isReplyPending: () => blocked, schedule, unschedule: () => {} });
    });
    afterEach(() => {
        instance?.dispose();
        document.body.innerHTML = '';
    });

    test('does nothing on a device with a fine pointer', () => {
        instance.dispose();
        window.matchMedia = query => ({ matches: query === '(pointer: fine)' || query === '(hover: hover)' });
        expect(initPullToReload({ win: window, doc: document })).toBeNull();
    });

    test('a pull past the threshold reloads once, after a frame that shows the spinning state', () => {
        const row = document.getElementById('row');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        fire('touchmove', row, { touches: [[100, 200 + fingerFor(RELOAD_THRESHOLD_PX) + 12]], timeStamp: 20 });
        expect(buzz).toHaveBeenCalledTimes(1);
        fire('touchend', row, { touches: [], timeStamp: 40 });
        expect(reload).not.toHaveBeenCalled();
        flushFrames();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(document.querySelector('.sb-pull-indicator')?.getAttribute('data-state')).toBe('reloading');
    });

    test('a pull that stays under the threshold does not reload, and the indicator goes away', () => {
        pullAndRelease(document.getElementById('row'), fingerFor(RELOAD_THRESHOLD_PX - 15));
        expect(reload).not.toHaveBeenCalled();
        expect(buzz).not.toHaveBeenCalled();
        expect(document.querySelector('.sb-pull-indicator')?.getAttribute('data-state')).toBe('idle');
    });

    test('a pull that starts in a chat, in the top edge zone or with the switch off does not reload', () => {
        pullAndRelease(document.getElementById('mes-text'), 300);
        pullAndRelease(document.getElementById('bubble'), 300);
        pullAndRelease(document.getElementById('row'), 300, { y: 10 });
        document.documentElement.setAttribute('data-sb-pull-to-reload', 'false');
        pullAndRelease(document.getElementById('row'), 300);
        expect(reload).not.toHaveBeenCalled();
    });

    test('a second finger during the pull cancels it', () => {
        const row = document.getElementById('row');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        fire('touchmove', row, { touches: [[100, 330]], timeStamp: 20 });
        fire('touchstart', row, { touches: [[100, 330], [160, 330]], timeStamp: 30 });
        fire('touchmove', row, { touches: [[100, 420]], timeStamp: 40 });
        fire('touchend', row, { touches: [], timeStamp: 50 });
        flushFrames();
        expect(reload).not.toHaveBeenCalled();
    });

    test('a scroll during the pull cancels it, and so does touchcancel', () => {
        const row = document.getElementById('row');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        fire('touchmove', row, { touches: [[100, 330]], timeStamp: 20 });
        fire('scroll', document.getElementById('scroller'));
        fire('touchend', row, { touches: [], timeStamp: 40 });
        flushFrames();
        expect(reload).not.toHaveBeenCalled();

        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        fire('touchmove', row, { touches: [[100, 330]], timeStamp: 20 });
        fire('touchcancel', row, { touches: [], timeStamp: 30 });
        fire('touchend', row, { touches: [], timeStamp: 40 });
        flushFrames();
        expect(reload).not.toHaveBeenCalled();
    });

    test('a scroll of the page cancels the pull, and a scroll of an unrelated box does not', () => {
        const row = document.getElementById('row');
        const unrelated = document.getElementById('bubble');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        fire('touchmove', row, { touches: [[100, 200 + fingerFor(RELOAD_THRESHOLD_PX) + 12]], timeStamp: 20 });
        fire('scroll', unrelated);
        fire('touchend', row, { touches: [], timeStamp: 40 });
        flushFrames();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    test('a scroll of the document cancels the pull', () => {
        const row = document.getElementById('row');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        fire('touchmove', row, { touches: [[100, 330]], timeStamp: 20 });
        fire('scroll', document);
        fire('touchend', row, { touches: [], timeStamp: 40 });
        flushFrames();
        expect(reload).not.toHaveBeenCalled();
    });

    test('a mostly horizontal swipe never reloads', () => {
        const row = document.getElementById('row');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        for (let step = 1; step <= 8; step += 1) {
            fire('touchmove', row, { touches: [[100 + step * 40, 200 + step * 12]], timeStamp: step * 8 });
        }
        fire('touchend', row, { touches: [], timeStamp: 100 });
        flushFrames();
        expect(reload).not.toHaveBeenCalled();
    });

    test('a reply that started during the pull stops the reload at release', () => {
        const row = document.getElementById('row');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        fire('touchmove', row, { touches: [[100, 200 + fingerFor(RELOAD_THRESHOLD_PX) + 12]], timeStamp: 20 });
        blocked = true;
        fire('touchend', row, { touches: [], timeStamp: 40 });
        flushFrames();
        expect(reload).not.toHaveBeenCalled();
    });

    test('text typed into the composer during the pull stops the reload at release', () => {
        const row = document.getElementById('row');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        fire('touchmove', row, { touches: [[100, 200 + fingerFor(RELOAD_THRESHOLD_PX) + 12]], timeStamp: 20 });
        document.getElementById('send_textarea').value = 'a draft';
        fire('touchend', row, { touches: [], timeStamp: 40 });
        flushFrames();
        expect(reload).not.toHaveBeenCalled();
    });

    test('after the reload started, further touches arm nothing', () => {
        pullAndRelease(document.getElementById('row'), 400);
        expect(reload).toHaveBeenCalledTimes(1);
        pullAndRelease(document.getElementById('row'), 400);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    test('draws at most once per frame while the finger moves', () => {
        const row = document.getElementById('row');
        fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
        for (let step = 1; step <= 20; step += 1) {
            fire('touchmove', row, { touches: [[100, 200 + step * 5]], timeStamp: step * 4 });
        }
        expect(queue).toHaveLength(1);
        flushFrames();
        const disc = document.querySelector('.sb-pull-indicator__disc');
        expect(disc.style.transform).toMatch(/^translate3d\(0, -?[\d.]+px, 0\)$/);
        expect(Number(disc.style.opacity)).toBeGreaterThan(0);
    });

    describe('listeners', () => {
        function recordListeners() {
            const added = [];
            const removed = [];
            const addOriginal = document.addEventListener.bind(document);
            const removeOriginal = document.removeEventListener.bind(document);
            document.addEventListener = (type, handler, options) => {
                added.push({ type, passive: options?.passive });
                return addOriginal(type, handler, options);
            };
            document.removeEventListener = (type, handler, options) => {
                removed.push(type);
                return removeOriginal(type, handler, options);
            };
            return {
                added,
                removed,
                restore() {
                    document.addEventListener = addOriginal;
                    document.removeEventListener = removeOriginal;
                },
            };
        }

        test('only touchstart stays registered between gestures, and every listener is passive', () => {
            instance.dispose();
            const recorder = recordListeners();
            try {
                instance = initPullToReload({ win: window, doc: document, reload, buzz, isReplyPending: () => false, schedule, unschedule: () => {} });
                expect(recorder.added).toEqual([{ type: 'touchstart', passive: true }]);

                pullAndRelease(document.getElementById('row'), 40);
                const followers = recorder.added.slice(1).map(entry => entry.type).sort();
                expect(followers).toEqual(['scroll', 'touchcancel', 'touchend', 'touchmove']);
                expect(recorder.added.every(entry => entry.passive === true)).toBe(true);
                expect([...recorder.removed].sort()).toEqual(followers);
            } finally {
                recorder.restore();
            }
        });

        test('a touch that cannot arm adds no follower', () => {
            instance.dispose();
            const recorder = recordListeners();
            try {
                instance = initPullToReload({ win: window, doc: document, reload, buzz, isReplyPending: () => false, schedule, unschedule: () => {} });
                pullAndRelease(document.getElementById('mes-text'), 200);
                expect(recorder.added).toHaveLength(1);
            } finally {
                recorder.restore();
            }
        });

        test('dispose() removes touchstart and the followers of a gesture in progress', () => {
            const row = document.getElementById('row');
            fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
            fire('touchmove', row, { touches: [[100, 330]], timeStamp: 20 });
            instance.dispose();
            instance = null;
            fire('touchmove', row, { touches: [[100, 500]], timeStamp: 30 });
            fire('touchend', row, { touches: [], timeStamp: 40 });
            fire('touchstart', row, { touches: [[100, 200]], timeStamp: 0 });
            fire('touchmove', row, { touches: [[100, 500]], timeStamp: 30 });
            fire('touchend', row, { touches: [], timeStamp: 40 });
            flushFrames();
            expect(reload).not.toHaveBeenCalled();
        });
    });
});
