/**
 * Android WebView native shell integration (APK-3 Back gesture & APK-4 host IME hook).
 *
 * Exposes `window.SillyBunnyShell` (`hasBackTarget`, `handleBackGesture`, `syncBackState`)
 * backed by the exact single-surface dismissal order of SillyBunny's desktop Escape and mobile
 * back navigation. When running inside the SillyBunny Android APK WebView (where the origin-pinned
 * document-start `shell-bridge.js` installs `globalThis[Symbol.for('sillybunny.androidHost')]`),
 * reports overlay presence to native `BackHandler` without polling and handles incoming Back
 * dispatches so one swipe closes one surface and lets Android Predictive Back exit when idle.
 */

import { setHostKeyboardInset } from './viewport-coordinator.js';

export const ANDROID_HOST_SYMBOL = Symbol.for('sillybunny.androidHost');
export const BACK_STATE_DIRTY_EVENT = 'sb-host-back-state-dirty';

const POPUP_LAYER_SELECTOR = [
    '.sb-picker-sheet:not([hidden])',
    '.sb-action-sheet:not([hidden])',
    '.sb-picker:not([hidden])',
    '.sb-action-popover:not([hidden])',
    '.sb-model-id-picker-menu:not([hidden])',
    '#sb-persona-picker',
    '#sb-mode-menu.is-open',
    '[data-sb-menu-sheet]:not([hidden])',
].join(', ');

const FLOATING_DRAWER_SELECTOR = '#top-settings-holder .drawer-content.openDrawer:not(.fillLeft):not(.fillRight)';

/**
 * Checks whether an element is currently visible and interactive (not hidden, inert, or opacity 0).
 * @param {Element|null|undefined} element
 * @param {{ requireRects?: boolean }} [options]
 * @returns {boolean}
 */
export function isVisibleSurface(element, { requireRects = true } = {}) {
    if (!element || !element.isConnected) {
        return false;
    }
    if (typeof element.closest === 'function' && element.closest('[hidden], [inert], [aria-hidden="true"]')) {
        return false;
    }
    const view = element.ownerDocument?.defaultView ?? globalThis;
    if (typeof view?.getComputedStyle === 'function') {
        const style = view.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
        }
    }
    if (requireRects && typeof element.getClientRects === 'function' && element.getClientRects().length === 0) {
        return false;
    }
    return true;
}

function dispatchEscape(target, doc) {
    const view = doc?.defaultView ?? globalThis;
    const KeyboardEventCtor = view?.KeyboardEvent ?? globalThis.KeyboardEvent;
    if (typeof KeyboardEventCtor !== 'function') {
        return false;
    }
    const event = new KeyboardEventCtor('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
    });
    target.dispatchEvent(event);
    return true;
}

function getTopmostOpenDialog(doc, visibilityOptions) {
    const dialogs = [...doc.querySelectorAll('dialog[open]:not([closing])')]
        .filter(dialog => isVisibleSurface(dialog, visibilityOptions));
    return dialogs.at(-1) ?? null;
}

function getTopmostPopupLayer(scope, visibilityOptions) {
    const layers = [...scope.querySelectorAll(POPUP_LAYER_SELECTOR)]
        .filter(layer => isVisibleSurface(layer, visibilityOptions));
    return layers.at(-1) ?? null;
}

function getOpenSettingsPage(doc, visibilityOptions) {
    const page = doc.getElementById('sb-settings-page');
    if (!page || page.classList.contains('sb-settings-page--closing')) {
        return null;
    }
    return isVisibleSurface(page, visibilityOptions) ? page : null;
}

function getVisibleCollapsedListDetail(scope, visibilityOptions) {
    const editors = [...scope.querySelectorAll('.sb-list-editor[data-open="true"][data-collapsed="true"]')]
        .filter(editor => isVisibleSurface(editor, visibilityOptions));
    for (let i = editors.length - 1; i >= 0; i -= 1) {
        const detail = editors[i].querySelector('.sb-list-editor__detail:not([hidden])');
        if (detail && isVisibleSurface(detail, visibilityOptions)) {
            return { editor: editors[i], detail };
        }
    }
    return null;
}

/**
 * Resolves the single highest-priority dismissible overlay currently open in `doc`, or null when
 * the app is at its root view and Android Back should exit/minimize.
 * @param {Document} [doc=document]
 * @param {{ requireRects?: boolean }} [visibilityOptions]
 * @returns {{ kind: string, element: Element, dismiss: () => boolean } | null}
 */
export function resolveTopmostBackTarget(doc = document, visibilityOptions = { requireRects: true }) {
    if (!doc) {
        return null;
    }

    const topDialog = getTopmostOpenDialog(doc, visibilityOptions);

    // 1. Menus, pickers, popovers, and standalone sheets (inside the topmost dialog first, else document).
    const popupLayer = (topDialog ? getTopmostPopupLayer(topDialog, visibilityOptions) : null)
        ?? getTopmostPopupLayer(doc, visibilityOptions);
    if (popupLayer) {
        return {
            kind: 'popup-layer',
            element: popupLayer,
            dismiss() {
                dispatchEscape(popupLayer, doc);
                if (isVisibleSurface(popupLayer, visibilityOptions)) {
                    const closeBtn = popupLayer.querySelector('.sb-action-sheet-close, .sb-picker-close');
                    if (closeBtn && typeof closeBtn.click === 'function') {
                        closeBtn.click();
                    } else if (popupLayer.id === 'sb-mode-menu' || popupLayer.id === 'sb-persona-picker') {
                        dispatchEscape(doc, doc);
                    }
                }
                return true;
            },
        };
    }

    // 2. Topmost open modal <dialog> (handles nested dialog page stacks, in-dialog search, and dirty guards).
    if (topDialog) {
        return {
            kind: 'dialog',
            element: topDialog,
            dismiss() {
                const view = doc.defaultView ?? globalThis;
                const EventCtor = view?.Event ?? globalThis.Event;
                const cancelEvent = new EventCtor('cancel', { cancelable: true });
                topDialog.dispatchEvent(cancelEvent);
                if (!cancelEvent.defaultPrevented && topDialog.hasAttribute('open') && typeof topDialog.close === 'function') {
                    topDialog.close();
                }
                return true;
            },
        };
    }

    // 3. Universal Search overlay.
    const universalSearch = doc.getElementById('sb-universal-search');
    if (universalSearch?.classList.contains('is-open') && isVisibleSurface(universalSearch, visibilityOptions)) {
        return {
            kind: 'universal-search',
            element: universalSearch,
            dismiss() {
                return dispatchEscape(doc, doc);
            },
        };
    }

    // 4. Open SillyBunny side panels (character, notes, companion sheets).
    const sidePanels = [...doc.querySelectorAll('.sb-side-panel:not([hidden])')]
        .filter(panel => isVisibleSurface(panel, visibilityOptions));
    const topSidePanel = sidePanels.at(-1) ?? null;
    if (topSidePanel) {
        return {
            kind: 'side-panel',
            element: topSidePanel,
            dismiss() {
                const closeBtn = topSidePanel.querySelector('.sb-side-panel__close');
                if (closeBtn && typeof closeBtn.click === 'function') {
                    closeBtn.click();
                    return true;
                }
                return dispatchEscape(doc, doc);
            },
        };
    }

    // 5. Legacy floating drawers from the top settings bar.
    const floatingDrawers = [...doc.querySelectorAll(FLOATING_DRAWER_SELECTOR)]
        .filter(drawer => isVisibleSurface(drawer, visibilityOptions));
    const topDrawer = floatingDrawers.at(-1) ?? null;
    if (topDrawer) {
        return {
            kind: 'floating-drawer',
            element: topDrawer,
            dismiss() {
                const toggle = topDrawer.closest('.drawer')?.querySelector('.drawer-toggle, .drawer-icon.openIcon');
                if (toggle && typeof toggle.click === 'function') {
                    toggle.click();
                    return true;
                }
                return dispatchEscape(doc, doc);
            },
        };
    }

    // 6. Full-screen Settings page and its inner mobile navigation stack.
    const settingsPage = getOpenSettingsPage(doc, visibilityOptions);
    if (settingsPage) {
        // 6a. Active subpage detail inside Settings.
        const openSubpages = [...settingsPage.querySelectorAll('.sb-subpage.sb-subpage--open')]
            .filter(subpage => isVisibleSurface(subpage, visibilityOptions));
        const topSubpage = openSubpages.at(-1) ?? null;
        if (topSubpage) {
            return {
                kind: 'settings-subpage',
                element: topSubpage,
                dismiss() {
                    const backBtn = topSubpage.querySelector('.sb-subpage-back');
                    if (backBtn && typeof backBtn.click === 'function') {
                        backBtn.click();
                        return true;
                    }
                    return dispatchEscape(topSubpage, doc);
                },
            };
        }

        // 6b. Collapsed list-editor detail inside Settings (e.g. Extensions / World Info detail on phone).
        const settingsListDetail = getVisibleCollapsedListDetail(settingsPage, visibilityOptions);
        if (settingsListDetail) {
            return {
                kind: 'settings-list-detail',
                element: settingsListDetail.detail,
                dismiss() {
                    return dispatchEscape(settingsListDetail.detail, doc);
                },
            };
        }

        // 6c. Expanded Settings sidebar search bar.
        const sidebarSearchRow = doc.getElementById('sb-settings-sidebar-search-row');
        if (sidebarSearchRow?.classList.contains('is-expanded') && isVisibleSurface(sidebarSearchRow, visibilityOptions)) {
            return {
                kind: 'settings-search',
                element: sidebarSearchRow,
                dismiss() {
                    const toggle = doc.getElementById('sb-settings-search-toggle');
                    if (toggle && typeof toggle.click === 'function') {
                        toggle.click();
                        return true;
                    }
                    return dispatchEscape(sidebarSearchRow, doc);
                },
            };
        }

        // 6d. Phone split-view Settings content pane -> navigate back to Settings sidebar.
        const settingsBackBtn = doc.getElementById('sb-settings-back');
        if (settingsPage.classList.contains('sb-settings-page--content')
            && settingsBackBtn
            && isVisibleSurface(settingsBackBtn, visibilityOptions)) {
            return {
                kind: 'settings-mobile-content',
                element: settingsBackBtn,
                dismiss() {
                    settingsBackBtn.click();
                    return true;
                },
            };
        }

        // 6e. Close Settings page itself.
        return {
            kind: 'settings-page',
            element: settingsPage,
            dismiss() {
                const closeCandidates = [
                    doc.getElementById('sb-settings-close'),
                    doc.getElementById('sb-settings-sidebar-close'),
                ];
                for (const button of closeCandidates) {
                    if (button && isVisibleSurface(button, visibilityOptions) && typeof button.click === 'function') {
                        button.click();
                        return true;
                    }
                }
                return dispatchEscape(settingsPage, doc);
            },
        };
    }

    // 7. Collapsed list-editor detail outside Settings (e.g. Characters / Home mobile detail view).
    const pageListDetail = getVisibleCollapsedListDetail(doc, visibilityOptions);
    if (pageListDetail) {
        return {
            kind: 'list-detail',
            element: pageListDetail.detail,
            dismiss() {
                return dispatchEscape(pageListDetail.detail, doc);
            },
        };
    }

    // 8. Open inline bottom chat search bar.
    const openChatSearch = doc.querySelector('.sb-bottom-chat-search-open');
    if (openChatSearch && isVisibleSurface(openChatSearch, visibilityOptions)) {
        const searchToggle = doc.querySelector('.sb-bottom-chat-search-toggle');
        if (searchToggle && typeof searchToggle.click === 'function') {
            return {
                kind: 'chat-search',
                element: openChatSearch,
                dismiss() {
                    searchToggle.click();
                    return true;
                },
            };
        }
    }

    return null;
}

/**
 * Returns true when at least one dismissible SillyBunny overlay or mobile subview is open.
 * @param {Document} [doc=document]
 * @param {{ requireRects?: boolean }} [visibilityOptions]
 * @returns {boolean}
 */
export function hasBackTarget(doc = document, visibilityOptions = { requireRects: true }) {
    return resolveTopmostBackTarget(doc, visibilityOptions) !== null;
}

/**
 * Dismisses the single highest-priority open surface. Returns true if one was handled.
 * @param {Document} [doc=document]
 * @param {{ requireRects?: boolean }} [visibilityOptions]
 * @returns {boolean}
 */
export function handleBackGesture(doc = document, visibilityOptions = { requireRects: true }) {
    const target = resolveTopmostBackTarget(doc, visibilityOptions);
    if (!target) {
        return false;
    }
    return Boolean(target.dismiss());
}

let bridgeController = null;

/**
 * Initializes `window.SillyBunnyShell` and, when running inside the SillyBunny Android WebView,
 * binds the origin-pinned `sillybunny.androidHost` bridge for Back gestures and host IME insets.
 * Safe to call repeatedly; returns a teardown function for tests.
 * @param {object} [options]
 * @param {Window|typeof globalThis} [options.win=globalThis.window ?? globalThis]
 * @param {Document|null} [options.doc=globalThis.document ?? null]
 * @param {object|null} [options.host]
 * @param {(px: number) => void} [options.onKeyboardInset=setHostKeyboardInset]
 * @param {{ requireRects?: boolean }} [options.visibilityOptions]
 * @returns {{ syncBackState: () => boolean, dispose: () => void }}
 */
export function initAndroidHostBridge({
    win = globalThis.window ?? globalThis,
    doc = globalThis.document ?? null,
    host = undefined,
    onKeyboardInset = setHostKeyboardInset,
    visibilityOptions = { requireRects: true },
} = {}) {
    const isDefaultGlobal = win === (globalThis.window ?? globalThis) && doc === (globalThis.document ?? null) && host === undefined;
    if (isDefaultGlobal && bridgeController) {
        return bridgeController;
    }

    const activeHost = host !== undefined ? host : (win?.[ANDROID_HOST_SYMBOL] ?? globalThis[ANDROID_HOST_SYMBOL] ?? null);
    let syncFrame = 0;
    let disposed = false;

    const syncBackState = () => {
        if (disposed || !doc) {
            return false;
        }
        const canDismiss = hasBackTarget(doc, visibilityOptions);
        if (activeHost && typeof activeHost.reportBackState === 'function') {
            activeHost.reportBackState(canDismiss);
        }
        return canDismiss;
    };

    const scheduleSync = () => {
        if (disposed || syncFrame) {
            return;
        }
        const raf = typeof win?.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
        if (raf) {
            syncFrame = raf(() => {
                syncFrame = 0;
                syncBackState();
            });
        } else {
            syncBackState();
        }
    };

    const shellApi = {
        hasBackTarget: () => hasBackTarget(doc, visibilityOptions),
        handleBackGesture: () => {
            const handled = handleBackGesture(doc, visibilityOptions);
            scheduleSync();
            return handled;
        },
        syncBackState,
    };

    if (win) {
        // Merge without freezing so sillybunny-tabs.js can register (or keep) its public shell methods.
        const existingShell = win.SillyBunnyShell && typeof win.SillyBunnyShell === 'object'
            ? win.SillyBunnyShell
            : {};
        win.SillyBunnyShell = Object.assign(existingShell, shellApi);
    }

    /** @type {Array<() => void>} */
    const cleanups = [];

    if (activeHost) {
        if (typeof activeHost.onBack === 'function') {
            cleanups.push(activeHost.onBack(() => {
                const handled = handleBackGesture(doc, visibilityOptions);
                // Re-sync both immediately (for synchronous closers) and on next frame (for animated closers).
                syncBackState();
                scheduleSync();
                return handled;
            }));
        }

        if (typeof activeHost.onKeyboardInset === 'function' && typeof onKeyboardInset === 'function') {
            if (typeof activeHost.getKeyboardInset === 'function') {
                const initialInset = activeHost.getKeyboardInset();
                if (initialInset > 0) {
                    onKeyboardInset(initialInset);
                }
            }
            cleanups.push(activeHost.onKeyboardInset(px => onKeyboardInset(px)));
        }

        if (doc && typeof win?.MutationObserver === 'function') {
            const Observer = win.MutationObserver;
            const observers = [];
            const observe = (target, config) => {
                if (!target) return;
                const observer = new Observer(scheduleSync);
                observer.observe(target, config);
                observers.push(observer);
            };

            // Shallow childList on body catches dialogs, sheets, popovers, and side panels without seeing #chat token streams.
            observe(doc.body, { childList: true });
            observe(doc.documentElement, { attributes: true, attributeFilter: ['data-sb-settings-open', 'class'] });
            observe(doc.getElementById('sb-settings-page'), { attributes: true, attributeFilter: ['hidden', 'class'] });
            observe(doc.getElementById('sb-universal-search'), { attributes: true, attributeFilter: ['hidden', 'class'] });
            observe(doc.getElementById('sb-mode-menu'), { attributes: true, attributeFilter: ['hidden', 'class'] });
            observe(doc.getElementById('sb-settings-sidebar-search-row'), { attributes: true, attributeFilter: ['class', 'aria-hidden'] });
            observe(doc.getElementById('top-settings-holder'), { attributes: true, attributeFilter: ['class'], subtree: true });

            cleanups.push(() => {
                for (const observer of observers) {
                    observer.disconnect();
                }
            });
        }

        if (doc && typeof doc.addEventListener === 'function') {
            const passive = { passive: true };
            const capturePassive = { capture: true, passive: true };
            const listeners = [
                ['click', scheduleSync, passive],
                ['keydown', scheduleSync, passive],
                ['close', scheduleSync, capturePassive],
                ['cancel', scheduleSync, capturePassive],
                ['sb-menu-layer-closed', scheduleSync, passive],
                [BACK_STATE_DIRTY_EVENT, scheduleSync, passive],
            ];
            for (const [type, handler, opts] of listeners) {
                doc.addEventListener(type, handler, opts);
            }
            cleanups.push(() => {
                for (const [type, handler, opts] of listeners) {
                    doc.removeEventListener(type, handler, opts);
                }
            });
        }

        syncBackState();
    }

    const controller = {
        syncBackState,
        dispose() {
            if (disposed) return;
            disposed = true;
            if (syncFrame && typeof win?.cancelAnimationFrame === 'function') {
                win.cancelAnimationFrame(syncFrame);
                syncFrame = 0;
            }
            for (const cleanup of cleanups) {
                try {
                    cleanup?.();
                } catch {
                    // Best-effort teardown.
                }
            }
            if (isDefaultGlobal && bridgeController === controller) {
                bridgeController = null;
            }
        },
    };

    if (isDefaultGlobal) {
        bridgeController = controller;
    }

    return controller;
}
