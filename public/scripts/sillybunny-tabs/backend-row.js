import { t, translate } from '../i18n.js';
import { createRow } from '../sillybunny-editor/rows.js';

/**
 * The Backend row at the top of Sampling and Presets: it shows the active backend and opens Connections.
 * @param {object} options
 * @param {string} [options.title]  The backend's name; Presets sets it later with {@link setBackendRowValue}.
 * @param {string} [options.note]  An untranslated subtitle.
 * @param {Record<string, string>} [options.attrs]  Attributes for the row, such as the marker that its page finds it by.
 * @param {() => void} options.onActivate
 * @returns {HTMLElement} The untitled group that holds the row.
 */
export function createBackendRow({ title = '', note = '', attrs = {}, onActivate }) {
    const value = document.createElement('span');
    value.className = 'sb-backend-section-value';
    const { row } = createRow({ activatable: true, field: 'backend', label: t`Backend`, subtitle: note && translate(note), suffix: value, onActivate });
    row.classList.add('sb-backend-context-row');
    for (const [name, attrValue] of Object.entries(attrs)) row.setAttribute(name, attrValue);
    setBackendRowValue(row, title);
    const group = document.createElement('div');
    group.className = 'ds-pref-group sb-backend-section-header';
    // DESIGN.md Boxed Lists and Rows: a group without a title names its box.
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', t`Backend`);
    group.append(row);
    return group;
}

/**
 * Shows `title` in the row. The row has no `aria-label`: its content names it, so the name follows the backend. A
 * `<label>: <value>` name fails axe's Label in Name check here (docs/lessons/accessible-names-and-roles.md).
 * @param {HTMLElement} row
 * @param {string} title
 */
export function setBackendRowValue(row, title) {
    const value = row.querySelector('.sb-backend-section-value');
    if (value && value.textContent !== title) value.textContent = title;
}
