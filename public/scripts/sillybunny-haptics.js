/**
 * One entry point for tactile cues. The Android app forwards a cue to the system haptics through its native host.
 * A browser uses the Vibration API, which the app's WebView cannot use because the app has no VIBRATE permission.
 */

/** The kinds that the native host accepts. The host drops a cue that comes within 35 ms of the last one. */
export const HAPTIC_KINDS = Object.freeze(['tap', 'confirm', 'reject', 'longPress']);

/** The pulse of every kind in a browser. It matches the 10 ms that the callers used before this module. */
export const VIBRATION_MS = 10;

/**
 * Plays a cue. The native host takes it when it is present; otherwise the vibration API plays a short pulse.
 * Never throws, and does nothing where neither exists (iOS, Firefox for Android, desktop).
 * @param {'tap'|'confirm'|'reject'|'longPress'} [kind] A kind that the host does not accept plays as `tap`.
 * @param {{ win?: Window|typeof globalThis|null, nav?: Navigator|null }} [options] Overrides for tests.
 * @returns {boolean} Whether the host or the vibration API took the cue.
 */
export function haptic(kind = 'tap', { win = globalThis.window, nav = globalThis.navigator } = {}) {
    const hostKind = HAPTIC_KINDS.includes(kind) ? kind : 'tap';
    try {
        if (win?.SillyBunnyShell?.triggerHaptic?.(hostKind)) return true;
        if (typeof nav?.vibrate !== 'function') return false;
        // Chromium blocks `vibrate()` and logs an intervention until the page has had a user activation.
        if (nav.userActivation && !nav.userActivation.hasBeenActive) return false;
        return nav.vibrate(VIBRATION_MS) !== false;
    } catch {
        return false;
    }
}
