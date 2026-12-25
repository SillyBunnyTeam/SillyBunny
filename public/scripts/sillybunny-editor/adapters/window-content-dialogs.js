import { loadStylesheetAsync } from '../../dynamic-styles.js';
import { t } from '../../i18n.js';
import { openActionMenu } from '../../sillybunny-action-menu.js';
import { createEntryRow, createPrefGroup, createTextAreaField, moveCaption, releaseRowIds } from '../rows.js';
import { createSelectRow } from '../select-row.js';
import { getActionLabel } from '../tooltip-text.js';

// The admin user rows are shared entity rows. This sheet is a panel sheet, which the idle activation skips, so the Admin Panel has to request it itself.
const ENTITY_LIST_STYLESHEET = { href: 'css/sillybunny-entity-list.css?v=fe55225fef', id: 'deferred-entity-list-css' };

/**
 * Resolves when the entity row sheet applies. A failed load resolves too, so the Admin Panel opens unstyled instead of not at all.
 * @returns {Promise<void>}
 */
export async function loadAdminPanelStyles() {
    try {
        await loadStylesheetAsync(ENTITY_LIST_STYLESHEET.href, { id: ENTITY_LIST_STYLESHEET.id });
    } catch (error) {
        console.warn('Failed to load the entity list stylesheet:', error);
    }
}

function asElement(source) {
    const root = source?.jquery ? source.get(0) : source;
    if (root instanceof HTMLElement) return root;
    throw new TypeError('A window content adapter needs an HTML element.');
}

function textOf(node) {
    return node?.textContent.replace(/\s+/g, ' ').trim() ?? '';
}

function stripTrailingColon(node) {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let lastTextNode;
    while (walker.nextNode()) {
        if (walker.currentNode.textContent.trim()) lastTextNode = walker.currentNode;
    }
    if (!lastTextNode) return;
    lastTextNode.textContent = lastTextNode.textContent.replace(/[:：](\s*)$/u, '$1');
}

function disposeSelectRow(row) {
    if (!row) return;
    // Callers may read the source select after Popup resolves, so keep the select in place while disconnecting its observer.
    row.row.replaceWith(row.control);
    row.destroy();
}

function windowOptions(root, options = {}) {
    return {
        tier: 'window',
        ...options,
        onClose(popup) {
            options.onClose?.(popup);
            releaseRowIds(root);
        },
    };
}

/** Keep live profile controls in the shared Dialog while preserving their source handlers. */
export function accountProfileOptions(source) {
    const root = asElement(source);
    const heading = root.querySelector('h3[data-i18n="Account Info"]');
    if (!heading) throw new TypeError('The account profile needs its source heading.');
    heading.remove();
    root.querySelectorAll('.sb-account-properties .ds-row-label').forEach(stripTrailingColon);
    root.classList.add('sb-dialog-rows');
    return windowOptions(root, { tier: 'dialog', title: t`Account Info` });
}

/** Put the source snapshot action in the scrolling body and keep the generated list live. */
export function snapshotsOptions(source) {
    const root = asElement(source);
    const heading = root.querySelector(':scope > h3');
    const action = heading?.querySelector('.makeSnapshotButton');
    const list = root.querySelector('.snapshotList');
    if (!heading || !action || !list) {
        throw new TypeError('The snapshots view needs its heading, action, and list.');
    }

    heading.after(action);
    heading.remove();
    root.classList.add('sb-dialog-rows', 'sb-window-snapshots');
    const decorateSnapshots = () => list.querySelectorAll('.snapshot').forEach(snapshot => snapshot.classList.add('ds-pref-group', 'sb-window-snapshot'));
    let observer = null;
    return windowOptions(root, {
        size: 'content',
        title: t`Settings Snapshots`,
        onOpening(popup) {
            decorateSnapshots();
            observer?.disconnect();
            observer = new MutationObserver(decorateSnapshots);
            observer.observe(list, { childList: true });
            action.classList.remove('menu_button', 'menu_button_icon');
            // Without `menu_button` the keyboard layer no longer knows the action, so it is named as a control again.
            action.classList.add('sb-dialog__icon-button', 'interactable');
            action.setAttribute('role', 'button');
            action.setAttribute('aria-label', t`Make a Snapshot`);
            action.querySelector('span')?.setAttribute('hidden', '');
            const header = popup?.dlg?.querySelector(':scope > .sb-dialog__header');
            if (!(header instanceof HTMLElement)) return;
            const headerEnd = document.createElement('div');
            headerEnd.className = 'sb-dialog__header-end';
            headerEnd.style.gridColumn = '3';
            headerEnd.style.gridRow = '1';
            headerEnd.append(action, popup.closeButton);
            header.append(headerEnd);
        },
        onClose() {
            observer?.disconnect();
            observer = null;
        },
    });
}

function createUserField(fieldContainer) {
    const input = fieldContainer.querySelector('input[name]');
    const caption = [...fieldContainer.children].find(node => node.matches('span:not(.warning)'));
    const requiredMarker = [...fieldContainer.children].find(node => node.matches('span.warning'));
    if (!(input instanceof HTMLInputElement) || !caption) {
        throw new TypeError('The admin user form needs four captioned inputs.');
    }

    const row = createEntryRow({ label: textOf(caption), field: input.name, input });
    const label = row.row.querySelector('.ds-row-label');
    moveCaption(label, caption);
    stripTrailingColon(label);
    if (requiredMarker) row.row.querySelector('.ds-row-label').append(requiredMarker);
    fieldContainer.replaceWith(row.row);
    return row;
}

function adaptNewUserForm(root) {
    const form = root.querySelector('.userCreateForm');
    if (!(form instanceof HTMLFormElement)) throw new TypeError('The admin view needs its new-user form.');
    const fields = [...form.querySelectorAll(':scope > .flex-container')]
        .filter(field => field.querySelector('input[name]'));
    if (fields.length !== 4) throw new TypeError('The admin new-user form must contain four inputs.');

    const rows = fields.map(createUserField);
    const group = createPrefGroup({ field: 'admin-new-user-fields', rows });
    const note = form.querySelector(':scope > span');
    const submit = form.querySelector(':scope > .justifyCenter');
    // The page's own Create response submits the form. This button stays as the form's default button, so Enter in a field still submits it.
    if (submit instanceof HTMLElement) submit.style.display = 'none';
    form.replaceChildren(...[group.section, note, submit].filter(Boolean));
    form.classList.add('sb-dialog-rows');
}

function menuAction(button) {
    return {
        label: getActionLabel(button),
        icon: button.querySelector('i'),
        danger: button.classList.contains('warning'),
        onSelect: () => button.click(),
    };
}

function decorateAdminRow(row) {
    if (!(row instanceof HTMLElement) || row.dataset.sbAdminRowReady) return;
    const trigger = row.querySelector('.userOverflowButton');
    const actions = row.querySelector('.userAccountActions');
    const avatarColumn = row.querySelector('.sb-user-avatar');
    const avatar = avatarColumn?.querySelector('.avatar');
    const text = row.querySelector('.userName')?.closest('.ds-row-text');
    const sourceActions = row.querySelector('.sb-user-source-actions');
    if (!(trigger instanceof HTMLElement) || !(actions instanceof HTMLElement) || !(avatar instanceof HTMLElement)
        || !(text instanceof HTMLElement) || !(sourceActions instanceof HTMLElement) || !(avatarColumn instanceof HTMLElement)) return;
    row.dataset.sbAdminRowReady = 'true';
    const entityRow = document.createElement('div');
    entityRow.className = 'ds-entity-row ds-entity-row--surface';
    const name = row.querySelector('.userName');
    const handle = row.querySelector('.userHandle');
    const metadata = row.querySelector('.sb-user-meta');
    if (!(name instanceof HTMLElement) || !(handle instanceof HTMLElement) || !(metadata instanceof HTMLElement)) {
        throw new TypeError('An admin user row needs its name and metadata.');
    }
    name.classList.add('ds-entity-row__title');
    metadata.classList.add('ds-entity-row__subtitle');
    metadata.prepend(handle, document.createTextNode(' · '));
    avatar.classList.add('ds-entity-row__avatar');
    text.classList.add('ds-entity-row__text');
    actions.classList.add('ds-entity-row__suffix');
    actions.querySelector('.sb-user-primary-action')?.replaceChildren(
        ...actions.querySelectorAll('.userChangeNameButton, .userOverflowButton'),
    );
    actions.querySelector('.userChangeNameButton')?.classList.add('ds-entity-row__button');
    trigger.classList.add('ds-entity-row__button');
    sourceActions.append(...avatarColumn.querySelectorAll('.userAvatarChange, .userAvatarRemove, form'));
    entityRow.append(avatar, text, actions);
    row.classList.remove('flex-container', 'alignItemsCenter', 'flexGap10', 'ds-row', 'ds-entity-row', 'ds-entity-row--surface');
    row.classList.add('ds-pref-group');
    row.replaceChildren(entityRow);
    trigger.addEventListener('click', () => {
        const buttons = [...row.querySelectorAll('.userEnableButton, .userDisableButton, .userPromoteButton, .userDemoteButton, .userBackupButton, .userChangePasswordButton, .userAvatarChange, .userAvatarRemove, .userDelete')]
            .filter(button => button.style.display !== 'none');
        // No `bounds` here: this Window follows its rows, so a short list would squeeze the menu.
        openActionMenu({
            trigger,
            title: t`Menu`,
            sections: [{ items: buttons.map(menuAction) }],
        });
    });
}

function restoreUserForm(container, form) {
    if (!container.contains(form)) container.append(form);
}

/** Present the account-management view as a Window and adopt the four live new-user inputs. */
export function adminPanelOptions(source) {
    const root = asElement(source);
    const title = root.querySelector('.manageUsersButton h4');
    const newUserButton = root.querySelector('.newUserButton');
    const form = root.querySelector('.userCreateForm');
    const formContainer = root.querySelector('.registerNewUserBlock');
    const usersList = root.querySelector('.usersList');
    if (!title || !(newUserButton instanceof HTMLElement) || !(form instanceof HTMLFormElement)
        || !(formContainer instanceof HTMLElement) || !(usersList instanceof HTMLElement)) {
        throw new TypeError('The admin view needs its source title, form and user list.');
    }
    adaptNewUserForm(root);
    root.classList.add('sb-dialog-rows');
    usersList.classList.add('sb-dialog-rows');
    const decorateUsers = () => usersList.querySelectorAll('.userAccount').forEach(decorateAdminRow);
    let observer = null;
    return windowOptions(root, {
        size: 'content',
        title: textOf(title),
        newUserForm: () => form,
        restoreNewUserForm: () => restoreUserForm(formContainer, form),
        onOpening(popup) {
            decorateUsers();
            observer?.disconnect();
            observer = new MutationObserver(decorateUsers);
            observer.observe(usersList, { childList: true });
            const header = popup?.dlg?.querySelector(':scope > .sb-dialog__header');
            if (!(header instanceof HTMLElement)) return;
            const headerEnd = document.createElement('div');
            headerEnd.className = 'sb-dialog__header-end';
            headerEnd.style.gridColumn = '3';
            headerEnd.style.gridRow = '1';
            newUserButton.title = newUserButton.getAttribute('aria-label');
            headerEnd.append(newUserButton, popup.closeButton);
            header.append(headerEnd);
            root.querySelector('.adminNav')?.remove();
        },
        onClose() {
            observer?.disconnect();
            observer = null;
        },
    });
}

/** Adopt the three scenario textareas while preserving their maximize controls and source events. */
export function scenarioOverrideOptions(source) {
    const root = asElement(source);
    const textareas = ['chat_scenario_override', 'chat_examples_override', 'chat_system_prompt_override']
        .map(id => root.querySelector(`#${id}`));
    if (textareas.some(textarea => !(textarea instanceof HTMLTextAreaElement))) {
        throw new TypeError('The scenario override needs all three source textareas.');
    }

    const fieldsContainer = textareas[0].closest('.wide100p.flex-container.flexFlowColumn');
    if (!fieldsContainer) throw new TypeError('The scenario override needs its source fields container.');
    const rows = [];
    for (const textarea of textareas) {
        const field = textarea.parentElement;
        const heading = field?.previousElementSibling;
        if (!field || !heading?.matches('h4')) throw new TypeError('A scenario textarea needs its source heading.');
        const row = createEntryRow({ label: '', field: textarea.id, input: textarea });
        row.row.classList.add('ds-row--stacked', 'sb-window-stacked-textarea');
        moveCaption(row.row.querySelector('.ds-row-label'), heading);
        field.replaceWith(row.row);
        rows.push(row);
    }

    fieldsContainer.replaceChildren(createPrefGroup({ field: 'scenario-overrides', rows }).section);
    root.classList.add('sb-dialog-rows');
    return windowOptions(root);
}

function createYamlRow(textarea) {
    const field = textarea.parentElement;
    const heading = field?.querySelector(':scope > h4');
    if (!field || !heading) throw new TypeError('A YAML textarea needs its source heading.');
    textarea.classList.remove('flex1');
    const row = createTextAreaField({ label: textOf(heading), field: textarea.id, input: textarea, expandLabel: t`Expand the Editor` });
    row.row.classList.add('sb-window-stacked-textarea');
    moveCaption(row.row.querySelector('.ds-row-label'), heading);
    field.replaceWith(row.row);
    return row;
}

let descriptionCount = 0;

/** A paragraph of a group's description that takes over an upstream node's words, icon and translation key. */
function adoptDescription(group, source, className) {
    if (!source) return null;
    const paragraph = document.createElement('p');
    paragraph.className = `ds-pref-group-subtitle ${className}`;
    paragraph.id = `sb-${className}-${++descriptionCount}`;
    moveCaption(paragraph, source);
    let header = group.section.querySelector(':scope > .ds-pref-group-header');
    if (!header) {
        header = document.createElement('div');
        header.className = 'ds-pref-group-header';
        group.section.prepend(header);
    }
    header.append(paragraph);
    const described = new Set((group.group.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean));
    described.add(paragraph.id);
    group.group.setAttribute('aria-describedby', [...described].join(' '));
    return paragraph;
}

function createLabeledInputRow(input, label, floating = false) {
    if (!(input instanceof HTMLInputElement) || !label) throw new TypeError('A reasoning parameter needs its source input and label.');
    const field = label.parentElement;
    if (!field) throw new TypeError('A reasoning input needs its source field.');
    const row = createEntryRow({ label: textOf(label), field: input.id, input, floating });
    moveCaption(row.row.querySelector('.ds-row-label'), label);
    field.replaceWith(row.row);
    return row;
}

function createLabeledSelectRow(select, label) {
    if (!(select instanceof HTMLSelectElement) || !label) throw new TypeError('A reasoning preset needs its source select and label.');
    const row = createSelectRow({ label: textOf(label), field: select.id, select, searchLabel: t`Search`, emptyText: t`No Results` });
    moveCaption(row.row.querySelector('.ds-row-label'), label.querySelector('span') ?? label);
    label.replaceWith(row.row);
    return row;
}

/** Adopt the YAML textareas and native reasoning controls without changing their event semantics. */
export function customEndpointParametersOptions(source) {
    const root = asElement(source);
    const yamlRows = ['custom_include_body', 'custom_exclude_body', 'custom_include_headers']
        .map(id => root.querySelector(`#${id}`));
    const preset = root.querySelector('#custom_reasoning_preset');
    const format = root.querySelector('#custom_reasoning_param_format');
    const parameterName = root.querySelector('#custom_reasoning_param_name');
    const enabledValue = root.querySelector('#custom_reasoning_enabled_value');
    const disabledValue = root.querySelector('#custom_reasoning_disabled_value');
    const reasonSection = preset?.closest('.flex1');
    const reasonHeading = reasonSection?.querySelector(':scope > h4');
    const values = root.querySelector('.sb-custom-reasoning-toggle-values');
    const note = reasonSection?.querySelector(':scope > small');
    if (yamlRows.some(textarea => !(textarea instanceof HTMLTextAreaElement))) {
        throw new TypeError('The custom endpoint parameters template is incomplete.');
    }
    const heading = root.querySelector(':scope > h3');
    const bodyRows = yamlRows.map(createYamlRow);
    const bodyGroup = createPrefGroup({ field: 'custom-endpoint-yaml', rows: bodyRows });
    // The warning and the hint describe the three fields, as an AdwPreferencesGroup description does. A banner is for a state, and this is not one.
    adoptDescription(bodyGroup, root.querySelector(':scope > .neutral_warning'), 'sb-additional-parameters-warning');
    adoptDescription(bodyGroup, root.querySelector(':scope > small'), 'sb-additional-parameters-hint');
    bodyGroup.group.setAttribute('aria-label', t`Additional Parameters`);
    const intro = heading ? [heading] : [];
    root.classList.add('sb-dialog-rows');
    if (!preset) {
        root.replaceChildren(...intro, bodyGroup.section);
        return windowOptions(root, {});
    }
    if (!(preset instanceof HTMLSelectElement)
        || !(format instanceof HTMLSelectElement)
        || !(parameterName instanceof HTMLInputElement)
        || !(enabledValue instanceof HTMLInputElement)
        || !(disabledValue instanceof HTMLInputElement)
        || !reasonHeading
        || !values) {
        throw new TypeError('The custom endpoint parameters template is incomplete.');
    }

    const presetLabel = preset.closest('label');
    const formatLabel = format.closest('label');
    const nameLabel = parameterName.closest('label');
    const presetRow = createLabeledSelectRow(preset, presetLabel);
    const formatRow = createLabeledSelectRow(format, formatLabel);
    const reasoningRows = [
        presetRow,
        formatRow,
        createLabeledInputRow(parameterName, nameLabel?.querySelector('span'), true),
    ];
    const valueRows = [
        createLabeledInputRow(enabledValue, enabledValue.closest('label')?.querySelector('span'), true),
        createLabeledInputRow(disabledValue, disabledValue.closest('label')?.querySelector('span'), true),
    ];
    values.replaceChildren(...valueRows.map(row => row.row));
    values.classList.remove('flex-container', 'flexFlowColumn');

    const reasoningGroup = createPrefGroup({ title: textOf(reasonHeading), field: 'custom-endpoint-reasoning', rows: reasoningRows });
    moveCaption(reasoningGroup.section.querySelector('.ds-pref-group-heading'), reasonHeading);
    // openai.js shows and hides this wrapper by the parameter format, so the two rows stay in it. The wrapper draws no box
    // (display: contents), so its rows sit in the list with the others.
    reasoningGroup.group.append(values);
    adoptDescription(reasoningGroup, note, 'sb-custom-reasoning-hint');

    root.replaceChildren(...intro, bodyGroup.section, reasoningGroup.section);
    return windowOptions(root, {
        onClose() {
            disposeSelectRow(presetRow);
            disposeSelectRow(formatRow);
        },
    });
}
