import { loadStylesheetAsync } from '../../dynamic-styles.js';
import { t } from '../../i18n.js';
import { openActionMenu } from '../../sillybunny-action-menu.js';
import { createStatusChip } from '../../sillybunny-home/status-chip.js';
import { bindListFocus } from '../list-focus.js';
import { createListSearch } from '../list-search.js';
import { createEntryRow, createPrefGroup, createPropertyRow, moveCaption, releaseRowIds } from '../rows.js';
import { createStatusPage } from '../status-page.js';
import { getTooltipText } from '../tooltip-text.js';
import { focusAutoTarget, focusOnlyTextEntry } from '../touch-focus.js';

const DEFERRED_SHEETS = Object.freeze([
    { href: 'css/sillybunny-entity-list.css?v=9f07c2a9b6', id: 'deferred-entity-list-css' },
    { href: 'css/sillybunny-editor-shell.css?v=568b1bf4d8', id: 'deferred-editor-shell-css' },
    { href: 'css/sillybunny-secrets-manager.css?v=bde499acae', id: 'sillybunny-secrets-manager-css' },
]);

let stylesPromise = null;

/**
 * Resolves when the entity list, status page, and secrets manager stylesheets apply.
 * A failed load resolves with a warning so the dialog still opens.
 * @returns {Promise<void>}
 */
export async function loadSecretKeyManagerStyles() {
    if (!stylesPromise) {
        let hadFailure = false;
        const pending = Promise.all(DEFERRED_SHEETS.map(sheet =>
            loadStylesheetAsync(sheet.href, { id: sheet.id }).catch(error => {
                hadFailure = true;
                console.warn(`Failed to load ${sheet.href}:`, error);
            }),
        )).then(() => {
            if (hadFailure && stylesPromise === pending) {
                stylesPromise = null;
            }
        });
        stylesPromise = pending;
    }
    return stylesPromise;
}

/** Resets cached style promise for tests. */
export function resetSecretKeyManagerStylesForTests() {
    stylesPromise = null;
}

function asElement(source) {
    const root = source?.jquery ? source.get(0) : source;
    if (root instanceof HTMLElement) return root;
    throw new TypeError('The secret key manager adapter needs an HTML element.');
}

function textOf(node) {
    return node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

function iconButton(label, glyph, className = '', base = 'sb-dialog__icon-button') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `${base} ${className}`.trim();
    button.title = label;
    button.setAttribute('aria-label', label);
    const icon = document.createElement('i');
    icon.className = `fa-solid fa-${glyph}`;
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    return button;
}

function buildSearchControls({ idPrefix, placeholder }) {
    const field = document.createElement('label');
    field.className = `sb-dialog__search ${idPrefix}-search`;
    field.id = `${idPrefix}-search-field`;
    field.hidden = true;

    const entry = document.createElement('span');
    entry.className = 'sb-dialog__search-entry';

    const glyph = document.createElement('i');
    glyph.className = 'fa-solid fa-magnifying-glass';
    glyph.setAttribute('aria-hidden', 'true');

    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'text_pole sb-dialog__entry sb-dialog__search-input';
    input.setAttribute('role', 'searchbox');
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);

    entry.append(glyph, input);
    field.append(entry);

    const toggle = iconButton(t`Search`, 'magnifying-glass', `sb-dialog__search-toggle ${idPrefix}-search-toggle`);
    toggle.setAttribute('aria-controls', field.id);

    return { field, input, toggle };
}

function mountHeaderSlots(header, closeButton) {
    const headerStart = header.querySelector(':scope > .sb-dialog__header-start') ?? document.createElement('div');
    headerStart.className = 'sb-dialog__header-start';
    if (!headerStart.parentElement) header.prepend(headerStart);

    const headerEnd = header.querySelector(':scope > .sb-dialog__header-end') ?? document.createElement('div');
    headerEnd.className = 'sb-dialog__header-end';
    const chainClose = header.querySelector(':scope > .sb-dialog__chain-close');
    if (closeButton instanceof HTMLElement) {
        if (closeButton.classList.contains('sb-dialog__back')) {
            if (closeButton.parentElement !== headerStart) headerStart.prepend(closeButton);
            if (chainClose instanceof HTMLElement && chainClose.parentElement !== headerEnd) headerEnd.append(chainClose);
        } else if (closeButton.parentElement !== headerEnd) {
            headerEnd.append(closeButton);
        }
    }
    if (!headerEnd.parentElement) header.append(headerEnd);

    return { headerStart, headerEnd };
}

function matchesQuery(haystack, query) {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    return terms.every(term => haystack.includes(term));
}

/**
 * Coordinates the Libadwaita Window frame, boxed entity list, live search, keyboard focus,
 * and per-row action menus for the per-provider API Key Manager while keeping upstream templates
 * and action handlers intact.
 * @param {HTMLElement|object} source The rendered `secretKeyManager` template root.
 * @param {{ key: string, name: string }} options
 */
export function createSecretKeyManagerAdapter(source, { key, name }) {
    const root = asElement(source);
    const list = root.querySelector('.secretKeyManagerList');
    const emptyHost = root.querySelector('.secretKeyManagerListEmpty');
    const addButton = root.querySelector('button[data-action="add-secret"]');
    if (!(list instanceof HTMLElement) || !(emptyHost instanceof HTMLElement) || !(addButton instanceof HTMLButtonElement)) {
        throw new TypeError('The secret key manager template is missing its list, empty container, or Add Secret button.');
    }

    list.classList.add('ds-entity-list');
    list.setAttribute('role', 'list');

    const rowSearchText = new WeakMap();
    let totalCount = 0;
    let search = null;
    let searchField = null;
    let searchToggle = null;
    let statusNode = null;
    let emptySearch = null;
    let listFocus = null;
    let activeDialog = null;
    let emptyStatusPage = null;

    function ensureEmptyStatusPage() {
        if (emptyStatusPage) return emptyStatusPage;
        emptyStatusPage = createStatusPage({
            state: 'empty',
            icon: 'key',
            title: t`No Secrets Saved`,
            compact: true,
            actions: [{
                label: t`Add Secret`,
                primary: true,
                onActivate: () => addButton.click(),
            }],
        });
        emptyHost.replaceChildren(emptyStatusPage.element);
        return emptyStatusPage;
    }

    function applyFilter() {
        const query = search?.query ?? '';
        const rows = [...list.querySelectorAll(':scope > .secretKeyManagerItem')];
        let shown = 0;
        for (const row of rows) {
            const haystack = rowSearchText.get(row) ?? textOf(row).toLowerCase();
            const match = matchesQuery(haystack, query);
            row.hidden = !match;
            if (match) shown++;
        }

        const hasSecrets = totalCount > 0;
        const noSearchMatch = hasSecrets && Boolean(query.trim()) && shown === 0;
        list.hidden = !hasSecrets || noSearchMatch;
        emptyHost.hidden = hasSecrets;
        if (statusNode) statusNode.hidden = !noSearchMatch;
        if (emptySearch) emptySearch.element.hidden = !noSearchMatch;
        if (searchToggle) searchToggle.hidden = !hasSecrets;
        if (!hasSecrets && search?.isOpen) search.close({ focus: false, animate: false });
        search?.report(shown, totalCount);
        listFocus?.sync();
    }

    /**
     * Reshapes one rendered `secretKeyManagerListItem` into a Libadwaita entity row with at most
     * two trailing controls (Copy + overflow menu) and a Success Green Active chip when active.
     * @param {HTMLElement|object} itemSource
     * @param {{ id: string, label?: string, value?: string, active?: boolean }} secret
     */
    function decorateRow(itemSource, secret) {
        const row = asElement(itemSource);
        const info = row.querySelector('.secretKeyManagerItemInfo');
        const headerEl = row.querySelector('.secretKeyManagerItemHeader');
        const subtitleEl = row.querySelector('.secretKeyManagerItemSubtitle');
        const actionsContainer = row.querySelector('.secretKeyManagerItemActions');
        const copyIdEl = row.querySelector('[data-action="copy-id"]');
        const rotateBtn = row.querySelector('button[data-action="rotate-secret"]');
        const copyBtn = row.querySelector('button[data-action="copy-secret"]');
        const renameBtn = row.querySelector('button[data-action="rename-secret"]');
        const deleteBtn = row.querySelector('button[data-action="delete-secret"]');
        if (!(info instanceof HTMLElement) || !(headerEl instanceof HTMLElement) || !(subtitleEl instanceof HTMLElement)
            || !(actionsContainer instanceof HTMLElement) || !(rotateBtn instanceof HTMLButtonElement)
            || !(copyBtn instanceof HTMLButtonElement) || !(renameBtn instanceof HTMLButtonElement)
            || !(deleteBtn instanceof HTMLButtonElement)) {
            throw new TypeError('A secret key row is missing its source structure or actions.');
        }

        const isActive = Boolean(secret?.active);
        const displayLabel = secret?.label?.trim() || secret?.value?.trim() || t`[No label]`;

        row.classList.add('ds-entity-row', 'ds-entity-row--activatable');
        row.classList.toggle('active', isActive);
        row.classList.toggle('is-selected', isActive);
        row.tabIndex = 0;
        row.setAttribute('role', 'listitem');
        row.dataset.sbListKey = `secret:${secret?.id ?? ''}`;
        if (isActive) row.setAttribute('aria-current', 'true');
        else row.removeAttribute('aria-current');

        info.classList.add('ds-entity-row__text');

        headerEl.classList.add('ds-entity-row__title');
        const titleStrong = headerEl.querySelector('strong');
        if (titleStrong) {
            titleStrong.textContent = displayLabel;
            headerEl.replaceChildren(titleStrong);
        } else {
            headerEl.textContent = displayLabel;
        }

        subtitleEl.classList.add('ds-entity-row__subtitle');
        const subtitleNodes = [];
        if (secret?.value) {
            const valueSpan = document.createElement('span');
            valueSpan.className = 'sb-secret-row__value';
            valueSpan.textContent = secret.value;
            subtitleNodes.push(valueSpan);
            if (copyIdEl) {
                const sep = document.createElement('span');
                sep.className = 'sb-secret-row__sep';
                sep.setAttribute('aria-hidden', 'true');
                sep.textContent = '·';
                subtitleNodes.push(sep);
            }
        }
        if (copyIdEl instanceof HTMLElement) {
            // The keyboard layer gives an `interactable` its Tab stop, Enter and Space. The row menu has the same action, but the ID is the control in the row.
            copyIdEl.classList.add('interactable');
            copyIdEl.setAttribute('role', 'button');
            copyIdEl.setAttribute('aria-label', `${getTooltipText(copyIdEl) || t`Copy ID`}: ${copyIdEl.textContent.trim()}`);
            copyIdEl.addEventListener('click', event => event.stopPropagation());
            subtitleNodes.push(copyIdEl);
        }
        subtitleEl.replaceChildren(...subtitleNodes);

        const suffix = document.createElement('div');
        suffix.className = 'sb-secret-row__suffix ds-entity-row__suffix';

        if (isActive) {
            const chip = createStatusChip({ label: t`Active`, tone: 'success' });
            chip.classList.add('sb-secret-status-chip');
            suffix.append(chip);
        }

        // Adopt the upstream Copy button into the suffix so its bound click handler and data-action stay live.
        copyBtn.classList.remove('menu_button', 'menu_button_icon');
        copyBtn.classList.add('ds-entity-row__button', 'sb-secret-row__copy');
        const copyLabel = getTooltipText(copyBtn) || t`Copy`;
        copyBtn.title = copyLabel;
        copyBtn.setAttribute('aria-label', copyLabel);
        copyBtn.querySelector('i')?.setAttribute('aria-hidden', 'true');
        copyBtn.addEventListener('click', event => event.stopPropagation());

        const menuButton = iconButton(t`Actions`, 'ellipsis-vertical', 'sb-secret-row__menu', 'ds-entity-row__button');
        menuButton.setAttribute('aria-haspopup', 'menu');
        menuButton.setAttribute('aria-expanded', 'false');

        const openRowMenu = (trigger = menuButton, point = null) => {
            const primaryItems = [];
            if (!isActive) {
                primaryItems.push({
                    label: getTooltipText(rotateBtn) || t`Select`,
                    icon: 'fa-solid fa-check',
                    data: { action: 'rotate-secret', id: String(secret?.id ?? '') },
                    onSelect: () => rotateBtn.click(),
                });
            }
            primaryItems.push({
                label: copyLabel,
                icon: 'fa-solid fa-copy',
                data: { action: 'copy-secret', id: String(secret?.id ?? '') },
                onSelect: () => copyBtn.click(),
            });
            if (copyIdEl instanceof HTMLElement) {
                primaryItems.push({
                    label: getTooltipText(copyIdEl) || t`Copy ID`,
                    icon: 'fa-solid fa-hashtag',
                    data: { action: 'copy-id', id: String(secret?.id ?? '') },
                    onSelect: () => copyIdEl.click(),
                });
            }
            primaryItems.push({
                label: getTooltipText(renameBtn) || t`Rename`,
                icon: 'fa-solid fa-pen-to-square',
                data: { action: 'rename-secret', id: String(secret?.id ?? '') },
                onSelect: () => renameBtn.click(),
            });

            const destructiveItems = [{
                label: getTooltipText(deleteBtn) || t`Delete`,
                icon: 'fa-solid fa-trash',
                danger: true,
                data: { action: 'delete-secret', id: String(secret?.id ?? '') },
                onSelect: () => deleteBtn.click(),
            }];

            openActionMenu({
                trigger,
                point,
                title: displayLabel,
                alignment: 'end',
                bounds: row.closest('.sb-dialog') ?? activeDialog,
                sections: [{ items: primaryItems }, { items: destructiveItems }],
            });
        };

        menuButton.addEventListener('click', event => {
            event.stopPropagation();
            openRowMenu(menuButton);
        });

        suffix.append(copyBtn, menuButton);
        actionsContainer.hidden = true;
        row.append(suffix);

        const activateRow = event => {
            if (isActive) return;
            if (event.target instanceof Element && event.target.closest('button, a, input, [data-action="copy-id"], [hidden]')) return;
            rotateBtn.click();
        };
        row.addEventListener('click', activateRow);
        row.addEventListener('keydown', event => {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault();
                openRowMenu(menuButton);
                return;
            }
            if (event.target !== row || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            activateRow(event);
        });
        row.addEventListener('contextmenu', event => {
            if (event.target instanceof Element && event.target.closest('button, input, a')) return;
            event.preventDefault();
            openRowMenu(menuButton, { x: event.clientX, y: event.clientY });
        });

        rowSearchText.set(row, `${secret?.label ?? ''} ${secret?.value ?? ''} ${secret?.id ?? ''}`.toLowerCase());
    }

    function onRendered(secrets) {
        totalCount = Array.isArray(secrets) ? secrets.length : 0;
        if (totalCount === 0) ensureEmptyStatusPage();
        applyFilter();
    }

    function scrollToActive(popup) {
        const activeRow = list.querySelector('.secretKeyManagerItem.active:not([hidden])');
        const scroller = popup?.content ?? root.closest('.popup-content');
        if (!(activeRow instanceof HTMLElement) || !(scroller instanceof HTMLElement)) return;
        if (scroller.scrollHeight <= scroller.clientHeight) return;
        activeRow.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
    }

    function dialogOptions() {
        return {
            tier: 'window',
            title: name,
            wide: true,
            large: true,
            onOpening(popup) {
                const page = popup?.dlg;
                const header = page?.querySelector(':scope > .sb-dialog__header');
                const titles = header?.querySelector(':scope > .sb-dialog__titles');
                const body = popup?.content ?? page?.querySelector('.popup-content');
                if (!(page instanceof HTMLElement) || !(header instanceof HTMLElement) || !(body instanceof HTMLElement)) return;

                activeDialog = page;
                page.classList.add('sb-secrets-manager-window');

                if (titles instanceof HTMLElement && key && !titles.querySelector('.sb-dialog__subtitle')) {
                    const subtitle = document.createElement('div');
                    subtitle.className = 'sb-dialog__subtitle is-monospace';
                    subtitle.textContent = key;
                    titles.append(subtitle);
                }

                const { headerStart, headerEnd } = mountHeaderSlots(header, popup.closeButton);

                // Move upstream Add Secret into the header bar as an icon button while keeping its click handler.
                addButton.type = 'button';
                addButton.classList.remove('menu_button', 'menu_button_icon');
                addButton.classList.add('sb-dialog__icon-button', 'sb-secrets-add-button');
                const addLabel = textOf(addButton) || t`Add Secret`;
                addButton.title = addLabel;
                addButton.setAttribute('aria-label', addLabel);
                addButton.querySelector('span')?.setAttribute('hidden', '');
                addButton.querySelector('i')?.setAttribute('aria-hidden', 'true');
                headerEnd.prepend(addButton);

                root.querySelector('.secretKeyManagerHeader')?.remove();
                root.querySelector(':scope > hr')?.remove();

                const controls = buildSearchControls({ idPrefix: 'sb-secrets', placeholder: t`Search` });
                searchField = controls.field;
                searchToggle = controls.toggle;
                headerStart.append(searchToggle);
                header.after(searchField);

                statusNode = document.createElement('div');
                statusNode.className = 'sb-dialog__status sb-secrets-search-status';
                statusNode.setAttribute('aria-live', 'polite');
                statusNode.hidden = true;

                emptySearch = createStatusPage({
                    state: 'no-results',
                    title: t`No Results Found`,
                    description: t`Try a different search`,
                    compact: true,
                });
                emptySearch.element.classList.add('sb-secrets-empty-search');
                emptySearch.element.hidden = true;
                root.append(statusNode, emptySearch.element);

                search = createListSearch({
                    field: searchField,
                    input: controls.input,
                    trigger: searchToggle,
                    scope: page,
                    scroller: body,
                    status: statusNode,
                    escapeClearsFirst: true,
                    onChange: applyFilter,
                });
                searchToggle.addEventListener('click', () => search.toggle());

                listFocus = bindListFocus(list, {
                    rowSelector: '.secretKeyManagerItem',
                    isSelected: row => row.classList.contains('active'),
                });

                applyFilter();
            },
            onOpen(popup) {
                scrollToActive(popup);
            },
            onClose() {
                listFocus?.destroy();
                listFocus = null;
                search?.destroy();
                search = null;
                searchToggle?.remove();
                searchField?.remove();
                statusNode?.remove();
                emptySearch?.element.remove();
                activeDialog = null;
            },
        };
    }

    return { decorateRow, onRendered, dialogOptions };
}

/**
 * Adapts the Add Secret dialog so both the secret value (keeping `textarea.popup-input` with
 * optional masking, Reveal, and Caps Lock indicator) and the optional label use floating entry rows.
 * @param {{ mainLabel?: string }} [options]
 */
export function adaptAddSecretOptions({ mainLabel = t`Secret Value (Can Be Empty)` } = {}) {
    let rows = [];
    return {
        tier: 'dialog',
        title: t`Add Secret`,
        okButton: t`Add`,
        onOpening(popup) {
            rows = [];
            const valueCaption = document.createElement('span');
            valueCaption.textContent = mainLabel;
            const valueRow = createEntryRow({
                label: mainLabel.replace(/[：:]$/, '').trim(),
                field: 'secret-value',
                input: popup.mainInput,
                floating: true,
                secret: {
                    savedText: '',
                    missingText: '',
                    revealLabel: t`Reveal API Key`,
                },
                capsLockLabel: t`Caps Lock On`,
            });
            moveCaption(valueRow.row.querySelector('.ds-row-label'), valueCaption, { stripColon: true });
            rows.push(valueRow);

            for (const label of [...popup.inputControls.querySelectorAll('label.text_label')]) {
                const input = label.querySelector('input, textarea');
                if (!input) continue;
                const caption = label.querySelector('span');
                const row = createEntryRow({
                    label: textOf(caption).replace(/[：:]$/, '').trim(),
                    field: input.id || input.name || 'secret-field',
                    input,
                    floating: true,
                });
                moveCaption(row.row.querySelector('.ds-row-label'), caption, { stripColon: true });
                rows.push(row);
            }

            popup.content.replaceChildren(...popup.content.querySelectorAll(':scope > .sb-dialog__heading'));
            popup.content.classList.add('sb-dialog-rows');
            popup.content.append(createPrefGroup({ field: 'add-secret-fields', rows }).section);
            popup.inputControls.replaceChildren();
            popup.inputControls.style.display = 'none';
            focusAutoTarget(popup.mainInput);
        },
        onClose(popup) {
            rows.forEach(row => row.destroy());
            rows = [];
            releaseRowIds(popup.content);
        },
    };
}

/**
 * Adapts the Rename Secret alert so its input sits in a properly labelled floating entry row
 * (resolving the missing-label accessibility violation) with a Rename affirmative button.
 */
export function adaptRenameSecretOptions() {
    let labelRow = null;
    return {
        tier: 'alert',
        okButton: t`Rename`,
        onOpening(popup) {
            const promptNodes = [...popup.content.childNodes].filter(node => !(node instanceof Element && node.classList.contains('sb-dialog__heading')));
            const promptText = promptNodes.map(node => node.textContent ?? '').join('').trim();

            labelRow = createEntryRow({
                label: t`Label`,
                field: 'rename-secret-label',
                input: popup.mainInput,
                floating: true,
            });
            const group = createPrefGroup({ field: 'rename-secret-fields', rows: [labelRow] });

            const headings = [...popup.content.querySelectorAll(':scope > .sb-dialog__heading')];
            const replacement = [...headings];
            if (promptText) {
                const prompt = document.createElement('p');
                prompt.className = 'sb-rename-secret-prompt';
                prompt.textContent = promptText;
                replacement.push(prompt);
            }
            replacement.push(group.section);
            popup.content.classList.add('sb-dialog-rows', 'sb-rename-secret-alert');
            popup.content.replaceChildren(...replacement);
            if (focusAutoTarget(popup.mainInput) || focusOnlyTextEntry(popup.dlg, popup.mainInput)) {
                popup.mainInput.select?.();
            }
        },
        onClose(popup) {
            labelRow?.destroy();
            labelRow = null;
            releaseRowIds(popup.content);
        },
    };
}

/**
 * Builds the View Hidden API Keys Window content as boxed Libadwaita property rows with
 * friendly provider names, selectable monospace values, per-row Copy buttons, and live header Search.
 * Secret values stay strictly in visible text nodes and click closures, never in attributes or logs.
 * @param {Record<string, string>} data
 * @param {Record<string, string>} friendlyNames
 * @param {{ onCopy: (value: string) => void | Promise<void> }} options
 */
export function buildSecretsViewer(data, friendlyNames, { onCopy }) {
    const entries = Object.entries(data ?? {});
    const container = document.createElement('div');
    container.className = 'sb-secrets-viewer';

    const rowSearchText = new WeakMap();
    const list = document.createElement('div');
    list.className = 'ds-pref-group sb-secrets-view-list';
    list.setAttribute('role', 'list');

    if (entries.length === 0) {
        container.append(createStatusPage({
            state: 'empty',
            icon: 'key',
            title: t`No Secrets Saved`,
            compact: true,
        }).element);
    } else {
        for (const [key, rawValue] of entries) {
            const value = String(rawValue ?? '');
            const friendly = friendlyNames?.[key] || key;
            const property = createPropertyRow({
                label: friendly,
                value,
                field: `secret-view-${key}`,
                selectable: true,
                mono: true,
            });
            const row = property.row;
            row.classList.add('sb-secrets-view-row');
            row.setAttribute('role', 'listitem');
            row.dataset.secretKey = key;

            const subtitle = row.querySelector('.ds-row-subtitle');
            if (subtitle instanceof HTMLElement) {
                subtitle.classList.add('sb-secrets-view-key');
                const nameSpan = document.createElement('span');
                nameSpan.className = 'sb-secrets-view-key__name';
                nameSpan.textContent = friendly;
                const nodes = [nameSpan];
                if (friendly !== key) {
                    const idCode = document.createElement('code');
                    idCode.className = 'sb-secrets-view-key__id';
                    idCode.textContent = key;
                    nodes.push(idCode);
                }
                subtitle.replaceChildren(...nodes);
            }

            const copyButton = iconButton(t`Copy`, 'copy', 'sb-secrets-copy-button', 'ds-entity-row__button');
            copyButton.addEventListener('click', () => onCopy?.(value));
            const suffix = document.createElement('span');
            suffix.className = 'ds-row-suffix';
            suffix.append(copyButton);
            row.append(suffix);

            // Search matches provider name and key identifier only; never indexes secret values.
            rowSearchText.set(row, `${friendly} ${key}`.toLowerCase());
            list.append(row);
        }
        container.append(list);
    }

    let search = null;
    let searchField = null;
    let searchToggle = null;
    let statusNode = null;
    let emptySearch = null;

    function applyFilter() {
        const query = search?.query ?? '';
        const rows = [...list.querySelectorAll(':scope > .sb-secrets-view-row')];
        let shown = 0;
        for (const row of rows) {
            const haystack = rowSearchText.get(row) ?? '';
            const match = matchesQuery(haystack, query);
            row.hidden = !match;
            if (match) shown++;
        }

        const noMatch = entries.length > 0 && Boolean(query.trim()) && shown === 0;
        list.hidden = noMatch;
        if (statusNode) statusNode.hidden = !noMatch;
        if (emptySearch) emptySearch.element.hidden = !noMatch;
        search?.report(shown, entries.length);
    }

    return {
        element: container,
        dialogOptions(title) {
            return {
                tier: 'window',
                title: title || t`View Hidden API Keys`,
                wide: true,
                large: true,
                allowVerticalScrolling: true,
                onOpening(popup) {
                    const page = popup?.dlg;
                    const header = page?.querySelector(':scope > .sb-dialog__header');
                    const body = popup?.content ?? page?.querySelector('.popup-content');
                    if (!(page instanceof HTMLElement) || !(header instanceof HTMLElement) || !(body instanceof HTMLElement)) return;

                    page.classList.add('sb-secrets-view-window');
                    if (entries.length === 0) return;

                    const { headerStart } = mountHeaderSlots(header, popup.closeButton);
                    const controls = buildSearchControls({ idPrefix: 'sb-secrets-view', placeholder: t`Search` });
                    searchField = controls.field;
                    searchToggle = controls.toggle;
                    headerStart.append(searchToggle);
                    header.after(searchField);

                    statusNode = document.createElement('div');
                    statusNode.className = 'sb-dialog__status sb-secrets-view-search-status';
                    statusNode.setAttribute('aria-live', 'polite');
                    statusNode.hidden = true;

                    emptySearch = createStatusPage({
                        state: 'no-results',
                        title: t`No Results Found`,
                        description: t`Try a different search`,
                        compact: true,
                    });
                    emptySearch.element.classList.add('sb-secrets-empty-search');
                    emptySearch.element.hidden = true;
                    container.append(statusNode, emptySearch.element);

                    search = createListSearch({
                        field: searchField,
                        input: controls.input,
                        trigger: searchToggle,
                        scope: page,
                        scroller: body,
                        status: statusNode,
                        escapeClearsFirst: true,
                        onChange: applyFilter,
                    });
                    searchToggle.addEventListener('click', () => search.toggle());
                },
                onClose() {
                    search?.destroy();
                    search = null;
                    searchToggle?.remove();
                    searchField?.remove();
                    statusNode?.remove();
                    emptySearch?.element.remove();
                    releaseRowIds(container);
                },
            };
        },
    };
}
