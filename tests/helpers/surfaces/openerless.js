/**
 * Overlays that no click or key of a user opens in the audit, with the reason. The keyboard audit finds the opener of an overlay from the
 * trusted click or key that the open step makes, and judges that Esc returns the focus to it; an overlay that is listed here has none to
 * return to. A key of this list is the surface id, or `<surface id>~<state id>` for a state of a surface. The audit fails for an overlay that
 * has no opener and is not listed, and for a listed one that has an opener, so the list is exactly the overlays that have none.
 * `tests/unit/surface-openerless.test.js` checks that each entry names an overlay of the registry.
 */

export const OPENERLESS = Object.freeze({});
