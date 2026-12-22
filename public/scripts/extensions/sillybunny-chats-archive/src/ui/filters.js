import { openPopover } from '../../../../sillybunny-action-menu.js';
import { createIconButton } from '../../../../sillybunny-editor/dialog.js';
import { createButtonRow, createCheckRow, createRow, releaseRowIds } from '../../../../sillybunny-editor/rows.js';
import { createSelectRow } from '../../../../sillybunny-editor/select-row.js';
import { t } from '../../../../i18n.js';
import { KINDS, ORPHAN_REASONS, SEARCH_DEBOUNCE_MS } from './constants.js';
import { appendOption, el, tr } from './dom.js';
import {
    countFromText,
    countText,
    dateFromInput,
    dateInputText,
    mebibytesText,
    sizeFromMebibytes,
} from './filter-values.js';
import { commitModel } from './saved-views.js';
import { filtersActive, resetFilters } from './view-model.js';

const NUMBER_FIELDS = [
    { field: 'minSize', label: 'Minimum Size (MiB)', parse: sizeFromMebibytes, format: mebibytesText, step: 'any' },
    { field: 'maxSize', label: 'Maximum Size (MiB)', parse: sizeFromMebibytes, format: mebibytesText, step: 'any' },
    { field: 'minMessages', label: 'Minimum Messages', parse: countFromText, format: countText, step: '1' },
    { field: 'maxMessages', label: 'Maximum Messages', parse: countFromText, format: countText, step: '1' },
];

function suffixInput(type, label) {
    const input = document.createElement('input');
    input.type = type;
    input.className = 'text_pole sbca-filter-input';
    input.setAttribute('aria-label', label);
    return input;
}

function buildFilters(ctx, state, ui) {
    const content = el('div', 'sbca-filters');
    const commit = patch => commitModel(ctx, state, ui, { ...state.model, ...patch });
    // One pending edit per field, so a quick edit in a second field does not drop the first.
    const pending = new Map();
    let timer = null;
    function flush() {
        clearTimeout(timer);
        const edits = [...pending.values()];
        pending.clear();
        for (const apply of edits) apply();
    }
    const commitSoon = (field, apply) => {
        pending.set(field, apply);
        clearTimeout(timer);
        timer = setTimeout(flush, SEARCH_DEBOUNCE_MS);
    };

    const reasonSelect = document.createElement('select');
    for (const [value, label] of ORPHAN_REASONS) {
        appendOption(reasonSelect, value, tr(ctx, label));
    }
    reasonSelect.value = state.model.orphan;
    const reasonRow = createSelectRow({
        select: reasonSelect,
        label: tr(ctx, 'Orphan Reason'),
        field: 'filter-orphan-reason',
        noneLabel: tr(ctx, 'Any reason'),
        bounds: ui.dialog.surface,
        onChange: value => commit({ orphan: value }),
    });
    reasonRow.setVisible(state.model.types.has('orphan'));

    const typeRows = KINDS.map(([kind, label]) => createCheckRow({
        label: tr(ctx, label),
        field: `filter-${kind}`,
        checked: state.model.types.has(kind),
        onChange: checked => {
            const types = new Set(state.model.types);
            types[checked ? 'add' : 'delete'](kind);
            commit({ types });
            reasonRow.setVisible(types.has('orphan'));
        },
    }));
    const favoriteRow = createCheckRow({
        label: tr(ctx, 'Favorites'),
        field: 'filter-favorite',
        checked: state.model.favorite !== false,
        onChange: checked => commit({ favorite: checked ? undefined : false }),
    });

    const tagSelect = document.createElement('select');
    const syncTagOptions = () => {
        const tags = ui.knownTags ?? [];
        // A tag chosen earlier stays offered, so the row never shows a value that its select cannot hold.
        const names = state.model.tag && !tags.some(tag => tag.toLocaleLowerCase() === state.model.tag.toLocaleLowerCase())
            ? [state.model.tag, ...tags]
            : tags;
        tagSelect.replaceChildren();
        appendOption(tagSelect, '', tr(ctx, 'None'));
        for (const tag of names) appendOption(tagSelect, tag, tag);
        const current = names.find(tag => tag.toLocaleLowerCase() === state.model.tag.toLocaleLowerCase());
        tagSelect.value = current ?? '';
    };
    syncTagOptions();
    const tagRow = createSelectRow({
        select: tagSelect,
        label: tr(ctx, 'Tag'),
        field: 'filter-tag',
        noneLabel: tr(ctx, 'None'),
        emptyText: tr(ctx, 'No Results'),
        bounds: ui.dialog.surface,
        onChange: value => commit({ tag: String(value).trim() }),
    });

    const dateInputs = [['minDate', 'From Date', false], ['maxDate', 'To Date', true]].map(([field, label, endOfDay]) => {
        const input = suffixInput('date', tr(ctx, label));
        input.value = dateInputText(state.model[field]);
        input.addEventListener('change', () => commit({ [field]: dateFromInput(input.value, endOfDay) }));
        const row = createRow({ label: tr(ctx, label), field: `filter-${field}`, suffix: input });
        row.row.classList.add('sbca-filter-field-row');
        return { field, input, row };
    });

    const numberInputs = NUMBER_FIELDS.map(({ field, label, parse, format, step }) => {
        const input = suffixInput('number', tr(ctx, label));
        input.min = '0';
        input.step = step;
        input.inputMode = step === '1' ? 'numeric' : 'decimal';
        input.value = format(state.model[field]);
        input.addEventListener('input', () => commitSoon(field, () => commit({ [field]: parse(input.value) })));
        const { row } = createRow({ label: tr(ctx, label), field: `filter-${field}`, suffix: input });
        row.classList.add('sbca-filter-field-row');
        return { field, input, format, row };
    });

    function sync() {
        const { model } = state;
        KINDS.forEach(([kind], index) => typeRows[index].setValue(model.types.has(kind)));
        favoriteRow.setValue(model.favorite !== false);
        reasonRow.setValue(model.orphan);
        reasonRow.setVisible(model.types.has('orphan'));
        syncTagOptions();
        tagRow.sync();
        for (const { field, input } of dateInputs) {
            input.value = dateInputText(model[field]);
        }
        for (const { field, input, format } of numberInputs) {
            input.value = format(model[field]);
        }
    }

    const resetRow = createButtonRow({
        label: t`Reset`,
        icon: 'rotate-left',
        field: 'filter-reset',
        onActivate: () => {
            clearTimeout(timer);
            pending.clear();
            commitModel(ctx, state, ui, resetFilters(state.model));
            sync();
        },
    });

    content.append(
        ...typeRows.map(({ row }) => row),
        favoriteRow.row,
        reasonRow.row,
        tagRow.row,
        ...dateInputs.map(({ row }) => row.row),
        ...numberInputs.map(({ row }) => row),
        resetRow.row,
    );
    return { content, flush };
}

function openFilters(ctx, state, ui, trigger) {
    const { content, flush } = buildFilters(ctx, state, ui);
    openPopover({
        trigger,
        title: tr(ctx, 'Filters'),
        content,
        arrowKeys: true,
        bounds: ui.dialog.surface,
        onClose: () => {
            flush();
            releaseRowIds(content);
        },
    });
}

export function createFilterButton(ctx, state, ui) {
    const control = createIconButton(tr(ctx, 'Filters'), 'filter', 'sbca-filters-button');
    control.setAttribute('aria-haspopup', 'dialog');
    control.addEventListener('click', () => openFilters(ctx, state, ui, control));
    ui.filterButtons.add(control);
    return control;
}

export function syncFilterButtons(state, ui) {
    const active = filtersActive(state.model);
    for (const control of ui.sortButtons) {
        if (!control.isConnected) {
            ui.sortButtons.delete(control);
            continue;
        }
        control.setAttribute('aria-pressed', String(state.model.sort !== 'recent'));
    }
    for (const control of ui.filterButtons) {
        if (!control.isConnected) {
            ui.filterButtons.delete(control);
            continue;
        }
        control.toggleAttribute('data-active', active);
        if (active) {
            control.setAttribute('aria-describedby', ui.filtersDescription.id);
        } else {
            control.removeAttribute('aria-describedby');
        }
    }
}
