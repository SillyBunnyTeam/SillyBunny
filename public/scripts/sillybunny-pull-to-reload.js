/**
 * Pull to Reload for touch devices (the Android app's WebView and mobile browsers): a deliberate downward pull on a
 * page that sits at its top reloads the page.
 *
 * It only starts where a reload cannot lose work. `getArmingBlocker()` decides once at `touchstart`, and the state
 * conditions are read again at release. The gesture never starts in a chat, in a layer that is open on top of the page,
 * or while text, a reply, an inline edit or an editor holds something that a reload would drop.
 *
 * Only `touchstart` stays registered between gestures. The listeners that follow a finger exist from the arming
 * `touchstart` to the end of the gesture, and every one of them is passive, so scrolling stays on the compositor.
 * This module never touches history, so the browser Back sentinel is left as it is.
 */

import { resolveTopmostBackTarget } from './sillybunny-android-bridge.js';
import { avoidsAutoTextFocus, isTextEntryElement } from './sillybunny-editor/touch-focus.js';
import { haptic } from './sillybunny-haptics.js';
import { prefersReducedMotion } from './sillybunny-motion.js';

export const PULL_STYLESHEET = Object.freeze({ href: 'css/sillybunny-pull-to-reload.css?v=20261204a', id: 'sb-pull-to-reload-css' });

/**
 * A drag that starts in the top 24dp of the Android app belongs to its title-bar reveal gesture. A pull that starts
 * 32 CSS px or more below the top of the viewport never overlaps it. Keep this above that 24dp zone.
 */
export const TOP_EDGE_GUARD_PX = 32;

/** The finger travel that decides whether a touch is a pull or something else. */
export const TRACKING_START_PX = 10;
/** The pull must be at least this many times longer than the sideways drift. */
export const VERTICAL_DOMINANCE = 1.5;
/** A finger that stays down this long before it moves is a press, such as the start of a row drag, and not a pull. */
export const MAX_HOLD_BEFORE_PULL_MS = 350;
/** The share of the finger travel that the indicator follows. */
export const PULL_RESISTANCE = 0.5;
/** The resisted pull, in CSS px, at which a release reloads. */
export const RELOAD_THRESHOLD_PX = 80;
/** The most that the resisted pull can pass the threshold. */
export const MAX_OVERSHOOT_PX = 40;

/** How far above its resting place the disc starts, so that it is hidden behind the clip edge at no pull. */
const DISC_HIDDEN_OFFSET_PX = 48;
/** Where the disc rests under reduced motion, which shows it without a slide. */
const DISC_REST_OFFSET_PX = 16;
/** The turn of the arc that the full distance to the threshold adds. */
const ARC_TURN_AT_THRESHOLD_DEG = 270;

const PULL_DISABLED_ATTRIBUTE = 'data-sb-pull-to-reload';

// A touch arms only on a page: Home, or a page that is open on top of the chat (Settings with the Backend and Customize
// pages, and the Characters page). The chat is the base surface, and everything that floats over it (a toast, a sprite,
// a floating button) belongs to it, so a pull that starts there is never a page pull. A page that is not listed here
// does not get the gesture, which is the safe failure.
const PAGE_ROOT_SELECTOR = '#sb-settings-page, #right-nav-panel, #left-nav-panel';

// A pull inside these never arms, also where they sit on a page.
const EXCLUDED_SURFACE_SELECTOR = [
    '#top-bar',
    '.sb-conversation-timeline',
    '#form_sheld',
    '#sb_conversation_form',
    '#sb-bottom-chat-bar',
    'dialog',
].join(', ');

// Layers that the Back stack lists and that sit on top of a page. The pages themselves (Settings and its subpages,
// editor list views) are not in this set, because a pull is meant to work on them.
const BLOCKING_LAYER_KINDS = new Set([
    'popup-layer',
    'dialog',
    'floating-window',
    'universal-search',
    'side-panel',
    'floating-drawer',
    'inline-message-edit',
    'chat-search',
]);

const INLINE_EDIT_SELECTOR = '#curEditTextarea, #chat .edit_textarea, #chat .reasoning_edit_textarea, .sb-conversation-message.is-editing';
const COMPOSER_INPUT_IDS = ['send_textarea', 'sb_conversation_input'];
const PENDING_COMPOSER_ITEM_SELECTOR = '#sb_conversation_attachment_preview:not([hidden]), #sb_conversation_reply_preview:not([hidden])';
// Every explicit-save editor shows `.sb-editor-dirty` while it has changes; exclude the connection profile dot because live connection settings already save on change.
const UNSAVED_EDITOR_SELECTOR = '.sb-editor-dirty:not([hidden]):not(.sb-connections-profile-dirty), .sb-server-inline-state[data-state="dirty"]';
const PENDING_REPLY_SELECTOR = '.sb-conversation-typing-indicator, .sb-conversation-image-pending';

/**
 * The pull that the indicator shows for a finger travel. It follows the finger at `PULL_RESISTANCE` up to the
 * threshold, then slows down smoothly and never passes the threshold by more than `MAX_OVERSHOOT_PX`.
 * @param {number} fingerPx Travel past the point where tracking started.
 * @returns {number}
 */
export function resistedPull(fingerPx) {
    const linear = Math.max(0, fingerPx) * PULL_RESISTANCE;
    if (linear <= RELOAD_THRESHOLD_PX) {
        return linear;
    }
    return RELOAD_THRESHOLD_PX + MAX_OVERSHOOT_PX * (1 - Math.exp(-(linear - RELOAD_THRESHOLD_PX) / MAX_OVERSHOOT_PX));
}

/**
 * @typedef {object} PullCallbacks
 * @property {() => void} [onTrack] The touch became a pull.
 * @property {(pull: number, ready: boolean) => void} [onPull] The pull changed; `ready` is true at or past the threshold.
 * @property {() => void} [onReady] The pull reached the threshold for the first time in this gesture.
 * @property {(reached: boolean) => void} [onRelease] The finger lifted from a pull; `reached` says whether it was ready.
 * @property {(reason: string) => void} [onCancel] A pull ended without a release.
 */

/**
 * The gesture state machine. It knows points and times only, so it has no DOM and a test can drive it with plain numbers.
 * Phases: `idle`, `armed` (finger down, direction not decided) and `pulling`. A decision that this is not a pull is final
 * for the touch: the phase goes back to `idle` and later moves of the same touch are ignored.
 * @param {PullCallbacks} [callbacks]
 */
export function createPullGesture(callbacks = {}) {
    let phase = 'idle';
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let pull = 0;
    let ready = false;
    let readyAnnounced = false;

    const reset = () => {
        phase = 'idle';
        pull = 0;
        ready = false;
        readyAnnounced = false;
    };

    const abort = reason => {
        const wasPulling = phase === 'pulling';
        reset();
        if (wasPulling) {
            callbacks.onCancel?.(reason);
        }
    };

    return {
        get phase() {
            return phase;
        },
        /** @param {{ x: number, y: number, time: number }} point */
        begin({ x, y, time }) {
            reset();
            phase = 'armed';
            startX = x;
            startY = y;
            startTime = time;
        },
        /** @param {{ x: number, y: number, time: number, touches: number, defaultPrevented?: boolean }} point */
        move({ x, y, time, touches, defaultPrevented = false }) {
            if (phase === 'idle') {
                return;
            }
            if (touches !== 1) {
                abort('multi-touch');
                return;
            }
            if (defaultPrevented) {
                abort('claimed');
                return;
            }
            const dx = x - startX;
            const dy = y - startY;
            if (phase === 'armed') {
                if (dy >= TRACKING_START_PX) {
                    if (time - startTime > MAX_HOLD_BEFORE_PULL_MS) {
                        abort('held');
                    } else if (dy < VERTICAL_DOMINANCE * Math.abs(dx)) {
                        abort('horizontal');
                    } else {
                        phase = 'pulling';
                        callbacks.onTrack?.();
                    }
                } else if (Math.abs(dx) >= TRACKING_START_PX || dy <= -TRACKING_START_PX) {
                    abort(dy < 0 ? 'upward' : 'horizontal');
                }
                if (phase !== 'pulling') {
                    return;
                }
            }
            if (dy < 0) {
                abort('reversed');
                return;
            }
            if (dy < VERTICAL_DOMINANCE * Math.abs(dx)) {
                abort('horizontal');
                return;
            }
            pull = resistedPull(dy - TRACKING_START_PX);
            ready = pull >= RELOAD_THRESHOLD_PX;
            callbacks.onPull?.(pull, ready);
            if (ready && !readyAnnounced) {
                readyAnnounced = true;
                callbacks.onReady?.();
            }
        },
        /** The last finger lifted. */
        release() {
            const wasPulling = phase === 'pulling';
            const reached = ready;
            reset();
            if (wasPulling) {
                callbacks.onRelease?.(reached);
            }
        },
        /** Anything that ends the touch without a release: `touchcancel`, a scroll, a second finger. */
        cancel(reason = 'cancel') {
            abort(reason);
        },
    };
}

/**
 * @param {EventTarget|null} target
 * @returns {Element|null}
 */
function elementOf(target) {
    const node = /** @type {Node|null} */ (target);
    if (!node) {
        return null;
    }
    return node.nodeType === 1 ? /** @type {Element} */ (node) : node.parentElement;
}

/** Home is drawn inside `#sheld`, in the place of the chat, and is a page. */
function isHomeShown(doc) {
    return doc.getElementById('sheld')?.getAttribute('data-sb-home') === 'on';
}

function isOnPage(target, doc) {
    return target.closest(PAGE_ROOT_SELECTOR) !== null || (isHomeShown(doc) && target.closest('#sheld') !== null);
}

/**
 * True when the target and every ancestor, the page scroller included, is at its top. An element that cannot scroll
 * reports 0, so one read of `scrollTop` per ancestor covers scrollable and fixed boxes alike.
 * @param {Element} target
 * @param {Document} doc
 * @returns {boolean}
 */
function isAtScrollTop(target, doc) {
    for (let node = /** @type {Element|null} */ (target); node; node = node.parentElement) {
        if (node.scrollTop > 0) {
            return false;
        }
    }
    return !((doc.scrollingElement?.scrollTop ?? 0) > 0);
}

/**
 * Whether a reload now would drop something that the user has not sent or saved. Read at arming and again at release.
 * @param {{ doc: Document, isReplyPending: () => boolean }} env
 * @returns {string|null} The first condition that blocks, or null.
 */
export function getStateBlocker({ doc, isReplyPending }) {
    if (isTextEntryElement(doc.activeElement)) {
        return 'typing';
    }
    if (isReplyPending()) {
        return 'generating';
    }
    const shell = doc.getElementById('sheld');
    if (shell?.hasAttribute('data-sb-message-editing') || shell?.hasAttribute('data-sb-conversation-editing') || doc.querySelector(INLINE_EDIT_SELECTOR)) {
        return 'editing';
    }
    for (const id of COMPOSER_INPUT_IDS) {
        const field = /** @type {HTMLTextAreaElement|null} */ (doc.getElementById(id));
        if (field && typeof field.value === 'string' && field.value.trim() !== '') {
            return 'unsent-text';
        }
    }
    if (doc.querySelector(PENDING_COMPOSER_ITEM_SELECTOR)) {
        return 'unsent-text';
    }
    if (doc.querySelector(UNSAVED_EDITOR_SELECTOR)) {
        return 'unsaved-editor';
    }
    return null;
}

/**
 * Decides whether this touch may become a pull: [getTouchStartBlocker] at `touchstart`, then [getPullBlocker].
 * @param {{ touches: ArrayLike<{ clientX: number, clientY: number }>, target: EventTarget|null, defaultPrevented?: boolean }} event
 * @param {{ win: Window, doc: Document, isReplyPending: () => boolean }} env
 * @returns {string|null} The reason that this touch is not a pull, or null when it may start one.
 */
export function getArmingBlocker(event, env) {
    return getTouchStartBlocker(event, env) ?? getPullBlocker(env);
}

/**
 * The checks that need the touch as it starts: where it lands and whether that place sits at its top. Every touch on a
 * page passes through here, so it reads no more than the touched element's scroll ancestors.
 * @param {{ touches: ArrayLike<{ clientX: number, clientY: number }>, target: EventTarget|null, defaultPrevented?: boolean }} event
 * @param {{ win: Window, doc: Document }} env
 * @returns {string|null}
 */
export function getTouchStartBlocker(event, env) {
    const { win, doc } = env;
    if (doc.documentElement.getAttribute(PULL_DISABLED_ATTRIBUTE) === 'false') {
        return 'switch-off';
    }
    if (event.defaultPrevented) {
        return 'claimed';
    }
    if (event.touches.length !== 1) {
        return 'multi-touch';
    }
    if (event.touches[0].clientY < TOP_EDGE_GUARD_PX) {
        return 'top-edge';
    }
    const target = elementOf(event.target);
    if (!target) {
        return 'no-target';
    }
    if (target.closest(EXCLUDED_SURFACE_SELECTOR)) {
        return 'excluded-surface';
    }
    if (!isOnPage(target, doc)) {
        return 'not-a-page';
    }
    if (!isAtScrollTop(target, doc)) {
        return 'scrolled';
    }
    if (win.getComputedStyle(target).getPropertyValue('touch-action') === 'none') {
        return 'touch-action-none';
    }
    return null;
}

/**
 * The checks that read the whole page: unsent work and open layers. They run once a touch has become a pull, so a tap
 * or a scroll never pays for them.
 * @param {{ doc: Document, isReplyPending: () => boolean }} env
 * @returns {string|null}
 */
export function getPullBlocker(env) {
    const stateBlocker = getStateBlocker(env);
    if (stateBlocker) {
        return stateBlocker;
    }
    const layer = resolveTopmostBackTarget(env.doc, { requireRects: true });
    return layer && BLOCKING_LAYER_KINDS.has(layer.kind) ? `layer:${layer.kind}` : null;
}

/**
 * The indicator: a round disc with an arc, drawn by `css/sillybunny-pull-to-reload.css`. It moves with `transform` and
 * `opacity` only, and `render()` is the one place that writes them.
 * @param {Document} doc
 */
function createIndicator(doc) {
    let root = null;
    let disc = null;
    let arc = null;
    let reduced = false;
    let state = 'idle';

    // The attribute is written on a change only, so a frame that keeps the state restyles nothing but the two transforms.
    const setState = next => {
        if (root && state !== next) {
            state = next;
            root.dataset.state = next;
        }
    };

    const ensure = () => {
        if (root?.isConnected) {
            return;
        }
        state = 'idle';
        root = doc.createElement('div');
        root.className = 'sb-pull-indicator';
        root.setAttribute('aria-hidden', 'true');
        root.dataset.state = state;
        disc = doc.createElement('div');
        disc.className = 'sb-pull-indicator__disc';
        arc = doc.createElement('span');
        arc.className = 'sb-pull-indicator__arc';
        disc.append(arc);
        root.append(disc);
        doc.body.append(root);
    };

    return {
        /** @param {number} top The bottom edge of the top bar, where the indicator slides out from. */
        prepare(top) {
            ensure();
            reduced = prefersReducedMotion();
            root.style.setProperty('--sb-pull-top', `${Math.max(0, Math.round(top))}px`);
            setState('pulling');
        },
        /**
         * @param {number} pull
         * @param {boolean} ready
         */
        render(pull, ready) {
            if (!root) {
                return;
            }
            const progress = Math.min(1, pull / RELOAD_THRESHOLD_PX);
            const lift = reduced ? DISC_REST_OFFSET_PX : pull - DISC_HIDDEN_OFFSET_PX;
            disc.style.transform = `translate3d(0, ${lift}px, 0)`;
            disc.style.opacity = String(reduced ? (ready ? 1 : progress * 0.6) : Math.min(1, progress * 2));
            arc.style.transform = reduced ? 'none' : `rotate3d(0, 0, 1, ${progress * ARC_TURN_AT_THRESHOLD_DEG}deg)`;
            setState(ready ? 'ready' : 'pulling');
        },
        spin() {
            setState('reloading');
        },
        hide() {
            if (!root) {
                return;
            }
            disc.style.transform = `translate3d(0, ${-DISC_HIDDEN_OFFSET_PX}px, 0)`;
            disc.style.opacity = '0';
            arc.style.transform = 'none';
            setState('idle');
        },
        dispose() {
            root?.remove();
            root = null;
        },
    };
}

/**
 * A Roleplay reply is under way while `body[data-generating]` is `true` and while `script.js` holds `is_send_press` or a
 * streaming processor. A generation that does not mark the body is still seen through those two. `script.js` is already
 * loaded when this module is, so its import makes no request. The Conversation typing and image indicators are in the page.
 * @param {Document} doc
 * @returns {() => boolean}
 */
function createReplyProbe(doc) {
    let script = null;
    void import('../script.js').then(module => {
        script = module;
    }).catch(() => {});
    return () => doc.body?.dataset.generating === 'true'
        || Boolean(script?.is_send_press || script?.streamingProcessor)
        || doc.querySelector(PENDING_REPLY_SELECTOR) !== null;
}

let activeInstance = null;

/**
 * Starts Pull to Reload on a touch device. Does nothing, and returns null, on a device with a fine pointer.
 * @param {object} [options] Overrides for tests.
 * @param {Window} [options.win]
 * @param {Document} [options.doc]
 * @param {() => void} [options.reload]
 * @param {() => unknown} [options.buzz]
 * @param {() => boolean} [options.isReplyPending]
 * @param {(callback: () => void) => number} [options.schedule] Runs a callback before the next paint.
 * @param {(handle: number) => void} [options.unschedule]
 * @returns {{ dispose: () => void }|null}
 */
export function initPullToReload({
    win = globalThis.window,
    doc = win?.document,
    reload = () => win.location.reload(),
    buzz = () => haptic('tap'),
    isReplyPending = undefined,
    schedule = callback => win.requestAnimationFrame(callback),
    unschedule = handle => win.cancelAnimationFrame(handle),
} = {}) {
    if (!win || !doc || !avoidsAutoTextFocus(win)) {
        return null;
    }
    if (activeInstance && win === globalThis.window) {
        return activeInstance;
    }

    const env = { win, doc, isReplyPending: isReplyPending ?? createReplyProbe(doc) };
    const indicator = createIndicator(doc);
    let frame = 0;
    let latest = { pull: 0, ready: false };
    let committed = false;
    // The disc is drawn only once its rules apply, so that a pull never shows the unstyled markup. Where the page has no
    // stylesheet loader (a test), there is nothing to wait for.
    let stylesApplied = !win.SillyBunnyAssets?.loadStylesheetAsync;
    if (!stylesApplied) {
        win.SillyBunnyAssets.loadStylesheetAsync(PULL_STYLESHEET.href, { id: PULL_STYLESHEET.id })
            .then(() => {
                stylesApplied = true;
            })
            .catch(error => console.warn('SillyBunny: the Pull to Reload indicator could not load its styles.', error));
    }

    const flush = () => {
        frame = 0;
        // A frame that was queued before the finger lifted must not draw over the state that the release chose.
        if (gesture.phase === 'pulling') {
            indicator.render(latest.pull, latest.ready);
        }
    };
    const cancelFrame = () => {
        if (frame) {
            unschedule(frame);
            frame = 0;
        }
    };

    const gesture = createPullGesture({
        onTrack() {
            if (stylesApplied) {
                indicator.prepare(doc.getElementById('top-bar')?.getBoundingClientRect().bottom ?? 0);
            }
        },
        onPull(pull, ready) {
            latest = { pull, ready };
            if (!frame) {
                frame = schedule(flush);
            }
        },
        onReady: buzz,
        onRelease(reached) {
            cancelFrame();
            if (!reached || getStateBlocker(env) || BLOCKING_LAYER_KINDS.has(resolveTopmostBackTarget(doc, { requireRects: true })?.kind)) {
                indicator.hide();
                return;
            }
            committed = true;
            indicator.render(RELOAD_THRESHOLD_PX, true);
            indicator.spin();
            // The reload waits for a frame that shows the spinning state, because the old page stays on screen until the new one commits.
            schedule(() => schedule(reload));
        },
        onCancel() {
            cancelFrame();
            indicator.hide();
        },
    });

    const followers = [];
    const follow = (target, type, handler, options) => {
        target.addEventListener(type, handler, options);
        followers.push(() => target.removeEventListener(type, handler, options));
    };
    const unfollow = () => {
        for (const remove of followers.splice(0)) {
            remove();
        }
    };

    const pointOf = event => {
        const touch = event.touches[0] ?? event.changedTouches?.[0];
        return { x: touch?.clientX ?? 0, y: touch?.clientY ?? 0, time: event.timeStamp };
    };

    const onTouchMove = event => {
        const wasArmed = gesture.phase === 'armed';
        gesture.move({ ...pointOf(event), touches: event.touches.length, defaultPrevented: event.defaultPrevented });
        if (wasArmed && gesture.phase === 'pulling' && getPullBlocker(env)) {
            gesture.cancel('blocked');
        }
        if (gesture.phase === 'idle') {
            unfollow();
        }
    };
    const onTouchEnd = event => {
        if (event.touches.length > 0) {
            gesture.cancel('multi-touch');
        } else {
            gesture.release();
        }
        unfollow();
    };
    const onTouchCancel = () => {
        gesture.cancel('cancel');
        unfollow();
    };
    // Only a scroll of the page or of a box that holds the touched element ends the pull. Scrolling elsewhere, such as a
    // carousel that moves by itself, has nothing to do with this finger.
    let touched = null;
    const onScroll = event => {
        const scrolled = /** @type {Node|null} */ (event.target);
        if (scrolled && scrolled !== doc && touched && !scrolled.contains(touched)) {
            return;
        }
        gesture.cancel('scrolled');
        unfollow();
    };

    const onTouchStart = event => {
        if (committed) {
            return;
        }
        if (gesture.phase !== 'idle') {
            gesture.cancel('multi-touch');
            unfollow();
            return;
        }
        if (getTouchStartBlocker(event, env)) {
            return;
        }
        touched = elementOf(event.target);
        gesture.begin(pointOf(event));
        const passive = { passive: true };
        follow(doc, 'touchmove', onTouchMove, passive);
        follow(doc, 'touchend', onTouchEnd, passive);
        follow(doc, 'touchcancel', onTouchCancel, passive);
        follow(doc, 'scroll', onScroll, { capture: true, passive: true });
    };

    doc.addEventListener('touchstart', onTouchStart, { passive: true });

    const instance = {
        dispose() {
            doc.removeEventListener('touchstart', onTouchStart);
            unfollow();
            cancelFrame();
            indicator.dispose();
            if (activeInstance === instance) {
                activeInstance = null;
            }
        },
    };
    if (win === globalThis.window) {
        activeInstance = instance;
    }
    return instance;
}
