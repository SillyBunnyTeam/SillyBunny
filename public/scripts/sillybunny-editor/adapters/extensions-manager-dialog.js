import { t } from '../../i18n.js';
import { openActionMenu } from '../../sillybunny-action-menu.js';
import { loadStylesheetAsync } from '../../dynamic-styles.js';
import { createStatusPage } from '../status-page.js';
import { foldedHeaderItems, watchHeaderButton } from '../list-header.js';


let extensionsManagerStyles;

export function loadExtensionsManagerStyles() {
    if (!extensionsManagerStyles) {
        const loading = loadStylesheetAsync('/css/sillybunny-extensions-manager.css?v=dd3735ce2c', { id: 'sillybunny-extensions-manager-css' })
            .catch((error) => {
                // Clear the cached promise on failure so the next open retries stylesheet loading.
                if (extensionsManagerStyles === loading) {
                    extensionsManagerStyles = undefined;
                }
                throw error;
            });
        extensionsManagerStyles = loading;
    }
    return extensionsManagerStyles;
}

function asElement(source) {
    const root = source?.jquery ? source.get(0) : source;
    if (root instanceof HTMLElement) return root;
    throw new TypeError('The extensions manager needs an HTML root.');
}

function stripTrailingColon(node) {
    if (!(node instanceof HTMLElement)) return;
    node.textContent = node.textContent.trim().replace(/[：:]$/, '').trim();
}

function iconButton(label, icon) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sb-dialog__icon-button sb-header-icon-button';
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.title = label;
    const glyph = document.createElement('i');
    glyph.className = `fa-solid ${icon}`;
    glyph.setAttribute('aria-hidden', 'true');
    button.append(glyph);
    return button;
}

function moveSectionRows(section, selector, heading, suffix = null) {
    const wrapper = section.closest('.marginBot10');
    if (!wrapper) return null;
    const rows = [...wrapper.querySelectorAll(selector)];
    const header = document.createElement('div');
    header.className = 'ds-pref-group-header';
    heading.classList.add('ds-pref-group-heading');
    stripTrailingColon(heading);
    if (suffix) {
        const line = document.createElement('div');
        line.className = 'flex-container alignitemscenter spaceBetween flexnowrap';
        suffix.classList.add('ds-row-suffix');
        line.append(heading, suffix);
        header.append(line);
    } else {
        header.append(heading);
    }
    const group = document.createElement('div');
    group.className = 'ds-pref-group';
    group.setAttribute('role', 'group');
    for (const row of rows) {
        if (!row.classList.contains('extensions_loading')) continue;
        row.classList.add('ds-row', 'ds-row--stacked');
        row.querySelector('span')?.classList.add('ds-row-text');
    }
    group.append(...rows);
    const replacement = document.createElement('section');
    replacement.className = 'sb-editor-section sb-extensions-section';
    replacement.append(header, group);
    wrapper.replaceWith(replacement);
    return replacement;
}

function groupApiStatus(root) {
    const heading = [...root.children].find(node => node.matches('h3'));
    if (!heading) return;
    const description = heading.nextElementSibling;
    const header = document.createElement('div');
    header.className = 'ds-pref-group-header';
    heading.className = 'ds-pref-group-heading';
    stripTrailingColon(heading);
    const group = document.createElement('div');
    group.className = 'ds-pref-group';
    group.setAttribute('role', 'group');
    if (description) {
        const row = document.createElement('div');
        row.className = 'ds-row';
        const text = document.createElement('div');
        text.className = 'ds-row-text';
        description.classList.add('ds-row-subtitle');
        text.append(description);
        row.append(text);
        group.append(row);
    }
    const section = document.createElement('section');
    section.className = 'sb-editor-section sb-extensions-section sb-extensions-api-status';
    section.append(header, group);
    heading.before(section);
    header.append(heading);
}

function openMenu(trigger, title, sections) {
    openActionMenu({ trigger, title, sections, bounds: trigger.closest('.sb-dialog') });
}

/** Keep extension actions in the frame header and use boxed preference groups for the list. */
export function adaptExtensionsManager(source, {
    updateAllButton,
    updateEnabledOnlyButton,
    sortOrderButton,
    sortByName,
    toggleAllExtensionsButton,
    restoreBulkToggledExtensionsButton,
}) {
    const root = asElement(source);
    const externalWrapper = [...root.querySelectorAll(':scope > .marginBot10')]
        .find(wrapper => wrapper.querySelector('.third_party_toolbar'));
    const builtinWrapper = [...root.querySelectorAll(':scope > .marginBot10')]
        .find(wrapper => wrapper.querySelector(':scope > .extension_block'));
    if (!builtinWrapper || !externalWrapper) throw new TypeError('The extensions manager is missing its extension groups.');

    const suffix = document.createElement('div');
    suffix.className = 'ds-pref-group-header-suffix';
    suffix.append(toggleAllExtensionsButton, restoreBulkToggledExtensionsButton);
    moveSectionRows(builtinWrapper, ':scope > .extension_block', builtinWrapper.querySelector(':scope > h3'));
    const installedHeading = externalWrapper.querySelector(':scope > div > h3');
    const installedSection = moveSectionRows(externalWrapper, ':scope > .extension_block, :scope > .extensions_loading', installedHeading, suffix);
    // The list is known when the Window opens, so a manager with no installed extension says so instead of drawing an empty box.
    if (installedSection && !installedSection.querySelector('.extension_block')) {
        installedSection.querySelector('.ds-pref-group').append(createStatusPage({ state: 'empty', title: t`No Installed Extensions`, compact: true }).element);
        // The bulk toggle and its restore button act on installed extensions; with none, they have nothing to act on. The suffix
        // is removed and not hidden, because `.ds-row-suffix` sets its own display.
        suffix.remove();
    }
    externalWrapper.querySelector('.third_party_toolbar')?.remove();
    externalWrapper.querySelector('.flex-container.alignitemscenter')?.remove();
    root.querySelector('.extensions_toolbar')?.remove();
    groupApiStatus(root);

    const headerMenus = document.createElement('div');
    headerMenus.className = 'sb-dialog__header-end extensions-header-menus';
    headerMenus.dataset.sbExtensionsHeaderMenus = 'true';
    const updateMenu = iconButton(t`Menu`, 'fa-ellipsis-vertical');
    updateMenu.addEventListener('click', () => openMenu(updateMenu, t`Extensions`, [{
        items: [
            ...foldedHeaderItems(sortMenu, updateMenu, openSort),
            { label: updateAllButton.textContent.trim(), icon: 'fa-solid fa-rotate', onSelect: () => updateAllButton.click() },
            { label: updateEnabledOnlyButton.textContent.trim(), icon: 'fa-solid fa-rotate-right', onSelect: () => updateEnabledOnlyButton.click() },
        ],
    }]));

    const sortMenu = iconButton(t`Sort`, 'fa-arrow-down-wide-short');
    sortMenu.setAttribute('aria-pressed', String(sortByName));
    const openSort = trigger => openMenu(trigger, t`Sort`, [{
        items: [
            {
                label: t`Sort: Display Name`,
                kind: 'radio',
                checked: sortByName,
                onSelect: () => { if (!sortByName) sortOrderButton.click(); },
            },
            {
                label: t`Sort: Loading Order`,
                kind: 'radio',
                checked: !sortByName,
                onSelect: () => { if (sortByName) sortOrderButton.click(); },
            },
        ],
    }]);
    sortMenu.addEventListener('click', () => openSort(sortMenu));
    headerMenus.append(sortMenu, updateMenu);
    let stopFit;

    return {
        // The row actions measure the rows. The opening animation scales the dialog, so they start in onOpen.
        onOpen: () => document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-open', { detail: { container: root } })),
        onOpening: popup => {
            const header = popup.dlg.querySelector('.sb-dialog__header');
            if (!header) return;
            const close = header.querySelector('.popup-button-close, .sb-dialog__close');
            const existingEnd = header.querySelector(':scope > .sb-dialog__header-end');
            if (existingEnd && !existingEnd.dataset.sbExtensionsHeaderMenus) {
                existingEnd.replaceWith(headerMenus);
                headerMenus.append(...existingEnd.childNodes);
            }
            if (close && close.parentElement !== headerMenus) headerMenus.append(close);
            if (headerMenus.parentElement !== header) header.append(headerMenus);
            stopFit?.();
            // The popup frame names the window from its title or its first heading, and a window with neither has no name to keep whole.
            const title = header.querySelector('.sb-dialog__title');
            stopFit = title ? watchHeaderButton({ bar: header, button: sortMenu, title, menu: updateMenu, controls: [updateMenu, close].filter(Boolean) }) : null;
        },
        onClose: () => {
            stopFit?.();
            document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-close', { detail: { container: root } }));
        },
    };
}
