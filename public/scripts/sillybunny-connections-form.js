import { createEntryEditIcon, createEntryRow, prepareFloatingPlaceholder } from './sillybunny-editor/rows.js';
import { createDetailsMapper } from './sillybunny-editor/option-details.js';
import { createSelectRow } from './sillybunny-editor/select-row.js';
import { NOTICE_NODES } from './sillybunny-connections-groups.js';

const GATES = '#custom_provider_card, #custom_provider_advanced, #custom_credential_binding, #custom_key_block, #custom_endpoint_block, #custom_model_id_block, #custom_model_select_block, [data-source], [data-tg-type], [data-tg-type-mode], [data-source-mode], [data-mode], [data-cc-type], #openai_external_category, #pollinations_key_section, #oai_max_context_unlocked_block, .reverse_proxy_warning, .displayNone';
const TITLES = 'h4, label, .range-block-title';
const INTERACTIVE = 'a, button, .menu_button, .right_menu_button, i, .displayNone';
const MODEL_IDS = 'input[id$="_model_id"], #generic_model_textgenerationwebui';
const SUFFIX_ACTIONS = '.ds-row-suffix > :is(button, .menu_button, .right_menu_button):not(.ds-select-row__trigger, .api_button, .api_loading, #test_api_button), .sb-connections-model-field > :is(button, .menu_button, .right_menu_button)';

function gateChain(node) {
    const gates = [];
    for (let parent = node; parent; parent = parent.parentElement) {
        if (parent.matches(GATES)) gates.push(parent);
    }
    return gates;
}

function canMove(node, parent) {
    const before = gateChain(node);
    const after = [...(node.matches(GATES) ? [node] : []), ...gateChain(parent)];
    return before.length === after.length && before.every((gate, index) => gate === after[index]);
}

function titleText(node) {
    const read = parent => [...parent.childNodes].map(child => {
        if (child.nodeType === Node.TEXT_NODE) return child.textContent;
        if (!(child instanceof Element) || child.matches(INTERACTIVE)) return '';
        return read(child);
    }).join(' ');
    return (read(node).trim() || node.textContent).replace(/\s+/g, ' ').trim().replace(/\s*[:：]\s*$/, '');
}

/**
 * The select2 placeholders of the selects adopted here. Select2 is not initialised at 768px and below,
 * so the words an empty select shows there come from this list: the same strings as the select2 calls in
 * openai.js, textgen-models.js and horde.js.
 */
const SELECT2_PLACEHOLDERS = [
    ['#horde_model', t => t`Select Horde models`],
    ['.openrouter_quantizations', t => t`Select quantizations. No selection = all quantizations.`],
    ['.openrouter_providers', t => t`Select providers. No selection = all providers.`],
    ['#nanogpt_allowed_providers, #nanogpt_ignored_providers', t => t`Select providers`],
    ['#tabby_model, #llamacpp_model', t => t`[Currently loaded]`],
    [[
        'model_openai_select', 'model_openrouter_select', 'model_aimlapi_select', 'model_electronhub_select', 'model_chutes_select',
        'model_nanogpt_select', 'model_workers_ai_select', 'mancer_model', 'model_togetherai_select', 'ollama_model',
        'generic_model_select', 'model_infermaticai_select', 'model_dreamgen_select', 'openrouter_model', 'vllm_model', 'aphrodite_model',
    ].map(id => `#${id}`).join(', '), t => t`Select a model`],
];

/** Upstream placeholders in precedence order: the select's own, select2's, an empty option's text, then the list above. */
export function pickerNoneLabel(select, t) {
    if (select.dataset.placeholder) return select.dataset.placeholder;
    const placeholder = globalThis.jQuery?.(select).data('select2')?.options?.get('placeholder');
    const text = typeof placeholder === 'string' ? placeholder : placeholder?.text;
    if (text) return text;
    const emptyOption = [...select.options].find(option => option.value === '')?.textContent.trim();
    if (emptyOption) return emptyOption;
    return SELECT2_PLACEHOLDERS.find(([selector]) => select.matches(selector))?.[1](t) ?? '';
}

// A node with data-for names the field it belongs to and keeps its place below that field's row, and a notice is a unit of its own.
// Scripts show or hide both (the KoboldCpp model hint, the warnings), so the panel must not read one as row help just because it is
// visible when the panel is built.
function isHelp(node) {
    return !node.matches(`${TITLES}, ${GATES}, button, .menu_button, .right_menu_button, .select2-container, [data-for], ${NOTICE_NODES}, .ds-row, .inline-drawer, .online_status, .sb-connections-status-row`)
        && !node.querySelector('input, select, button, .menu_button, .inline-drawer')
        && Boolean(node.textContent.trim() || node.querySelector('a'));
}

function hasTextAfter(node) {
    for (let sibling = node.nextSibling; sibling; sibling = sibling.nextSibling) {
        if (sibling.textContent.trim()) return true;
    }
    return false;
}

function fieldContext(field, block) {
    let anchor = field;
    const help = [];
    while (anchor !== block) {
        if (anchor.matches('label') && anchor.contains(field)) return { anchor, title: anchor, help };
        for (let previous = anchor.previousElementSibling; previous; previous = previous.previousElementSibling) {
            if (previous.matches(TITLES)) return { anchor, title: previous, help };
            if (!isHelp(previous)) break;
            help.unshift(previous);
        }
        const parent = anchor.parentElement;
        if (!parent || parent === block || parent.matches(GATES) || parent.querySelectorAll('input, select').length !== 1) break;
        anchor = parent;
    }
    return { anchor: field, title: null, help: [] };
}

/**
 * An upstream button as a button row. The node keeps its id, handlers and visibility gates; its words become the title,
 * and the translation key of the words moves with them, because a key on the node itself would rewrite the title away.
 */
export function presentButtonRow(control, { moveNode, snapshotAttributes, addLegacyClass, generated, controllers }) {
    if (control.classList.contains('ds-button-row')) return;
    snapshotAttributes(control);
    // A native button already takes Enter and Space; a second handler would run its action twice.
    if (control.localName !== 'button') {
        control.setAttribute('role', 'button');
        control.tabIndex = 0;
        const keydown = event => {
            if (event.target !== control || !['Enter', ' '].includes(event.key)) return;
            event.preventDefault();
            control.click();
        };
        control.addEventListener('keydown', keydown);
        controllers.push({ destroy() { control.removeEventListener('keydown', keydown); } });
    }
    const key = control.dataset.i18n?.split(';')[0];
    delete control.dataset.i18n;
    control.classList.remove('menu_button', 'menu_button_icon');
    addLegacyClass(control, 'ds-row');
    addLegacyClass(control, 'ds-button-row');
    const title = document.createElement('span');
    title.className = 'ds-row-label';
    generated.push(title);
    for (const child of [...control.childNodes]) moveNode(child, title);
    control.append(title);
    if (key && !key.startsWith('[')) title.dataset.i18n = key;
}

/** Connections alone adopts upstream form fields; the generic settings normaliser keeps forms opaque. */
export function applyConnectionsFormPass(block, ctx) {
    const { moveNode, snapshotAttributes, addLegacyClass, controllers, generated, t } = ctx;
    const touch = node => {
        snapshotAttributes(node);
        return node;
    };
    const move = (node, parent) => {
        if (!canMove(node, parent)) return false;
        moveNode(touch(node), parent);
        return true;
    };
    const describe = (control, node) => {
        touch(node);
        node.id ||= `sb-connections-help-${control.id}-${control.getAttribute('aria-describedby')?.split(' ').length ?? 0}`;
        const ids = new Set((control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean));
        ids.add(node.id);
        control.setAttribute('aria-describedby', [...ids].join(' '));
    };
    const applyTitle = (row, title) => {
        if (!title) return;
        const caption = row.querySelector('.ds-row-label');
        const source = title.matches('[data-i18n]') ? title : title.querySelector('[data-i18n]:not(a):not(i):not(small)');
        if (source?.dataset.i18n && !source.dataset.i18n.includes('[')) caption.dataset.i18n = source.dataset.i18n;
        addLegacyClass(touch(title), 'sb-connections-field-title');
        addLegacyClass(title, 'sb-legacy-search-hidden');
    };
    const placeHelp = (control, row, nodes) => {
        for (const node of nodes) {
            if (!canMove(node, row)) continue;
            if (node.matches('a') && !node.textContent.trim() && node.querySelector('i, .fa-solid, .fa-regular, .fa')) {
                let suffix = row.querySelector('.ds-row-suffix');
                if (!suffix) {
                    suffix = document.createElement('span');
                    suffix.className = 'ds-row-suffix';
                    (row.querySelector('.ds-row-entry__line') ?? row).append(suffix);
                }
                addLegacyClass(touch(node), 'sb-connections-icon-help');
                if (node.title) node.setAttribute('aria-label', node.title);
                else {
                    const label = row.querySelector('.ds-row-label');
                    label.id ||= `sb-connections-label-${control.id}`;
                    node.setAttribute('aria-labelledby', label.id);
                }
                move(node, suffix);
                continue;
            }
            const multiline = node.matches('ol, ul') || node.querySelector('ol, ul') || [...node.querySelectorAll('br')].some(hasTextAfter);
            if (multiline) {
                addLegacyClass(touch(node), 'sb-connections-description');
                move(node, row.parentElement);
                row.before(node);
                continue;
            }
            const caption = document.createElement('div');
            caption.className = 'ds-row-subtitle ds-row-entry__caption';
            row.append(caption);
            move(node, caption);
            describe(control, node);
        }
    };

    for (const input of block.querySelectorAll(MODEL_IDS)) {
        if (input.closest('#custom_provider_extension_settings')) continue;
        const upstreamRow = input.parentElement;
        const { title } = fieldContext(upstreamRow, block);
        if (!title || !canMove(upstreamRow, upstreamRow.parentElement)) continue;
        touch(input);
        prepareFloatingPlaceholder(input);
        const shell = document.createElement('div');
        shell.className = 'ds-row ds-row-entry ds-row-entry--floating sb-connections-model-row';
        shell.dataset.sbEditorField = input.id;
        const line = document.createElement('div');
        line.className = 'ds-row-entry__line';
        shell.append(line);
        upstreamRow.before(shell);
        move(upstreamRow, line);
        addLegacyClass(upstreamRow, 'ds-row-entry__field');
        addLegacyClass(upstreamRow, 'sb-connections-model-field');
        const label = document.createElement('label');
        label.className = 'ds-row-label ds-row-entry__title';
        label.htmlFor = input.id;
        label.textContent = titleText(title);
        upstreamRow.prepend(label);
        const pencil = createEntryEditIcon();
        input.after(pencil);
        generated.push(shell, label, pencil);
        applyTitle(shell, title);
    }

    for (const input of block.querySelectorAll('input, select')) {
        if (input.closest('#custom_provider_extension_settings')) continue;
        const isSelect = input instanceof HTMLSelectElement;
        if ((!isSelect && !['text', 'url', 'search', 'email', 'tel'].includes(input.type))
            || input.matches(`${MODEL_IDS}, #featherless_model_search_bar, select[id^="featherless_"], select.displayNone, select[hidden], #chat_completion_source, #textgen_type`)
            || input.closest('.ds-row-entry--floating, .ds-select-row')) continue;
        const context = fieldContext(input, block);
        const { title, anchor } = context;
        const label = input.id === 'api_key_custom' ? t`Custom API Key`
            : input.id === 'custom_credential_select' ? t`Choose a saved key`
                : input.id === 'custom_model_textgenerationwebui' ? t`Custom Model`
                    : input.matches('select[id$="_sort_models"]') ? t`Sort Models` : title ? titleText(title) : '';
        if (!label || !canMove(input, anchor.parentElement)) continue;
        const rowParent = anchor.parentElement;
        const help = [...context.help];
        for (let following = anchor.nextElementSibling; following && isHelp(following); following = following.nextElementSibling) help.push(following);
        const holding = document.createElement('div');
        holding.hidden = true;
        rowParent.insertBefore(holding, anchor);
        generated.push(holding);
        const container = isSelect && input.nextElementSibling?.matches('.select2-container') ? input.nextElementSibling : null;
        const noneLabel = isSelect ? pickerNoneLabel(input, t) : '';
        move(input, holding);
        if (container) move(container, holding);
        // A field whose heading is separated from it (the Custom key, with the saved-key picker between them) keeps the anchor on
        // the input, so its key button is looked up beside the input instead.
        const manager = anchor.querySelector?.('.manage-api-keys')
            ?? (anchor === input && rowParent.querySelectorAll('input, select').length === 1 ? rowParent.querySelector(':scope > .manage-api-keys') : null);
        const suffix = [...(manager ? [manager] : [])];
        if (isSelect) {
            const tied = {
                openai_proxy_preset: '#save_proxy, #delete_proxy',
                custom_endpoint_preset: '#save_custom_endpoint, #delete_custom_endpoint',
                ollama_model: '#ollama_download_model',
                tabby_model: '#tabby_download_model',
                model_openai_select: '#model_openai_favorite_toggle',
            };
            if (tied[input.id]) suffix.push(...block.querySelectorAll(tied[input.id]));
        }
        if (title && title !== anchor) suffix.push(...title.querySelectorAll('button, .menu_button, .right_menu_button, i:not(a i)'));
        const extra = input.id === 'horde_api_key' ? block.querySelector('#horde_api_key_button')
            : input.id === 'vertexai_service_account_json' ? block.querySelector('#vertexai_validate_service_account')
                : input.id === 'openai_proxy_access_key' ? block.querySelector('#openai_proxy_access_key_show') : null;
        if (extra) suffix.push(extra);
        const safeSuffix = suffix.filter(node => canMove(node, holding));
        safeSuffix.forEach(node => move(node, holding));
        const viewer = document.getElementById('viewSecrets');
        const row = isSelect ? createSelectRow({
            select: input,
            label,
            field: input.id,
            noneLabel,
            hint: true,
            ordered: input.classList.contains('openrouter_providers'),
            mapItem: createDetailsMapper(input.id),
            suffix: safeSuffix,
        }) : createEntryRow({
            input,
            label,
            field: input.id,
            floating: true,
            suffix: safeSuffix,
            capsLockLabel: t`Caps Lock On`,
            ...(manager ? { secret: {
                savedText: viewer?.getAttribute('key_saved_text') ?? '',
                missingText: viewer?.getAttribute('missing_key_text') ?? '',
                revealLabel: input.id === 'vertexai_service_account_json' ? t`Reveal Service Account JSON` : t`Reveal API Key`,
            } } : {}),
        });
        rowParent.insertBefore(row.row, holding);
        controllers.push(row);
        applyTitle(row.row, title);
        const warning = block.querySelector(`[data-for="${CSS.escape(input.id)}"]`);
        if (warning) {
            addLegacyClass(touch(warning), 'ds-row-entry__caption');
            addLegacyClass(warning, 'ds-row-subtitle');
            describe(input, warning);
        }
        placeHelp(input, row.row, help);
        if (title && title !== anchor) {
            const links = [...title.querySelectorAll('a')];
            placeHelp(input, row.row, links);
        }
        if (anchor !== input && anchor !== title && !anchor.textContent.trim()
            && !anchor.querySelector('input, select, button, a, .menu_button')) {
            addLegacyClass(touch(anchor), 'sb-connections-empty');
        }
    }

    // A heading left inside a box names a form whose rows already carry its name. A heading with a link keeps its words and the
    // link as the caption of the row that follows; one without is dropped from view.
    for (const heading of block.querySelectorAll('h4:not(.sb-connections-field-title, .sb-connections-source-label, :has(+ #chat_completion_source, + #textgen_type))')) {
        if (heading.closest('#custom_provider_extension_settings')) continue;
        const scope = heading.closest(GATES) ?? block;
        const row = [...scope.querySelectorAll('.ds-row')].find(candidate => heading.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING);
        const control = row?.querySelector('input, select');
        if (!control || !canMove(heading, row)) continue;
        const marks = [...heading.querySelectorAll('[id]')];
        const label = row.querySelector('.ds-row-label');
        if (marks.length && !label) continue;
        for (const mark of marks) moveNode(mark, label);
        if (heading.querySelector('a')) {
            const caption = document.createElement('div');
            caption.className = 'ds-row-subtitle ds-row-entry__caption';
            row.append(caption);
            for (const child of [...heading.childNodes]) moveNode(child, caption);
            describe(control, caption);
        }
        addLegacyClass(touch(heading), 'sb-connections-field-title');
        addLegacyClass(heading, 'sb-legacy-search-hidden');
    }

    // The label of this switch already carries its description; upstream's own line says the same again.
    for (const label of block.querySelectorAll('.checkbox_label:has(.ds-row-subtitle)')) {
        const note = label.nextElementSibling;
        if (!note?.matches('.toggle-description')) continue;
        addLegacyClass(touch(note), 'sb-connections-empty');
        addLegacyClass(note, 'sb-legacy-search-hidden');
    }

    for (const drawer of block.querySelectorAll('.inline-drawer')) {
        const header = drawer.querySelector(':scope > .inline-drawer-toggle');
        const content = drawer.querySelector(':scope > .inline-drawer-content');
        if (!header || !content) continue;
        addLegacyClass(touch(drawer), 'sb-connections-expander');
        addLegacyClass(drawer, 'ds-row-expander');
        addLegacyClass(touch(header), 'ds-row');
        touch(content);
        content.id ||= `sb-connections-drawer-${block.id}-${[...block.querySelectorAll('.inline-drawer')].indexOf(drawer)}`;
        header.setAttribute('role', 'button');
        header.tabIndex = 0;
        header.setAttribute('aria-controls', content.id);
        const sync = () => header.setAttribute('aria-expanded', String(header.querySelector('.inline-drawer-icon')?.classList.contains('up') ?? false));
        sync();
        const observer = new MutationObserver(sync);
        observer.observe(header.querySelector('.inline-drawer-icon') ?? content, { attributes: true, attributeFilter: ['class', 'style'] });
        const keydown = event => {
            if (event.target !== header || !['Enter', ' '].includes(event.key)) return;
            event.preventDefault();
            header.click();
        };
        header.addEventListener('keydown', keydown);
        controllers.push({ destroy() { observer.disconnect(); header.removeEventListener('keydown', keydown); } });
    }

    const adaptedActions = new WeakSet();
    const syncActions = () => {
        for (const action of block.querySelectorAll(SUFFIX_ACTIONS)) {
            addLegacyClass(touch(action), 'sb-connections-flat-action');
            if (!action.hasAttribute('aria-label') && (action.title || action.textContent.trim())) {
                action.setAttribute('aria-label', action.title || action.textContent.trim());
            }
            if (!adaptedActions.has(action) && !action.matches('button, a')) {
                action.setAttribute('role', 'button');
                action.tabIndex = 0;
                const keydown = event => {
                    if (event.target !== action || !['Enter', ' '].includes(event.key)) return;
                    event.preventDefault();
                    action.click();
                };
                action.addEventListener('keydown', keydown);
                controllers.push({ destroy() { action.removeEventListener('keydown', keydown); } });
            }
            adaptedActions.add(action);
            const textOnly = action.textContent.trim() && !action.matches('.fa-solid, .fa-regular') && !action.querySelector('.fa-solid, .fa-regular, i');
            if (textOnly) {
                addLegacyClass(action, 'sb-connections-text-action');
                continue;
            }
            for (const label of action.querySelectorAll('span[data-i18n]')) addLegacyClass(label, 'sr-only');
            // openai.js reapplies inline !important geometry on rebuilds; keep its priority but let CSS choose the pointer size.
            for (const property of ['width', 'min-width', 'max-width', 'height', 'min-height', 'max-height', 'flex-basis']) {
                if (action.style.getPropertyValue(property) && action.style.getPropertyValue(property) !== 'var(--sb-connections-icon-size)') {
                    action.style.setProperty(property, 'var(--sb-connections-icon-size)', 'important');
                }
            }
        }
    };
    syncActions();
    const actionObserver = new MutationObserver(syncActions);
    actionObserver.observe(block, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    controllers.push({ destroy() { actionObserver.disconnect(); } });

    const parameters = block.querySelector('#customize_additional_parameters');
    const body = block.querySelector('.sb-connections-provider-body');
    if (parameters && body && canMove(parameters, body)) {
        const wrapper = document.createElement('div');
        wrapper.className = 'sb-connections-parameters';
        body.append(wrapper);
        generated.push(wrapper);
        move(parameters, wrapper);
        const summary = block.querySelector('#additional_parameters_summary');
        if (summary) move(summary, wrapper);
        presentButtonRow(parameters, { moveNode, snapshotAttributes, addLegacyClass, generated, controllers });
    }

    presentCustomKeyTitle(block, { move, addLegacyClass });
    presentCustomProviderActions(block, ctx);
    presentCustomProviderCard(block, ctx);
}

/**
 * openai.js writes the Custom key's title for a named provider ("API Key") and hides "(Optional)" when the provider requires a
 * key. The two spans become the title of the key's entry row, so the row follows both changes, and their heading leaves view.
 */
function presentCustomKeyTitle(block, { move, addLegacyClass }) {
    const title = block.querySelector('#custom_key_title');
    const heading = title?.parentElement;
    const label = block.querySelector('[data-sb-editor-field="api_key_custom"] .ds-row-label');
    if (!heading?.matches('h4') || !label) return;
    label.replaceChildren();
    if (!move(title, label)) return;
    const optional = block.querySelector('#custom_key_optional');
    if (optional) {
        move(optional, label);
        addLegacyClass(optional, 'sb-connections-key-optional');
    }
    addLegacyClass(heading, 'sb-connections-field-title');
    addLegacyClass(heading, 'sb-legacy-search-hidden');
}

/** The setup actions under the Advanced switch, as button rows (AdwButtonRow) in the Connection group; Forget is destructive. */
function presentCustomProviderActions(block, ctx) {
    const actions = block.querySelector('#custom_provider_actions');
    if (!actions) return;
    ctx.addLegacyClass(actions, 'sb-connections-provider-actions');
    const modified = actions.querySelector('#custom_provider_modified');
    if (modified) {
        ctx.addLegacyClass(modified, 'ds-row-subtitle');
        ctx.addLegacyClass(modified, 'sb-connections-provider-modified');
    }
    for (const button of actions.querySelectorAll('#custom_provider_reset, #custom_provider_detach, #custom_provider_forget')) {
        presentButtonRow(button, ctx);
        if (button.id === 'custom_provider_forget') ctx.addLegacyClass(button, 'is-destructive');
    }
}

/** A plain node that the card builds and removes with the panel. */
function generatedNode(ctx, tagName, className) {
    const node = document.createElement(tagName);
    node.className = className;
    ctx.generated.push(node);
    return node;
}

/** The card's links, as rows that open a page: the title at the start and the external-link arrow at the end, as the About dialog's. */
function presentProviderLink(link, ctx) {
    ctx.snapshotAttributes(link);
    // The keyboard layer named the old button as a button; the row is a link.
    link.classList.remove('menu_button', 'menu_button_icon', 'margin0', 'interactable');
    link.removeAttribute('role');
    link.removeAttribute('tabindex');
    ctx.addLegacyClass(link, 'ds-row');
    ctx.addLegacyClass(link, 'ds-row--activatable');
    ctx.addLegacyClass(link, 'sb-connections-provider-link');
    const icon = link.querySelector(':scope > i');
    if (icon) ctx.addLegacyClass(icon, 'sb-connections-empty');
    const text = generatedNode(ctx, 'span', 'ds-row-text');
    link.append(text);
    const label = link.querySelector(':scope > span[data-i18n]');
    if (label) {
        ctx.moveNode(label, text);
        ctx.addLegacyClass(label, 'ds-row-label');
    }
    const arrow = generatedNode(ctx, 'i', 'fa-solid fa-arrow-up-right-from-square ds-row__chevron');
    arrow.setAttribute('aria-hidden', 'true');
    link.append(arrow);
}

/**
 * The card of a provider that an extension registers, as a preferences group: the provider's name is the group title and its
 * note the description. The extension's name is a property row, Documentation and Support are link rows, and the slot for the
 * extension's own controls closes the list. Every upstream node keeps its id, so openai.js still fills and hides them.
 */
function presentCustomProviderCard(block, ctx) {
    const card = block.querySelector('#custom_provider_card');
    const name = card?.querySelector('#custom_provider_name');
    if (!card || !name) return;
    const { moveNode, addLegacyClass } = ctx;
    const links = card.querySelector('#custom_provider_documentation')?.parentElement;
    const toolbar = name.parentElement;
    const origin = card.querySelector('.custom_provider_origin');
    const info = card.querySelector('#custom_provider_info');
    const settings = card.querySelector('#custom_provider_extension_settings');

    addLegacyClass(card, 'sb-editor-section');
    addLegacyClass(card, 'sb-connections-provider-card');
    const header = generatedNode(ctx, 'div', 'ds-pref-group-header');
    const group = generatedNode(ctx, 'div', 'ds-pref-group');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', name.id);
    card.prepend(header, group);

    moveNode(name, header);
    addLegacyClass(name, 'ds-pref-group-heading');
    if (info) {
        moveNode(info, header);
        addLegacyClass(info, 'ds-pref-group-subtitle');
        group.setAttribute('aria-describedby', info.id);
    }
    if (origin) {
        const owner = origin.querySelector('#custom_provider_owner');
        const caption = origin.querySelector(':scope > span[data-i18n]');
        addLegacyClass(origin, 'ds-row');
        addLegacyClass(origin, 'ds-row-property');
        const icon = origin.querySelector(':scope > i');
        if (icon) addLegacyClass(icon, 'sb-connections-empty');
        const text = generatedNode(ctx, 'span', 'ds-row-text');
        origin.append(text);
        if (caption) {
            moveNode(caption, text);
            addLegacyClass(caption, 'ds-row-subtitle');
        }
        if (owner) {
            moveNode(owner, text);
            for (const className of ['ds-row-label', 'ds-row-property__value', 'is-monospace']) addLegacyClass(owner, className);
        }
        moveNode(origin, group);
    }
    for (const link of links?.querySelectorAll(':scope > a') ?? []) {
        presentProviderLink(link, ctx);
        moveNode(link, group);
    }
    if (settings) {
        moveNode(settings, group);
        addLegacyClass(settings, 'sb-connections-provider-settings');
    }
    if (toolbar && toolbar !== card && !toolbar.textContent.trim()) addLegacyClass(toolbar, 'sb-connections-empty');
}
