import { t } from '../../../i18n.js';
import { createEntryRow, createRow, createSpinRow, createSwitchRow, moveCaption, releaseRowIds } from '../../../sillybunny-editor/rows.js';
import { createSelectRow } from '../../../sillybunny-editor/select-row.js';
import { FOCUSABLE_SELECTOR } from '../../../sillybunny-editor/page-chain.js';

function textOf(node) {
    return node?.textContent.replace(/\s+/g, ' ').trim().replace(/[：:]$/, '').trim() ?? '';
}

function adoptCaption(row, caption, hint) {
    const target = row.row.querySelector('.ds-row-label');
    if (caption) {
        caption.textContent = textOf(caption);
        caption.classList.add('ds-row-label');
        target.replaceChildren(caption);
    }
    const description = row.row.querySelector('.ds-row-subtitle');
    if (hint && description) description.replaceChildren(hint);
}

/** The caption and the hint of a floating entry row: the source nodes keep their translation keys and stay in the template. */
function adoptFloatingCaption(row, caption, hint) {
    moveCaption(row.row.querySelector('.ds-row-entry__title'), caption, { keepSource: true });
    const description = row.row.querySelector('.ds-row-entry__caption');
    if (hint && description) moveCaption(description, hint, { keepSource: true });
}

function requireSource(root, selector, ElementType = HTMLElement) {
    const source = root.querySelector(selector);
    if (!(source instanceof ElementType)) throw new TypeError(`The Quick Reply editor template is missing ${selector}.`);
    return source;
}

/** Keep the source label as well as its native click listeners and translated child nodes. */
function adoptSwitch(label) {
    const input = label.querySelector('input[type="checkbox"]');
    if (!input) throw new TypeError('A Quick Reply switch needs its source checkbox.');
    const caption = [...label.childNodes].filter(node => node !== input);
    const row = createSwitchRow({ label: textOf(label), subtitle: label.title, field: input.id || input.className, input });
    row.row.querySelector('.ds-row-label').replaceChildren(...caption);
    label.classList.add(...row.row.classList);
    label.htmlFor = input.id;
    label.replaceChildren(...row.row.childNodes);
    return label;
}

/** Adapt only presentation; QuickReply retains every update, execution and Popup callback. */
export function adaptQuickReplyEditor(root) {
    if (!(root instanceof HTMLElement) || !root.matches('#qr--modalEditor')) {
        throw new TypeError('The Quick Reply editor needs its source template.');
    }
    const selects = [];
    const labels = requireSource(root, '.qr--labels');
    const icon = requireSource(root, '#qr--modal-icon');
    const iconCaption = icon.parentElement.querySelector('.qr--labelText');
    const iconRow = createRow({ label: textOf(iconCaption), field: icon.id, suffix: icon });
    adoptCaption(iconRow, iconCaption);

    const title = requireSource(root, '#qr--modal-title', HTMLInputElement);
    const titleContainer = title.parentElement;
    const titleRow = createEntryRow({ label: textOf(titleContainer.querySelector('.qr--labelText')), subtitle: textOf(titleContainer.querySelector('.qr--labelHint')), field: title.id, input: title, floating: true });
    adoptFloatingCaption(titleRow, titleContainer.querySelector('.qr--labelText'), titleContainer.querySelector('.qr--labelHint'));

    const label = requireSource(root, '#qr--modal-label', HTMLInputElement);
    const labelContainer = label.closest('.label');
    const inputGroup = labelContainer.querySelector('.qr--inputGroup');
    const showLabel = adoptSwitch(inputGroup.querySelector('.checkbox_label'));
    // The switcher appends its live list to the parent of the label input, which the floating row makes its editable area.
    const labelRow = createEntryRow({
        label: textOf(labelContainer.querySelector('.qr--labelText')),
        subtitle: textOf(labelContainer.querySelector('.qr--labelHint')),
        field: label.id,
        input: label,
        floating: true,
        suffix: requireSource(inputGroup, '#qr--modal-switcher'),
    });
    adoptFloatingCaption(labelRow, labelContainer.querySelector('.qr--labelText'), labelContainer.querySelector('.qr--labelHint'));
    labelRow.row.classList.add('label');
    labels.classList.add('ds-pref-group');
    labels.replaceChildren(iconRow.row, labelRow.row, showLabel, titleRow.row);

    const settings = requireSource(root, '.qr--modal-editorSettings');
    settings.classList.add('ds-pref-group');
    for (const source of [...settings.querySelectorAll('.checkbox_label')]) {
        const input = source.querySelector('input');
        if (input.type === 'checkbox') {
            adoptSwitch(source);
            continue;
        }
        const caption = source.querySelector('span');
        const row = createSpinRow({ label: textOf(caption), field: input.id, input, normalize: false });
        adoptCaption(row, caption);
        source.replaceWith(row.row);
    }

    const messageContainer = requireSource(root, '.qr--modal-messageContainer');
    messageContainer.classList.add('sb-editor-section');
    const messageLabel = messageContainer.querySelector(':scope > label');
    if (messageLabel) {
        messageLabel.classList.add('ds-pref-group-heading');
        messageLabel.textContent = textOf(messageLabel);
    }

    const automation = requireSource(root, '#qr--autoExec');
    automation.classList.add('ds-pref-group');
    automation.querySelectorAll('.checkbox_label').forEach(adoptSwitch);
    const automationId = requireSource(automation, '#qr--automationId', HTMLInputElement);
    const automationContainer = automationId.parentElement;
    const automationCaption = automationContainer.querySelector('small');
    const automationRow = createEntryRow({ label: textOf(automationCaption), subtitle: automationContainer.title, field: automationId.id, input: automationId, floating: true });
    moveCaption(automationRow.row.querySelector('.ds-row-entry__title'), automationCaption, { keepSource: true });
    automationContainer.replaceWith(automationRow.row);

    // Shrinking after a scrolled debug view must not strand Maximize above the viewport.
    root.querySelector('#qr--modal-minimize').addEventListener('click', () => {
        requestAnimationFrame(() => root.closest('.popup-content')?.scrollTo({ top: 0, behavior: 'instant' }));
    });

    return {
        options: {
            tier: 'window',
            size: 'fill',
            title: t`Quick Reply`,
            onClose() {
                for (const row of selects) row.destroy();
                releaseRowIds(root);
            },
        },
        adoptContextItem(item) {
            const select = item.querySelector('select.qr--set');
            if (!(select instanceof HTMLSelectElement)) throw new TypeError('A Quick Reply context row needs its source set select.');
            const row = createSelectRow({ select, label: t`Quick Reply Set`, field: 'quick-reply-context-set', searchLabel: t`Search`, emptyText: t`No Results` });
            const chainedLabel = item.querySelector('.qr--isChainedLabel');
            if (!(chainedLabel instanceof HTMLLabelElement)) throw new TypeError('A Quick Reply context row needs its chain switch.');
            item.insertBefore(row.row, chainedLabel);
            selects.push(row);
            adoptSwitch(chainedLabel);
        },
    };
}

const KEYS_THAT_ARE_NO_PRESS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/** Moves the focus to the Tab stop after (or before) `field` in its dialog, as Tab does where the field does not keep Tab. */
function moveFocusFrom(field, backward) {
    const scope = field.closest('dialog') ?? document;
    const stops = [...scope.querySelectorAll(FOCUSABLE_SELECTOR)].filter(node => node === field
        || (node.getClientRects().length > 0 && node.tabIndex >= 0 && !node.closest('[inert]')));
    const index = stops.indexOf(field);
    if (index < 0 || stops.length < 2) return;
    stops[(index + (backward ? -1 : 1) + stops.length) % stops.length].focus();
}

/**
 * The way out of a field that keeps Tab for itself (the message field of the editor indents with it). Escape arms the field, and the next
 * Tab or Shift+Tab moves the focus as it does elsewhere; any other key, a click and a change of the text disarm it. The first Escape does
 * not close the editor, a second one does. Ctrl+Tab and Ctrl+Shift+Tab move the focus too, where the browser lets the page see them.
 * A key that an input method is composing with is left alone.
 * @param {HTMLElement} field
 * @param {{ isBusy?: () => boolean, isCompletionOpen?: () => boolean }} [options]
 * @returns {{ claimed: (event: KeyboardEvent) => boolean }} Whether the field's own key handler must leave this key alone.
 */
export function bindLeaveFieldKeys(field, { isBusy = () => false, isCompletionOpen = () => false } = {}) {
    let armed = false;
    const claimed = new WeakSet();
    const disarm = () => {
        armed = false;
    };
    field.addEventListener('blur', disarm);
    field.addEventListener('input', disarm);
    field.addEventListener('pointerdown', disarm);
    field.addEventListener('keydown', (event) => {
        // Safari ends a composition with an Escape whose `isComposing` is already false and whose `keyCode` is 229.
        if (isBusy() || event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Tab' && event.ctrlKey && !event.altKey && !event.metaKey) {
            claimed.add(event);
            disarm();
            event.preventDefault();
            moveFocusFrom(field, event.shiftKey);
            return;
        }
        if (event.key === 'Tab' && armed) {
            claimed.add(event);
            disarm();
            return;
        }
        if (event.key === 'Escape' && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && !armed && !isCompletionOpen()) {
            armed = true;
            claimed.add(event);
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (!KEYS_THAT_ARE_NO_PRESS.has(event.key)) disarm();
    });
    return { claimed: event => claimed.has(event) };
}

/**
 * The Menu key and Shift+F10 on a button that has a context menu open it, below the button's own corner, as a secondary click does. A
 * browser may also send a `contextmenu` event for the same key (and Playwright's WebKit and Firefox send none), so the event that follows a
 * key press is named an echo and the caller leaves it alone.
 * @param {HTMLElement} button
 * @param {{ canOpen: () => boolean, open: (where: { clientX: number, clientY: number, keyboard: boolean }) => void }} options
 * @returns {{ isEcho: () => boolean }} Whether a `contextmenu` event now is the one that follows a key press that opened the menu.
 */
export function bindContextMenuKeys(button, { canOpen, open }) {
    let keyAt = -Infinity;
    button.addEventListener('keydown', (event) => {
        const isMenuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
        if (!isMenuKey || event.target !== button || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || !canOpen()) return;
        event.preventDefault();
        event.stopPropagation();
        keyAt = Date.now();
        const box = button.getBoundingClientRect();
        open({ clientX: box.left, clientY: box.bottom, keyboard: true });
    });
    // A pointer press after the key means that the next `contextmenu` event is the pointer's, so it is no echo.
    button.addEventListener('pointerdown', () => {
        keyAt = -Infinity;
    });
    return { isEcho: () => Date.now() - keyAt < 400 };
}
