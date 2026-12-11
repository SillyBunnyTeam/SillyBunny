/**
 * Back for mobile browsers, as a "host" for `initAndroidHostBridge`: it implements `reportBackState(canDismiss)`
 * and `onBack(callback)` only, like the native Android host, so one Back closes the top layer in a browser tab too.
 *
 * Only touch devices use it. A desktop browser has no Back gesture and Escape already closes layers there, and a
 * CloseWatcher would take Escape first. At the root view nothing is armed, so Back leaves the page as usual.
 *
 * - Where `CloseWatcher` exists (Chromium for Android, Firefox 149 and later): one watcher is armed while a layer is open.
 * - Elsewhere (Safari on iOS, older Firefox): one history entry (the sentinel) sits on top of the page entry while
 *   a layer is open, and Back pops it.
 */

import { isCoarseTouchDevice } from './sillybunny-editor/touch-focus.js';

export const BACK_SENTINEL_KEY = 'sbBackSentinel';

const PENDING_POP_TIMEOUT_MS = 1000;

function readOpenModalDialogs(doc) {
    try {
        return new Set(doc.querySelectorAll('dialog[open]:modal'));
    } catch {
        return new Set(doc.querySelectorAll('dialog[open]'));
    }
}

function isDialogGone(dialog) {
    return !dialog.isConnected || !dialog.hasAttribute('open');
}

/**
 * A modal dialog owns a native close watcher, and a watcher that the page creates without a fresh user activation
 * joins the group of the last active watcher, so that one Back closes both. These rules keep one Back to one layer:
 * - The page keeps one watcher, and it replaces that watcher whenever a modal dialog has opened since it was
 *   created. The new watcher is then the newest, so Back reaches it before the dialog's own watcher and a menu above
 *   the dialog closes first. A layer that a tap opened has the activation to get a group of its own.
 * - When Back closes a dialog natively and fires the page's watcher in the same group, the page leaves the second
 *   close alone.
 * - An Escape key press is also a close request, and it goes to the newest watcher after the keydown handlers have
 *   run. Escape already closes layers through those handlers and through the native dialogs, so the page destroys its
 *   watcher at the keydown and arms it again after the task. Escape then behaves as it does without a watcher.
 * @param {{ win: Window, doc: Document, requestSync: () => void }} options
 */
function createCloseWatcherHost({ win, doc, requestSync }) {
    let backHandler = null;
    let watcher = null;
    let openDialogs = new Set();
    let dialogsAtArm = new Set();
    let escapeInFlight = false;

    const disarm = () => {
        watcher?.destroy();
        watcher = null;
    };

    const handleClose = closed => {
        if (watcher !== closed) {
            return;
        }
        watcher = null;
        const dialogTookThisBack = [...openDialogs].some(isDialogGone);
        if (!backHandler || dialogTookThisBack) {
            requestSync();
            return;
        }
        backHandler();
    };

    const arm = () => {
        let created;
        try {
            created = new win.CloseWatcher();
        } catch {
            return;
        }
        watcher = created;
        dialogsAtArm = openDialogs;
        created.addEventListener('close', () => handleClose(created));
    };

    const noteEscapeKeydown = event => {
        if (event.key !== 'Escape') {
            return;
        }
        escapeInFlight = true;
        disarm();
        win.setTimeout(() => {
            escapeInFlight = false;
            requestSync();
        }, 0);
    };
    doc.addEventListener('keydown', noteEscapeKeydown, { capture: true, passive: true });

    return {
        reportBackState(canDismiss) {
            if (!canDismiss) {
                openDialogs = new Set();
                disarm();
                return;
            }
            const dialogs = readOpenModalDialogs(doc);
            const dialogOpenedSinceArm = [...dialogs].some(dialog => !dialogsAtArm.has(dialog));
            openDialogs = dialogs;
            if (watcher && dialogOpenedSinceArm) {
                disarm();
            }
            if (!watcher && !escapeInFlight) {
                arm();
            }
        },
        onBack(callback) {
            backHandler = callback;
            return () => {
                if (backHandler === callback) {
                    backHandler = null;
                }
            };
        },
        dispose() {
            disarm();
            doc.removeEventListener('keydown', noteEscapeKeydown, { capture: true });
        },
    };
}

/**
 * While a layer is open one entry that carries `sbBackSentinel` sits on top of the page entry, and a Back pops it.
 * The state of the current entry is the only record of whether the sentinel is on top, so a reload (which keeps the
 * state) and a bfcache restore (`pageshow`) need no extra bookkeeping and never push a second one.
 * @param {{ win: Window }} options
 */
function createHistorySentinelHost({ win }) {
    const { history } = win;
    let backHandler = null;
    let wantSentinel = false;
    let pendingPop = false;
    let pendingPopTimer = 0;
    // True between a Back that popped the sentinel and the next frame. The layer may still be animating out
    // in that time, so the sentinel waits for the next sync to say whether a layer remains.
    let settling = false;

    const isSentinelOnTop = () => history.state?.[BACK_SENTINEL_KEY] === true;

    const pushSentinel = () => {
        const base = history.state !== null && typeof history.state === 'object' ? history.state : {};
        try {
            history.pushState({ ...base, [BACK_SENTINEL_KEY]: true }, '');
        } catch {
            // WebKit throws when a page pushes too often. Back then leaves the page, as it does without a sentinel.
        }
    };

    // history.back() completes later and ends in a popstate that the page itself caused. The timer frees
    // the flag when no popstate follows (for example when the sentinel was the first entry), because a stuck
    // flag would swallow the next real Back.
    const popSentinel = () => {
        pendingPop = true;
        pendingPopTimer = win.setTimeout(() => {
            pendingPop = false;
        }, PENDING_POP_TIMEOUT_MS);
        history.back();
    };

    const reconcile = () => {
        if (pendingPop) {
            return;
        }
        const onTop = isSentinelOnTop();
        if (wantSentinel && !onTop && !settling) {
            pushSentinel();
        } else if (!wantSentinel && onTop) {
            popSentinel();
        }
    };

    const resumeAfterBack = () => {
        settling = false;
        reconcile();
    };

    const handlePopState = () => {
        if (pendingPop) {
            pendingPop = false;
            win.clearTimeout(pendingPopTimer);
            reconcile();
            return;
        }
        if (!wantSentinel || isSentinelOnTop() || !backHandler) {
            reconcile();
            return;
        }
        settling = true;
        backHandler();
        if (typeof win.requestAnimationFrame === 'function') {
            win.requestAnimationFrame(resumeAfterBack);
        } else {
            resumeAfterBack();
        }
    };

    const handlePageShow = event => {
        if (event.persisted) {
            reconcile();
        }
    };

    win.addEventListener('popstate', handlePopState);
    win.addEventListener('pageshow', handlePageShow);

    return {
        reportBackState(canDismiss) {
            wantSentinel = canDismiss;
            reconcile();
        },
        onBack(callback) {
            backHandler = callback;
            return () => {
                if (backHandler === callback) {
                    backHandler = null;
                }
            };
        },
        dispose() {
            win.removeEventListener('popstate', handlePopState);
            win.removeEventListener('pageshow', handlePageShow);
            win.clearTimeout(pendingPopTimer);
        },
    };
}

/**
 * Creates the host for the browser that runs `win`, or null on a device that has no touch input or no way to
 * intercept Back.
 * @param {object} [options]
 * @param {Window} [options.win]
 * @param {Document} [options.doc]
 * @param {() => void} [options.requestSync] Asks the page to read its Back state again.
 * @returns {{ reportBackState: (canDismiss: boolean) => void, onBack: (callback: () => unknown) => () => void, dispose: () => void } | null}
 */
export function createBrowserBackHost({
    win = globalThis.window,
    doc = win?.document ?? null,
    requestSync = () => {},
} = {}) {
    if (!win || !doc || !isCoarseTouchDevice(win)) {
        return null;
    }
    if (typeof win.CloseWatcher === 'function') {
        return createCloseWatcherHost({ win, doc, requestSync });
    }
    if (typeof win.history?.pushState === 'function') {
        return createHistorySentinelHost({ win });
    }
    return null;
}
