/*
 * Native shell bridge for the SillyBunny Android app's WebView (APK-3 / APK-4).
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

    const doc = randomId();
    const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
    const HAPTIC_KINDS = new Set(['tap', 'confirm', 'reject', 'longPress']);
    let lastBackState = null;
    let lastThemeBarKey = null;
    let currentKeyboardInset = 0;
    /** @type {(() => boolean) | null} */
    let backHandler = null;
    /** @type {Set<(px: number) => void>} */
    const insetListeners = new Set();

    const post = (payload) => {
        try {
            bridge.postMessage(JSON.stringify({ ...payload, doc }));
        } catch {
            // Native side detached or destroyed.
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

    const handleNativeMessage = (event) => {
        const raw = typeof event?.data === 'string' ? event.data : null;
        if (!raw || raw.length > 1024) {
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
        }
    };

    if (typeof bridge.addEventListener === 'function') {
        bridge.addEventListener('message', handleNativeMessage);
    } else {
        bridge.onmessage = handleNativeMessage;
    }

    window.addEventListener('pagehide', () => {
        post({ t: 'bye' });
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
        reportThemeBar(dark, color) {
            if (typeof color !== 'string' || !HEX_COLOR_RE.test(color)) {
                return;
            }
            const normalizedDark = Boolean(dark);
            const normalizedColor = color.toLowerCase();
            const key = `${normalizedDark ? '1' : '0'}:${normalizedColor}`;
            if (key === lastThemeBarKey) {
                return;
            }
            lastThemeBarKey = key;
            post({ t: 'themeBar', dark: normalizedDark, color: normalizedColor });
        },
        triggerHaptic(kind) {
            if (typeof kind !== 'string' || !HAPTIC_KINDS.has(kind)) {
                return;
            }
            post({ t: 'haptic', kind });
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
