import { t } from '../../i18n.js';
import { createButtonRow, createEntryRow, createExpanderRow, createPrefGroup, createRow, createSpinRow, createTextAreaField, moveCaption, OWN_CONTROL_SELECTOR, releaseRowIds } from '../rows.js';
import { createToggleRow } from '../toggle-row.js';
import { createProfileRow, createSelectRow } from '../select-row.js';
import { TOOLTIP_SELECTOR, getActionLabel, getTooltipText } from '../tooltip-text.js';
import { focusAutoTarget } from '../touch-focus.js';
import { bindListFocus } from '../list-focus.js';
import { importOrReport } from '../../deferred-module.js';
import { isApplePlatform } from '../../sillybunny-platform.js';

function asElement(source) {
    const root = source?.jquery ? source.get(0) : source;
    if (root instanceof HTMLElement) return root;
    throw new TypeError('A utility dialog needs an HTML element.');
}

function textOf(node) {
    return node?.textContent.replace(/\s+/g, ' ').trim() ?? '';
}

function entryRow(input, caption, subtitle) {
    const floating = input instanceof HTMLInputElement && ['text', 'url', 'search', 'email', 'tel'].includes(input.type);
    const row = createEntryRow({ label: textOf(caption), subtitle, field: input.id || input.name, input, floating });
    if (input instanceof HTMLTextAreaElement) row.row.classList.add('ds-row--stacked');
    moveCaption(row.row.querySelector('.ds-row-label'), caption);
    return row;
}

/**
 * Popup still creates, validates and collects custom inputs; only their presentation moves.
 * The rows are built in `onOpening`: `onOpen` waits for the opening animation, and the upstream form would show until then.
 */
export function utilityFormOptions({ title, mainLabel = null, clearContent = false } = {}) {
    return {
        tier: 'dialog',
        ...(title ? { title } : {}),
        onOpening(popup) {
            const rows = [];
            if (mainLabel) {
                rows.push(createEntryRow({ label: mainLabel, field: 'main-input', input: popup.mainInput }));
                if (popup.mainInput.rows > 3) rows[0].row.classList.add('ds-row--stacked');
            }
            for (const label of [...popup.inputControls.querySelectorAll('label.text_label, .ds-row-switch')]) {
                if (label.classList.contains('ds-row-switch')) {
                    rows.push({ row: label, control: label.querySelector('input') });
                    continue;
                }
                const input = label.querySelector('input, textarea');
                if (!input) throw new TypeError('A custom dialog field needs its source control.');
                const caption = label.querySelector('span');
                if (input.type === 'number') {
                    const row = createSpinRow({ label: textOf(caption), subtitle: getTooltipText(input), field: input.id, input, normalize: false });
                    moveCaption(row.row.querySelector('.ds-row-label'), caption);
                    rows.push(row);
                } else {
                    rows.push(entryRow(input, caption, getTooltipText(input)));
                }
            }
            // An Alert keeps its heading in the content, and `aria-labelledby` points at that heading.
            if (clearContent) popup.content.replaceChildren(...popup.content.querySelectorAll(':scope > .sb-dialog__heading'));
            popup.content.classList.add('sb-dialog-rows');
            popup.content.append(createPrefGroup({ field: 'utility-fields', rows }).section);
            popup.inputControls.replaceChildren();
            popup.inputControls.style.display = 'none';
            focusAutoTarget(rows[0]?.control);
        },
        onClose(popup) { releaseRowIds(popup.content); },
    };
}

/** Radio identity and native input events remain the source of the selected import/output target. */
function segmentedRow(labels, caption, field) {
    const inputs = labels.map(label => label.querySelector('input[type="radio"]'));
    if (inputs.length < 2 || inputs.some(input => !input)) throw new TypeError('A segmented dialog needs its source radios.');
    const captions = labels.map(label => label.querySelector('span'));
    const row = createToggleRow({
        label: textOf(caption), field, fill: true, inputs,
        choices: inputs.map((input, index) => [input.value, textOf(captions[index])]),
        value: inputs.find(input => input.checked)?.value,
    });
    moveCaption(row.row.querySelector('.ds-row-label'), caption);
    const segments = [...row.group.querySelectorAll('.sb-boolean-radio-option > span')];
    captions.forEach((source, index) => moveCaption(segments[index], source));
    return row;
}

export function regexImportOptions(source) {
    const root = asElement(source);
    const heading = root.querySelector('h3');
    const row = segmentedRow([...root.querySelectorAll('label')], null, 'regex-import-target');
    // Reuse the upstream heading for both the frame title and the named row.
    row.row.querySelector('.ds-row-label').textContent = textOf(heading);
    row.row.querySelector('.ds-row-label').dataset.i18n = heading.dataset.i18n;
    root.className = 'sb-dialog-rows';
    root.replaceChildren(heading, createPrefGroup({ field: 'regex-import', rows: [row] }).section);
    return { tier: 'dialog', onClose() { releaseRowIds(root); } };
}

export function quickReplyTransferOptions(source) {
    const root = asElement(source);
    const select = root.querySelector('select');
    if (!select) throw new TypeError('A Quick Reply transfer needs its source select.');
    const hint = root.querySelector('p');
    const row = createSelectRow({ select, label: t`Quick Reply Set`, field: 'quick-reply-target', searchLabel: t`Search`, emptyText: t`No Results` });
    const group = createPrefGroup({ field: 'quick-reply-transfer', subtitle: textOf(hint), rows: [row] });
    moveCaption(group.section.querySelector('.ds-pref-group-subtitle'), hint?.querySelector('small'));
    root.classList.add('sb-dialog-rows');
    root.replaceChildren(...[root.querySelector('h3'), root.querySelector('h4'), group.section].filter(Boolean));
    for (const type of ['keydown', 'keyup']) {
        row.trigger.addEventListener(type, event => {
            if (event.key !== 'Shift' && event.key !== 'Enter') return;
            if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
            }
            select.dispatchEvent(new KeyboardEvent(type, { key: event.key, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey, bubbles: true }));
        });
    }
    return {
        tier: 'dialog',
        onOpening() { row.trigger.focus({ preventScroll: true }); },
        onClose() {
            // Destroying the row returns the select to its old parent, which the caller reads after the dialog resolves.
            row.destroy();
            releaseRowIds(root);
        },
    };
}

export function scraperDialogOptions(source, kind) {
    const root = asElement(source);
    const rows = [];
    if (kind === 'mediawiki' || kind === 'fandom') {
        for (const input of root.querySelectorAll('input[type="text"]')) {
            const block = input.parentElement;
            const caption = block.querySelector('label');
            const notes = [...block.querySelectorAll('i, small')];
            const row = entryRow(input, caption, notes.map(textOf).join(' '));
            row.row.querySelector('.ds-row-subtitle')?.replaceChildren(...notes);
            rows.push(row);
        }
        const radios = [...root.querySelectorAll('input[type="radio"]')].map(input => input.closest('label'));
        const caption = radios[0].parentElement.querySelector('label:not([for])');
        const output = segmentedRow(radios, caption, 'scrape-output');
        const descriptions = radios.map(label => label.querySelector('small')).filter(Boolean);
        const group = createPrefGroup({ field: 'scrape-output', subtitle: descriptions.map(textOf).join(' '), rows: [output] });
        group.section.querySelector('.ds-pref-group-subtitle').replaceChildren(...descriptions);
        root.replaceChildren(createPrefGroup({ field: 'scrape-fields', rows }).section, group.section);
    } else if (kind === 'youtube') {
        const input = root.querySelector('input');
        rows.push(entryRow(input, input.previousElementSibling));
        root.querySelector(':scope > label:last-child')?.remove();
        root.append(createPrefGroup({ field: 'scrape-language', rows }).section);
    } else if (kind !== 'web') {
        throw new TypeError(`Unknown scraper dialog: ${kind}`);
    }
    root.classList.add('sb-dialog-rows');
    const mainLabel = kind === 'web' ? textOf(root) : kind === 'youtube' ? t`Video ID:` : null;
    const title = { web: t`Web`, mediawiki: t`MediaWiki`, fandom: t`Fandom`, youtube: t`YouTube` }[kind];
    return {
        tier: 'dialog', title,
        onOpening(popup) {
            if (!mainLabel) {
                focusAutoTarget(rows[0]?.control);
                return;
            }
            const row = createEntryRow({ label: mainLabel, field: 'scrape-source', input: popup.mainInput });
            if (kind === 'web') {
                row.row.classList.add('ds-row--stacked');
                if (root.dataset.i18n) row.row.querySelector('.ds-row-label').dataset.i18n = root.dataset.i18n;
                root.removeAttribute('data-i18n');
                root.replaceChildren();
            }
            root.append(createPrefGroup({ field: 'scrape-source', rows: [row] }).section);
            focusAutoTarget(popup.mainInput);
        },
        onClose(popup) { releaseRowIds(popup.content); },
    };
}

/**
 * The TabbyAPI model downloader keeps its inputs, names and values: the caller reads them by `name` from the template root after
 * the popup closes. The captions come from the template, so the Repo ID caption and the translated labels keep their `data-i18n` keys.
 */
export function tabbyDownloaderOptions(source) {
    const root = asElement(source);
    const content = root.firstElementChild;
    const control = name => content?.querySelector(`[name="${name}"]`);
    const [repo, revision, folder, token, include, exclude] = ['hf_repo_id', 'revision', 'folder_name', 'hf_token', 'tabby_download_include', 'tabby_download_exclude'].map(control);
    const repoCaption = content?.querySelector(':scope > span');
    if (![repo, revision, folder, token, include, exclude].every(Boolean) || !repoCaption) {
        throw new TypeError('The Tabby downloader needs its six source fields and the Repo ID caption.');
    }

    // The captions of the two groups of help text are `.range-block-title` rows; each holds a title and an info icon whose tooltip is the help.
    const [optionsTitle, includeTitle, excludeTitle] = content.querySelectorAll('.range-block-title');
    const helpOf = title => getTooltipText(title.querySelector(TOOLTIP_SELECTOR)).replace(/\s+/g, ' ').trim();
    const captionOf = input => input.parentElement.querySelector('label small');

    repoCaption.textContent = repoCaption.textContent.trim();
    const repoRow = entryRow(repo, repoCaption);
    const optionRows = [revision, folder, token].map(input => entryRow(input, captionOf(input)));
    const patternRows = [[include, includeTitle], [exclude, excludeTitle]].map(([input, title]) => entryRow(input, title.querySelector('span'), helpOf(title)));

    // The two help lines and the link to the downloader's notes read as the description of the first group.
    const notes = content.querySelector('h3 a.notes-link');
    const intro = [...content.querySelectorAll(':scope > small')];
    const groups = [
        createPrefGroup({ field: 'tabby-repo', subtitle: intro.map(textOf).join(' '), rows: [repoRow] }),
        createPrefGroup({ field: 'tabby-options', title: textOf(optionsTitle.querySelector('span')), subtitle: helpOf(optionsTitle), rows: optionRows }),
        createPrefGroup({ field: 'tabby-patterns', rows: patternRows }),
    ];
    const optionsKey = optionsTitle.querySelector('span').dataset.i18n;
    if (optionsKey) groups[1].section.querySelector('.ds-pref-group-heading').dataset.i18n = optionsKey;
    if (notes) groups[0].section.querySelector('.ds-pref-group-subtitle')?.append(' ', notes);
    root.classList.add('sb-dialog-rows');
    root.replaceChildren(...groups.map(group => group.section));
    return {
        tier: 'dialog',
        title: t`Download Model`,
        onOpening() { focusAutoTarget(repoRow.control); },
        onClose() { releaseRowIds(root); },
    };
}

export function iconPickerOptions(source) {
    const root = asElement(source);
    const input = root.querySelector('input.faQuery');
    if (!input) throw new TypeError('An icon picker needs its source search input.');
    const row = createEntryRow({ label: input.placeholder, field: 'icon-search', input, floating: true });
    input.placeholder = ' ';
    root.querySelector('.faQuery-container').replaceChildren(createPrefGroup({ field: 'icon-search', rows: [row] }).section);
    for (const icon of root.querySelectorAll('.faPicker > [data-result]')) {
        icon.setAttribute('role', 'button');
        icon.setAttribute('aria-label', getTooltipText(icon));
        icon.tabIndex = 0;
        icon.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            event.stopPropagation();
            icon.click();
        });
    }
    // About 1,200 cells: one Tab stop, and arrow keys across the grid, as the emoji chooser's grid is.
    const iconFocus = bindListFocus(root.querySelector('.faPicker'), { rowSelector: '[data-result]', isSkipped: cell => cell.classList.contains('hidden') });
    return {
        tier: 'dialog', title: t`Choose Icon`,
        onOpening(popup) {
            popup.dlg.classList.add('sb-icon-picker');
            // Picking an icon is the action; No Icon clears the choice, so it is not the suggested response.
            popup.okButton.classList.add('is-plain');
            focusAutoTarget(input);
        },
        onClose() {
            iconFocus.destroy();
            releaseRowIds(root);
        },
    };
}

// The Regex extension's script rows.

// A script that already lives in the list it would move to has no such action.
const MOVE_TARGET_OWN_LIST = '#global_scripts_block .move_to_global, #preset_scripts_block .move_to_preset, #scoped_scripts_block .move_to_scoped';

function iconButton(label, glyph, className) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `ds-entity-row__button ${className}`;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'menu');
    const icon = document.createElement('i');
    icon.className = `fa-solid fa-${glyph}`;
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return button;
}

/**
 * Builds the list that holds a group of regex scripts. Call it before the rows are added.
 * @param {HTMLElement} container One of the three script lists.
 */
export function adoptRegexScriptList(container) {
    container.classList.add('ds-entity-list__rows');
    container.setAttribute('role', 'list');
}

/**
 * Turns a script row from the upstream template into a shared entity row: a grip, the name, a switch and a menu.
 * Every upstream node stays in the row with its handlers, so the actions the menu offers are the template's own buttons.
 * @param {HTMLElement} row The cloned template, with its handlers bound.
 */
export function adoptRegexScriptRow(row) {
    row.classList.add('ds-entity-row', 'ds-entity-row--activatable');
    // The settings normaliser would read the row's checkboxes and buttons as settings of their own.
    row.setAttribute('data-sb-presentation', 'manual');
    row.setAttribute('role', 'listitem');

    const grip = row.querySelector(':scope > .drag-handle');
    grip?.classList.add('ds-entity-row__grip');
    // A long press on the grip drags the script, so it does not start Selection Mode.
    grip?.setAttribute('data-sb-own-long-press', '');

    const name = row.querySelector('.regex_script_name');
    const text = document.createElement('div');
    text.className = 'ds-entity-row__text';
    name.classList.add('ds-entity-row__title');
    name.replaceWith(text);
    text.append(name);

    row.querySelector('.regex_bulk_checkbox').setAttribute('aria-label', t`Select ${name.textContent}`);

    const disable = row.querySelector('.disable_regex');
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.className = 'sb-switch regex-script-switch';
    enabled.setAttribute('role', 'switch');
    enabled.setAttribute('aria-label', t`Enable ${name.textContent}`);
    enabled.checked = !disable.checked;
    enabled.addEventListener('change', () => {
        disable.checked = !enabled.checked;
        disable.dispatchEvent(new Event('input', { bubbles: true }));
    });
    disable.addEventListener('input', () => { enabled.checked = !disable.checked; });
    const target = document.createElement('label');
    target.className = 'regex-script-switch-target';
    target.append(enabled);

    const more = iconButton(t`Actions for ${name.textContent}`, 'ellipsis-vertical', 'regex-script-menu');
    more.addEventListener('click', async () => {
        const { openActionMenu } = await import('../../sillybunny-action-menu.js');
        const item = (selector, icon, danger = false) => {
            const button = row.querySelector(selector);
            return button && !button.matches(MOVE_TARGET_OWN_LIST)
                ? { label: getActionLabel(button), icon: `fa-solid fa-${icon}`, danger, onSelect: () => button.click() }
                : null;
        };
        openActionMenu({
            trigger: more,
            title: name.textContent,
            sections: [
                { items: [item('.edit_existing_regex', 'pencil')].filter(Boolean) },
                { items: [item('.move_to_global', 'globe'), item('.move_to_preset', 'sliders'), item('.move_to_scoped', 'address-card'), item('.export_regex', 'file-export')].filter(Boolean) },
                { items: [item('.delete_regex', 'trash', true)].filter(Boolean) },
            ],
            bounds: row.closest('#sb-settings-page') ?? null,
        });
    });

    const suffix = document.createElement('div');
    suffix.className = 'ds-entity-row__suffix';
    suffix.append(target, more);

    // The template's own controls keep their place in the document for the code that finds them; the row shows the shared ones.
    const original = row.querySelector(':scope > .flex-container');
    original.hidden = true;
    row.append(suffix);

    // A click that the menu or a test sends to a template button bubbles to the row, which must not answer it again.
    row.addEventListener('click', event => {
        if (event.target instanceof Element && event.target.closest('.regex_bulk_checkbox, .drag-handle, .ds-entity-row__suffix, [hidden]')) return;
        // The checkbox is shown in bulk edit only; there the whole row selects the script.
        const selection = row.querySelector('.regex_bulk_checkbox');
        if (getComputedStyle(selection).display !== 'none') selection.click();
        else row.querySelector('.edit_existing_regex').click();
    });
}

/**
 * Gives the regex script lists Selection Mode in place of upstream's Bulk Edit. A Select button takes the place of the Bulk Edit
 * button, which stays in the page, hidden, with its checkboxes and bulk buttons: the actions press those. The mode loads when the
 * extension is first shown or Select is pressed. Until it has loaded, a modifier click on a script is held for it, because the script
 * would open its editor; a secondary click and a long press work from then on.
 * @param {HTMLElement} container The extension's `.regex_settings` block.
 * @param {() => Promise<void>} redraw Draws the script lists again.
 * @returns {{ button: HTMLElement }|null} Null when the block has no Bulk Edit button to replace.
 */
export function armRegexSelection(container, redraw) {
    const bulkEdit = container.querySelector('label[for="regex_bulk_edit"]');
    if (!(bulkEdit instanceof HTMLElement)) return null;
    bulkEdit.hidden = true;

    const button = document.createElement('div');
    button.id = 'regex_select_scripts';
    button.className = 'menu_button menu_button_icon';
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-check-double';
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('small');
    label.textContent = t`Select`;
    button.append(icon, label);
    bulkEdit.after(button);

    let loading = null;
    let selection = null;
    let pressAnchorRow = null;
    const rowSelector = '.regex-script-label';
    const rows = () => [...container.querySelectorAll(rowSelector)];
    const rowFrom = target => target instanceof Element ? target.closest(rowSelector) : null;
    const outsideAnchorRow = () => {
        const focused = rowFrom(document.activeElement);
        return focused
            ?? rows().find(row => row.getAttribute('tabindex') === '0' || row.querySelector('[tabindex="0"]'))
            ?? rows().find(row => row.getAttribute('aria-current') === 'true' || row.classList.contains('is-selected'));
    };
    /** The mode, built once; a module that failed to load is reported and tried again at the next press. */
    const load = () => {
        loading ??= importOrReport(import('../../extensions/regex/sillybunny-selection.js'), 'the regex script selection')
            .then(module => {
                selection = module?.createRegexSelection({ container, trigger: button, redraw }) ?? null;
                return selection ?? (loading = null);
            });
        return loading;
    };
    container.addEventListener('pointerdown', event => {
        pressAnchorRow = event.shiftKey ? outsideAnchorRow() : null;
    }, true);
    container.addEventListener('click', event => {
        const anchor = event.shiftKey ? pressAnchorRow ?? outsideAnchorRow() : null;
        pressAnchorRow = null;
        const isSecondaryClick = isApplePlatform() && event.ctrlKey && !event.metaKey;
        const isModified = event.shiftKey || (isApplePlatform() ? event.metaKey : event.ctrlKey);
        if (selection || !isModified || isSecondaryClick || event.altKey || event.button !== 0) return;
        const row = rowFrom(event.target);
        const control = event.target instanceof Element ? event.target.closest(OWN_CONTROL_SELECTOR) : null;
        if (!row || row.contains(control)) return;
        event.preventDefault();
        event.stopPropagation();
        void load().then(mode => mode?.enterRange(row, anchor));
    }, true);
    button.addEventListener('click', async () => (await load())?.enter(button));
    if (typeof IntersectionObserver === 'function') {
        const visibility = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            visibility.disconnect();
            void load();
        });
        visibility.observe(container);
    } else {
        void load();
    }
    return { button };
}

// The injection positions of Summarize and Vector Storage.

/**
 * Replaces the radios that choose where an extension injects its text (None, before the main prompt, after it, in-chat at
 * a depth) with one select that the settings normaliser shows as a select row. The radios stay in the page, hidden, as the
 * state that the extension reads and writes, so its handlers and its saved value are the ones it always had. The depth and
 * the role of the in-chat position move out of that radio's label into labelled fields, which the normaliser shows as rows.
 * Call it after the extension has set the radios from its saved settings: the select reads them once and then follows them.
 * @param {HTMLElement} root The extension's settings block.
 * @param {string} name The `name` of the radios, a plain identifier. The select takes it as its id, and the label that points at that id becomes its title.
 */
export function adoptPositionRadios(root, name) {
    const radios = [...root.querySelectorAll(`input[type="radio"][name="${name}"]`)];
    const group = radios[0]?.closest('.radio_group');
    const heading = root.querySelector(`label[for="${name}"]`);
    if (!(group instanceof HTMLElement) || !(heading instanceof HTMLElement) || root.querySelector(`select#${name}`)) return;

    const select = document.createElement('select');
    select.id = name;
    select.className = 'text_pole';
    for (const radio of radios) {
        const label = radio.closest('label');
        const caption = label?.querySelector('span[data-i18n]');
        const option = document.createElement('option');
        option.value = radio.value;
        option.textContent = caption?.textContent?.trim() ?? radio.value;
        if (caption?.dataset.i18n) option.dataset.i18n = caption.dataset.i18n;
        // The explanation sat in an info icon or in the label's tooltip; the select row shows it under its title while the option is chosen.
        const description = getTooltipText(label?.querySelector(`i:is(${TOOLTIP_SELECTOR})`)) || getTooltipText(label);
        if (description) option.dataset.sbDescription = description;
        select.append(option);
    }

    let syncing = false;
    const readRadios = () => {
        const checked = radios.find(radio => radio.checked);
        if (!checked || select.value === checked.value) return;
        syncing = true;
        select.value = checked.value;
        // The select row redraws its trigger on a change event.
        select.dispatchEvent(new Event('change'));
        syncing = false;
    };
    select.addEventListener('change', () => {
        if (syncing) return;
        const radio = radios.find(candidate => candidate.value === select.value);
        if (radio) globalThis.jQuery(radio).prop('checked', true).trigger('change');
    });
    globalThis.jQuery(radios).on('input change', readRadios);
    readRadios();

    const inChat = radios.find(radio => radio.value === '1')?.closest('label');
    const fields = document.createElement('div');
    fields.className = 'sb-position-fields';
    const depth = inChat?.querySelector('input[type="number"]');
    const role = inChat?.querySelector('select');
    for (const [control, key] of [[depth, 'In-chat @ Depth'], [role, 'Role']]) {
        if (!(control instanceof HTMLElement)) continue;
        const label = document.createElement('label');
        label.htmlFor = control.id;
        label.dataset.i18n = key;
        label.textContent = key;
        fields.append(label, control);
    }

    heading.after(select, fields);
    // `.radio_group` sets its own display, which would beat the hidden attribute.
    group.hidden = true;
    group.style.display = 'none';
}

// The Summarize extension's own controls.

/**
 * The three prompt builders are an exclusive choice of three, so they become a toggle row. The radios keep their ids, name and
 * handlers: they move into the row's segments, and the extension keeps reading and writing them. The row's caption under the
 * title is the explanation of the chosen builder, which the labels carried as tooltips.
 * @param {HTMLElement} root The extension's settings block.
 */
function adoptPromptBuilder(root) {
    const radios = [...root.querySelectorAll('input[type="radio"][name="memory_prompt_builder"]')];
    const labels = radios.map(radio => radio.closest('label'));
    const heading = labels[0]?.parentElement?.querySelector(':scope > label:not(:has(input))');
    if (radios.length < 2 || labels.some(label => !label) || !heading || radios[0].closest('.ds-toggle-row')) return;

    const descriptions = new Map(radios.map((radio, index) => [radio, getTooltipText(labels[index])]));
    const row = segmentedRow(labels, heading, 'memory-prompt-builder');
    const subtitle = document.createElement('small');
    subtitle.className = 'ds-row-subtitle';
    subtitle.id = `${row.group.getAttribute('aria-labelledby')}-description`;
    const showDescription = () => { subtitle.textContent = descriptions.get(radios.find(radio => radio.checked)) ?? ''; };
    row.row.querySelector('.ds-row-text').append(subtitle);
    row.group.setAttribute('aria-describedby', subtitle.id);
    globalThis.jQuery(radios).on('input change', showDescription);
    showDescription();
    labels[0].before(row.row);
    // The emptied labels held the radios before the segments took them.
    for (const label of labels) label.remove();
}

/**
 * The summary box is a text-area field with the extension's Restore button in its label row, in place of the loose header
 * that held the caption, an Expand icon and the button.
 * @param {HTMLElement} root The extension's settings block.
 */
function adoptSummaryBox(root) {
    const textarea = root.querySelector('#memory_contents');
    const header = textarea?.previousElementSibling;
    const caption = header?.querySelector(':scope > span[data-i18n="ext_sum_current_summary"]');
    if (!(textarea instanceof HTMLTextAreaElement) || !(header instanceof HTMLElement) || !caption || textarea.closest('.ds-row-textarea')) return;

    const row = createTextAreaField({ label: textOf(caption).replace(/[：:]$/, ''), field: 'memory_contents', input: textarea, expandLabel: t`Expand the Editor` });
    const restore = header.querySelector('#memory_restore');
    if (restore) row.labelRow.insertBefore(restore, row.expand);
    header.before(row.row);
    header.remove();
}

/**
 * Brings the Summarize page's loose controls to the shared rows: the summary box, the prompt builder and the injection
 * position. Call it after the extension has set its controls from the saved settings; the rows then follow the controls.
 * @param {HTMLElement} root The extension's settings block.
 */
export function adoptSummarizeSettings(root) {
    adoptSummaryBox(root);
    adoptPromptBuilder(root);
    adoptPositionRadios(root, 'memory_position');
}

// The Character Expressions extension's own controls.

/** The sprite actions that follow the folder override, in the order they show. The last two destroy something, so their rows take Destructive Red. */
const EXPRESSIONS_SPRITE_ACTIONS = Object.freeze([
    ['expressions_generate_missing_sprites', false],
    ['expressions_upload_sprite_sheet', false],
    ['expressions_redo_sprite_cleanup', false],
    ['expressions_stop_sprite_generation', false],
    ['expression_upload_pack_button', false],
    ['expressions_remove_all_sprites', true],
    ['expression_override_cleanup_button', true],
]);

/**
 * The two prompt strategies are an exclusive choice of two, so they become a toggle row over the same radios. The radios keep
 * their ids, name and handlers; the extension keeps reading and writing them.
 * @param {HTMLElement} root The extension's settings block.
 */
function adoptPromptStrategy(root) {
    const radios = [...root.querySelectorAll('input[type="radio"][name="expression_prompt_type"]')];
    const labels = radios.map(radio => radio.closest('label'));
    const heading = root.querySelector('.expression_prompt_type_block > [data-i18n="LLM Prompt Strategy"]');
    if (radios.length < 2 || labels.some(label => !label) || !heading || radios[0].closest('.ds-toggle-row')) return;
    const row = segmentedRow(labels, heading, 'expression-prompt-type');
    labels[0].before(row.row);
    for (const label of labels) label.remove();
}

/**
 * The Quick Image Gen agent block starts with a title and two lines of text: what auto-generation does and whether the
 * companion is ready. They become one row, with the status announced when it changes.
 * @param {HTMLElement} root The extension's settings block.
 */
function adoptAgentStatus(root) {
    const status = root.querySelector('.expression_agent_status');
    const title = status?.querySelector(':scope > label');
    if (!status || !title || status.classList.contains('ds-row')) return;
    const heading = document.createElement('div');
    heading.className = 'ds-row-label';
    moveCaption(heading, title);
    const text = document.createElement('div');
    text.className = 'ds-row-text';
    const captions = [...status.querySelectorAll(':scope > small')];
    for (const caption of captions) caption.classList.add('ds-row-subtitle');
    text.append(heading, ...captions);
    status.classList.remove('flex-container', 'flexFlowColumn');
    status.classList.add('ds-row');
    status.replaceChildren(text);
    status.querySelector('#expressions_agent_status_text')?.setAttribute('role', 'status');
}

/**
 * The sprite folder override and the sprite actions are one boxed group. The override is an entry row with its help as a caption
 * and its Submit button at the end; each action is a button row made from the extension's own button, so the ids and the
 * handlers stay. The group is named by the heading of the sprite set that it acts on.
 * @param {HTMLElement} root The extension's settings block.
 */
function adoptSpriteControls(root) {
    const input = root.querySelector('#expression_override');
    const submit = root.querySelector('#expression_override_button');
    const title = root.querySelector('label[for="expression_override"]');
    const strip = root.querySelector('.expression_buttons');
    const wrapper = input?.parentElement;
    if (!(input instanceof HTMLInputElement) || !submit || !title || !strip || !(wrapper instanceof HTMLElement) || input.closest('.ds-row-entry--floating')) return;

    const rows = [];
    const entry = createEntryRow({ label: textOf(title), field: 'expression-override', input, floating: true, suffix: [submit] });
    moveCaption(entry.row.querySelector('.ds-row-label'), title);
    const hint = wrapper.previousElementSibling;
    if (hint instanceof HTMLElement && hint.matches('small')) {
        hint.classList.add('ds-row-subtitle', 'ds-row-entry__caption');
        hint.id ||= 'expression_override_hint';
        input.setAttribute('aria-describedby', hint.id);
        entry.row.append(hint);
    }
    rows.push(entry.row);

    for (const [id, danger] of EXPRESSIONS_SPRITE_ACTIONS) {
        const button = root.querySelector(`#${id}`);
        if (!(button instanceof HTMLElement)) continue;
        // A `[title]` key on the button would hide the caption's key from the row, so it waits until the row has taken the caption's.
        const titleKey = button.dataset.i18n;
        if (titleKey?.startsWith('[')) delete button.dataset.i18n;
        rows.push(createButtonRow({ label: textOf(button.querySelector('span') ?? button), field: id, danger, button }).row);
        if (titleKey?.startsWith('[')) button.dataset.i18n = titleKey;
    }

    const group = document.createElement('div');
    // The settings page boxes the rows it finds when it opens; this group is built here, so it takes the same classes.
    group.className = 'ds-pref-group sb-settings-category-body';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', 'image_list_header');
    group.append(...rows);
    wrapper.replaceWith(group);
    strip.remove();
}

/**
 * Brings the Character Expressions page's loose controls to the shared rows. Call it once the extension has set its controls from
 * the saved settings; the rows then follow the controls.
 * @param {HTMLElement} root The extension's settings block.
 */
export function adoptExpressionsSettings(root) {
    adoptPromptStrategy(root);
    adoptAgentStatus(root);
    adoptSpriteControls(root);
}

// The Quick Reply rows of a set.

/** The buttons of a Quick Reply row that the row's menu runs, as `[selector, icon]`, in the order the menu lists them. */
const QUICK_REPLY_ROW_ACTIONS = Object.freeze({
    insert: [['.qr--set-itemAdder .qr--add', 'plus'], ['.qr--set-itemAdder .qr--paste', 'paste'], ['.qr--set-itemAdder .qr--importFile', 'file-import']],
    own: [['.qr--set-optionsContainer .qr--action', 'sliders'], ['.qr--actions .fa-truck-arrow-right', 'truck-arrow-right'], ['.qr--actions .fa-copy', 'copy'], ['.qr--actions .fa-cut', 'scissors'], ['.qr--actions .fa-file-export', 'file-export']],
    remove: [['.qr--actions .fa-trash-can', 'trash']],
});

/**
 * The ⋮ button of an entity row. Its menu is built when it opens, from the extension's own hidden buttons, so that every
 * handler is the one the extension bound.
 * @param {{ className: string, titleOf: () => string, sectionsOf: () => object[], boundsOf: () => Element|null }} options
 */
function overflowMenuButton({ className, titleOf, sectionsOf, boundsOf }) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = `ds-entity-row__button ${className}`;
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-label', t`Actions`);
    more.title = t`Actions`;
    const glyph = document.createElement('i');
    glyph.className = 'fa-solid fa-ellipsis-vertical';
    glyph.setAttribute('aria-hidden', 'true');
    more.append(glyph);
    more.addEventListener('click', async () => {
        const { openActionMenu } = await import('../../sillybunny-action-menu.js');
        openActionMenu({ trigger: more, title: titleOf(), sections: sectionsOf(), bounds: boundsOf() ?? null });
    });
    return more;
}

/** A menu section that runs hidden buttons of `scope`, each named by the first line of its tooltip. */
function quickReplyMenuSection(scope, actions, danger = false) {
    return {
        items: actions.map(([selector, icon]) => {
            const button = scope.querySelector(selector);
            const name = getActionLabel(button);
            return button && name ? { label: name, icon: `fa-solid fa-${icon}`, danger, onSelect: () => button.click() } : null;
        }).filter(Boolean),
    };
}

/**
 * Turns the settings row of one Quick Reply (a button of a set) into a shared entity row: a grip, the icon button, the label
 * field and the message field in the text column, and one menu button at the end. The buttons that the upstream row shows (add
 * above, options, move, copy, cut, export, remove) stay in the row, hidden, and the menu items run them, so every handler is the
 * one the extension bound. Call it once the row is complete.
 * @param {HTMLElement} item The `.qr--set-item` that `QuickReply.renderSettings()` built.
 */
export function adoptQuickReplyRow(item) {
    const content = item.querySelector(':scope > .qr--content');
    const grip = content?.querySelector(':scope > .drag-handle');
    const labelContainer = content?.querySelector(':scope > .qr--set-itemLabelContainer');
    const message = content?.querySelector(':scope > .qr--set-itemMessage');
    const label = labelContainer?.querySelector('.qr--set-itemLabel');
    if (!content || !grip || !labelContainer || !message || !(label instanceof HTMLInputElement) || item.classList.contains('ds-entity-row')) return;

    item.classList.add('ds-entity-row');
    // The settings normaliser would read the row's fields and buttons as settings of their own.
    item.setAttribute('data-sb-presentation', 'manual');
    item.setAttribute('role', 'listitem');
    grip.classList.add('ds-entity-row__grip');
    label.setAttribute('aria-label', t`Label`);
    message.setAttribute('aria-label', t`Message`);

    const text = document.createElement('div');
    text.className = 'ds-entity-row__text qr--set-itemText';
    text.append(labelContainer, message);

    const more = overflowMenuButton({
        className: 'qr--set-itemMenu',
        boundsOf: () => item.closest('#sb-settings-page'),
        titleOf: () => label.value || t`Quick Reply`,
        sectionsOf: () => [
            quickReplyMenuSection(item, QUICK_REPLY_ROW_ACTIONS.own),
            quickReplyMenuSection(item, QUICK_REPLY_ROW_ACTIONS.insert),
            quickReplyMenuSection(item, QUICK_REPLY_ROW_ACTIONS.remove, true),
        ],
    });
    const suffix = document.createElement('div');
    suffix.className = 'ds-entity-row__suffix';
    suffix.append(more);

    content.hidden = true;
    item.querySelector(':scope > .qr--set-itemAdder')?.setAttribute('hidden', '');
    item.append(grip, text, suffix);
}

// The Image Generation extension.

/**
 * Gives the two controls of Image Generation that have no row of their own a row: the swap button, which the stylesheet laid
 * over the middle of the width slider, becomes a button row after the two dimensions, and the style picker, which has no label,
 * is titled by what it picks, so that the settings normaliser shows it as a select row.
 * @param {HTMLElement} root The extension's container.
 */
export function adoptImageGenerationSettings(root) {
    const swap = root.querySelector('#sd_swap_dimensions');
    const label = swap instanceof HTMLElement && !swap.classList.contains('ds-button-row') ? getActionLabel(swap) : '';
    if (swap instanceof HTMLElement && label) {
        swap.replaceChildren();
        createButtonRow({ label, icon: 'arrow-right-arrow-left', field: 'sd-swap-dimensions', button: swap });
        swap.dataset.i18n = '[title]Swap width and height';
    }
    const style = root.querySelector('#sd_style');
    if (style instanceof HTMLSelectElement && !style.hasAttribute('aria-label')) {
        style.setAttribute('aria-label', t`Preset`);
    }
    adoptImageSourceRows(root);
    adoptCustomModelExpander(root);
    adoptHeadedGroups(root);
    adoptSwitchNotes(root);
}

/** A heading that Image Generation draws over a run of settings: a bare `h4`, or a two-line header around one. */
const IMAGE_GROUP_HEADING = ':scope > :is(h4, .sb-settings-flat-header)';

/**
 * Each heading of Image Generation, with the description under it, becomes the title and description of a preferences group
 * that holds the settings after it, up to the extension's next rule or heading. Otherwise the settings normaliser boxes the
 * heading and the description with the rows, as two rows of the list. The heading and description elements are the extension's
 * own, moved, so their translation keys stay.
 * @param {HTMLElement} root The extension's container.
 */
function adoptHeadedGroups(root) {
    for (const body of root.querySelectorAll('.inline-drawer-content')) {
        for (const heading of body.querySelectorAll(IMAGE_GROUP_HEADING)) {
            const title = heading.matches('h4') ? heading : heading.querySelector('h4');
            const description = heading.matches('h4')
                ? (heading.nextElementSibling?.matches('small') ? heading.nextElementSibling : null)
                : heading.querySelector('small');
            const rows = [];
            for (let node = (heading.matches('h4') && description) || heading; (node = node.nextElementSibling) && !node.matches(`hr, ${IMAGE_GROUP_HEADING.replace(':scope > ', '')}`);) {
                rows.push(node);
            }
            const first = rows.map(node => node.querySelector('input, select, textarea')).find(Boolean);
            if (!title || !first) continue;

            const group = createPrefGroup({ title: textOf(title), subtitle: textOf(description) || undefined, field: `${first.id}-group`, headingLevel: 4 });
            heading.before(group.section);
            const ownTitle = group.section.querySelector('.ds-pref-group-heading');
            title.classList.add('ds-pref-group-heading');
            title.id = ownTitle.id;
            ownTitle.replaceWith(title);
            const ownDescription = group.section.querySelector('.ds-pref-group-subtitle');
            if (ownDescription && description) {
                description.classList.add('ds-pref-group-subtitle');
                description.id = ownDescription.id;
                ownDescription.replaceWith(description);
            }
            // A two-line header is left empty once its title and description have moved.
            if (heading !== title) heading.remove();
            group.group.append(...rows);
        }
    }
}

/**
 * A switch of Image Generation whose label holds its title and then a `small` explanation ("Shareable" and what sharing does)
 * shows the explanation as the subtitle of its switch row. The settings normaliser reads a `.ds-row-subtitle` in the label as
 * the subtitle; any other text joins the title, which ran the two together on one line. A `small` that is the label's only text
 * is its title, and a bracketed note ("(interactive/commands)") qualifies the title rather than explaining it, so both stay.
 * @param {HTMLElement} root The extension's container.
 */
function adoptSwitchNotes(root) {
    for (const note of root.querySelectorAll('label.checkbox_label > span + small')) {
        const text = textOf(note);
        if (!note.parentElement.querySelector(':scope > input[type="checkbox"]') || !text || /^\(.*\)$/.test(text)) continue;
        note.classList.add('ds-row-subtitle');
    }
}

// The normaliser boxes only visible siblings. Keep the whole run up to Style together, including the shared model gates and
// the source-specific sampling controls that would otherwise appear outside the box after switching sources.
function adoptImageSourceRows(root) {
    const select = root.querySelector('#sd_source');
    if (!(select instanceof HTMLSelectElement) || select.closest('.sb-sd-source')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'sb-sd-source';
    const label = root.querySelector('label[for="sd_source"]');
    (label ?? select).before(wrapper);
    while (wrapper.nextElementSibling && !wrapper.nextElementSibling.matches('hr')) wrapper.append(wrapper.nextElementSibling);
    const minimax = wrapper.querySelector(':scope > [data-sd-source="minimax"]');
    if (minimax) select.after(minimax);

    // The generic combo row takes the small element before its select as a caption. The extension's own source switch
    // then shows only the hint for the current source, even when the hint is the source's only setting.
    const hints = document.createElement('small');
    for (const hint of wrapper.querySelectorAll(':scope > [data-sd-source] > :is(i[data-i18n^="Hint:"], b)')) {
        const note = document.createElement('span');
        note.dataset.sdSource = hint.parentElement.dataset.sdSource;
        hint.parentElement.classList.add('sb-settings-row-wrapper');
        moveCaption(note, hint);
        hints.append(note);
    }
    if (hints.childElementCount) select.before(hints);

    const comfyHint = wrapper.querySelector('[data-sd-source="comfy"] > p');
    for (const url of wrapper.querySelectorAll('input[id$="_url"]')) {
        const block = url.closest('[data-sd-source]');
        const hint = url.closest('[data-sd-comfy-type]') ? comfyHint?.cloneNode(true) : block.querySelector(':scope > i[data-i18n="sd_custom_hint"]');
        const note = document.createElement('span');
        if (hint) moveCaption(note, hint);
        else note.append(...block.querySelectorAll(':scope > i'));
        const bar = url.parentElement;
        const connect = bar.querySelector('[id$="_validate"]');
        if (connect) connect.querySelector('i')?.remove();
        const caption = url.labels[0];
        const row = createEntryRow({ label: textOf(caption), subtitle: textOf(note), field: url.id, input: url, floating: true, suffix: connect });
        caption.after(row.row);
        moveCaption(row.row.querySelector('.ds-row-label'), caption);
        if (textOf(note)) moveCaption(row.row.querySelector('.ds-row-entry__caption'), note);
        if (connect) bar.remove();
    }
    comfyHint?.remove();

    const keyInputs = [];
    for (const button of wrapper.querySelectorAll('.manage-api-keys')) {
        const bar = button.parentElement;
        const caption = bar.querySelector(':scope > strong');
        const link = bar.querySelector('a[href]');
        const hint = bar.nextElementSibling?.querySelector(':scope > i[data-i18n], :scope > small[data-i18n]');
        const row = keyEntryRow(button, button.id.replace(/_key$/, '_api_key'), { hint });
        if (caption) moveCaption(row.row.querySelector('.ds-row-label'), caption);
        bar.replaceWith(row.row, ...(link ? [linkRow(link, `${button.id}-page`)] : []));
        keyInputs.push(row.control);
    }
    // The rows of every source stay in the page, so a key typed for one source is emptied when another source is chosen.
    globalThis.jQuery(select).on('change', () => {
        for (const input of keyInputs) if (input.value) globalThis.jQuery(input).val('').trigger('input');
    });
    for (const link of wrapper.querySelectorAll('[data-sd-source] > a[href]:not(.ds-row)')) linkRow(link, `${link.parentElement.dataset.sdSource}-page`);
    const anlas = wrapper.querySelector('#sd_novel_view_anlas');
    if (anlas) createButtonRow({ label: textOf(anlas), field: anlas.id, button: anlas });
    adoptProviderPicker(wrapper.querySelector('#sd_comfy_workflow'), [
        ['#sd_comfy_open_workflow_editor', 'pen-to-square'], ['#sd_comfy_new_workflow', 'plus'], ['#sd_comfy_rename_workflow', 'pencil'],
    ], '#sd_comfy_delete_workflow');
}

// One menu beside the picker leaves room for the value. Its actions still run the extension's own buttons.
function adoptProviderPicker(select, actions, remove) {
    if (!(select instanceof HTMLSelectElement)) return;
    const bar = select.parentElement;
    const label = bar.previousElementSibling;
    const title = normalizeLabel(label);
    const picker = createProfileRow({
        select, label: title, field: select.id, searchLabel: t`Search`, emptyText: t`No Results`, menuLabel: t`Actions`,
        async onMenu(trigger) {
            const { openActionMenu } = await import('../../sillybunny-action-menu.js');
            openActionMenu({ trigger, title, sections: [quickReplyMenuSection(bar, actions), quickReplyMenuSection(bar, [[remove, 'trash']], true)], bounds: trigger.closest('#sb-settings-page') });
        },
    });
    label.after(picker.row);
    moveCaption(picker.row.querySelector('.ds-row-label'), label, { stripColon: true });
    bar.classList.add('sb-legacy-search-hidden');
    for (const [selector] of actions) bar.querySelector(selector)?.classList.add('sb-legacy-search-hidden');
    if (remove) bar.querySelector(remove)?.classList.add('sb-legacy-search-hidden');
}

/**
 * The optional model id, a disclosure that the browser drew with its own marker, becomes an expander row. The row takes the id and
 * the `data-sd-source` of the disclosure, so the extension's source switch shows and hides it as before.
 * @param {HTMLElement} root The extension's container.
 */
function adoptCustomModelExpander(root) {
    const details = root.querySelector('details#sd_model_custom_settings');
    const summary = details?.querySelector(':scope > summary');
    if (!(details instanceof HTMLDetailsElement) || !summary) return;
    const { id } = details;
    const source = details.getAttribute('data-sd-source');
    details.removeAttribute('id');
    const expander = createExpanderRow({ label: textOf(summary), field: 'sd-model-custom', id, open: details.open });
    moveCaption(expander.toggle.querySelector('.ds-row-label'), summary);
    if (source) expander.row.setAttribute('data-sd-source', source);
    if (details.style.display) expander.row.style.display = details.style.display;
    expander.content.append(...details.childNodes);
    details.replaceWith(expander.row);
}

// The Text-to-speech providers that build their settings in code.

/**
 * Gives a provider's slider the parts of a slider row: a title without the colon and the live value, which the number field
 * beside the range shows instead, and that number field. The value element stays in the title, hidden, for the provider that
 * writes it. The settings normaliser builds the row from these parts.
 * @param {HTMLInputElement} range
 */
function prepareProviderSlider(range) {
    const label = range.labels?.[0];
    const next = range.nextElementSibling;
    if (!label || (next instanceof HTMLInputElement && next.type === 'number' && next.dataset.for === range.id)) return;
    for (const output of label.querySelectorAll(':scope > span[id$="_output"]')) output.hidden = true;
    for (const node of label.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) node.nodeValue = node.nodeValue.replace(/\s*[:：]\s*$/, '');
    }
    const counter = document.createElement('input');
    counter.type = 'number';
    counter.className = 'text_pole neo-range-input';
    counter.id = `${range.id}_counter`;
    counter.dataset.for = range.id;
    for (const name of ['min', 'max', 'step']) {
        const value = range.getAttribute(name);
        if (value !== null) counter.setAttribute(name, value);
    }
    counter.value = range.value;
    range.after(counter);
    // The shared counter binding sends `input` to the range, and Fish Audio saves a slider only on the range's `change`. A task, not
    // a microtask: during a key press the browser runs microtasks between two listeners, before the binding writes the number.
    const commit = () => setTimeout(() => range.dispatchEvent(new Event('change', { bubbles: true })));
    counter.addEventListener('change', commit);
    counter.addEventListener('keydown', event => {
        if (event.key === 'Enter') commit();
    });
}

/**
 * The key row of a source, as libadwaita's entry row with an apply button: a secret entry row (a masked text input, Reveal
 * where the browser can mask, the Caps Lock indicator and the key status), then Apply and the source's own key manager
 * button. Only Enter or Apply writes the typed key, with `writeSecret()`, to the secret of the key manager button. The field
 * keeps the text until the write returns an id, and after a failed write it keeps the text and shows the error under it. The
 * status shows that a key is stored, from the placeholder that `updateSecretDisplay()` writes for the field (`INPUT_MAP` in
 * `secrets.js`). A stored key is never read back into the field, and an empty field writes nothing, so a key is deleted only
 * in the key manager.
 * @param {HTMLElement} button The `.manage-api-keys` button, whose `data-key` names the secret.
 * @param {string} id The id of the new field, which `INPUT_MAP` lists.
 * @param {{label?: string, revealLabel?: string, hint?: HTMLElement}} [options]
 */
function keyEntryRow(button, id, { label = t`API Key`, revealLabel = t`Reveal API Key`, hint } = {}) {
    const secretKey = button.dataset.key;
    // A text input, as upstream's `api_key_*` inputs: DESIGN.md Secret fields masks it and never invites a password manager.
    const input = document.createElement('input');
    input.type = 'text';
    input.id = id;
    input.name = id;
    input.className = 'text_pole';
    input.autocomplete = 'off';
    input.spellcheck = false;

    const apply = document.createElement('button');
    apply.type = 'button';
    // Not a `.menu_button`: an icon-only `.menu_button` takes a display at id specificity in the theme, which `[hidden]` loses to.
    apply.className = 'ds-row-entry__apply';
    apply.title = t`Apply`;
    apply.setAttribute('aria-label', t`Apply`);
    const glyph = document.createElement('i');
    glyph.className = 'fa-solid fa-check';
    glyph.setAttribute('aria-hidden', 'true');
    apply.append(glyph);

    // The key manager is icon-only, as in the key rows of Connections, so that the field keeps its width on a phone beside
    // Reveal and Apply. Upstream's caption stays in the button, hidden, with its translation key.
    const caption = button.querySelector(':scope > span');
    if (caption) caption.hidden = true;
    button.classList.add('ds-row-entry__manager');
    button.title = t`Manage API keys`;
    button.setAttribute('aria-label', t`Manage API keys`);
    button.dataset.i18n = '[title]Manage API keys;[aria-label]Manage API keys';

    const viewer = document.getElementById('viewSecrets');
    const row = createEntryRow({
        label,
        subtitle: textOf(hint) || undefined,
        field: id,
        input,
        floating: true,
        suffix: [apply, button],
        capsLockLabel: t`Caps Lock On`,
        secret: {
            savedText: viewer?.getAttribute('key_saved_text') ?? '',
            missingText: viewer?.getAttribute('missing_key_text') ?? '',
            revealLabel,
        },
    });
    if (label === t`API Key`) row.row.querySelector('.ds-row-label').dataset.i18n = 'API Key';
    if (hint) {
        const container = hint.parentElement;
        moveCaption(row.row.querySelector('.ds-row-entry__caption'), hint);
        container.remove();
    }

    apply.hidden = true;
    let saving = false;
    const save = async () => {
        const value = input.value.trim();
        if (!value || !secretKey || saving) return;
        saving = true;
        row.clearError();
        try {
            const { writeSecret } = await import('../../secrets.js');
            if (await writeSecret(secretKey, value)) {
                input.value = '';
                apply.hidden = true;
            } else {
                row.setError(t`Could not save the connection key.`);
            }
        } finally {
            saving = false;
        }
    };
    // Through jQuery, so the row also hears the `.trigger('input')` with which `writeSecret()` empties every field of the secret.
    globalThis.jQuery(input).on('input', () => {
        apply.hidden = !input.value;
        row.clearError();
    });
    input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        // Enter would also submit the form that a TTS provider's settings sit in.
        event.preventDefault();
        void save();
    });
    apply.addEventListener('click', () => void save());
    // The status reads the placeholder, which secrets.js writes for the fields it knows only when the secret state is read.
    void import('../../secrets.js').then(({ updateSecretDisplay }) => updateSecretDisplay()).catch(() => {});
    return row;
}

/**
 * A row that opens an address in a new tab, built on the provider's own link, as the About window's link rows.
 * @param {HTMLAnchorElement} link
 * @param {string} field
 */
function linkRow(link, field) {
    const { row: template } = createRow({ label: textOf(link), field, activatable: true });
    const title = link.querySelector('strong[data-i18n]');
    if (title) moveCaption(template.querySelector('.ds-row-label'), title);
    link.className = `${template.className} sb-link-row`;
    link.dataset.sbEditorField = field;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.replaceChildren(...template.childNodes);
    link.querySelector('.ds-row__chevron').className = 'fa-solid fa-arrow-up-right-from-square ds-row__chevron';
    return link;
}

/**
 * Lays out the Fish Audio settings as two groups. Fish Audio holds the key, a link to the provider's key page, the model, the
 * latency and the three sliders; Saved Voices holds the voice fields, Add Voice as a button row, the list and the notes. The
 * controls keep their nodes, ids and handlers; the settings normaliser builds the select, entry and slider rows.
 * @param {HTMLElement} root `#tts_provider_settings`
 */
function adoptFishAudioSettings(root) {
    const settings = root.querySelector('.fish_audio_tts_settings');
    const button = settings?.querySelector('#fish_audio_key');
    if (!(settings instanceof HTMLElement) || !(button instanceof HTMLElement) || settings.querySelector(':scope > .sb-editor-section')) return;
    const heading = button.parentElement;
    const link = heading?.querySelector('a[href]');
    const voices = settings.querySelector('#fish_audio_saved_voices');

    const main = createPrefGroup({ title: 'Fish Audio', field: 'fish-audio' });
    main.append(keyEntryRow(button, 'fish_audio_api_key'));
    if (link instanceof HTMLAnchorElement) main.append(linkRow(link, 'fish-audio-key-page'));
    for (const range of settings.querySelectorAll('input[type="range"]')) prepareProviderSlider(/** @type {HTMLInputElement} */ (range));
    main.group.append(...[...settings.children].filter(node => node !== heading && node !== voices && !node.matches('hr, #fish_audio_status, small')));

    const sections = [main.section];
    if (voices instanceof HTMLElement) {
        const title = voices.querySelector(':scope > span');
        const hint = voices.querySelector(':scope > small');
        const group = createPrefGroup({ title: textOf(title), subtitle: textOf(hint) || undefined, field: 'fish-audio-voices' });
        if (hint) moveCaption(group.section.querySelector('.ds-pref-group-subtitle'), hint);
        title?.remove();
        voices.querySelector(':scope > br')?.remove();
        const add = voices.querySelector('#fish_audio_add_voice');
        if (add instanceof HTMLElement) createButtonRow({ label: textOf(add), icon: 'plus', field: 'fish-audio-add-voice', button: add });
        // The list and the notes under it are blocks of the group, as the status line and the note on previews after it.
        group.group.append(voices, ...[...settings.children].filter(node => node.matches('#fish_audio_status, small')));
        sections.push(group.section);
    }
    for (const rule of settings.querySelectorAll(':scope > hr')) rule.hidden = true;
    heading?.remove();
    settings.prepend(...sections);
}

/**
 * Lays out the VoxSherpa settings as one group titled by the provider: a status row, whose value the provider writes, then the
 * endpoint and token entry rows, the two sliders, the language override and the switches. The language override's title ends in
 * a note in brackets, which becomes its caption so that the title fits a phone.
 * @param {HTMLElement} root `#tts_provider_settings`
 */
function adoptVoxSherpaSettings(root) {
    const status = root.querySelector('#voxsherpa_tts_status');
    const fields = root.querySelector('#voxsherpa_tts_endpoint')?.parentElement;
    const header = status?.parentElement;
    if (!(status instanceof HTMLElement) || !(fields instanceof HTMLElement) || !(header instanceof HTMLElement) || status.closest('.ds-row')) return;
    const title = header.querySelector('h4');

    const group = createPrefGroup({ title: textOf(title), field: 'voxsherpa' });
    group.append(createRow({ label: t`Status`, field: 'voxsherpa-status', suffix: status }));

    const token = fields.querySelector('#voxsherpa_tts_api_key');
    const tokenLabel = token instanceof HTMLInputElement ? token.labels?.[0] : null;
    if (token instanceof HTMLInputElement && tokenLabel) {
        const marker = document.createComment('sb-voxsherpa-token');
        token.before(marker);
        const row = createEntryRow({ label: normalizeLabel(tokenLabel), field: token.id, input: token, floating: true });
        marker.replaceWith(row.row);
        tokenLabel.remove();
    }

    const language = fields.querySelector('#voxsherpa_tts_language');
    const languageLabel = language instanceof HTMLInputElement ? language.labels?.[0] : null;
    const note = languageLabel ? /^(.*?)\s*\(([^)]+)\)\s*[:：]?\s*$/.exec(textOf(languageLabel)) : null;
    if (language instanceof HTMLInputElement && languageLabel && note) {
        const marker = document.createComment('sb-voxsherpa-language');
        language.before(marker);
        const caption = note[2].charAt(0).toUpperCase() + note[2].slice(1);
        const row = createEntryRow({ label: note[1], subtitle: caption, field: language.id, input: language, floating: true });
        marker.replaceWith(row.row);
        languageLabel.remove();
    }

    for (const range of fields.querySelectorAll('input[type="range"]')) prepareProviderSlider(/** @type {HTMLInputElement} */ (range));
    fields.classList.remove('flex-container', 'flexFlowColumn', 'flexGap5');
    group.group.append(fields);
    header.replaceWith(group.section);
}

/** @param {HTMLElement} label */
function normalizeLabel(label) {
    return textOf(label).replace(/\s*[:：]\s*$/, '');
}

const TTS_KEY_PROVIDERS = new Map([
    ['azure_tts_key', 'Azure'], ['elevenlabs_tts_key', 'ElevenLabs'], ['chutes_tts_key', 'Chutes'],
    ['electronhub_tts_key', 'Electron Hub'], ['api_key_minimax', 'MiniMax'],
    ['openai_compatible_tts_key', 'OpenAI Compatible'], ['volcengine-tts-app-id', 'Volcengine'],
]);

function adoptProviderGroups(root, button, title) {
    const settings = button.closest('.azure_tts_settings, .elevenlabs_tts_settings, .minimax_tts_settings') ?? root;
    const bar = button.parentElement;
    const link = bar.querySelector('a[href]');
    const notes = document.createElement('span');
    if (title === 'Chutes') notes.append(...bar.firstElementChild.childNodes);
    if (title === 'Electron Hub' || title === 'Volcengine') {
        for (const note of [...settings.children]) {
            if (note === bar) break;
            notes.append(...note.childNodes, ' ');
            note.remove();
        }
    }
    const main = createPrefGroup({ title, field: `${button.id}-settings`, subtitle: textOf(notes) || undefined });
    if (notes.hasChildNodes()) moveCaption(main.section.querySelector('.ds-pref-group-subtitle'), notes);
    if (title === 'Volcengine') {
        const access = bar.querySelector('#volcengine-tts-access-key');
        main.append(keyEntryRow(button, 'volcengine_tts_app_id', { label: textOf(button), revealLabel: t`Reveal App ID` }));
        main.append(keyEntryRow(access, 'volcengine_tts_access_key', { label: textOf(access), revealLabel: t`Reveal Access Key` }));
        adoptProviderPicker(settings.querySelector('#volcengine-tts-voice-select'), [['#volcengine-tts-add-voice', 'plus']], '#volcengine-tts-delete-voice');
        // Volcengine binds both halves of its slider. Keep that counter instead of making another one.
        const speed = settings.querySelector('#volcengine-tts-speed');
        const counter = settings.querySelector('#volcengine-tts-speed_counter');
        counter.classList.add('text_pole', 'neo-range-input');
        speed.labels[0].textContent = normalizeLabel(speed.labels[0]);
        speed.closest('.flex-container').replaceWith(speed, counter);
    } else {
        const id = title === 'MiniMax' ? 'minimax_tts_api_key' : button.id.replace(/_key$/, '_api_key');
        main.append(keyEntryRow(button, id));
    }
    if (link) main.append(linkRow(link, `${button.id}-page`));
    // OpenAI Compatible shares its key bar with the endpoint field.
    if (bar.querySelector('input')) bar.replaceWith(bar.querySelector('input'));
    else bar.remove();

    const sections = [main.section];
    for (const block of settings.querySelectorAll('#elevenlabs_tts_voice_cloning, #minimax_custom_voice_cloning, #minimax_custom_model_management')) {
        const heading = block.firstElementChild;
        const group = createPrefGroup({ title: textOf(heading), field: `${block.id}-settings` });
        heading.remove();
        block.querySelector(':scope > br')?.remove();
        group.group.append(block);
        sections.push(group.section);
    }
    for (const rule of settings.querySelectorAll(':scope > hr')) rule.hidden = true;
    main.group.append(...[...settings.children].filter(node => !node.matches('hr') && !node.matches('#elevenlabs_tts_v2_options, #minimax_custom_voice_cloning, #minimax_custom_model_management')));
    settings.prepend(...sections);

    for (const block of settings.querySelectorAll('.tts_block, .flex-container')) block.classList.remove('tts_block', 'flex-container');
    for (const range of settings.querySelectorAll('input[type="range"]')) prepareProviderSlider(/** @type {HTMLInputElement} */ (range));
    // These native input buttons render their value instead of child nodes. The provider also owns their display state.
    for (const action of settings.querySelectorAll('input[type="button"]')) {
        action.classList.remove('menu_button', 'menu_button_icon');
        action.classList.add('ds-row', 'ds-button-row');
    }
    const upload = settings.querySelector('#upload_audio_file');
    if (upload) createButtonRow({ label: textOf(upload), field: upload.id, button: upload });
    const speaker = settings.querySelector('#elevenlabs_tts_speaker_boost');
    if (speaker) {
        const label = speaker.labels[0];
        label.textContent = normalizeLabel(label);
        speaker.style.removeProperty('display');
        label.prepend(speaker);
    }
    settings.querySelector('#minimax_custom_voice_lang')?.setAttribute('aria-label', t`Language`);
    for (const input of settings.querySelectorAll('#minimax_tts_custom_voice_id, #openai_compatible_tts_voices')) {
        const label = input.labels[0];
        const parts = /^(.*?)\s*\((.+)\)$/.exec(normalizeLabel(label));
        if (!parts) continue;
        const row = createEntryRow({ label: parts[1], subtitle: parts[2], field: input.id, input, floating: true });
        label.replaceWith(row.row);
    }
}

/**
 * Presents the settings of the TTS provider that `#tts_provider_settings` holds, when it is one that builds its settings in code
 * without the page's anatomy. Call it once the provider's settings are in the page.
 * @param {HTMLElement|null|undefined} root `#tts_provider_settings`
 */
export function adoptTtsProviderSettings(root) {
    if (!(root instanceof HTMLElement) || root.querySelector('.sb-editor-section')) return;
    const button = root.querySelector('.manage-api-keys');
    const provider = TTS_KEY_PROVIDERS.get(button?.id);
    if (provider) return adoptProviderGroups(root, button, provider);
    adoptFishAudioSettings(root);
    adoptVoxSherpaSettings(root);
}

/**
 * The picker of the set that the editor edits becomes a select row with one ⋮ menu for the set's actions (rename, new, duplicate,
 * import, export, remove). The six buttons stay in the head, hidden, and the menu runs them.
 * @param {HTMLElement} root The extension's settings block.
 */
export function adoptQuickReplySetPicker(root) {
    const head = root.querySelector('#qr--editor > .qr--head');
    const select = head?.querySelector('#qr--set');
    const title = head?.querySelector(':scope > .qr--title');
    const actions = head?.querySelector(':scope > .qr--actions');
    if (!(select instanceof HTMLSelectElement) || !title || !actions || select.closest('.ds-select-row')) return;

    const heading = textOf(title);
    const row = createProfileRow({
        select, label: heading, field: 'qr-set', searchLabel: t`Search`, emptyText: t`No Results`, menuLabel: t`Actions`,
        manage: { id: 'quick-reply-sets', label: t`Manage Quick Reply Sets` },
        async onMenu(trigger) {
            const { openActionMenu } = await import('../../sillybunny-action-menu.js');
            openActionMenu({
                trigger,
                title: heading || t`Quick Reply`,
                sections: [
                    quickReplyMenuSection(head, [['#qr--set-rename', 'pencil'], ['#qr--set-new', 'plus'], ['#qr--set-duplicate', 'paste'], ['#qr--set-import', 'file-import'], ['#qr--set-export', 'file-export']]),
                    quickReplyMenuSection(head, [['#qr--set-delete', 'trash']], true),
                ],
                bounds: head.closest('#sb-settings-page') ?? null,
            });
        },
    });
    moveCaption(row.row.querySelector('.ds-row-label'), title);
    actions.hidden = true;
    head.prepend(row.row);
}

/**
 * A set link of the global, chat and character lists becomes an entity row: a grip, the set's select in the text column, and in the
 * suffix the switch that shows its buttons and one ⋮ menu (edit, remove). The pencil and the trash can stay in the row, hidden.
 * @param {HTMLElement} item The `.qr--item` that `QuickReplySetLink.renderSettings()` built.
 */
export function adoptQuickReplySetLink(item) {
    const grip = item.querySelector(':scope > .drag-handle');
    const select = item.querySelector(':scope > select.qr--set');
    const visible = item.querySelector(':scope > .qr--visible');
    const checkbox = visible?.querySelector('input[type="checkbox"]');
    if (!grip || !select || !(checkbox instanceof HTMLInputElement) || item.classList.contains('ds-entity-row')) return;

    item.classList.remove('ds-row', 'ds-row--activatable');
    item.classList.add('ds-entity-row');
    item.setAttribute('data-sb-presentation', 'manual');
    item.setAttribute('role', 'listitem');
    grip.classList.add('ds-entity-row__grip');
    select.setAttribute('aria-label', t`Quick Reply Set`);
    checkbox.classList.add('sb-switch');
    checkbox.setAttribute('role', 'switch');
    checkbox.setAttribute('aria-label', getTooltipText(visible) || t`Show buttons`);
    // The word stays beside the switch on a wide page and goes on a narrow one, where the select needs the room.
    const word = [...visible.childNodes].find(node => node.nodeType === Node.TEXT_NODE);
    if (word) {
        const span = document.createElement('span');
        span.className = 'qr--visibleText';
        span.textContent = word.textContent;
        word.replaceWith(span);
    }

    const text = document.createElement('div');
    text.className = 'ds-entity-row__text';
    text.append(select);
    const more = overflowMenuButton({
        className: 'qr--setlink-menu',
        boundsOf: () => item.closest('#sb-settings-page'),
        titleOf: () => select.value || t`Quick Reply Set`,
        sectionsOf: () => [
            quickReplyMenuSection(item, [[':scope > .fa-pencil', 'pencil']]),
            quickReplyMenuSection(item, [[':scope > .qr--del', 'trash']], true),
        ],
    });
    const suffix = document.createElement('div');
    suffix.className = 'ds-entity-row__suffix';
    suffix.append(visible, more);
    for (const button of item.querySelectorAll(':scope > .menu_button')) button.hidden = true;
    item.append(text, suffix);
}
