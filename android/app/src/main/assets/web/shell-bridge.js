/*
 * Native shell bridge for the SillyBunny Android app's WebView.
 *
 * Added as an origin-pinned document-start script alongside the `sillybunnyHost` WebMessageListener
 * only for the app's exact origin, so it runs before any page script and never loads on external
 * origins (such as OpenRouter sign-in).
 *
 * Security: captures and deletes the global `sillybunnyHost` handle immediately, exposing a small
 * frozen symbol-keyed API strictly to the top-level document. Every native -> web message arrives
 * via the document-bound JavaScriptReplyProxy created when this script posts `{ t: 'ready', doc }`.
 */
(() => {
    'use strict';

    const BRIDGE_NAME = 'sillybunnyHost';
    const HOST_API = Symbol.for('sillybunny.androidHost');
    const MAX_INSET_PX = 4096;
    const MAX_CONTROL_MESSAGE_CHARS = 1024;
    const MAX_SHARE_MESSAGE_CHARS = 16 * 1024 * 1024;
    const ALLOWED_SHARE_MIMES = new Set(['image/png', 'application/json']);

    if (window.top !== window) {
        return;
    }

    const bridge = globalThis[BRIDGE_NAME];
    if (!bridge || typeof bridge.postMessage !== 'function' || Object.prototype.hasOwnProperty.call(globalThis, HOST_API)) {
        return;
    }

    try {
        delete globalThis[BRIDGE_NAME];
    } catch {
        // Non-configurable in this WebView provider; native still validates origin and main-frame on every message.
    }

    const randomId = () => {
        if (typeof crypto?.getRandomValues === 'function') {
            return Array.from(crypto.getRandomValues(new Uint8Array(16)),
                (byte) => byte.toString(16).padStart(2, '0')).join('');
        }
        return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.slice(0, 32);
    };

    let doc = randomId();
    const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
    const HAPTIC_KINDS = new Set(['tap', 'confirm', 'reject', 'longPress']);
    let lastBackState = null;
    let lastThemeBarKey = null;
    let lastThemeBarPayload = null;
    let currentKeyboardInset = 0;
    /** @type {(() => boolean) | null} */
    let backHandler = null;
    /** @type {((payload: object) => void) | null} */
    let shareHandler = null;
    /** @type {object | null} */
    let pendingShare = null;
    /** @type {Set<(px: number) => void>} */
    const insetListeners = new Set();
    /** @type {{ resolve: (answer: object) => void, onProgress?: (done: number, total: number) => void } | null} */
    let folderRequest = null;

    const post = (payload) => {
        try {
            bridge.postMessage(JSON.stringify({ ...payload, doc }));
            return true;
        } catch {
            // Native side detached or destroyed.
            return false;
        }
    };

    const applyKeyboardInset = (rawPx) => {
        const numeric = Number(rawPx);
        const clamped = Number.isFinite(numeric)
            ? Math.max(0, Math.min(MAX_INSET_PX, Math.round(numeric)))
            : 0;
        const root = document.documentElement;
        if (root) {
            const value = `${clamped}px`;
            if (root.style.getPropertyValue('--sb-keyboard-inset') !== value) {
                root.style.setProperty('--sb-keyboard-inset', value);
            }
        }
        if (clamped === currentKeyboardInset) {
            return;
        }
        currentKeyboardInset = clamped;
        for (const listener of Array.from(insetListeners)) {
            try {
                listener(clamped);
            } catch {
                // Keep delivering insets to remaining listeners.
            }
        }
        try {
            window.dispatchEvent(new CustomEvent('sb:host-keyboard-inset', {
                detail: { insetPx: clamped },
            }));
        } catch {
            // Ignore dispatch failure during early teardown.
        }
    };

    const parseShareMessage = (message) => {
        if (message.kind === 'text' && typeof message.text === 'string' && message.text.length > 0) {
            return Object.freeze({ kind: 'text', text: message.text });
        }
        if (
            message.kind === 'file'
            && typeof message.fileName === 'string'
            && message.fileName.length > 0
            && typeof message.mimeType === 'string'
            && ALLOWED_SHARE_MIMES.has(message.mimeType)
            && typeof message.base64 === 'string'
            && message.base64.length > 0
        ) {
            return Object.freeze({
                kind: 'file',
                fileName: message.fileName,
                mimeType: message.mimeType,
                base64: message.base64,
            });
        }
        return null;
    };

    const deliverShare = (payload) => {
        if (typeof shareHandler === 'function') {
            try {
                shareHandler(payload);
            } catch {
                // Ignore consumer errors.
            }
            return;
        }
        pendingShare = payload;
    };

    const answerFolderRequest = (answer) => {
        const request = folderRequest;
        folderRequest = null;
        request?.resolve(Object.freeze(answer));
    };

    const requestFolder = (message, onProgress) => new Promise((resolve) => {
        answerFolderRequest({ state: 'cancelled' });
        folderRequest = { resolve, onProgress };
        if (!post(message)) {
            answerFolderRequest({ state: 'cancelled' });
        }
    });

    const handleFolderMessage = ({ state, name, path, reason, done, total }) => {
        if (state === 'copying') {
            try {
                folderRequest?.onProgress?.(Number(done), Number(total));
            } catch {
                // Keep waiting for copy completion even if a progress callback throws.
            }
            return;
        }
        answerFolderRequest({ state, name, path, reason });
    };

    const handleNativeMessage = (event) => {
        const raw = typeof event?.data === 'string' ? event.data : null;
        if (!raw || raw.length > MAX_SHARE_MESSAGE_CHARS) {
            return;
        }
        let message;
        try {
            message = JSON.parse(raw);
        } catch {
            return;
        }
        if (!message || typeof message !== 'object') {
            return;
        }
        if (message.t !== 'share' && raw.length > MAX_CONTROL_MESSAGE_CHARS) {
            return;
        }
        if (message.t === 'back') {
            let handled = false;
            if (typeof backHandler === 'function') {
                try {
                    handled = Boolean(backHandler());
                } catch {
                    handled = false;
                }
            }
            post({ t: 'backResult', handled });
            return;
        }
        if (message.t === 'imeInset') {
            applyKeyboardInset(message.px);
            return;
        }
        if (message.t === 'folder') {
            handleFolderMessage(message);
            return;
        }
        if (message.t === 'share') {
            const payload = parseShareMessage(message);
            if (payload) {
                deliverShare(payload);
            }
        }
    };

    if (typeof bridge.addEventListener === 'function') {
        bridge.addEventListener('message', handleNativeMessage);
    } else {
        bridge.onmessage = handleNativeMessage;
    }

    window.addEventListener('pagehide', () => {
        answerFolderRequest({ state: 'cancelled' });
        post({ t: 'bye' });
    });

    // BFCache restores skip document-start scripts; mint a fresh doc id and replay cached state after ready.
    window.addEventListener('pageshow', (event) => {
        if (!event?.persisted) {
            return;
        }
        doc = randomId();
        applyKeyboardInset(0);
        post({ t: 'ready' });
        if (lastBackState !== null) {
            post({ t: 'backState', canDismiss: lastBackState });
        }
        if (lastThemeBarPayload !== null) {
            post({ t: 'themeBar', ...lastThemeBarPayload });
        }
    });

    const api = Object.freeze({
        reportBackState(canDismiss) {
            const normalized = Boolean(canDismiss);
            if (normalized === lastBackState) {
                return;
            }
            lastBackState = normalized;
            post({ t: 'backState', canDismiss: normalized });
        },
        onBack(handler) {
            if (typeof handler !== 'function') {
                return () => {};
            }
            backHandler = handler;
            return () => {
                if (backHandler === handler) {
                    backHandler = null;
                }
            };
        },
        getKeyboardInset() {
            return currentKeyboardInset;
        },
        onKeyboardInset(handler) {
            if (typeof handler !== 'function') {
                return () => {};
            }
            insetListeners.add(handler);
            if (currentKeyboardInset > 0) {
                try {
                    handler(currentKeyboardInset);
                } catch {
                    // Ignore listener errors.
                }
            }
            return () => {
                insetListeners.delete(handler);
            };
        },
        reportThemeBar(dark, color, header) {
            if (typeof color !== 'string' || !HEX_COLOR_RE.test(color)) {
                return;
            }
            const normalizedDark = Boolean(dark);
            const normalizedColor = color.toLowerCase();
            // The header bar colours are optional: a page from an older checkout sends none, and the app keeps its own.
            const normalizedHeader = header && typeof header === 'object'
                && typeof header.color === 'string' && HEX_COLOR_RE.test(header.color)
                && typeof header.foreground === 'string' && HEX_COLOR_RE.test(header.foreground)
                ? { color: header.color.toLowerCase(), foreground: header.foreground.toLowerCase() }
                : null;
            const key = `${normalizedDark ? '1' : '0'}:${normalizedColor}:${normalizedHeader ? `${normalizedHeader.color}/${normalizedHeader.foreground}` : ''}`;
            if (key === lastThemeBarKey) {
                return;
            }
            const payload = normalizedHeader
                ? { dark: normalizedDark, color: normalizedColor, header: normalizedHeader }
                : { dark: normalizedDark, color: normalizedColor };
            lastThemeBarKey = key;
            lastThemeBarPayload = payload;
            post({ t: 'themeBar', ...payload });
        },
        triggerHaptic(kind) {
            if (typeof kind !== 'string' || !HAPTIC_KINDS.has(kind)) {
                return;
            }
            post({ t: 'haptic', kind });
        },
        // Android gives the server no path to a folder of the user, so the app picks and copies one. Every call
        // settles with `{ state }`: picked (`name`), copied (`path`), cancelled, or failed (`reason`).
        folders: Object.freeze({
            pick: () => requestFolder({ t: 'pickFolder' }),
            /** @param {'account' | 'extensions'} part */
            copy: (part, onProgress) => requestFolder({ t: 'copyFolder', part }, onProgress),
            release() {
                answerFolderRequest({ state: 'cancelled' });
                post({ t: 'releaseFolder' });
            },
        }),
        onShare(handler) {
            if (typeof handler !== 'function') {
                return () => {};
            }
            shareHandler = handler;
            if (pendingShare !== null) {
                const queued = pendingShare;
                pendingShare = null;
                try {
                    handler(queued);
                } catch {
                    // Ignore consumer errors.
                }
            }
            return () => {
                if (shareHandler === handler) {
                    shareHandler = null;
                }
            };
        },
    });

    Object.defineProperty(globalThis, HOST_API, {
        value: api,
        writable: false,
        enumerable: false,
        configurable: false,
    });

    post({ t: 'ready' });
})();
