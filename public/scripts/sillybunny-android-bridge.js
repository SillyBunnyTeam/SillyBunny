/**
 * Android WebView native shell integration.
 *
 * Exposes `window.SillyBunnyShell` (`hasBackTarget`, `handleBackGesture`, `syncBackState`)
 * backed by the exact single-surface dismissal order of SillyBunny's desktop Escape and mobile
 * back navigation. When running inside the SillyBunny Android APK WebView (where the origin-pinned
 * document-start `shell-bridge.js` installs `globalThis[Symbol.for('sillybunny.androidHost')]`),
 * reports overlay presence to native `BackHandler` without polling and handles incoming Back
 * dispatches so one swipe closes one surface and lets Android Predictive Back exit when idle.
 *
 * On a touch device with no native host (a mobile browser), `sillybunny-browser-back.js` is the
 * host: it implements only `reportBackState` and `onBack`, so the same observers and listeners
 * drive a CloseWatcher or a history sentinel.
 */

import { t } from './i18n.js';
import { describeFailure } from './sillybunny-request-errors.js';
import { setHostKeyboardInset } from './viewport-coordinator.js';
import { isCoarseTouchDevice, isTextEntryElement } from './sillybunny-editor/touch-focus.js';
import { TOAST_LEAVING_CLASS } from './sillybunny-toast-motion.js';

export const ANDROID_HOST_SYMBOL = Symbol.for('sillybunny.androidHost');
export const BACK_STATE_DIRTY_EVENT = 'sb-host-back-state-dirty';
export const INLINE_EDIT_BACK_DISMISS_SYMBOL = Symbol.for('sillybunny.inlineEditBackDismiss');

const INLINE_MESSAGE_EDITOR_SELECTOR = '#curEditTextarea, #chat .edit_textarea, #chat .reasoning_edit_textarea, .sb-conversation-message.is-editing .sb-conversation-message-edit-textarea';

const POPUP_LAYER_SELECTOR = [
    '.sb-picker-sheet:not([hidden])',
    '.sb-action-sheet:not([hidden])',
    '.sb-picker:not([hidden])',
    '.sb-action-popover:not([hidden])',
    '#sb-mode-menu.is-open',
    '[data-sb-menu-sheet]:not([hidden])',
    '#sb-notification-centre:not([hidden])',
].join(', ');

const FLOATING_DRAWER_SELECTOR = '#top-settings-holder .drawer-content.openDrawer:not(.fillLeft):not(.fillRight)';

/** The Back buttons of phone pages that the device's Back and the swipe back both press. */
export const CHARACTER_EDITOR_BACK_SELECTOR = '#sb_character_editor_back, #sb_group_editor_back';
export const CONVERSATION_CHAT_BACK_SELECTOR = '#sheld[data-sb-conversation-mode="on"][data-sb-conversation-layout="pages"][data-sb-conversation-page="chat"] .sb-conversation-header-back';

// A `.draggable` is a window that the user opened on top of the page (zoomed avatar, gallery, image, summary and
// group member popouts). Pinned panels (Author's Note, CFG, World Info) never carry the class. The Quick Reply
// popout stays out because its open state is a saved layout choice, so Back must not undo it.
const FLOATING_WINDOW_SELECTOR = 'body > .draggable:not(.qr--popout), #movingDivs > .draggable:not(.qr--popout)';
const FLOATING_WINDOW_CLOSE_SELECTOR = '.dragClose, #groupMemberListPopoutClose';

// Drawer classes that decide whether FLOATING_DRAWER_SELECTOR matches.
const DRAWER_BACK_STATE_CLASSES = ['openDrawer', 'fillLeft', 'fillRight'];

// A key in a text field can only open or close a surface through these keys, or with a modifier held
// (Ctrl+F opens search from inside a field). Any other key is typing.
const COMMAND_KEYS = new Set(['Escape', 'Enter', 'Tab', 'ArrowUp']);

/**
 * Checks whether an element is currently visible and interactive (not hidden, inert, or opacity 0).
 * @param {Element|null|undefined} element
 * @param {{ requireRects?: boolean, allowTransparent?: boolean }} [options] `allowTransparent` accepts opacity 0,
 * for windows that fade in from it.
 * @returns {boolean}
 */
function isVisibleSurface(element, { requireRects = true, allowTransparent = false } = {}) {
    if (!element || !element.isConnected) {
        return false;
    }
    if (typeof element.closest === 'function' && element.closest('[hidden], [inert], [aria-hidden="true"]')) {
        return false;
    }
    const view = element.ownerDocument?.defaultView ?? globalThis;
    if (typeof view?.getComputedStyle === 'function') {
        const style = view.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || (!allowTransparent && style.opacity === '0')) {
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

// Floating windows sit under some pages (the zoomed avatar has a lower z-index than the shell), so a window
// counts only while its visible part answers a hit test. A covered window gives way to the page above it.
function isUnobscured(element, doc) {
    if (typeof doc.elementFromPoint !== 'function' || typeof element.getBoundingClientRect !== 'function') {
        return true;
    }
    const rect = element.getBoundingClientRect();
    const view = doc.defaultView ?? globalThis;
    const left = Math.max(rect.left, 0);
    const top = Math.max(rect.top, 0);
    const right = Math.min(rect.right, Number.isFinite(view?.innerWidth) ? view.innerWidth - 1 : rect.right);
    const bottom = Math.min(rect.bottom, Number.isFinite(view?.innerHeight) ? view.innerHeight - 1 : rect.bottom);
    if (right < left || bottom < top) {
        return false;
    }
    const hit = doc.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return !hit || element.contains(hit);
}

function getTopmostFloatingWindow(doc, visibilityOptions) {
    const options = { ...visibilityOptions, allowTransparent: true };
    const windows = [...doc.querySelectorAll(FLOATING_WINDOW_SELECTOR)]
        .filter(candidate => isVisibleSurface(candidate, options)
            && candidate.querySelector?.(FLOATING_WINDOW_CLOSE_SELECTOR)
            && isUnobscured(candidate, doc));
    return windows.at(-1) ?? null;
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
                    } else if (popupLayer.id === 'sb-mode-menu') {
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

    // 2b. Floating windows that the user opened on top of the page.
    const floatingWindow = getTopmostFloatingWindow(doc, visibilityOptions);
    if (floatingWindow) {
        return {
            kind: 'floating-window',
            element: floatingWindow,
            dismiss() {
                const closeControl = floatingWindow.querySelector(FLOATING_WINDOW_CLOSE_SELECTOR);
                if (closeControl && typeof closeControl.click === 'function') {
                    closeControl.click();
                    return true;
                }
                return dispatchEscape(doc, doc);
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
        const sidebarSearchRow = doc.getElementById('sb-settings-search-row');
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

        const onPhoneContentPane = settingsPage.classList.contains('sb-settings-page--content');

        // 6d. Phone character or group editor -> back to the list it was opened from.
        const editorBackBtn = onPhoneContentPane
            ? [...settingsPage.querySelectorAll(CHARACTER_EDITOR_BACK_SELECTOR)].find(button => isVisibleSurface(button, visibilityOptions))
            : null;
        if (editorBackBtn) {
            return {
                kind: 'settings-character-editor',
                element: editorBackBtn,
                dismiss() {
                    editorBackBtn.click();
                    return true;
                },
            };
        }

        // 6e. Phone split-view Settings content pane -> navigate back to Settings sidebar.
        const settingsBackBtn = doc.getElementById('sb-settings-back');
        if (onPhoneContentPane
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

        // 6f. Close Settings page itself.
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

    // 9. Active inline message editor (Roleplay message, Roleplay reasoning, Conversation edit).
    const inlineEditors = [...doc.querySelectorAll(INLINE_MESSAGE_EDITOR_SELECTOR)]
        .filter(editor => isVisibleSurface(editor, visibilityOptions));
    const activeInlineEditor = inlineEditors.at(-1) ?? null;
    if (activeInlineEditor) {
        return {
            kind: 'inline-message-edit',
            element: activeInlineEditor,
            dismiss() {
                const dismissHandler = activeInlineEditor[INLINE_EDIT_BACK_DISMISS_SYMBOL];
                if (typeof dismissHandler === 'function') {
                    dismissHandler();
                    return true;
                }
                const cancelButton = activeInlineEditor.closest?.('.mes, .sb-conversation-message')
                    ?.querySelector?.('.mes_edit_cancel, .mes_reasoning_edit_cancel, .sb-conversation-message-edit-cancel');
                if (cancelButton && typeof cancelButton.click === 'function') {
                    cancelButton.click();
                    return true;
                }
                return dispatchEscape(activeInlineEditor, doc);
            },
        };
    }

    // 10. Phone Conversation chat -> back to the conversation list.
    const chatBackBtn = doc.querySelector(CONVERSATION_CHAT_BACK_SELECTOR);
    if (chatBackBtn && isVisibleSurface(chatBackBtn, visibilityOptions)) {
        return {
            kind: 'conversation-chat',
            element: chatBackBtn,
            dismiss() {
                chatBackBtn.click();
                return true;
            },
        };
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

/**
 * Parses a CSS hex or rgb()/rgba() color string into opaque RGB channels, returning null for
 * fully transparent or unparseable values.
 * @param {string|null|undefined} raw
 * @returns {{ r: number, g: number, b: number, hex: string } | null}
 */
export function parseCssColorToRgb(raw) {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'transparent') {
        return null;
    }
    const hexMatch = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(trimmed);
    if (hexMatch) {
        const digits = hexMatch[1];
        if (digits.length === 8 && parseInt(digits.slice(6, 8), 16) === 0) {
            return null;
        }
        const expand = digits.length === 3
            ? `${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`
            : digits.slice(0, 6);
        const r = parseInt(expand.slice(0, 2), 16);
        const g = parseInt(expand.slice(2, 4), 16);
        const b = parseInt(expand.slice(4, 6), 16);
        return { r, g, b, hex: `#${expand.toLowerCase()}` };
    }
    // Relative colours such as `rgb(from var(--x) r g b / 1)` compute to `color(srgb r g b)` with channels from 0 to 1.
    const srgbMatch = /^color\(\s*srgb\s+([0-9]*\.?[0-9]+)\s+([0-9]*\.?[0-9]+)\s+([0-9]*\.?[0-9]+)(?:\s*\/\s*([0-9]*\.?[0-9]+%?))?\s*\)$/i.exec(trimmed);
    if (srgbMatch) {
        const alphaRaw = srgbMatch[4];
        if (alphaRaw !== undefined) {
            const alpha = alphaRaw.endsWith('%') ? parseFloat(alphaRaw) / 100 : parseFloat(alphaRaw);
            if (!Number.isFinite(alpha) || alpha <= 0) {
                return null;
            }
        }
        const [r, g, b] = srgbMatch.slice(1, 4).map(value => Math.max(0, Math.min(255, Math.round(Number(value) * 255))));
        return { r, g, b, hex: `#${[r, g, b].map(c => c.toString(16).padStart(2, '0')).join('')}` };
    }
    const rgbMatch = /^rgba?\(\s*([0-9]+(?:\.[0-9]+)?)\s*[,\s]\s*([0-9]+(?:\.[0-9]+)?)\s*[,\s]\s*([0-9]+(?:\.[0-9]+)?)(?:\s*[,/]\s*([0-9]*\.?[0-9]+%?))?\s*\)$/i.exec(trimmed);
    if (!rgbMatch) {
        return null;
    }
    if (rgbMatch[4] !== undefined) {
        const alphaRaw = rgbMatch[4];
        const alpha = alphaRaw.endsWith('%') ? parseFloat(alphaRaw) / 100 : parseFloat(alphaRaw);
        if (!Number.isFinite(alpha) || alpha <= 0) {
            return null;
        }
    }
    const clampByte = value => Math.max(0, Math.min(255, Math.round(Number(value))));
    const r = clampByte(rgbMatch[1]);
    const g = clampByte(rgbMatch[2]);
    const b = clampByte(rgbMatch[3]);
    const hex = `#${[r, g, b].map(c => c.toString(16).padStart(2, '0')).join('')}`;
    return { r, g, b, hex };
}

/**
 * Resolves the active SillyBunny theme's surface color and dark/light luminance for Android
 * edge-to-edge system bars.
 * @param {Document|null} [doc=document]
 * @returns {{ dark: boolean, color: string } | null}
 */
export function resolveThemeBarState(doc = document) {
    if (!doc?.documentElement) {
        return null;
    }
    const root = doc.documentElement;
    const inlineBlur = root.style?.getPropertyValue?.('--SmartThemeBlurTintColor')?.trim() ?? '';
    let rgb = parseCssColorToRgb(inlineBlur);
    if (!rgb) {
        const getStyle = doc.defaultView?.getComputedStyle;
        if (typeof getStyle === 'function') {
            const rootStyle = getStyle(root);
            rgb = parseCssColorToRgb(rootStyle?.getPropertyValue?.('--SmartThemeBlurTintColor'))
                ?? (doc.body ? parseCssColorToRgb(getStyle(doc.body)?.backgroundColor) : null);
        }
    }
    if (!rgb) {
        return null;
    }
    const luminance = (0.2126 * rgb.r) + (0.7152 * rgb.g) + (0.0722 * rgb.b);
    const header = resolveHeaderBarColors(doc);
    return header ? { dark: luminance < 128, color: rgb.hex, header } : { dark: luminance < 128, color: rgb.hex };
}

/**
 * The colours of the web UI's header bar (`#top-bar`): its background and its text. The Android app paints its own
 * title bar with them, so that bar reads as part of the page. Null when the bar or either colour is missing.
 * @param {Document} doc
 * @returns {{ color: string, foreground: string } | null}
 */
function resolveHeaderBarColors(doc = document) {
    const topBar = doc?.getElementById?.('top-bar');
    const getStyle = doc?.defaultView?.getComputedStyle;
    if (!topBar || typeof getStyle !== 'function') {
        return null;
    }
    const style = getStyle(topBar);
    const background = parseCssColorToRgb(style?.backgroundColor);
    const foreground = parseCssColorToRgb(style?.color);
    return background && foreground ? { color: background.hex, foreground: foreground.hex } : null;
}

// The theme properties that the bar colours derive from. The root's inline style also changes on every keyboard
// frame, so the bar colours are read again only when one of these changes.
const THEME_BAR_PROPERTIES = ['--SmartThemeBlurTintColor', '--SmartThemeChatTintColor', '--SmartThemeBodyColor'];

const ALLOWED_SHARE_MIME_TYPES = new Set(['image/png', 'application/json']);
const SHARE_PREVIEW_LIMIT = 200;

/**
 * Decodes a validated Android share file payload into a browser `File`, or returns null when malformed.
 * @param {object} payload
 * @param {typeof File} [FileCtor=globalThis.File]
 * @returns {File|null}
 */
export function decodeShareFile(payload, FileCtor = globalThis.File) {
    if (!payload || payload.kind !== 'file') {
        return null;
    }
    const { fileName, mimeType, base64 } = payload;
    if (
        typeof fileName !== 'string'
        || !fileName.trim()
        || typeof mimeType !== 'string'
        || !ALLOWED_SHARE_MIME_TYPES.has(mimeType)
        || typeof base64 !== 'string'
        || !base64.length
        || typeof FileCtor !== 'function'
    ) {
        return null;
    }
    let bytes;
    try {
        if (typeof globalThis.atob === 'function') {
            const binary = globalThis.atob(base64);
            bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i += 1) {
                bytes[i] = binary.charCodeAt(i);
            }
        } else if (typeof globalThis.Buffer === 'function') {
            bytes = new Uint8Array(globalThis.Buffer.from(base64, 'base64'));
        } else {
            return null;
        }
    } catch {
        return null;
    }
    if (!bytes.length) {
        return null;
    }
    return new FileCtor([bytes], fileName.trim(), { type: mimeType });
}

async function defaultConfirmShare({ title, message, okLabel }, { doc, win }) {
    if (doc && typeof doc.createElement === 'function') {
        try {
            const { Popup, POPUP_TYPE, POPUP_RESULT } = await import('./popup.js');
            const body = doc.createElement('div');
            const paragraph = doc.createElement('p');
            paragraph.textContent = message;
            body.append(paragraph);
            const popup = new Popup(body, POPUP_TYPE.CONFIRM, null, {
                title,
                okButton: okLabel,
                tier: 'alert',
            });
            const result = await popup.show();
            return result === POPUP_RESULT.AFFIRMATIVE;
        } catch {
            // Fall through to native confirm when popup UI is unavailable.
        }
    }
    if (typeof win?.confirm === 'function') {
        return Boolean(win.confirm(`${title}\n\n${message}`));
    }
    return false;
}

async function defaultImportSharedFile(file) {
    const { runCharacterImport } = await import('../script.js');
    await runCharacterImport({ files: [file], source: 'drop', policy: 'select-last' });
}

/**
 * Handles a validated Android `ACTION_SEND` payload after explicit user confirmation.
 * Never silently imports files or overwrites composer state without user approval.
 * @param {object} payload
 * @param {object} [options]
 * @param {Window|typeof globalThis} [options.win=globalThis.window ?? globalThis]
 * @param {Document|null} [options.doc=globalThis.document ?? null]
 * @param {(kind?: string) => boolean} [options.triggerHaptic]
 * @param {(request: { title: string, message: string, okLabel: string }, env: { doc: Document|null, win: Window|typeof globalThis }) => Promise<boolean>|boolean} [options.confirmShare]
 * @param {(file: File) => Promise<void>|void} [options.importSharedFile]
 * @returns {Promise<boolean>} True if the user confirmed and the share action ran.
 */
export async function handleIncomingAndroidShare(payload, {
    win = globalThis.window ?? globalThis,
    doc = globalThis.document ?? null,
    triggerHaptic = () => false,
    confirmShare = defaultConfirmShare,
    importSharedFile = defaultImportSharedFile,
} = {}) {
    if (!payload || typeof payload !== 'object') {
        return false;
    }

    if (payload.kind === 'file') {
        const file = decodeShareFile(payload, win?.File ?? globalThis.File);
        if (!file) {
            return false;
        }
        const confirmed = await confirmShare({
            title: 'Import Shared File',
            message: `Import "${file.name}" into SillyBunny?`,
            okLabel: 'Import',
        }, { doc, win });
        if (!confirmed) {
            return false;
        }
        triggerHaptic('confirm');
        await importSharedFile(file);
        return true;
    }

    if (payload.kind === 'text' && typeof payload.text === 'string' && payload.text.trim().length > 0) {
        const text = payload.text.trim();
        const preview = text.length > SHARE_PREVIEW_LIMIT
            ? `${text.slice(0, SHARE_PREVIEW_LIMIT)}…`
            : text;
        const textarea = doc?.getElementById?.('send_textarea') ?? null;
        const hasComposer = Boolean(textarea && 'value' in textarea);
        const confirmed = await confirmShare({
            title: 'Shared Text',
            message: hasComposer
                ? `Insert this shared text into the message composer?\n\n${preview}`
                : `Copy this shared text to the clipboard?\n\n${preview}`,
            okLabel: hasComposer ? 'Insert' : 'Copy',
        }, { doc, win });
        if (!confirmed) {
            return false;
        }
        if (hasComposer) {
            const existing = String(textarea.value ?? '');
            textarea.value = existing.trim().length > 0 ? `${existing}\n${text}` : text;
            const EventCtor = win?.Event ?? globalThis.Event;
            if (typeof EventCtor === 'function' && typeof textarea.dispatchEvent === 'function') {
                textarea.dispatchEvent(new EventCtor('input', { bubbles: true }));
            }
            if (typeof textarea.focus === 'function') {
                textarea.focus();
            }
            triggerHaptic('confirm');
            return true;
        }
        if (typeof win?.navigator?.clipboard?.writeText === 'function') {
            await win.navigator.clipboard.writeText(text);
            win?.toastr?.info?.('Copied shared text to clipboard');
            triggerHaptic('confirm');
            return true;
        }
        return false;
    }

    return false;
}

/** @param {any} payload @param {Document|null} doc @returns {string} The title of the message when a share cannot be taken over. */
function describeShareFailure(payload, doc) {
    if (payload?.kind === 'file') {
        return t`“${payload.fileName}” could not be imported`;
    }
    return doc?.getElementById?.('send_textarea') ? t`The shared text could not be inserted` : t`The shared text could not be copied`;
}

/**
 * The notice that the next Back minimises the Android app. Back at the top level belongs to Android and gives no feedback,
 * so the page takes the first one and shows this. While the notice is on screen the page reports nothing to close, and the
 * next Back is Android's again, with its own preview.
 * @param {object} options
 * @param {Window|typeof globalThis} options.win
 * @param {() => string} options.getText
 * @param {() => void} options.onChange Runs when the notice may have left the screen or come back to it.
 */
function createMinimiseNotice({ win, getText, onChange }) {
    let toast = null;
    let observer = null;

    // A toast can time out, be cleared by other code, or make room for a newer one and come back later, and toastr reports
    // only the first. The element says which it is.
    const isShown = () => {
        const element = toast?.[0];
        return Boolean(element?.isConnected) && !element.classList.contains(TOAST_LEAVING_CLASS) && element.style.display !== 'none';
    };
    const forget = () => {
        observer?.disconnect();
        observer = null;
        toast = null;
    };
    const clear = () => {
        const leaving = toast;
        forget();
        if (leaving) win.toastr.clear(leaving, { force: true });
    };

    return {
        isShown,
        clear,
        /** @returns {boolean} False when there is nothing to show it with; Back then stays Android's. */
        show() {
            clear();
            // High priority: a toast that waited behind another one would not be read before the next Back.
            toast = win?.toastr?.info?.(getText(), '', { priority: 'high' }) ?? null;
            const element = toast?.[0];
            if (!element) return false;
            observer = new win.MutationObserver(() => {
                // A toast that made room for another one stays in the document, so this one does not come back.
                if (!element.isConnected) forget();
                onChange();
            });
            observer.observe(element, { attributes: true, attributeFilter: ['class', 'style'] });
            if (element.parentElement) observer.observe(element.parentElement, { childList: true });
            return true;
        },
    };
}

let bridgeController = null;

function keydownCanChangeBackState(event) {
    if (!isTextEntryElement(event.target)) {
        return true;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
        return true;
    }
    const { key } = event;
    return typeof key !== 'string' || COMMAND_KEYS.has(key) || /^F\d{1,2}$/.test(key);
}

function drawerBackClassesChanged(record) {
    const drawer = record.target;
    if (!drawer?.classList?.contains('drawer-content')) {
        return false;
    }
    const before = new Set(String(record.oldValue ?? '').split(/\s+/));
    return DRAWER_BACK_STATE_CLASSES.some(name => before.has(name) !== drawer.classList.contains(name));
}

/**
 * Initializes `window.SillyBunnyShell` and, when running inside the SillyBunny Android WebView,
 * binds the origin-pinned `sillybunny.androidHost` bridge for Back gestures, host IME insets,
 * theme bar sync, native haptics, and validated `ACTION_SEND` share payloads. On a touch device
 * with no native host, the same Back wiring serves the browser mechanism of `sillybunny-browser-back.js`.
 * Safe to call repeatedly; returns a teardown function for tests.
 * @param {object} [options]
 * @param {Window|typeof globalThis} [options.win=globalThis.window ?? globalThis]
 * @param {Document|null} [options.doc=globalThis.document ?? null]
 * @param {object|null} [options.host]
 * @param {(px: number) => void} [options.onKeyboardInset=setHostKeyboardInset]
 * @param {(payload: object) => Promise<boolean>|boolean|void} [options.onShare]
 * @param {(request: { title: string, message: string, okLabel: string }, env: { doc: Document|null, win: Window|typeof globalThis }) => Promise<boolean>|boolean} [options.confirmShare]
 * @param {(file: File) => Promise<void>|void} [options.importSharedFile]
 * @param {() => string} [options.getMinimiseNotice] The text of the notice before Back minimises the app. Without it Back
 *     at the top level stays Android's.
 * @param {{ requireRects?: boolean }} [options.visibilityOptions]
 * @returns {{ syncBackState: () => boolean, dispose: () => void }}
 */
export function initAndroidHostBridge({
    win = globalThis.window ?? globalThis,
    doc = globalThis.document ?? null,
    host = undefined,
    onKeyboardInset = setHostKeyboardInset,
    onShare = undefined,
    confirmShare = defaultConfirmShare,
    importSharedFile = defaultImportSharedFile,
    getMinimiseNotice = undefined,
    visibilityOptions = { requireRects: true },
} = {}) {
    const isDefaultGlobal = win === (globalThis.window ?? globalThis) && doc === (globalThis.document ?? null) && host === undefined;
    if (isDefaultGlobal && bridgeController) {
        return bridgeController;
    }

    const activeHost = host !== undefined ? host : (win?.[ANDROID_HOST_SYMBOL] ?? globalThis[ANDROID_HOST_SYMBOL] ?? null);
    // The native host or the browser host: the one object that receives `reportBackState` and `onBack`.
    let backHost = activeHost;
    let syncFrame = 0;
    let disposed = false;
    let lastInlineThemeColor = null;

    const syncThemeBar = (force = false) => {
        if (disposed || !doc) {
            return null;
        }
        const rootStyle = doc.documentElement?.style;
        const inlineRaw = THEME_BAR_PROPERTIES.map(name => rootStyle?.getPropertyValue?.(name)?.trim() ?? '').join('|');
        if (!force && lastInlineThemeColor !== null && inlineRaw === lastInlineThemeColor) {
            return null;
        }
        lastInlineThemeColor = inlineRaw;
        const state = resolveThemeBarState(doc);
        if (state && activeHost && typeof activeHost.reportThemeBar === 'function') {
            activeHost.reportThemeBar(state.dark, state.color, state.header ?? null);
        }
        return state;
    };

    const triggerHaptic = (kind = 'tap') => {
        if (disposed || !activeHost || typeof activeHost.triggerHaptic !== 'function') {
            return false;
        }
        activeHost.triggerHaptic(kind);
        return true;
    };

    const syncBackState = () => {
        if (disposed || !doc) {
            return false;
        }
        const canDismiss = hasBackTarget(doc, visibilityOptions);
        if (backHost && typeof backHost.reportBackState === 'function') {
            backHost.reportBackState(canDismiss || Boolean(minimiseNotice && !minimiseNotice.isShown()));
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

    // A Back pressed in the frame in which a layer opens must already see it, so a sync that the
    // page asks for explicitly runs now and again on the next frame (animated closers).
    const syncNowAndNextFrame = () => {
        if (disposed) {
            return;
        }
        syncBackState();
        scheduleSync();
    };

    // Only the native host minimises. In a browser, Back at the top level leaves the page.
    const minimiseNotice = activeHost && getMinimiseNotice
        ? createMinimiseNotice({ win, getText: getMinimiseNotice, onChange: scheduleSync })
        : null;

    const shellApi = {
        hasBackTarget: () => hasBackTarget(doc, visibilityOptions),
        handleBackGesture: () => {
            const handled = handleBackGesture(doc, visibilityOptions);
            scheduleSync();
            return handled;
        },
        syncBackState,
        syncThemeBar: () => syncThemeBar(true),
        triggerHaptic,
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

    const bindBackHandler = host => {
        if (typeof host.onBack !== 'function') {
            return;
        }
        cleanups.push(host.onBack(() => {
            // A Back that Android sent before it knew of the notice is answered as not handled, which makes the next one its own.
            const handled = handleBackGesture(doc, visibilityOptions)
                || Boolean(minimiseNotice && !minimiseNotice.isShown() && minimiseNotice.show());
            // Re-sync both immediately (for synchronous closers) and on next frame (for animated closers).
            syncBackState();
            scheduleSync();
            return handled;
        }));
    };

    // Everything that can change `hasBackTarget()` and tells the page to sync; the host decides what to do with the answer.
    const bindBackStateSources = () => {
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
            // Gallery, summary and group member windows are children of #movingDivs, not of body.
            observe(doc.getElementById('movingDivs'), { childList: true });
            observe(doc.documentElement, { attributes: true, attributeFilter: ['data-sb-settings-open', 'class'] });
            observe(doc.getElementById('sb-settings-page'), { attributes: true, attributeFilter: ['hidden', 'class'] });
            observe(doc.getElementById('sb-universal-search'), { attributes: true, attributeFilter: ['hidden', 'class'] });
            observe(doc.getElementById('sb-mode-menu'), { attributes: true, attributeFilter: ['hidden', 'class'] });
            observe(doc.getElementById('sb-settings-search-row'), { attributes: true, attributeFilter: ['class', 'aria-hidden'] });
            observe(doc.getElementById('sheld'), { attributes: true, attributeFilter: ['data-sb-message-editing', 'data-sb-conversation-editing', 'data-sb-conversation-mode', 'data-sb-conversation-layout', 'data-sb-conversation-page'] });

            // Every class change inside a drawer reaches this observer, so its callback keeps out the ones that
            // leave the drawer's open state alone before they cost a scan.
            const drawerHolder = doc.getElementById('top-settings-holder');
            if (drawerHolder) {
                const drawerObserver = new Observer(records => {
                    if (records.some(drawerBackClassesChanged)) {
                        scheduleSync();
                    }
                });
                drawerObserver.observe(drawerHolder, { attributes: true, attributeFilter: ['class'], attributeOldValue: true, subtree: true });
                observers.push(drawerObserver);
            }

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
                ['keydown', event => {
                    if (keydownCanChangeBackState(event)) {
                        scheduleSync();
                    }
                }, passive],
                ['close', scheduleSync, capturePassive],
                ['cancel', scheduleSync, capturePassive],
                ['sb-menu-layer-closed', scheduleSync, passive],
                [BACK_STATE_DIRTY_EVENT, syncNowAndNextFrame, passive],
                // A notice that is still up when the user returns would let the first Back minimise again.
                ['visibilitychange', () => {
                    if (doc.visibilityState !== 'hidden') return;
                    minimiseNotice?.clear();
                    syncBackState();
                }, passive],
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
    };

    if (activeHost) {
        bindBackHandler(activeHost);

        if (typeof activeHost.onKeyboardInset === 'function' && typeof onKeyboardInset === 'function') {
            if (typeof activeHost.getKeyboardInset === 'function') {
                const initialInset = activeHost.getKeyboardInset();
                if (initialInset > 0) {
                    onKeyboardInset(initialInset);
                }
            }
            cleanups.push(activeHost.onKeyboardInset(px => onKeyboardInset(px)));
        }

        if (typeof activeHost.onShare === 'function') {
            const shareConsumer = typeof onShare === 'function'
                ? payload => onShare(payload)
                : payload => handleIncomingAndroidShare(payload, {
                    win,
                    doc,
                    triggerHaptic,
                    confirmShare,
                    importSharedFile,
                });
            cleanups.push(activeHost.onShare(payload => {
                if (disposed) {
                    return;
                }
                Promise.resolve(shareConsumer(payload)).catch(error => {
                    // The import has told the user already.
                    if (error?.name === 'CharacterImportPreconditionError') return;
                    console.error('[SillyBunny] A share of the Android app failed:', error);
                    win?.toastr?.error?.(describeFailure(error), describeShareFailure(payload, doc), { escapeHtml: true });
                });
            }));
        }

        bindBackStateSources();

        if (doc?.documentElement && typeof win?.MutationObserver === 'function') {
            // Dedicated lightweight observer for --SmartThemeBlurTintColor updates (fast-paths past --sb-keyboard-inset frames).
            const themeObserver = new win.MutationObserver(() => {
                syncThemeBar(false);
            });
            themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['style'] });
            cleanups.push(() => themeObserver.disconnect());
        }

        syncThemeBar(true);
    } else if (doc && win && isCoarseTouchDevice(win)) {
        // Loaded on demand so that a desktop start does not fetch it.
        import('./sillybunny-browser-back.js').then(({ createBrowserBackHost }) => {
            if (disposed) {
                return;
            }
            const browserHost = createBrowserBackHost({ win, doc, requestSync: syncNowAndNextFrame });
            if (!browserHost) {
                return;
            }
            backHost = browserHost;
            cleanups.push(() => browserHost.dispose());
            bindBackHandler(browserHost);
            bindBackStateSources();
        }).catch(error => {
            console.warn('SillyBunny: Back handling for this browser could not start.', error);
        });
    }

    const controller = {
        syncBackState,
        dispose() {
            if (disposed) return;
            disposed = true;
            minimiseNotice?.clear();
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
