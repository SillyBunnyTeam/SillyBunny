/**
 * Names the shared cause of a keyboard gap (`K-1` to `K-13` of the plan's `decisions.md`, section G), so that the agent who fixes one cause
 * finds all its records in the baseline and sees them go. A rule reads only what the probe recorded about the gap: the check, the kind, the
 * surface and the control. A gap that no rule names has no cause, and the report lists it as such. Nothing here imports Playwright.
 */

/**
 * @typedef {object} Hints What the probe saw about the control, beyond the record's own fields.
 * @property {boolean} [native] The control is a native button, link, input, select, textarea or summary.
 * @property {string} [controlKind] How the probe found the control: `native`, `role`, `class`, `tabindex`, `tabindex-1` or `pointer`.
 * @property {string} [why] For an unreached control: `tabindex=-1`, `not-focusable` or `focusable-but-not-reached`.
 * @property {boolean} [dialogRoot] The root of the surface is a dialog frame, whatever the surface's family.
 * @property {boolean} [beyondTrap] Tab is stuck on a control of the surface, and this control lies beyond it.
 *
 * @typedef {object} GapObservation
 * @property {string} surface
 * @property {string} check
 * @property {string} kind
 * @property {string} target
 * @property {Hints} [hints]
 */

/** Gaps of one surface that the plan lists as K-13: each is a single surface, and its fix is that surface's own. */
const SINGLE_SURFACE_TARGETS = Object.freeze([
    { surface: 'dialog.window.settings-snapshots' },
    { surface: 'dialog.window.data-bank' },
    { surface: 'home.help', target: /sb-list-editor__divider/ },
    { surface: 'settings.customize.appearance', target: /bg_example|bg_tab_button/ },
    { surface: 'dialog.window.regex-debugger', target: /regex-debugger-rule/ },
]);

/**
 * The cause of a gap, or an empty string.
 * @param {GapObservation} gap
 * @returns {string}
 */
export function causeOf(gap) {
    const { check, kind, surface, target, hints = {} } = gap;
    if (check === 'activate' && kind === 'space' && hints.native === false) {
        return 'K-1';
    }
    if (check === 'reach' && kind === 'trap' && /qr--modal-message/.test(target)) {
        return 'K-4';
    }
    // The controls beyond a trap are unreached because of it.
    if (check === 'reach' && (kind === 'unreached' || kind === 'asymmetric') && hints.beyondTrap && surface.endsWith('quick-reply-editor')) {
        return 'K-4';
    }
    if (check === 'reach' && kind === 'asymmetric' && /qr--modal-message/.test(target)) {
        return 'K-4';
    }
    if (check === 'reach' && kind === 'too-many-stops') {
        return 'K-3';
    }
    if (check === 'reach' && kind === 'no-initial-focus' && (surface.startsWith('dialog.') || hints.dialogRoot)) {
        return 'K-5';
    }
    if (check === 'reach' && kind === 'no-keyboard-open' && hints.native === false) {
        return 'K-2';
    }
    if (check === 'reach' && kind === 'no-arrow-keys') {
        return 'K-8';
    }
    if (check === 'ring' && kind === 'two-rings') {
        return 'K-6';
    }
    if (check === 'ring' && kind === 'no-ring') {
        return 'K-11';
    }
    if (check === 'menu' && kind === 'secondary-click-acts') {
        return 'K-7';
    }
    if (check === 'menu' && kind === 'f10') {
        return 'K-12';
    }
    if (check === 'escape') {
        return 'K-9';
    }
    if (check === 'drag' && /^list\.sampler-order-/.test(surface)) {
        return 'K-10';
    }
    if (SINGLE_SURFACE_TARGETS.some(rule => rule.surface === surface && (!rule.target || rule.target.test(target)))) {
        return 'K-13';
    }
    if (check === 'reach' && kind === 'unreached' && (hints.controlKind === 'pointer' || hints.why === 'not-focusable')) {
        return 'K-2';
    }
    return '';
}
