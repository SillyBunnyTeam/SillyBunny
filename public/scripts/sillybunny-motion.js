/*
 * Shared WAAPI motion helpers for the SillyBunny shell.
 * Durations and easing mirror --sb-transition-fast/--sb-transition/--sb-transition-slow, so JS and CSS motion stay in step.
 * Every helper is a no-op when prefers-reduced-motion is set or WAAPI is unavailable. The exception is `play()` with
 * `reducedKeyframes`, which fades.
 */

export const MOTION_FAST = 200;
export const MOTION_SLOW = 250;
export const MOTION_SURFACE = 300;
/** GNOME Shell's `ANIMATION_TIME`: an in-app notification enters and leaves over this. */
export const MOTION_NOTIFICATION = 200;
/** Popover and menu close: a short fade with no movement. */
export const MOTION_POPOVER_CLOSE = 150;
export const MOTION_EASE = 'cubic-bezier(0.25, 0.1, 0.25, 1)';
export const MOTION_EASE_OUT_QUAD = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';
export const MOTION_EASE_OUT_CUBIC = 'cubic-bezier(0.33, 1, 0.68, 1)';
/** GNOME Shell's `EASE_OUT_BACK`. It overshoots, and only an in-app notification's slide uses it (DESIGN: Motion). */
export const MOTION_EASE_OUT_BACK = 'cubic-bezier(0.34, 1.56, 0.64, 1)';

const supportsLinearEasing = typeof CSS !== 'undefined'
    && typeof CSS.supports === 'function'
    && CSS.supports('transition-timing-function', 'linear(0, 1)');

/*
 * libadwaita AdwSpringAnimation presets (damping ratio, mass, stiffness) sampled into linear().
 * The cubic-bezier fallbacks approximate each curve for engines without linear() (Safari < 17.2).
 */
function spring(duration, samples, fallback) {
    return Object.freeze({ duration, easing: supportsLinearEasing ? `linear(${samples})` : fallback });
}

export const SPRING_DIALOG = spring(511,
    '0, 0.096, 0.299, 0.533, 0.737, 0.897, 1, 1.059, 1.081, 1.079, 1.065, 1.046, 1.028, 1.013, 1.003, 0.997, 0.994, 0.993, 0.994, 0.996, 0.997, 0.998, 0.999, 1, 1',
    'cubic-bezier(0.34, 1.36, 0.64, 1)');
export const SPRING_SHEET = spring(472,
    '0, 0.063, 0.207, 0.371, 0.529, 0.669, 0.779, 0.863, 0.924, 0.964, 0.989, 1.005, 1.012, 1.014, 1.014, 1.012, 1.01, 1.008, 1.005, 1.004, 1.002, 1.001, 1.001, 1, 1',
    'cubic-bezier(0.22, 1, 0.36, 1)');
export const SPRING_NAVIGATION = spring(334,
    '0, 0.076, 0.227, 0.382, 0.528, 0.648, 0.742, 0.814, 0.867, 0.905, 0.933, 0.953, 0.967, 0.977, 0.984, 0.989, 0.993, 0.995, 0.996, 0.998, 0.998, 0.999, 0.999, 0.999, 1',
    'cubic-bezier(0.16, 1, 0.3, 1)');

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const activeMotions = new WeakMap();

export function prefersReducedMotion() {
    return window.matchMedia?.(REDUCED_MOTION_QUERY).matches === true
        || document.body?.classList.contains('reduced-motion') === true;
}

const TRANSITION_END_MARGIN = 100;
const transitionMarks = new WeakMap();

function longestTime(list) {
    return Math.max(0, ...String(list).split(',').map(value => {
        const time = Number.parseFloat(value);
        if (!Number.isFinite(time)) return 0;
        return value.trim().endsWith('ms') ? time : time * 1000;
    }));
}

/** Ends the mark that `attribute` makes on `element`, if it has one. */
export function endTransitionMark(element, attribute) {
    transitionMarks.get(element)?.get(attribute)?.();
}

/**
 * Makes `change` animate, and nothing else on the element. A layout that has a transition all the time animates every window
 * resize too, so the transition is written for `attribute`, which the element has only from here until the transition ends.
 * The attribute is set before `change` runs, so the style that `change` makes has the transition. It ends with a
 * `transitionend` of one of `properties` on the element, or after the duration that the style gives (a transition that
 * has nothing to change never ends), and it is not set at all when motion is reduced or the style has no transition.
 * @param {HTMLElement} element
 * @param {string} attribute
 * @param {() => void} change Writes the change that animates.
 * @param {{ properties?: string[] | null }} [options] The properties whose `transitionend` ends the mark; any when omitted.
 */
export function transitionChange(element, attribute, change, { properties = null } = {}) {
    endTransitionMark(element, attribute);
    if (prefersReducedMotion()) {
        change();
        return;
    }

    element.setAttribute(attribute, '');
    change();
    // Reading the style makes the transition start from the style before the change.
    const style = getComputedStyle(element);
    const duration = longestTime(style.transitionDuration) + longestTime(style.transitionDelay);
    if (duration <= 0) {
        element.removeAttribute(attribute);
        return;
    }

    let timer = 0;
    const end = () => {
        window.clearTimeout(timer);
        element.removeEventListener('transitionend', onEnd);
        element.removeAttribute(attribute);
        transitionMarks.get(element)?.delete(attribute);
    };
    const onEnd = event => {
        if (event.target === element && (!properties || properties.includes(event.propertyName))) end();
    };
    element.addEventListener('transitionend', onEnd);
    timer = window.setTimeout(end, duration + TRANSITION_END_MARGIN);
    if (!transitionMarks.has(element)) transitionMarks.set(element, new Map());
    transitionMarks.get(element).set(attribute, end);
}

function canAnimateElement(element) {
    return element instanceof HTMLElement
        && element.isConnected
        && typeof element.animate === 'function';
}

function canAnimate(element) {
    return canAnimateElement(element) && !prefersReducedMotion();
}

function applyInlineStyles(element, styles) {
    const saved = [];
    for (const [property, value] of Object.entries(styles)) {
        saved.push([property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)]);
        element.style.setProperty(property, value, 'important');
    }
    return saved;
}

function restoreInlineStyles(element, saved) {
    for (const [property, value, priority] of saved) {
        if (value) {
            element.style.setProperty(property, value, priority);
        } else {
            element.style.removeProperty(property);
        }
    }
}

/** Cancels any running helper animation on the element and restores its inline state. */
export function stopMotion(element) {
    const motion = element ? activeMotions.get(element) : null;
    if (motion) {
        motion.cancel();
    }
}

/**
 * Plays keyframes on the element. `styles` are applied inline (!important) for the duration,
 * `onFinish` runs only when the animation completes, `onEnd` runs on finish and on cancel. `onEnd` also
 * runs when other code cancels the animation directly, for example through `getAnimations()`.
 * Without motion, `onFinish` and `onEnd` run synchronously. `reducedKeyframes` is for a surface that DESIGN.md says
 * fades under reduced motion: they replace `keyframes`, over at most `MOTION_FAST`, when reduced motion is on.
 */
export function play(element, keyframes, { duration = MOTION_SLOW, easing = MOTION_EASE, fill = 'none', styles = null, inert = false, onFinish = null, onEnd = null, reducedKeyframes = null } = {}) {
    stopMotion(element);
    if (reducedKeyframes && prefersReducedMotion() && canAnimateElement(element)) {
        keyframes = reducedKeyframes;
        duration = Math.min(duration, MOTION_FAST);
    } else if (!canAnimate(element)) {
        onFinish?.();
        onEnd?.();
        return null;
    }

    const saved = styles ? applyInlineStyles(element, styles) : [];
    const wasInert = element.inert;
    if (inert) {
        element.inert = true;
    }
    const animation = element.animate(keyframes, { duration, easing, fill });

    const cleanup = () => {
        activeMotions.delete(element);
        restoreInlineStyles(element, saved);
        if (inert) {
            element.inert = wasInert;
        }
        onEnd?.();
    };
    const motion = {
        animation,
        cancel() {
            cleanup();
            animation.cancel();
        },
    };
    activeMotions.set(element, motion);

    // Code that cancels the animation directly, for example through `getAnimations()`, skips `motion.cancel()`.
    // Without this handler `onEnd` would never run, and a caller that commits its end state there, such as
    // hiding a covered page, would keep the old state for good.
    animation.oncancel = () => {
        if (activeMotions.get(element) !== motion) {
            return;
        }
        cleanup();
    };

    // onFinish commits the end state before the fill is dropped, all in one task, so nothing flashes.
    animation.finished.then(() => {
        if (activeMotions.get(element) !== motion) {
            return;
        }
        onFinish?.();
        cleanup();
        animation.cancel();
    }).catch(() => {});
    return motion;
}

/** Enter animation for an element that is already shown. */
export function animateIn(element, keyframes, options = {}) {
    return play(element, keyframes, options);
}

/**
 * Exit animation for an element hidden by `hide()` (usually `element.hidden = true`). The element
 * keeps its display and becomes inert while it animates out; its logical state changes at once.
 * Callers closing several elements together may pre-read `display` before any hide write so
 * consecutive calls do not interleave style reads and writes.
 */
export function animateOut(element, keyframes, hide, { enabled = true, display = null, ...options } = {}) {
    stopMotion(element);
    const resolvedDisplay = enabled && canAnimate(element)
        ? (display ?? getComputedStyle(element).display)
        : 'none';
    hide();
    if (resolvedDisplay === 'none') {
        return null;
    }
    return play(element, keyframes, {
        duration: MOTION_FAST,
        easing: MOTION_EASE_OUT_CUBIC,
        ...options,
        fill: 'forwards',
        inert: true,
        styles: { display: resolvedDisplay, 'pointer-events': 'none', ...options.styles },
    });
}

/** Fades an element out and removes it from the DOM. */
export function fadeOutAndRemove(element, { enabled = true } = {}) {
    if (!element) {
        return;
    }
    if (!enabled) {
        stopMotion(element);
        element.remove();
        return;
    }
    play(element, [{ opacity: 1 }, { opacity: 0 }], {
        duration: MOTION_FAST,
        easing: MOTION_EASE_OUT_CUBIC,
        fill: 'forwards',
        inert: true,
        styles: { 'pointer-events': 'none' },
        onFinish: () => element.remove(),
    });
}

/** transform-origin for `element` that points at the centre of `anchor`. */
export function originFrom(anchor, element) {
    if (!anchor || !element) {
        return 'center';
    }
    const anchorRect = anchor.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const x = anchorRect.left + anchorRect.width / 2 - rect.left;
    const y = anchorRect.top + anchorRect.height / 2 - rect.top;
    return `${Math.round(x)}px ${Math.round(y)}px`;
}

/** Animates the element's border-box height from `fromHeight` to its current height. */
export function animateHeightFrom(element, fromHeight, { duration = MOTION_SLOW, styles = null } = {}) {
    if (!canAnimate(element)) {
        return null;
    }
    // Measure the settled height, not a frame of an interrupted animation.
    stopMotion(element);
    const toHeight = element.getBoundingClientRect().height;
    if (!Number.isFinite(fromHeight) || Math.abs(toHeight - fromHeight) < 1) {
        return null;
    }
    return play(element, [
        { height: `${fromHeight}px` },
        { height: `${toHeight}px` },
    ], {
        duration,
        styles: { 'box-sizing': 'border-box', overflow: 'hidden', 'align-content': 'start', ...styles },
    });
}

/**
 * Captures the keyed direct children of a list before a synchronous or deferred
 * render. Pair this with {@link applyListChange} when one render updates more
 * than one list (for example the editor list and its detached popout).
 *
 * @param {HTMLElement} container Rows container whose direct children are keyed.
 * @param {{key?: (element: HTMLElement) => string|undefined, items?: string}} [options]
 * @returns {{container: HTMLElement, height: number, items: Map<string|HTMLElement, DOMRect>}|null}
 */
export function captureListChange(container, { key = (element) => element.dataset.avatar ?? element.dataset.id, items = ':scope > *' } = {}) {
    if (!(container instanceof HTMLElement) || prefersReducedMotion()) return null;
    // Pass 1 (writes): cancel any running animations before measuring layout boxes.
    stopMotion(container);
    const elements = [...container.querySelectorAll(items)];
    for (const element of elements) {
        stopMotion(element);
    }

    // Pass 2 (reads): measure container and all items in one layout pass.
    const height = container.getBoundingClientRect().height;
    const keyedItems = new Map();
    for (const element of elements) {
        const itemKey = key(element) ?? element;
        keyedItems.set(itemKey, element.getBoundingClientRect());
    }
    return {
        container,
        height,
        items: keyedItems,
        key,
        itemsSelector: items,
    };
}

/**
 * Applies a captured list snapshot after its rows have been rendered. Existing
 * keyed rows use FLIP, new rows fade in, and the rows container eases to its new
 * height. All animations are fire-and-forget: the caller's mutation and focus
 * restoration do not wait for visual motion. Interrupted motion is cancelled by
 * {@link stopMotion} before a new animation starts.
 *
 * @param {ReturnType<typeof captureListChange>} snapshot
 * @param {{duration?: number, enterDuration?: number}} [options]
 * @returns {void}
 */
export function applyListChange(snapshot, { duration = MOTION_SLOW, enterDuration = MOTION_FAST } = {}) {
    if (!snapshot || !snapshot.container.isConnected || prefersReducedMotion()) return;

    const { container, items: previousItems, key, itemsSelector } = snapshot;
    const nextItems = [...container.querySelectorAll(itemsSelector)];

    // Pass 1 (cancel writes): cancel active animations before reading settled geometry.
    const animateContainer = canAnimate(container);
    if (animateContainer) {
        stopMotion(container);
    }
    for (const element of nextItems) {
        stopMotion(element);
    }

    // Pass 2 (reads): measure settled container height and every item's destination rect.
    const toHeight = animateContainer ? container.getBoundingClientRect().height : NaN;
    const enters = [];
    const moves = [];
    for (const element of nextItems) {
        const itemKey = key(element) ?? element;
        const previousRect = previousItems.get(itemKey);
        if (!previousRect) {
            enters.push(element);
            continue;
        }

        const nextRect = element.getBoundingClientRect();
        const deltaX = previousRect.left - nextRect.left;
        const deltaY = previousRect.top - nextRect.top;
        if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) continue;
        moves.push({ element, deltaX, deltaY });
    }

    // Pass 3 (writes): start all animations after all layout measurements have completed.
    if (animateContainer && Number.isFinite(snapshot.height) && Number.isFinite(toHeight) && Math.abs(toHeight - snapshot.height) >= 1) {
        play(container, [
            { height: `${snapshot.height}px` },
            { height: `${toHeight}px` },
        ], {
            duration,
            styles: { 'box-sizing': 'border-box', overflow: 'hidden', 'align-content': 'start' },
        });
    }
    for (const element of enters) {
        play(element, [{ opacity: 0 }, { opacity: 1 }], {
            duration: enterDuration,
            easing: MOTION_EASE,
        });
    }
    for (const { element, deltaX, deltaY } of moves) {
        play(element, [
            { transform: `translate(${deltaX}px, ${deltaY}px)` },
            { transform: 'none' },
        ], { duration, easing: MOTION_EASE });
    }
}

/**
 * Runs a list mutation immediately, then animates the rendered result. If the
 * renderer returns a promise, the snapshot is applied when rendering completes;
 * the returned promise still resolves as soon as rendering does, not when the
 * animations finish. Search and initial rendering can call the mutation
 * directly when motion is not wanted.
 *
 * @template T
 * @param {HTMLElement} container Rows container to snapshot.
 * @param {() => T|Promise<T>} mutate Render or mutate callback.
 * @param {{key?: (element: HTMLElement) => string|undefined, items?: string, duration?: number, enterDuration?: number}} [options]
 * @returns {T|Promise<T>}
 */
export function animateListChange(container, mutate, options = {}) {
    const snapshot = captureListChange(container, options);
    const result = mutate();
    if (result && typeof result.then === 'function') {
        return result.then(value => {
            applyListChange(snapshot, options);
            return value;
        });
    }
    applyListChange(snapshot, options);
    return result;
}

/**
 * Temporarily promotes `elements` onto compositor layers with inline `will-change` for the
 * duration of a CSS transition on `target`, restoring them on `transitionend`/`transitioncancel`
 * or a fallback timeout.
 *
 * @param {HTMLElement|Array<HTMLElement|null>} elements Element(s) to promote.
 * @param {HTMLElement|null} target Transitioning element to listen on.
 * @param {string} willChange CSS `will-change` value (e.g. `'transform'` or `'transform, opacity'`).
 * @param {{property?: string, timeout?: number, onFrame?: (() => void)|null}} [options]
 * @returns {() => void} Cleanup callback to restore `will-change` early.
 */
export function promoteTransitionClass(elements, target, willChange, { property = 'transform', timeout = 350, onFrame = null } = {}) {
    const nodes = (Array.isArray(elements) ? elements : [elements]).filter(node => node instanceof HTMLElement);
    if (!nodes.length || prefersReducedMotion()) {
        onFrame?.();
        return () => {};
    }
    const previous = nodes.map(node => {
        const prev = node.style.getPropertyValue('will-change');
        node.style.setProperty('will-change', willChange);
        return [node, prev];
    });
    let active = true;
    let frame = onFrame ? window.requestAnimationFrame(() => {
        frame = 0;
        if (active) onFrame();
    }) : 0;
    const onEnd = event => {
        if (event.target === target && event.propertyName === property) cleanup();
    };
    const cleanup = () => {
        if (!active) return;
        active = false;
        if (frame) window.cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        target?.removeEventListener('transitionend', onEnd);
        target?.removeEventListener('transitioncancel', onEnd);
        for (const [node, prev] of previous) {
            if (prev) node.style.setProperty('will-change', prev);
            else node.style.removeProperty('will-change');
        }
    };
    target?.addEventListener('transitionend', onEnd);
    target?.addEventListener('transitioncancel', onEnd);
    const timer = window.setTimeout(cleanup, timeout);
    return cleanup;
}
