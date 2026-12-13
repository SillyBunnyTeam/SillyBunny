/**
 * SillyBunny subpage descriptors.
 *
 * `sillybunny-settings-subpage.js` is the stack; this is the part that knows what each panel's rows
 * are. Each panel it covers, Extensions and Prompting, is described here as a list of rows and the
 * section each row opens, because both are built out of accordions. Agents
 * is presented as a dashboard by its own extension and keeps that layout.
 *
 * Connections is not here. Its backend picker is the axis every one of its settings hangs off, so
 * behind a row it would make the only way to change backend an action that writes global API state, and the
 * page it needs on screen is the picker itself. It is built by hand instead, in
 * `sillybunny-connections-panel.js`.
 *
 * The descriptions are the copy of the page. SillyBunny can describe only the extensions it ships,
 * so the Extensions list is split into System Extensions, which have a description, and
 * User-installed Extensions, which show their name alone.
 */

import { createButtonRow, createEntryRow, createPrefGroup, createSwitchRow, moveCaption } from './sillybunny-editor/rows.js';

/**
 * Metadata for every extension SillyBunny ships (built-in, core and bundled), keyed by the
 * container each one mounts its settings in. A container absent from this map belongs to a
 * user-installed extension.
 *
 * `builtIn` marks containers whose detail pages receive the shared rows. Bunny Preset Tools and
 * Chat Completion Tabs ship in `third-party`, Quick Image Gen is vendored, and Pathfinder draws
 * its own layout, so all four keep their own markup.
 *
 * `areas.left` names subtrees the extension lays out on its own schedule; `areas.entriesOnly` names
 * subtrees where only text fields become floating rows; `toggledSelects` lists selects whose row
 * follows the select's display; `titledByTooltip` lists controls whose only name is their tooltip.
 */
const SB_SYSTEM_EXTENSIONS = new Map([
    ['sbdbg-settings', {
        description: 'Inspect console logs, network requests, and page elements, and create diagnostic reports.',
        icon: 'fa-bug',
        builtIn: true,
    }],
    ['bpt-settings', {
        description: 'Organize prompts into collapsible sections, search them, and use video backgrounds.',
        icon: 'fa-layer-group',
        builtIn: false,
    }],
    ['expressions_container', {
        description: 'Show character sprites that change to match the emotions in their messages',
        icon: 'fa-face-smile',
        builtIn: true,
    }],
    ['ChatCompletionTabs-drawer', {
        description: 'Adds Parameters and Prompts tabs to the older Chat Completion layout.',
        icon: 'fa-window-restore',
        builtIn: false,
    }],
    ['ChatCompletionTabs-container', {
        description: 'Adds Parameters and Prompts tabs to the older Chat Completion layout.',
        icon: 'fa-window-restore',
        builtIn: false,
    }],
    ['translation_container', {
        description: 'Translate chat messages manually or automatically using your chosen translation service',
        icon: 'fa-language',
        builtIn: true,
        toggledSelects: ['deepl_api_endpoint'],
        titledByTooltip: ['deepl_api_endpoint'],
    }],
    ['extension_settings_guided-generations', {
        description: 'Guide replies, rewrites, and impersonation with instructions from the message box.',
        icon: 'fa-compass',
        builtIn: true,
    }],
    ['caption_container', {
        description: 'Generate text descriptions for images in your chats',
        icon: 'fa-closed-captioning',
        builtIn: true,
    }],
    ['sd_container', {
        description: 'Generate character portraits, scenes, and backgrounds with your chosen image service.',
        icon: 'fa-image',
        builtIn: true,
    }],
    ['extension_settings_in_chat_agents_pathfinder', {
        description: 'Let an AI agent search and update lorebooks and summarize your chat.',
        icon: 'fa-book-open',
        builtIn: false,
    }],
    ['qig-settings', {
        description: 'Generate images from prompts or chat scenes, with style presets and a gallery.',
        icon: 'fa-images',
        builtIn: false,
    }],
    ['qr_container', {
        description: 'Create buttons that insert or send saved text, or run commands',
        icon: 'fa-bolt',
        builtIn: true,
        areas: { left: '#qr--global, #qr--chat, #qr--character, #qr--editor > :not(#qr--set-settings)' },
    }],
    ['regex_container', {
        description: 'Find and replace text in messages and prompts using regular expressions.',
        icon: 'fa-asterisk',
        builtIn: true,
        // The script rows are shared entity rows that the extension's own adapter builds. Bulk Edit is a toggle button whose
        // checkbox is hidden state, not a switch for a row.
        areas: { left: '.regex-script-label, label[for="regex_bulk_edit"]' },
    }],
    ['summarize_container', {
        description: 'Create and update a chat summary to use in the AI\'s prompt',
        icon: 'fa-file-lines',
        builtIn: true,
    }],
    ['tts_container', {
        description: 'Read chat messages aloud using your chosen voices and speech provider.',
        icon: 'fa-volume-high',
        builtIn: true,
    }],
    ['vectors_container', {
        description: 'Find relevant messages, file passages, and lorebook entries for the AI\'s prompt.',
        icon: 'fa-magnifying-glass',
        builtIn: true,
    }],
]);

/**
 * Selects that the extension shows and hides itself with `.toggle()`, so their rows follow the select's own display.
 * @type {ReadonlySet<string>}
 */
export const SB_EXTENSION_TOGGLED_SELECTS = Object.freeze(new Set(
    [...SB_SYSTEM_EXTENSIONS.values()].flatMap(entry => entry.toggledSelects ?? []),
));

/**
 * Controls whose only name is their tooltip, which the row shows as its title.
 * @type {ReadonlySet<string>}
 */
export const SB_EXTENSION_TITLED_BY_TOOLTIP = Object.freeze(new Set(
    [...SB_SYSTEM_EXTENSIONS.values()].flatMap(entry => entry.titledByTooltip ?? []),
));

/**
 * @param {string} containerId
 * @returns {{left?: string, entriesOnly?: string}}
 */
export function getExtensionAreas(containerId) {
    return SB_SYSTEM_EXTENSIONS.get(containerId)?.areas ?? {};
}

/**
 * @param {string} containerId
 * @returns {boolean}
 */
export function isBuiltInExtensionContainer(containerId) {
    return Boolean(SB_SYSTEM_EXTENSIONS.get(containerId)?.builtIn);
}

/**
 * @param {Node|null|undefined} node
 * @returns {string}
 */
export function readSettingsText(node) {
    return node?.textContent.replace(/\s+/g, ' ').trim() ?? '';
}

/**
 * Hides a leftover upstream block whose controls moved into a group. `[hidden]` alone loses to the
 * `display` of flex/grid utility classes, so the order pass's own marker hides it as well.
 * @param {Element|null|undefined} node
 * @param {{clearProviderAttrs?: boolean, moveToGroupSection?: boolean}} [options]
 */
export function retireSettingsNode(node, { clearProviderAttrs = false, moveToGroupSection = false } = {}) {
    if (!(node instanceof HTMLElement)) return;
    if (clearProviderAttrs) {
        // The provider rules show and hide whatever carries these, and would show the emptied node again.
        node.removeAttribute('data-source');
        node.removeAttribute('data-source-mode');
    }
    node.hidden = true;
    node.dataset.sbEmptiedByOrder = 'true';
    if (moveToGroupSection) {
        // A hidden node in front of the rows would still give the first visible row a separator above it, so it leaves the box.
        const section = node.parentElement?.matches('.sb-prompting-group-body') ? node.parentElement.parentElement : null;
        if (section?.matches('.sb-prompting-group')) section.append(node);
    }
}

/**
 * Builds a boxed-list preference group that the settings normalizer leaves alone.
 * @param {object} options
 * @param {string} options.field
 * @param {string} options.title
 * @param {string} [options.description]
 * @param {string} [options.id]
 * @param {string} [options.className]
 * @param {string} [options.category]
 * @param {Node} [options.headerSuffix]
 * @param {{title?: Element|null, description?: Element|null}} [options.source]
 * @param {boolean} [options.translated=false]
 * @param {string[]} [options.searchAliases=[]]
 */
export function createSettingsGroup({
    field,
    title,
    description,
    id,
    className = '',
    category = '',
    headerSuffix,
    source = null,
    translated = false,
    searchAliases = [],
}) {
    const group = createPrefGroup({ title, subtitle: description, field, id, headerSuffix });
    const { section } = group;
    if (className) section.classList.add(className);
    section.dataset.sbPresentation = 'manual';
    if (category) section.dataset.sbCategory = category;
    if (searchAliases.length) section.setAttribute('data-sb-search-aliases', searchAliases.join('|'));

    const heading = section.querySelector('.ds-pref-group-heading');
    const subtitle = section.querySelector('.ds-pref-group-subtitle');
    if (source) {
        for (const [target, caption, text] of [[heading, source.title, title], [subtitle, source.description, description]]) {
            if (!target) continue;
            if (caption) moveCaption(target, caption, { keepSource: true });
            else if (text) target.dataset.i18n = text;
        }
    } else if (translated) {
        if (heading && title) heading.dataset.i18n = title;
        if (subtitle && description) subtitle.dataset.i18n = description;
    }
    return group;
}

/**
 * Carries help links from an upstream caption into a row title; icon-only links take `helpLabel`.
 * @param {Element|null|undefined} target
 * @param {Element|null|undefined} source
 * @param {string} [helpLabel='Help']
 */
export function adoptHeadingLinks(target, source, helpLabel = 'Help') {
    if (!(target instanceof HTMLElement) || !(source instanceof Element)) return;
    for (const link of source.querySelectorAll('a[href]')) {
        target.append(' ', link);
        if (!link.textContent?.trim() && !link.hasAttribute('aria-label')) {
            link.setAttribute('aria-label', helpLabel);
        }
    }
}

/** The Extensions list's groups, in the order they are shown. */
const SB_EXTENSION_GROUPS = Object.freeze({
    system: Object.freeze({ id: 'system', title: 'System Extensions' }),
    user: Object.freeze({ id: 'user', title: 'User-Installed Extensions' }),
});

/**
 * Builds the row list for the Extensions panel.
 *
 * The panel hands each extension an `extension_container` and lets it build whatever it likes
 * inside. The list is therefore discovered rather than authored: one row per container that holds
 * something, labelled from the drawer toggle the extension itself built. Containers mount after the
 * panel is built and some mount long after, so the caller refreshes this list on a mutation.
 *
 * @param {HTMLElement} panel
 * @returns {object|null}
 */
export function buildExtensionsSubpage(panel) {
    const body = panel.querySelector('#rm_extensions_block .extensions_block');
    if (!(body instanceof HTMLElement)) {
        return null;
    }

    return {
        rows: collectExtensionRows(body),
        observe: body,
        // SillyBunny: always-visible section placed above the row list, not treated as a row.
        pinned: body.querySelector('#assets_container') ?? null,
    };
}

const textOf = readSettingsText;

/**
 * Turns one of the page's upstream action buttons into a button row that opens a window. The button keeps its node, so the
 * handlers and the `disabled` and `warning` classes that `script.js` and `extensions.js` put on it by id still reach it.
 *
 * @param {HTMLElement} button
 * @param {string} field
 * @returns {object}
 */
function adoptActionRow(button, field) {
    const label = textOf(button.querySelector('span') ?? button);
    const labelKey = button.querySelector('[data-i18n]')?.dataset.i18n;
    const ownKey = button.dataset.i18n;
    const row = createButtonRow({ label, field, arrow: true, button });
    // The row moves the button's own translation key to its label, which only fits a key that names text. A key that
    // names the tooltip (`[title]…`) belongs to the button, and the label takes the key of the caption it replaced.
    const caption = row.row.querySelector('.ds-row-label');
    if (labelKey && !caption.dataset.i18n) caption.dataset.i18n = labelKey;
    if (ownKey?.startsWith('[')) button.dataset.i18n = ownKey;
    return row;
}

/**
 * The switch row for the update notice. The switch input is the upstream control and keeps its id; the old label is
 * dropped, and its title and caption move into the row with their translation keys.
 *
 * @param {HTMLInputElement} input
 * @returns {object}
 */
function adoptNotifyRow(input) {
    const oldLabel = input.closest('label');
    const title = oldLabel?.querySelector('.ds-row-label, span');
    const caption = oldLabel?.querySelector('.ds-row-subtitle, small');
    const row = createSwitchRow({ label: textOf(title), subtitle: textOf(caption) || undefined, field: 'notify-updates', input });
    moveCaption(row.row.querySelector('.ds-row-label'), title);
    const subtitle = row.row.querySelector('.ds-row-subtitle');
    if (subtitle && caption) moveCaption(subtitle, caption);
    oldLabel?.remove();
    return row;
}

/**
 * The group of the page's own actions: the two windows it opens and the update notice. It shows no heading; its
 * accessible name is the heading that the upstream block gave these three controls.
 *
 * @param {HTMLElement} panel
 * @returns {HTMLElement|null}
 */
function presentExtensionActions(panel) {
    const rows = [
        ['#extensions_details', 'manage-extensions'],
        ['#third_party_extension_button', 'install-extension'],
    ].flatMap(([selector, field]) => {
        const button = panel.querySelector(selector);
        return button instanceof HTMLElement ? [adoptActionRow(button, field)] : [];
    });
    const notify = panel.querySelector('#extensions_notify_updates');
    if (notify instanceof HTMLInputElement) rows.push(adoptNotifyRow(notify));
    if (!rows.length) return null;

    const source = panel.querySelector('.extensions_block > .alignitemscenter > h3');
    // The group has no title, as an AdwPreferencesGroup may have none: the box takes its name from the upstream heading instead.
    const group = createPrefGroup({ field: 'extension-actions' });
    group.section.dataset.sbPresentation = 'manual';
    group.group.setAttribute('aria-label', textOf(source) || 'Extensions');
    group.group.dataset.i18n = `[aria-label]${source?.dataset.i18n || 'Extensions'}`;
    group.append(...rows);
    return group.section;
}

/**
 * Presents the Download Extensions & Assets section as a group: the drawer's title is the heading, its hint the
 * description, and the asset list address a floating entry row with the connect button at its end. What the section
 * shows once a list is loaded (the filters and the catalogue) is the assets extension's own and stays as it is.
 *
 * @param {HTMLElement} ui `#assets_ui`, as the assets extension mounts it
 * @returns {boolean} whether the section was presented
 */
function presentAssets(ui) {
    if (ui.dataset.sbPresentation === 'manual') {
        return false;
    }
    const drawer = ui.querySelector(':scope > .inline-drawer');
    const title = drawer?.querySelector(':scope > .inline-drawer-toggle > b');
    const content = drawer?.querySelector(':scope > .inline-drawer-content');
    const urlBlock = content?.querySelector('.assets-url-block');
    const input = urlBlock?.querySelector('#assets-json-url-field');
    if (!title || !(content instanceof HTMLElement) || !(input instanceof HTMLInputElement)) {
        return false;
    }

    const hint = content.querySelector(':scope > small');
    const group = createPrefGroup({ title: textOf(title), subtitle: textOf(hint) || undefined, field: 'assets' });
    moveCaption(group.section.querySelector('.ds-pref-group-heading'), title);
    if (hint) moveCaption(group.section.querySelector('.ds-pref-group-subtitle'), hint);

    const label = urlBlock.querySelector('label[for="assets-json-url-field"]');
    const caption = urlBlock.querySelector(':scope > small');
    const connect = urlBlock.querySelector('#assets-connect-button');
    if (connect instanceof HTMLElement) {
        // The connect icon is the upstream control and a plain icon element: it needs a role, a tab stop and the keys of a button.
        connect.setAttribute('role', 'button');
        connect.tabIndex = 0;
        connect.addEventListener('keydown', event => {
            if (event.target === connect && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                connect.click();
            }
        });
    }
    const entry = createEntryRow({
        label: textOf(label) || 'Assets URL',
        subtitle: textOf(caption) || undefined,
        field: 'assets-url',
        input,
        floating: true,
        suffix: connect instanceof HTMLElement ? [connect] : undefined,
    });
    if (label) moveCaption(entry.row.querySelector('.ds-row-entry__title'), label);
    const entryCaption = entry.row.querySelector('.ds-row-entry__caption');
    if (entryCaption && caption) {
        const tooltip = caption.title;
        moveCaption(entryCaption, caption);
        entryCaption.title = tooltip;
    }
    group.append(entry);

    ui.classList.add('sb-editor-section', 'sb-assets-section');
    ui.dataset.sbPresentation = 'manual';
    ui.replaceChildren(...group.section.children);
    ui.append(...['#assets_filters', '#assets_menu'].flatMap(selector => content.querySelector(`:scope > ${selector}`) ?? []));
    return true;
}

/**
 * Builds the groups that lead the Extensions page, ahead of the list of extensions: the page's actions, and the
 * Download Extensions & Assets section that the assets extension mounts into `pinned`, which can be after this runs.
 *
 * @param {HTMLElement} panel
 * @param {HTMLElement|null} pinned `#assets_container`
 * @param {{onPresented?: () => void}} [hooks] `onPresented` runs once the assets section has been presented
 * @returns {{sections: HTMLElement[], disconnect: () => void}}
 */
export function buildExtensionsLead(panel, pinned, { onPresented } = {}) {
    const sections = [];
    const actions = presentExtensionActions(panel);
    if (actions) {
        sections.push(actions);
    }

    let disconnect = () => {};
    if (pinned instanceof HTMLElement) {
        sections.push(pinned);
        const present = () => {
            const ui = pinned.querySelector(':scope > #assets_ui');
            if (!(ui instanceof HTMLElement) || !presentAssets(ui)) {
                return false;
            }
            onPresented?.();
            return true;
        };
        if (!present()) {
            const observer = new MutationObserver(() => {
                if (present()) {
                    observer.disconnect();
                }
            });
            observer.observe(pinned, { childList: true });
            disconnect = () => observer.disconnect();
        }
    }

    return { sections, disconnect };
}

/**
 * Collects one row per non-empty extension container, System Extensions first.
 *
 * Extensions build their own title, and they do it in two different shapes: most wrap their settings
 * in a drawer the container holds, while a few put the drawer class on the container itself. Both
 * have to be read, because the container's whole text is not a label: it is the label plus every
 * setting inside it.
 *
 * @param {HTMLElement} body
 * @returns {object[]}
 */
function collectExtensionRows(body) {
    const containers = body.querySelectorAll('#extensions_settings > *, #extensions_settings2 > *');
    const rows = [];

    for (const container of containers) {
        if (!(container instanceof HTMLElement) || isContainerEmpty(container)) {
            continue;
        }

        // SillyBunny: assets_container is pinned above the row list; skip it as a row.
        if (container.id === 'assets_container') {
            continue;
        }

        const label = readExtensionLabel(container);
        if (!label) {
            continue;
        }

        const meta = SB_SYSTEM_EXTENSIONS.get(container.id);
        const description = meta?.description;
        rows.push({
            id: container.id || `extension-${rows.length}`,
            label,
            description,
            descriptionKey: description,
            group: meta ? SB_EXTENSION_GROUPS.system : SB_EXTENSION_GROUPS.user,
            icon: meta?.icon,
            builtIn: Boolean(meta?.builtIn),
            source: () => container,
            isAvailable: () => !isContainerEmpty(container),
        });
    }

    return Object.values(SB_EXTENSION_GROUPS).flatMap(group => rows.filter(row => row.group === group));
}

/**
 * Reads the title an extension gave its own container.
 *
 * @param {HTMLElement} container
 * @returns {string}
 */
function readExtensionLabel(container) {
    const drawer = container.classList.contains('inline-drawer')
        ? container
        : container.querySelector('.inline-drawer');

    return drawer instanceof HTMLElement ? readDrawerTitle(drawer) : '';
}

/**
 * The title a drawer's toggle displays, as the row label and the detail page both read it.
 * They match on this one reader, so they cannot disagree. Returns an empty string rather than a
 * paragraph when there is no toggle at all.
 *
 * @param {HTMLElement} drawer
 * @returns {string}
 */
export function readDrawerTitle(drawer) {
    const toggle = drawer.querySelector(':scope > .inline-drawer-toggle, :scope > .inline-drawer-header');
    if (!(toggle instanceof HTMLElement)) {
        return '';
    }

    return readOwnText(findDrawerTitleElement(toggle));
}

const DRAWER_NON_TITLE_SELECTOR = 'a, button, input, select, textarea, [role="button"], .menu_button, .right_menu_button';

/**
 * Whether `element` sits inside a link or control beneath `root`, excluding `root` itself because an extension toggle
 * can be authored as a `<button>`.
 *
 * @param {Element|null} element
 * @param {HTMLElement} root
 * @returns {boolean}
 */
function isInsideNonTitle(element, root) {
    for (let cursor = element; cursor && cursor !== root; cursor = cursor.parentElement) {
        if (cursor.matches(DRAWER_NON_TITLE_SELECTOR)) {
            return true;
        }
    }
    return false;
}

/**
 * The element of a drawer toggle that says the extension's name.
 *
 * The rest of the toggle is icon glyphs, a note the extension may add beside the name, and in some
 * cases a help marker. A bold or heading element wins over a wrapper: an extension that groups its
 * name and its note in one `span` or `div` has the name in the bold element inside it, and the
 * wrapper's text would join the two. Falls back to the wrapper, then to the toggle itself.
 *
 * @param {HTMLElement} toggle
 * @returns {HTMLElement}
 */
export function findDrawerTitleElement(toggle) {
    const named = findLeadingNameElement(toggle);
    if (named instanceof HTMLElement) {
        return named;
    }

    const wrapper = [...toggle.querySelectorAll(':scope > span')]
        .find(span => !span.matches(DRAWER_NON_TITLE_SELECTOR) && readOwnText(span).length > 0) ?? null;

    return wrapper ?? toggle;
}

/**
 * The first bold or heading element of a root, when no text outside a link or control stands before it and it is not
 * part of a link or control. A help marker `<a><b>?</b></a>`, a leading button, and a tag in the middle of a name
 * (`Name <strong>(beta)</strong>`) are not the name.
 *
 * @param {HTMLElement} root
 * @returns {HTMLElement|null}
 */
function findLeadingNameElement(root) {
    const first = [...root.querySelectorAll('b, strong, h3, h4')]
        .find(element => !isInsideNonTitle(element, root) && readOwnText(element).length > 0);
    if (!first) {
        return null;
    }

    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node && first.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING; node = texts.nextNode()) {
        if (node.nodeValue?.trim() && !isInsideNonTitle(node.parentElement, root)) {
            return null;
        }
    }

    return first;
}

/**
 * The text an element shows under its own name.
 *
 * A title often carries a help marker (an anchor wrapping a `?` glyph) or sits beside a header control that documents
 * or acts on the card rather than naming it, so links and interactive controls are left out.
 *
 * @param {HTMLElement} element
 * @returns {string}
 */
function readOwnText(element) {
    let text = '';
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        if (!isInsideNonTitle(node.parentElement, element)) {
            text += node.nodeValue ?? '';
        }
    }

    return text.replace(/\s+/g, ' ').trim();
}

/**
 * Whether an extension container holds nothing worth a row.
 *
 * `:empty` is not enough: several containers hold whitespace text nodes, and the browser's own
 * `:empty` rule in `extensions-panel.css` only catches the ones with no children at all.
 *
 * @param {HTMLElement} container
 * @returns {boolean}
 */
function isContainerEmpty(container) {
    if (container.childElementCount === 0) {
        return true;
    }
    return !/\S/.test(container.textContent ?? '')
        && container.querySelector('input, select, textarea, img, canvas, button') === null;
}

/**
 * The descriptor lookup by tab id.
 *
 * @type {Record<string, (panel: HTMLElement) => (object|null)>}
 */
export const SB_SUBPAGE_BUILDERS = Object.freeze({
    extensions: buildExtensionsSubpage,
});
