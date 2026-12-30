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

import { t } from './i18n.js';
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

const SB_SAMPLING_SUBTITLE_HTML = 'Modify model text parameters here - useful for dialing in responses! If you\'re unsure what these all mean, check out <a class="notes-link" href="https://rentry.org/samplersettings" target="_blank" rel="noopener noreferrer">Geechan\'s guide on sampling.</a>';

const SB_WORLD_INFO_SUBTITLE_HTML = 'Advanced: Modify lorebooks for character cards here. For more information, read the guide found <a class="notes-link" href="https://docs.sillytavern.app/usage/core-concepts/worldinfo/" target="_blank" rel="noopener noreferrer">here</a>.';

// `pageWidth: 'wide'` puts a page in the wide column of the settings page (a list, an editor or a grid); a page with none is a preference page.
export const SB_CHARACTER_PANEL_TABS = Object.freeze([
    {
        id: 'characters',
        label: 'Characters',
        icon: 'fa-address-book',
        tooltip: 'Open and Manage Character Cards',
        description: 'View or create character cards here for your roleplays and chats!',
        searchAliases: ['character card', 'character list', 'avatars', 'cards'],
        pageWidth: 'wide',
    },
    {
        id: 'groups',
        label: 'Groups',
        icon: 'fa-users',
        tooltip: 'Open and Manage Group Conversations',
        description: 'View or create group chats here for your roleplays and chats!',
        searchAliases: ['group chat', 'group chats', 'group members', 'muting'],
        pageWidth: 'wide',
    },
    {
        id: 'persona',
        label: 'Personas',
        icon: 'fa-face-smile',
        tooltip: 'Manage User Persona/Personality',
        description: 'Choose your user persona in your chats, or edit a persona!',
        searchAliases: ['personas', 'persona description', 'impersonate'],
        pageWidth: 'wide',
    },
    {
        id: 'editor',
        label: 'Editor',
        icon: 'fa-pen-to-square',
        tooltip: 'Edit Character Cards, Groups and Personas',
        description: 'Edit your characters, groups and personas in great detail here!',
        searchAliases: ['character editor', 'group editor', 'persona editor', 'edit card', 'first message', 'greetings'],
        pageWidth: 'wide',
    },
    {
        id: 'world-info',
        label: 'World Info',
        icon: 'fa-book-atlas',
        tooltip: 'Manage Lorebooks and World Information',
        description: SB_WORLD_INFO_SUBTITLE_HTML,
        descriptionIsHtml: true,
        searchAliases: ['lorebook', 'lorebooks', 'world info book', 'world', 'entries'],
        pageWidth: 'wide',
    },
    {
        id: 'import',
        label: 'Import',
        icon: 'fa-file-import',
        tooltip: 'Add or Import New Character Cards',
        description: 'Directly import character cards here from various sources',
        searchAliases: ['import character', 'import card', 'chub', 'png', 'add character'],
    },
]);

export const SB_CHARACTER_PANEL_DEFAULT_TAB = 'characters';

/** The switches of the Persona Settings dialog, which Search finds without loading it. All but the first are SillyTavern's inputs. */
export const SB_PERSONA_SETTINGS = Object.freeze([
    { id: 'sb_persona_chat_memory', label: 'Persona for Each Chat', subtitle: 'Open each chat with the persona you last sent a message as' },
    { id: 'persona_show_notifications', label: 'Show notifications on switching personas' },
    {
        id: 'persona_allow_multi_connections', label: 'Allow multiple persona connections per character',
        subtitle: 'When multiple personas are connected to a character, a popup will appear to select which one to use',
    },
    {
        id: 'persona_auto_lock', label: 'Auto-lock a chosen persona to the chat',
        subtitle: 'Whenever a persona is selected, it will be locked to the current chat and automatically selected when the chat is opened.',
    },
]);

/**
 * Single source of truth for the Backend (`left`) and Customize (`right`) settings shells.
 * Capability flags on each tab derive the drawer-flattening, subpage, sidebar-search, customize-copy,
 * and legacy tab-migration lookups below.
 */
export const SB_SHELLS = Object.freeze({
    left: {
        rootPanelId: 'left-nav-panel',
        hostDrawerId: 'ai-config-button',
        hostToggleSelector: '#ai-config-button > .drawer-toggle',
        hostIconSelector: '#leftNavDrawerIcon',
        proxyButtonId: 'sb-left-shell-toggle',
        proxyIcon: 'fa-bars',
        proxyLabel: 'Backend',
        title: 'Backend',
        subtitle: '',
        searchPlaceholder: 'Find connections, prompts, samplers, or agents…',
        storageKey: 'sb-left-tab',
        defaultTabId: 'connections',
        baseTab: {
            id: 'connections',
            label: 'Connections',
            icon: 'fa-plug',
            tooltip: 'Modify the API connection to the model backend',
            description: 'Configure the model backend for all AI character responses. We recommend OpenRouter if you\'re unsure.',
            searchAliases: ['API Response Configuration', 'AI Response Configuration', 'Response Config', 'Chat Completion', 'Text Completion', 'API key'],
            legacyIds: ['api'],
            keepCollapsibleDrawers: true,
        },
        customTabs: [
            {
                id: 'sampling',
                label: 'Sampling',
                icon: 'fa-wave-square',
                tooltip: 'Adjust Model Samplers and Parameters',
                description: SB_SAMPLING_SUBTITLE_HTML,
                descriptionIsHtml: true,
                searchPlaceholder: 'Search temperature, top p, repetition penalty, or backend samplers',
                searchExamples: ['temperature', 'top p', 'repetition penalty'],
            },
            {
                id: 'prompting',
                label: 'Presets',
                icon: 'fa-sliders',
                tooltip: 'Change, update, or edit presets and prompts',
                description: 'Manage presets, templates, and generation settings',
                descriptionI18n: 'Manage presets, templates, and generation settings.',
                searchPlaceholder: 'Search presets, instruct mode, markdown, or decorators',
                searchExamples: ['presets', 'instruct', 'markdown', 'decorators'],
                searchAliases: ['Prompting', 'Presets', 'Update Preset', 'Save Preset As', 'Rename Preset', 'Import Preset', 'Export Preset', 'Delete Preset', 'reasoning'],
                legacyIds: ['presets'],
            },
            {
                id: 'editor',
                label: 'Editor',
                icon: 'fa-pen-to-square',
                tooltip: 'Edit prompt content, order, and placement',
                description: 'Edit prompt content, order, and placement',
                descriptionI18n: 'Edit prompt content, order, and placement',
                searchAliases: ['Prompt Manager', 'Prompts'],
                pageWidth: 'wide',
                searchNoRows: true,
            },
            {
                id: 'context',
                label: 'Formatting',
                icon: 'fa-text-height',
                tooltip: 'Set miscellaneous formatting settings for the model backend',
                description: 'Adjust token counting, stopping strings, text cleanup, and reasoning display',
                descriptionI18n: 'Adjust token counting, stopping strings, text cleanup, and reasoning display.',
                searchPlaceholder: 'Search formatting, context templates, regex, or text replacements',
                searchExamples: ['formatting', 'context', 'advanced formatting', 'regex', 'replacement'],
                searchAliases: ['Context', 'Advanced Formatting', 'reasoning'],
                legacyIds: ['advanced-formatting'],
            },
            {
                id: 'agents',
                label: 'Agents',
                icon: 'fa-robot',
                tooltip: 'Interact with accompanying pre, post, and sidecar agents',
                description: 'Configure your in-chat agents here. They can be configured for pre-gen, post-gen, or as a side companion.',
                pageWidth: 'wide',
                searchNoRows: true,
                searchEntries: true,
            },
        ],
    },
    right: {
        rootPanelId: 'user-settings-block',
        hostDrawerId: 'user-settings-button',
        hostToggleSelector: '#user-settings-button > .drawer-toggle',
        hostIconSelector: '#user-settings-button > .drawer-toggle .drawer-icon',
        proxyButtonId: 'sb-right-shell-toggle',
        proxyIcon: 'fa-gear',
        proxyLabel: 'Customize',
        title: 'Customize',
        subtitle: 'Personalize your workspace, add/remove extensions, modify server settings, or check logs here',
        searchPlaceholder: 'Search themes, interface, messages, or extensions',
        searchExamples: ['theme', 'top bar', 'messages', 'extensions'],
        storageKey: 'sb-right-tab',
        defaultTabId: 'appearance',
        baseTab: {
            id: 'appearance',
            category: 'app',
            get label() { return t`Appearance`; },
            icon: 'fa-palette',
            get tooltip() { return this.label; },
            get description() { return t`Choose a theme, colors, fonts, and page size`; },
            searchAliases: ['colors', 'colours', 'fonts', 'UI scale'],
            legacyIds: ['settings'],
            customizeCopy: true,
        },
        customTabs: [
            {
                id: 'backgrounds',
                category: 'app',
                get label() { return t`Backgrounds & Effects`; },
                icon: 'fa-panorama',
                get tooltip() { return this.label; },
                get description() { return t`Choose a background image or video, and set motion, blur, and shadows`; },
                searchAliases: ['Appearance', 'wallpaper'],
                legacyIds: ['background'],
                customizeCopy: true,
            },
            {
                id: 'interface',
                category: 'app',
                get label() { return t`Interface`; },
                icon: 'fa-screwdriver-wrench',
                get tooltip() { return this.label; },
                get description() { return t`Adjust navigation, typing, autocomplete, and script settings`; },
                searchAliases: ['UI', 'behavior', 'stscript', 'Appearance'],
                customizeCopy: true,
            },
            {
                id: 'bars',
                category: 'app',
                get label() { return t`Bars & Panels`; },
                icon: 'fa-grip-lines',
                get tooltip() { return this.label; },
                get description() { return t`Adjust the top bar, shortcuts, the bars below the chat, panels, and notifications`; },
                searchAliases: ['Appearance', 'Interface', 'top bar'],
                customizeCopy: true,
            },
            {
                id: 'chat-style',
                category: 'chat',
                get label() { return t`Chat Style`; },
                icon: 'fa-comments',
                get tooltip() { return this.label; },
                get description() { return t`Choose how messages, avatars, and message details look`; },
                searchAliases: ['Appearance'],
                customizeCopy: true,
            },
            {
                id: 'messages',
                category: 'chat',
                get label() { return t`Messages`; },
                icon: 'fa-message',
                get tooltip() { return this.label; },
                get description() { return t`Adjust sending, chat history, message display, and sounds`; },
                searchAliases: ['chat'],
                customizeCopy: true,
            },
            {
                id: 'replies',
                category: 'chat',
                get label() { return t`Replies`; },
                icon: 'fa-reply',
                get tooltip() { return this.label; },
                get description() { return t`Adjust swipes, automatic continuation, and streaming`; },
                searchAliases: ['Messages', 'chat'],
                customizeCopy: true,
            },
            {
                id: 'characters-prompts',
                category: 'chat',
                get label() { return t`Characters & Prompts`; },
                icon: 'fa-address-card',
                get tooltip() { return this.label; },
                get description() { return t`Choose what goes into prompts and how character cards are handled`; },
                searchAliases: ['Messages', 'chat'],
                customizeCopy: true,
            },
            {
                id: 'extensions',
                category: 'system',
                drawerId: 'extensions-settings-button',
                label: 'Extensions',
                icon: 'fa-cubes',
                tooltip: 'Manage and View All Installed Extensions',
                description: 'Install, manage, and configure SillyTavern extensions here. Backwards compatibility isn\'t guaranteed, but should be applicable.',
                searchPlaceholder: 'Search themes, Quick Reply, Dialogue Colors, or Image Gen',
                searchExamples: ['themes', 'Quick Reply', 'Dialogue Colors', 'Image Gen'],
                searchAliases: ['addons', 'plugins', 'install extension', 'third party'],
                keepCollapsibleDrawers: true,
                subpage: true,
                searchNoRows: true,
                searchEntries: true,
            },
            {
                id: 'data-security',
                category: 'system',
                get label() { return t`Data`; },
                icon: 'fa-database',
                get tooltip() { return this.label; },
                get description() { return t`Manage language, account, backups, and imports`; },
                searchAliases: ['Data & Security', 'backup', 'restore', 'data path'],
                customizeCopy: true,
            },
            {
                id: 'thumbnails',
                category: 'system',
                get label() { return t`Thumbnails`; },
                icon: 'fa-images',
                get tooltip() { return this.label; },
                get description() { return t`Set image sizes and quality for desktop and mobile`; },
                searchAliases: ['Data & Security'],
                customizeCopy: true,
            },
            {
                id: 'server',
                category: 'system',
                get label() { return t`Server`; },
                icon: 'fa-server',
                get tooltip() { return this.label; },
                get description() { return t`Check server status, install updates, and edit config.yaml`; },
                searchAliases: ['Data & Security'],
                customizeCopy: true,
            },
            {
                id: 'logs',
                category: 'system',
                label: 'Logs',
                icon: 'fa-terminal',
                tooltip: 'View and Gather SillyBunny\'s Backend Logs',
                description: 'View SillyBunny logs for advanced troubleshooting or bug reporting',
                searchPlaceholder: 'Search error, warning, npm, bun, or extension logs',
                searchExamples: ['error', 'warning', 'npm', 'bun'],
                searchAliases: ['console', 'console logs', 'errors', 'troubleshooting'],
                legacyIds: ['console-logs'],
                customizeCopy: true,
            },
        ],
    },
});

const allShellTabs = Object.values(SB_SHELLS).flatMap(shell => [
    shell.baseTab,
    ...shell.customTabs,
]);

const SB_TAB_MIGRATIONS = Object.freeze(Object.fromEntries(
    Object.entries(SB_SHELLS).map(([shellKey, shell]) => {
        const tabs = [shell.baseTab, ...shell.customTabs];
        const map = new Map();
        for (const tab of tabs) {
            for (const legacyId of tab.legacyIds ?? []) {
                map.set(legacyId, tab.id);
            }
        }
        return [shellKey, map];
    }),
));

/**
 * Maps saved tab IDs from older layouts onto their current tab IDs within the same shell.
 * @param {string} shellKey
 * @param {string|null|undefined} tabId
 * @returns {string|null|undefined}
 */
export function migrateTabId(shellKey, tabId) {
    return SB_TAB_MIGRATIONS[shellKey]?.get(tabId) ?? tabId;
}

/**
 * Tabs whose collapsible drawers stay under upstream/extension control rather than flattening.
 * @type {ReadonlySet<string>}
 */
export const SB_COLLAPSIBLE_DRAWER_TAB_IDS = Object.freeze(new Set(
    allShellTabs.filter(tab => tab.keepCollapsibleDrawers).map(tab => tab.id),
));

/**
 * Tabs presented as a sliding list/detail stack rather than whole-panel presentation passes.
 * @type {ReadonlySet<string>}
 */
export const SB_SUBPAGE_TAB_IDS = Object.freeze(new Set(
    allShellTabs.filter(tab => tab.subpage).map(tab => tab.id),
));

/**
 * Tabs whose sidebar search skips DOM row indexing because they are dashboards or subpage stacks.
 * @type {ReadonlySet<string>}
 */
export const SB_SEARCH_NO_ROW_TABS = Object.freeze(new Set(
    allShellTabs.filter(tab => tab.searchNoRows).map(tab => tab.id),
));

/**
 * Tabs whose sidebar search pulls named entries from universal search instead of DOM rows.
 * @type {ReadonlySet<string>}
 */
export const SB_SEARCH_ENTRY_TABS = Object.freeze(new Set(
    allShellTabs.filter(tab => tab.searchEntries).map(tab => tab.id),
));

/**
 * Customize tabs whose sections receive Customize heading/description normalization rules.
 * @type {ReadonlySet<string>}
 */
export const SB_CUSTOMIZE_TABS = Object.freeze(new Set(
    allShellTabs.filter(tab => tab.customizeCopy).map(tab => tab.id),
));

export const SB_DRAWER_ROUTES = Object.freeze({
    'user-settings-button': { shell: 'right', tab: 'appearance' },
    'sys-settings-button': { shell: 'left', tab: 'connections' },
    'advanced-formatting-button': { shell: 'left', tab: 'context' },
    'WI-SP-button': { shell: 'characters', tab: 'world-info' },
    'extensions-settings-button': { shell: 'right', tab: 'extensions' },
    'persona-management-button': { shell: 'characters', tab: 'persona' },
    'backgrounds-button': { shell: 'right', tab: 'backgrounds' },
});

export const SB_PANEL_STYLESHEETS = Object.freeze({
    'left:editor': [
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
        { href: 'css/sillybunny-character-editor.css?v=af11d207f5', id: 'deferred-editor-chrome-css' },
        { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' },
        { href: 'css/sillybunny-prompt-editor.css?v=066992967b', id: 'deferred-prompt-editor-css' },
    ],
    // SillyBunny: Presets builds the Edit Prompts button row, which the editor shell sheet styles. NovelAI's Logit Bias entries are entity rows, which the entity list sheet styles.
    'left:prompting': [
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
        { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' },
    ],
    'characters:world-info': [
        { href: 'css/world-info.css?v=640a6e097b', id: 'deferred-world-info-css' },
        // SillyBunny: the rebuilt World Info shell stays deferred like the Prompt Editor.
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
        { href: 'css/sillybunny-character-editor.css?v=af11d207f5', id: 'deferred-editor-chrome-css' },
        { href: 'css/sillybunny-world-info-editor.css?v=27d1befb63', id: 'deferred-world-info-editor-css' },
    ],
    'characters:persona': [
        { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' },
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
        { href: 'css/sillybunny-character-editor.css?v=af11d207f5', id: 'deferred-editor-chrome-css' },
        { href: 'css/sillybunny-character-list.css?v=4c76e529d9', id: 'deferred-character-list-css' },
    ],
    'characters:persona-editor': [
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
        { href: 'css/sillybunny-character-editor.css?v=af11d207f5', id: 'deferred-editor-chrome-css' },
        { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' },
        { href: 'css/sillybunny-persona-editor.css?v=3c7b70a0a4', id: 'deferred-persona-editor-css' },
        { href: 'css/sillybunny-persona-detail.css?v=b098693f06', id: 'deferred-persona-detail-css' },
    ],
    // SillyBunny: the quick switcher, which opens over any page. The editor shell sheet styles its search field and status page.
    switcher: [
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
        { href: 'css/sillybunny-switcher.css?v=0ea75518f4', id: 'deferred-switcher-css' },
    ],
    'notification-centre': [
        { href: 'css/sillybunny-notification-centre.css?v=6bb93c2c96', id: 'deferred-notification-centre-css' },
    ],
    'characters:characters': [
        // SillyBunny: the shared list and its selection UI stay deferred until the mount gate resolves.
        { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' },
        { href: 'css/sillybunny-character-editor.css?v=af11d207f5', id: 'deferred-editor-chrome-css' },
        { href: 'css/sillybunny-character-list.css?v=4c76e529d9', id: 'deferred-character-list-css' },
    ],
    'characters:groups': [
        // SillyBunny: Characters and Groups use the same deferred selection UI.
        { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' },
        { href: 'css/sillybunny-character-editor.css?v=af11d207f5', id: 'deferred-editor-chrome-css' },
        { href: 'css/sillybunny-character-list.css?v=4c76e529d9', id: 'deferred-character-list-css' },
    ],
    'characters:import': [
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
        { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' },
        { href: 'css/sillybunny-character-import.css?v=97365eb06e', id: 'deferred-character-import-css' },
    ],
    'left:context': [
        { href: 'css/macros.css?v=3f024fdb1e', id: 'deferred-macros-css' },
    ],
    // SillyBunny: the Extensions list builds button, entry and activatable rows, which the editor shell sheet styles. The Regex page lists its scripts as entity rows.
    'right:extensions': [
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
        { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' },
        { href: 'css/extensions-panel.css?v=ecd6f00167', id: 'deferred-extensions-panel-css' },
    ],
    ...Object.fromEntries([...SB_CUSTOMIZE_TABS].filter(id => id !== 'logs').map(id => [`right:${id}`, [
        { href: 'css/sillybunny-editor-shell.css?v=9409f7cb5c', id: 'deferred-editor-shell-css' },
    ]])),
});
