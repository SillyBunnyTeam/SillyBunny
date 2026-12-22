import { eventSource, event_types } from './events.js';
import { t, translate } from './i18n.js';
import { getCurrentUserHandle } from './user.js';
import { getTokenCountAsync } from './tokenizers.js';
import * as model from './sillybunny-world-info-model.js';
import { createRow, createSwitchRow, createSpinRow, createEntryRow, createPropertyRow, createExpanderRow, createButtonRow, createPrefGroup, releaseRowIds } from './sillybunny-editor/rows.js';
import { createToggleRow } from './sillybunny-editor/toggle-row.js';
import { createSelectRow } from './sillybunny-editor/select-row.js';
import { createChipEntry } from './sillybunny-editor/chip-entry.js';
import { openPicker } from './sillybunny-editor/picker.js';
import { filterNameLabel, filterNameValue, filterTargets } from './sillybunny-world-info-filter-names.js';
import { mountEditorChrome, createDirtyMark, createTokenReadout, createSummaryRow, setSummaryText, nameByValue, attachToLabelRow, showDraftRecoveryToast, dismissDraftRecoveryToast } from './sillybunny-editor/chrome.js';
import { createEditorSession } from './sillybunny-editor/session.js';
import { createEditorDraftStore } from './sillybunny-editor/drafts.js';
import { createSegmentedControl, setSegmentedControlValue } from './sillybunny-segmented-control.js';
import { animateIn, stopMotion, MOTION_FAST } from './sillybunny-motion.js';
import { blockUpstreamDrawerClose } from './sillybunny-sheet.js';
import { openDialog } from './sillybunny-editor/dialog.js';
import { hostOverlayLayer } from './sillybunny-editor/overlay-host.js';

let nextEntryId = 0;

function element(tag, className = '', text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(label, className = '') {
    const node = element('button', `menu_button ${className}`, label);
    node.type = 'button';
    return node;
}

function stableValue(value) {
    if (Array.isArray(value)) return value.map(stableValue);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
}

function fingerprint(entry) {
    return JSON.stringify(stableValue(Object.fromEntries(model.EDITABLE_KEYS.map(key => [key, entry[key]]))));
}

function snapshotOf(entry) {
    return stableValue(model.entryToDraft(entry));
}

export function worldInfoDraftKey(name, uid = '') {
    return `sb-wi-editor-draft-${getCurrentUserHandle() || 'default'}-${encodeURIComponent(name)}-${uid}`;
}

function revertUnsavedKeys(data, uid, previous, submitted, keys, setOriginal) {
    const live = data?.entries?.[uid];
    if (!live) return;
    const laterChanges = new Set(model.changedKeys(submitted, live, keys));
    const reverted = keys.filter(key => !laterChanges.has(key));
    for (const key of reverted) {
        if (Object.prototype.hasOwnProperty.call(previous, key)) live[key] = structuredClone(previous[key]);
        else delete live[key];
    }
    model.mirrorKeys(data, uid, reverted, setOriginal);
}

/**
 * Schema-driven explicit-save detail for one entry in the tracked World Info book.
 * `actions.sections(trigger)` builds the item menu of the header; without it the header has no item menu.
 */
export function mountWorldInfoEntry({ host, name, data, uid, deps, requestClose, onSaved = () => {}, onStateChange = () => {}, actions = null }) {
    const initialEntry = data?.entries?.[uid];
    if (!initialEntry) throw new RangeError(`World Info entry ${uid} no longer exists`);
    const instanceId = `sb-wi-entry-${++nextEntryId}`;
    let bookName = name;
    let bookData = data;
    let entryUid = uid;
    let baseline = snapshotOf(initialEntry);
    let draft = snapshotOf(initialEntry);
    let destroyed = false;
    let bookDeleted = false;
    let missing = false;
    let conflict = false;
    let capturing = false;
    let tokenTimer = null;
    let tokenRequest = 0;
    let rescueSave = null;
    let chrome;
    let contentField;
    let showingPreview = false;
    let session;
    let dropdown = null;
    let propertyDialog = null;
    let propertyContent = null;
    const propertyViews = [];
    let lastState = { dirty: false, saving: false };
    const fields = new Map();
    const chips = [];
    const selectRows = [];
    const root = element('section', 'sb-wi-entry');
    const header = element('header', 'sb-editor-header sb-wi-detail-header sb-wi-entry-header');
    const back = button(t`Back`, 'menu_button_icon sb-wi-detail-back sb-editor-icon-button sb-header-icon-button');
    back.setAttribute('aria-label', t`Back`);
    const backIcon = element('i', 'fa-solid fa-chevron-left');
    backIcon.setAttribute('aria-hidden', 'true');
    back.replaceChildren(backIcon);
    const titleField = model.FIELDS.find(field => field.header);
    const title = element('input', 'sb-wi-entry-title');
    title.type = 'text';
    title.dataset.sbEditorField = titleField.id;
    title.setAttribute('aria-label', translate(titleField.label, titleField.i18n));
    const dirtyDot = createDirtyMark('sb-wi-entry-dirty');
    const readout = createTokenReadout();
    readout.classList.add('sb-wi-entry-tokens');
    const more = button('', 'menu_button_icon sb-wi-entry-more sb-editor-icon-button sb-header-icon-button');
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-label', t`Entry Actions`);
    more.append(element('i', 'fa-solid fa-ellipsis-vertical'));
    more.firstChild.setAttribute('aria-hidden', 'true');
    more.hidden = !actions;
    const modes = createSegmentedControl(t`Edit / Preview`, [[false, t`Edit`], [true, t`Preview`]], false, setPreview, { compact: true, detachFromForm: true });
    modes.classList.add('sb-wi-entry-modes');
    const modeToggle = button(t`Preview`, 'menu_button_icon sb-wi-entry-mode-toggle sb-editor-icon-button sb-header-icon-button');
    modeToggle.addEventListener('click', () => setPreview(!showingPreview));
    const cancel = element('button', 'sb-editor-action sb-editor-action--secondary sb-wi-entry-cancel');
    cancel.type = 'button';
    const cancelIcon = element('i', 'fa-solid fa-xmark sb-editor-action__icon');
    cancelIcon.setAttribute('aria-hidden', 'true');
    cancel.append(cancelIcon, element('span', 'sb-editor-action__label', t`Cancel`));
    const saveButton = element('button', 'sb-editor-action sb-editor-action--primary sb-wi-entry-save', t`Save`);
    saveButton.type = 'button';
    const banner = element('div', 'sb-wi-entry-banner');
    banner.setAttribute('role', 'status');
    banner.hidden = true;
    const body = element('div', 'sb-wi-entry-body');
    const summary = button('', 'sb-wi-property-summary');
    summary.setAttribute('aria-haspopup', 'dialog');
    summary.setAttribute('aria-expanded', 'false');
    summary.addEventListener('click', openProperties);
    const summaryRow = createSummaryRow(summary);
    // The chrome puts the readout and the item menu in their places in the header.
    header.append(back, title, dirtyDot, modes, modeToggle, cancel, saveButton);
    propertyContent = createProperties();
    root.append(header, summaryRow, propertyContent, banner, body);
    host.replaceChildren(root);

    const storage = createEditorDraftStore({
        keyFor: id => worldInfoDraftKey(bookName, id),
    });
    // The shared envelope stays unchanged; only this editor's storage payload carries the fingerprint.
    const drafts = {
        read(id) {
            const stored = storage.read(id);
            if (!stored) return null;
            const payload = stored.snapshot;
            if (payload.fingerprint !== fingerprint(baseline) || !payload.draft || typeof payload.draft !== 'object' || Array.isArray(payload.draft)) {
                storage.remove(id);
                return null;
            }
            return { ...stored, snapshot: payload.draft };
        },
        write(id, snapshot) {
            if (!bookDeleted) storage.write(id, { fingerprint: fingerprint(baseline), draft: snapshot });
        },
        remove: id => storage.remove(id),
    };

    function rekeyBook(nextName) {
        if (nextName === bookName) return;
        const id = String(entryUid);
        const stored = storage.read(id);
        storage.remove(id);
        bookName = nextName;
        if (stored && !bookDeleted) storage.write(id, stored.snapshot);
    }

    function captureSnapshot() {
        capturing = true;
        try {
            for (const chip of chips) chip.commitPending();
            return snapshotOf(draft);
        } finally {
            capturing = false;
        }
    }

    function restoreSnapshot(snapshot) {
        draft = snapshotOf(snapshot);
        for (const [id, field] of fields) field.setValue(model.readField(draft, id));
        refreshVisibility(true);
        setPreview(false);
        scheduleTokens();
    }

    function refreshVisibility(force = false) {
        for (const [id, field] of fields) field.setVisible(model.isFieldVisible(draft, id));
        refreshProperties(force);
        const titleValue = model.readField(draft, titleField.id);
        if (title.value !== titleValue) title.value = titleValue;
        title.placeholder = model.entryTitle({ ...draft, comment: '' }, translate(titleField.placeholder, titleField.placeholderI18n));
    }

    function closeDropdown(restoreFocus = false) {
        if (!dropdown) return;
        const { trigger, node } = dropdown;
        dropdown = null;
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-controls');
        node.remove();
        if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
    }

    function comboControl(field, label) {
        const trigger = button('', 'sb-wi-dropdown');
        const caption = element('span');
        const chevron = element('i', 'fa-solid fa-chevron-down');
        chevron.setAttribute('aria-hidden', 'true');
        trigger.append(caption, chevron);
        trigger.setAttribute('aria-label', label);
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.addEventListener('click', () => {
            if (dropdown?.trigger === trigger) return closeDropdown(true);
            closeDropdown();
            const node = element('div', 'sb-wi-property-popover');
            node.id = `${instanceId}-${field.id}-options`;
            node.setAttribute('role', 'listbox');
            node.setAttribute('aria-label', label);
            node.tabIndex = 0;
            let active = Math.max(0, field.options.findIndex(option => option.value === model.readField(draft, field.id)));
            const choose = index => {
                writeField(field, field.options[index].value);
                closeDropdown(true);
            };
            const options = field.options.map((option, index) => {
                const item = element('div', 'sb-wi-property-option');
                item.id = `${node.id}-${index}`;
                item.setAttribute('role', 'option');
                item.setAttribute('aria-selected', String(index === active));
                const check = element('i', 'fa-solid fa-check');
                check.setAttribute('aria-hidden', 'true');
                item.append(check, element('span', '', translate(option.label, option.i18n)));
                item.addEventListener('pointermove', () => { active = index; update(); });
                item.addEventListener('click', () => choose(index));
                return item;
            });
            const update = () => {
                options.forEach((option, index) => option.classList.toggle('is-active', index === active));
                node.setAttribute('aria-activedescendant', options[active].id);
                options[active].scrollIntoView?.({ block: 'nearest' });
            };
            node.append(...options);
            node.addEventListener('keydown', event => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    closeDropdown(true);
                    return;
                }
                if (event.key === 'Tab') return closeDropdown(true);
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
                event.preventDefault();
                if (event.key === 'ArrowDown') active = (active + 1) % options.length;
                if (event.key === 'ArrowUp') active = (active + options.length - 1) % options.length;
                if (event.key === 'Home') active = 0;
                if (event.key === 'End') active = options.length - 1;
                if (event.key === 'Enter' || event.key === ' ') return choose(active);
                update();
            });
            dropdown = { trigger, node };
            trigger.setAttribute('aria-expanded', 'true');
            trigger.setAttribute('aria-controls', node.id);
            hostOverlayLayer(node);
            blockUpstreamDrawerClose(node);
            const rect = trigger.getBoundingClientRect();
            const width = Math.min(Math.max(208, rect.width), innerWidth - 16);
            node.style.width = `${width}px`;
            node.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`;
            node.style.top = `${innerHeight - rect.bottom > node.offsetHeight + 14 ? rect.bottom + 6 : Math.max(8, rect.top - node.offsetHeight - 6)}px`;
            update();
            animateIn(node, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: MOTION_FAST });
            node.focus({ preventScroll: true });
        });
        trigger.addEventListener('keydown', event => {
            if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
            event.preventDefault();
            trigger.click();
        });
        return { control: trigger, setValue: value => {
            const option = field.options.find(option => option.value === value);
            caption.textContent = option ? translate(option.label, option.i18n) : value;
            nameByValue(trigger, label, caption.textContent);
        } };
    }

    function createProperties() {
        const bar = element('div', 'sb-wi-properties');
        for (const field of model.FIELDS.filter(field => field.placement === 'bar')) {
            const label = translate(field.label, field.i18n);
            let view;
            if (field.control === 'combo') view = comboControl(field, label);
            else {
                const control = element('input');
                control.type = field.control === 'spin' ? 'number' : 'text';
                if (field.min !== undefined) control.min = String(field.min);
                if (field.max !== undefined) control.max = String(field.max);
                if (field.control === 'spin') control.step = 'any';
                control.setAttribute('aria-label', label);
                control.addEventListener('input', () => writeField(field, control.value));
                control.addEventListener('change', () => writeField(field, control.value));
                control.addEventListener('blur', () => refreshProperties());
                view = { control, setValue: (value, force = false) => {
                    if (force || document.activeElement !== control) control.value = value ?? '';
                } };
            }
            const row = element('div', 'sb-wi-property');
            row.dataset.sbEditorField = field.id;
            row.append(element('span', '', label), view.control);
            view.setValue(model.readField(draft, field.id));
            row.hidden = !model.isFieldVisible(draft, field.id);
            propertyViews.push({ field, row, ...view });
            bar.append(row);
        }
        return bar;
    }

    function refreshProperties(force = false) {
        for (const view of propertyViews) {
            view.row.hidden = !model.isFieldVisible(draft, view.field.id);
            view.setValue(model.readField(draft, view.field.id), force);
        }
        const strategy = model.STRATEGY_OPTIONS.find(option => option.value === model.entryStrategy(draft));
        const outlet = Number(draft.position) === model.WI_POSITION.outlet && draft.outletName ? ` ${draft.outletName}` : '';
        setSummaryText(summary, t`World Info Properties`, `${translate(strategy.label, strategy.i18n)} · ${model.entryBadge(draft)}${outlet} · ${model.readField(draft, 'probability') ?? '—'}%`);
    }

    function openProperties() {
        closeDropdown();
        const heading = element('h2', '', t`World Info Properties`);
        heading.id = `${instanceId}-properties-title`;
        heading.tabIndex = -1;
        propertyContent ??= createProperties();
        const content = document.createDocumentFragment();
        content.append(heading, propertyContent);
        const dialog = openDialog({
            tier: 'dialog',
            title: heading.textContent,
            content,
            className: 'sb-world-info-properties-dialog',
            initialFocus: () => heading,
        });
        dialog.adoptTitle(heading);
        dialog.surface.addEventListener('keydown', onKeydown, true);
        propertyDialog = dialog;
        summary.setAttribute('aria-expanded', 'true');
        dialog.closed.then(() => {
            if (propertyDialog !== dialog) return;
            propertyDialog = null;
            closeDropdown();
            summary.setAttribute('aria-expanded', 'false');
            root.insertBefore(propertyContent, banner);
            refreshProperties();
        });
    }

    function writeField(field, value) {
        model.writeField(draft, field.id, value);
        if (field.id === titleField.id) fields.get(field.id)?.setValue(model.readField(draft, field.id));
        refreshVisibility();
        if (field.control === 'content') scheduleTokens();
        if (!capturing) session?.changed({ immediate: true });
    }

    function renderState(state = session.getState()) {
        lastState = state;
        presentState(state);
    }

    function presentState(state) {
        if (destroyed) return;
        const dirty = state.dirty || chips.some(chip => chip.getPending().trim());
        const saving = state.saving || rescueSave !== null;
        chrome.render({ mode: 'edit', title: model.entryTitle(draft), dirty: Boolean(dirty), saving });
        saveButton.disabled ||= missing || bookDeleted;
        cancel.disabled ||= saving;
        root.setAttribute('aria-busy', String(saving));
        for (const control of banner.querySelectorAll('button')) control.disabled = saving || bookDeleted;
        onStateChange({ dirty: Boolean(dirty), saving });
    }

    function scheduleTokens() {
        clearTimeout(tokenTimer);
        const request = ++tokenRequest;
        tokenTimer = setTimeout(async () => {
            try {
                const count = await getTokenCountAsync(model.readField(draft, 'content'), 0);
                if (!destroyed && request === tokenRequest) chrome.setTokens({ total: count });
            } catch {
                if (!destroyed && request === tokenRequest) chrome.setTokens({ total: '?' });
            }
        }, 300);
    }

    function makeChips({ field, label, values, onChange, ...options }) {
        const chip = createChipEntry({
            field, label, values, onChange, ...options,
            removeLabel: value => t`Remove ${options.chipLabel?.(value) ?? value}`,
        });
        chips.push(chip);
        // Present pending edits without querying the session: snapshot capture intentionally commits chips.
        chip.input.addEventListener('input', () => { if (session) presentState(lastState); });
        const row = createRow({ field, label, stacked: true, suffix: chip.element });
        row.row.classList.add('sb-wi-entry-chip-row');
        return { ...row, setValue: value => chip.setValues(value) };
    }

    function filterChoices(known, value) {
        // An item type from a newer version stays as it is and shows under its stored value. The model's migration has
        // already turned an unknown state into One Of, as upstream's does.
        return known.some(([choice]) => choice === value) ? known : [...known, [value, String(value ?? '')]];
    }

    function choiceLabel(choices, value) {
        return choices.find(([choice]) => choice === value)?.[1] ?? String(value ?? '');
    }

    function createCharacterFilter(field, label) {
        let filter = model.readField(draft, field.id);
        const typeChoices = [['character', t`Character`], ['tag', t`Tag`], ['persona', t`Persona`]];
        const stateChoices = [['oneOf', t`One Of`], ['required', t`Required`], ['excluded', t`Excluded`]];
        // The list of each type's names, named as upstream's filter list names its groups, with upstream's icon of the type.
        const typeLists = { character: [t`Characters`, 'fa-address-card'], tag: [t`Tags`, 'fa-tags'], persona: [t`Personas`, 'fa-face-smile'] };
        const list = element('div', 'ds-pref-group sb-wi-entry-filter-list');
        list.setAttribute('role', 'group');
        list.setAttribute('aria-label', label);
        let views = [];
        const update = () => writeField(field, { enabled: true, items: filter.items });
        const patch = (index, change) => {
            filter.items[index] = { ...filter.items[index], ...change };
            update();
        };
        const remove = index => {
            const open = views.map(view => view.isOpen());
            open.splice(index, 1);
            filter.items.splice(index, 1);
            renderItems(open);
            update();
            add.row.focus({ preventScroll: true });
        };

        const expanderItem = (item, index) => {
            const types = filterChoices(typeChoices, item.type);
            let expander;
            // The item stores what the scan compares; the field, the title and the list show the names of those values.
            const targets = () => filterTargets(filter.items[index].type);
            const caption = () => {
                const current = filter.items[index];
                expander.toggle.querySelector('.ds-row-label').textContent = filterNameLabel(current.name, targets()) || t`No Name`;
                expander.toggle.querySelector('.ds-row-subtitle').textContent = t`${choiceLabel(types, current.type)} • ${choiceLabel(stateChoices, current.state)}`;
            };
            const choose = element('button', 'ds-row-entry__choose');
            choose.type = 'button';
            const glyph = element('i');
            glyph.setAttribute('aria-hidden', 'true');
            choose.append(glyph);
            const syncChoose = () => {
                const [listLabel, icon] = typeLists[filter.items[index].type] ?? [];
                choose.hidden = !listLabel;
                choose.title = listLabel ?? '';
                choose.setAttribute('aria-label', listLabel ?? '');
                glyph.className = `fa-solid ${icon ?? ''}`;
            };
            syncChoose();
            const name = createEntryRow({
                label: t`Name`, field: 'character-filter-name', floating: true, suffix: choose,
                value: filterNameLabel(item.name, filterTargets(item.type)),
                onInput: text => { patch(index, { name: filterNameValue(text, targets()) }); caption(); },
                // A committed field shows the name of the stored value, such as a tag in the case of its own name.
                onChange: text => {
                    patch(index, { name: filterNameValue(text, targets()) });
                    name.control.value = filterNameLabel(filter.items[index].name, targets());
                    caption();
                },
            });
            choose.addEventListener('click', () => {
                const list = targets();
                openPicker({
                    trigger: choose, title: typeLists[filter.items[index].type]?.[0] ?? t`Name`, pageSize: 50,
                    items: list.map(target => ({ value: target.value, label: target.label })),
                    selected: filter.items[index].name,
                    onSelect: value => {
                        patch(index, { name: value });
                        name.control.value = filterNameLabel(value, list);
                        caption();
                    },
                });
            });
            const type = createToggleRow({ label: t`Type`, field: 'character-filter-type', choices: types, value: item.type, onChange: value => {
                // A value names a character, a tag or a persona, so it does not carry over to another type.
                patch(index, { type: value, name: '' });
                name.control.value = '';
                syncChoose();
                caption();
            } });
            const state = createToggleRow({ label: t`State`, field: 'character-filter-state', choices: stateChoices, value: item.state, onChange: value => { patch(index, { state: value }); caption(); } });
            const removeRow = createButtonRow({ label: t`Remove Filter Item`, icon: 'trash', field: 'character-filter-remove', danger: true, onActivate: () => remove(index) });
            expander = createExpanderRow({ label: '', subtitle: ' ', field: 'character-filter-item', children: [type, name, state, removeRow] });
            caption();
            return { ...expander, focusTarget: name.control };
        };

        const renderItems = (open = views.map(view => view.isOpen())) => {
            for (const view of views) view.destroy();
            views = filter.items.map(expanderItem);
            views.forEach((view, index) => { if (open[index]) view.setOpen(true, { animate: false }); });
            list.prepend(...views.map(view => view.row));
        };
        /**
         * The part of an item that has the focus: its toggle, or the row that holds the focused control and the place of that
         * control in the row. A radio stands for its group, which takes the focus on its checked radio.
         */
        const focusedPart = view => {
            const active = document.activeElement;
            if (!(active instanceof HTMLElement) || !view.row.contains(active)) return null;
            if (active === view.toggle) return { field: 'toggle' };
            const host = active.closest('[data-sb-editor-field]');
            if (!(host instanceof HTMLElement)) return null;
            return { field: host.dataset.sbEditorField, control: active.matches('input[type="radio"]') ? -1 : [...host.querySelectorAll('input, button')].indexOf(active) };
        };
        const focusPart = (view, { field, control }) => {
            const host = field === 'toggle' ? null : view.row.querySelector(`[data-sb-editor-field="${field}"]`);
            const inRow = () => host?.querySelectorAll('input, button')[control] ?? host?.querySelector('input:checked, input, button');
            const target = field === 'toggle' ? view.toggle : host?.matches('button') ? host : inRow();
            target?.focus({ preventScroll: true });
        };
        const add = createButtonRow({
            label: t`Add Filter Item`, icon: 'plus', field: 'character-filter-add',
            onActivate: () => {
                filter.items.push({ type: 'character', name: '', state: 'oneOf' });
                renderItems();
                update();
                views.at(-1).setOpen(true, { animate: false });
                views.at(-1).focusTarget.focus();
            },
        });
        list.append(add.row);
        renderItems();
        const row = createRow({ field: field.id, label, stacked: true, suffix: list });
        row.row.classList.add('sb-wi-entry-filter');
        return {
            ...row,
            setValue(value) {
                // A save or Cancel sets the stored items again. Rows whose items did not change stay as they are, with their
                // open state and the focus; a rebuild opens again each item that stays and was open, and gives the focus back.
                // The fields of an item, in a fixed order: the save path can rebuild an item with its keys in another order.
                const keyOf = item => JSON.stringify(Object.entries(item ?? {}).sort(([first], [second]) => first.localeCompare(second)));
                const before = filter.items.map(keyOf);
                filter = value;
                const after = filter.items.map(keyOf);
                if (after.length === before.length && after.every((key, index) => key === before[index])) return;
                const open = [];
                let focus = null;
                views.forEach((view, index) => {
                    if (view.isOpen()) open.push(before[index]);
                    const part = focusedPart(view);
                    if (part) focus = { key: before[index], part };
                });
                renderItems(after.map(key => {
                    const at = open.indexOf(key);
                    if (at !== -1) open.splice(at, 1);
                    return at !== -1;
                }));
                if (!focus) return;
                const target = views[after.indexOf(focus.key)];
                if (target) focusPart(target, focus.part);
                else add.row.focus({ preventScroll: true });
            },
        };
    }

    function createContent(field, label) {
        const wrapper = element('div', 'ds-field sb-wi-entry-content');
        const textarea = element('textarea', 'text_pole sb-wi-entry-textarea');
        textarea.id = `${instanceId}-content`;
        textarea.setAttribute('aria-label', label);
        textarea.placeholder = translate(field.placeholder, field.placeholderI18n);
        textarea.value = model.readField(draft, field.id);
        // The legacy expanded editor writes back with jQuery .trigger('input').
        $(textarea).on('input.sbWiEntry', () => writeField(field, textarea.value));
        const pane = element('pre', 'sb-preview-pane sb-wi-entry-preview');
        pane.dataset.sbPreviewPane = textarea.id;
        pane.setAttribute('aria-label', label);
        pane.hidden = true;
        pane.tabIndex = 0;
        const expand = button('', 'menu_button_icon editor_maximize sb-wi-entry-expand');
        expand.title = t`Expand the Editor`;
        expand.setAttribute('aria-label', t`Expand the Editor`);
        expand.dataset.for = textarea.id;
        const expandIcon = element('i', 'fa-solid fa-maximize');
        expandIcon.setAttribute('aria-hidden', 'true');
        expand.append(expandIcon);
        wrapper.append(textarea, pane);
        const row = createRow({ field: field.id, label, stacked: true, suffix: wrapper });
        // The section heading supplies the visible Content caption.
        row.row.querySelector('.ds-row-text').remove();
        contentField = { textarea, pane, expand };
        return { ...row, setValue: value => { if (textarea.value !== value) textarea.value = value; } };
    }

    function setPreview(showPreview) {
        showingPreview = showPreview;
        setSegmentedControlValue(modes, showPreview);
        const label = showPreview ? t`Edit` : t`Preview`;
        modeToggle.setAttribute('aria-label', label);
        modeToggle.title = label;
        modeToggle.setAttribute('aria-pressed', String(showPreview));
        const glyph = element('i', `fa-solid fa-${showPreview ? 'pen' : 'eye'}`);
        glyph.setAttribute('aria-hidden', 'true');
        modeToggle.replaceChildren(glyph);
        if (!contentField) return;
        const { textarea, pane, expand } = contentField;
        expand.hidden = showPreview;
        if (showPreview) {
            pane.style.height = `${textarea.getBoundingClientRect().height}px`;
            pane.textContent = textarea.value;
        }
        const changed = textarea.hidden !== showPreview;
        stopMotion(textarea);
        stopMotion(pane);
        textarea.hidden = showPreview;
        pane.hidden = !showPreview;
        if (changed) animateIn(showPreview ? pane : textarea, [{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_FAST });
    }

    function createField(field) {
        const label = translate(field.label, field.i18n);
        const value = model.readField(draft, field.id);
        const options = { field: field.id, label, value, onChange: next => writeField(field, next) };
        switch (field.control) {
            case 'switch': return createSwitchRow({ ...options, checked: value });
            case 'combo': {
                const select = element('select');
                for (const option of field.options) {
                    const node = new Option(translate(option.label, option.i18n), option.value);
                    node.disabled = Boolean(option.disabled);
                    select.append(node);
                }
                select.value = value;
                const row = createSelectRow({ select, label, field: field.id, searchLabel: t`Search`, emptyText: t`No Results`, onChange: options.onChange });
                selectRows.push(row);
                return row;
            }
            case 'spin': {
                // rows.js normally clamps; the model alone owns legacy coercion (order is not clamped).
                const spin = createSpinRow({ ...options, nullable: true, step: 'any', placeholder: field.placeholder ? translate(field.placeholder, field.placeholderI18n) : '' });
                if (field.min !== undefined) spin.control.min = String(field.min);
                if (field.max !== undefined) spin.control.max = String(field.max);
                spin.control.addEventListener('input', () => writeField(field, spin.control.value));
                return spin;
            }
            case 'entry': return createEntryRow({ ...options, placeholder: field.placeholder ? translate(field.placeholder, field.placeholderI18n) : '', onInput: options.onChange });
            case 'property': return createPropertyRow(options);
            case 'content': return createContent(field, label);
            case 'character-filter': return createCharacterFilter(field, label);
            case 'chips': return makeChips({
                field: field.id, label, values: value, onChange: options.onChange,
                placeholder: field.placeholder ? translate(field.placeholder, field.placeholderI18n) : '',
                ...(field.split === 'keywords' ? { split: model.splitKeywords, chipClass: value => model.isRegexKeyword(value) ? 'sb-wi-entry-regex' : '' } : {}),
                ...(field.suggestions ? {
                    suggestions: () => field.suggestions.map(option => translate(option.label, option.i18n)),
                    normalize: value => field.suggestions.find(option => option.value === value || translate(option.label, option.i18n) === value)?.value ?? value.trim(),
                    chipLabel: value => {
                        const option = field.suggestions.find(option => option.value === value);
                        return option ? translate(option.label, option.i18n) : value;
                    },
                } : {}),
            });
            default: throw new RangeError(`Unknown World Info control: ${field.control}`);
        }
    }

    for (const section of model.SECTIONS) {
        // The header field (comment) is edited inline in the header, as in the Prompt Editor.
        const rows = model.FIELDS.filter(field => field.section === section.id && !field.header && !field.placement).map(field => {
            const row = createField(field);
            fields.set(field.id, row);
            return row;
        });
        if (!rows.length) continue;
        const title = section.title ? translate(section.title, section.i18n) : undefined;
        const group = section.expander
            ? createPrefGroup({ field: `section-${section.id}`, rows: [createExpanderRow({ label: title, field: `expander-${section.id}`, children: rows })] })
            : createPrefGroup({ title, field: `section-${section.id}`, rows });
        body.append(group.section);
        // Expand sits at the inline end of the Content label row.
        if (rows.some(row => row.row.dataset.sbEditorField === 'content')) attachToLabelRow(group.section, contentField.expand);
    }

    function renderBanner() {
        banner.replaceChildren();
        banner.hidden = !missing && !conflict;
        if (banner.hidden) return;
        banner.append(element('span', 'sb-wi-entry-banner-message', missing ? t`This entry was deleted elsewhere` : t`This entry changed elsewhere`));
        const actions = element('div', 'sb-wi-entry-banner-actions');
        if (missing) {
            const rescue = button(t`Save as New Entry`, 'sb-wi-entry-save-as-new');
            rescue.disabled = bookDeleted;
            rescue.addEventListener('click', () => { void saveAsNew(); });
            actions.append(rescue);
        } else {
            const reload = button(t`Reload`, 'sb-wi-entry-reload');
            const keep = button(t`Keep Edits`, 'sb-wi-entry-keep-mine');
            reload.addEventListener('click', reloadLive);
            keep.addEventListener('click', () => {
                const live = bookData.entries[entryUid];
                if (!live) return sync({ name: bookName, data: bookData });
                // Acknowledge external keys without overwriting values the user edited.
                const next = snapshotOf(live);
                for (const key of model.externalChanges(next, baseline)) model.rebaseKey(next, baseline, draft, key);
                baseline = next;
                session.rebase(snapshotOf(baseline));
                conflict = false;
                restoreSnapshot(draft);
                renderBanner();
            });
            actions.append(reload, keep);
        }
        banner.append(actions);
    }

    function reloadLive() {
        const live = bookData?.entries?.[entryUid];
        if (!live) return;
        dismissDraftRecoveryToast();
        baseline = snapshotOf(live);
        restoreSnapshot(baseline);
        conflict = false;
        missing = false;
        session.rebase(snapshotOf(baseline));
        storage.remove(String(entryUid));
        renderBanner();
    }

    function showSaveError() {
        toastr.error(t`The entry could not be saved.`);
    }

    function acceptSave(receipt, result, savedUid = entryUid) {
        if (!receipt.isCurrent()) return;
        rekeyBook(result.name);
        const live = snapshotOf(bookData.entries[savedUid]);
        const submitted = snapshotOf(receipt.snapshot);
        const savedKeys = new Set([...Object.keys(live), ...Object.keys(submitted)]);
        for (const key of savedKeys) model.rebaseKey(live, submitted, draft, key);
        entryUid = savedUid;
        draft.uid = savedUid;
        baseline = snapshotOf(live);
        missing = false;
        conflict = false;
        restoreSnapshot(draft);
        receipt.markSaved({ entityId: String(savedUid) }, snapshotOf(baseline));
        renderBanner();
        onSaved({ name: bookName, uid: savedUid });
    }

    async function persist(receipt) {
        if (missing || bookDeleted) return;
        const data = bookData;
        const uid = entryUid;
        const previous = model.entryToDraft(data.entries[uid]);
        const keys = model.changedKeys(baseline, receipt.snapshot);
        let committed = false;
        try {
            model.applyDraft(data, uid, baseline, receipt.snapshot, { setOriginal: deps.setOriginal });
            const result = await model.commit(deps, bookName, data);
            committed = result.ok;
            if (!result.ok) {
                if (receipt.isCurrent()) showSaveError();
                return;
            }
            acceptSave(receipt, result);
        } catch {
            if (receipt.isCurrent()) showSaveError();
        } finally {
            if (!committed) revertUnsavedKeys(data, uid, previous, receipt.snapshot, keys, deps.setOriginal);
        }
    }

    function saveAsNew() {
        if (rescueSave) return rescueSave;
        if (destroyed || bookDeleted || session.getState().saving) return Promise.resolve(false);
        const receipt = session.captureSaveReceipt();
        const data = bookData;
        const name = bookName;
        rescueSave = Promise.resolve().then(async () => {
            let provisional;
            let committed = false;
            try {
                const result = await model.createEntry({
                    ...deps,
                    createEntry: (...args) => { provisional = deps.createEntry(...args); return provisional; },
                }, name, data, receipt.snapshot);
                committed = result.ok;
                if (!result.ok) {
                    if (receipt.isCurrent()) showSaveError();
                    return false;
                }
                acceptSave(receipt, result, result.entry.uid);
                return !session.isDirty();
            } catch {
                if (receipt.isCurrent()) showSaveError();
                return false;
            } finally {
                if (!committed && provisional && data.entries[provisional.uid] === provisional) {
                    delete data.entries[provisional.uid];
                    deps.deleteOriginal(data, provisional.uid);
                }
            }
        }).finally(() => {
            rescueSave = null;
            renderState();
        });
        renderState();
        return rescueSave;
    }

    function save() {
        if (destroyed || missing || bookDeleted) return Promise.resolve(false);
        return session.save();
    }

    function discard() {
        session.discard();
        conflict = false;
        renderBanner();
    }

    function sync({ name, data }) {
        if (destroyed) return;
        rekeyBook(name);
        bookData = data;
        const live = data?.entries?.[entryUid];
        missing = !live;
        if (!missing && !session.getState().saving && rescueSave === null) {
            if (!session.isDirty()) {
                if (JSON.stringify(snapshotOf(live)) !== JSON.stringify(baseline)) reloadLive();
                conflict = false;
            } else {
                conflict = model.externalChanges(snapshotOf(live), baseline).length > 0;
                if (conflict) dismissDraftRecoveryToast();
            }
        }
        renderBanner();
        renderState();
    }

    function rebaseKey(key) {
        const live = bookData?.entries?.[entryUid];
        if (!live || destroyed) return;
        captureSnapshot();
        model.rebaseKey(snapshotOf(live), baseline, draft, key);
        restoreSnapshot(draft);
        session.rebase(snapshotOf(baseline));
        conflict = model.externalChanges(snapshotOf(live), baseline).length > 0;
        renderBanner();
    }

    const onKeydown = event => {
        if (event.isComposing) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            event.stopPropagation();
            void save();
            return;
        }
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (propertyDialog?.surface.contains(event.target)) {
            void propertyDialog.close('close', 'escape');
            return;
        }
        const field = event.target.closest('input, textarea, select, [contenteditable="true"]');
        if (field) {
            field.blur();
            root.focus({ preventScroll: true });
        } else requestClose();
    };
    const onBookDeleted = deletedName => {
        if (deletedName !== bookName) return;
        bookDeleted = true;
        missing = true;
        storage.remove(String(entryUid));
        dismissDraftRecoveryToast();
        renderBanner();
        renderState();
    };
    const onBookRenamed = (oldName, newName) => {
        if (oldName === bookName) rekeyBook(newName);
    };
    const flushDraft = () => session.flushDraft();
    const onPointerdown = event => {
        if (dropdown && !dropdown.node.contains(event.target) && !dropdown.trigger.contains(event.target)) closeDropdown();
    };

    root.tabIndex = -1;
    root.addEventListener('keydown', onKeydown, true);
    title.addEventListener('input', () => writeField(titleField, title.value));
    eventSource.on(event_types.WORLDINFO_DELETED, onBookDeleted);
    eventSource.on(event_types.WORLDINFO_RENAMED, onBookRenamed);
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('pointerdown', onPointerdown);
    setPreview(false);
    chrome = mountEditorChrome({
        root, header, content: body,
        controls: { back, title, dirty: dirtyDot, more, modes: [modes, modeToggle], cancel, save: saveButton },
        tokens: { element: readout, row: { host: summaryRow } },
        itemMenuLabel: t`Entry Actions`,
        onBack: () => requestClose(), onCancel: discard, onSave: () => { void save(); },
        getActionSections: () => actions?.sections(more) ?? [],
        actionMenuTitle: () => model.entryTitle(draft, t`Untitled entry`),
    });
    session = createEditorSession({ captureSnapshot, restoreSnapshot, persist, drafts, offerDraft: showDraftRecoveryToast, onStateChange: renderState });
    refreshVisibility();
    session.open({ mode: 'edit', entityId: String(entryUid) });
    scheduleTokens();

    return {
        isDirty: () => !destroyed && session.isDirty(),
        save,
        discard,
        sync,
        rebaseKey,
        focusTarget: () => destroyed ? null : title,
        destroy({ keepDraft = false } = {}) {
            if (destroyed) return;
            if (keepDraft) session.flushDraft();
            else storage.remove(String(entryUid));
            session.close();
            destroyed = true;
            clearTimeout(tokenTimer);
            tokenRequest++;
            chrome.dispose();
            closeDropdown();
            propertyDialog?.forceClose();
            propertyDialog = null;
            $(contentField.textarea).off('.sbWiEntry');
            stopMotion(contentField.textarea);
            stopMotion(contentField.pane);
            for (const chip of chips) chip.destroy();
            for (const row of selectRows) row.destroy();
            dismissDraftRecoveryToast();
            eventSource.removeListener(event_types.WORLDINFO_DELETED, onBookDeleted);
            eventSource.removeListener(event_types.WORLDINFO_RENAMED, onBookRenamed);
            window.removeEventListener('pagehide', flushDraft);
            document.removeEventListener('pointerdown', onPointerdown);
            root.removeEventListener('keydown', onKeydown, true);
            releaseRowIds(root);
            root.remove();
        },
    };
}
