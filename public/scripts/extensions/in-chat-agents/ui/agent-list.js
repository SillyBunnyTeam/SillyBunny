import { createListEditor, loadListEditorStyles } from '../../../sillybunny-editor/list-shell.js';
import { createEntityRow } from '../../../sillybunny-editor/entity-row.js';
import { reconcileRows, rowEntry, bindListKeyboard, bindSortable } from '../../../sillybunny-editor/list-rows.js';
import { createListHeader, foldedHeaderItems, watchHeaderButton } from '../../../sillybunny-editor/list-header.js';
import { createListSearch } from '../../../sillybunny-editor/list-search.js';
import { createSearchEntry } from '../../../sillybunny-editor/search-entry.js';
import { createStatusPage } from '../../../sillybunny-editor/status-page.js';
import { createBanner } from '../../../sillybunny-editor/banner.js';
import { createSelectionMode } from '../../../sillybunny-editor/selection-mode.js';
import { registerEditorNavigation, confirmEditorLeave } from '../../../sillybunny-editor/navigation.js';
import { objectNavigation } from '../../../sillybunny-editor/object-navigation.js';
import { closePicker, isPickerOpen, openPicker } from '../../../sillybunny-editor/picker.js';
import { confirmDestructiveAction } from '../../../sillybunny-delete-confirm.js';
import { openActionMenu, closeActionMenu, isActionMenuOpen } from '../../../sillybunny-action-menu.js';
import { getTokenCountAsync, getTokenizerModel } from '../../../tokenizers.js';
import { accountStorage } from '../../../util/AccountStorage.js';
import { t, translate } from '../../../i18n.js';
import { reportFailure } from '../../../sillybunny-request-errors.js';
import { reorderMenuItems } from '../../../sillybunny-editor/reorder-menu.js';
import { agentMovePosition, buildAgentListModel, buildAgentTemplatePickerModel, getAgentRowMenuItems, moveAgentWithinSubheading, getAgentSelectionKeys, getAgentSelectionKey } from './agent-list-model.js';
import { mountAgentSettings } from './settings-page.js';
import { mountCompanionsPage } from './companions-page.js';
import { mountAgentGroups } from './groups-page.js';
import { mountAgentDetail } from './agent-editor.js';
import { agentDestructiveActionCopy, agentFailure, bulkAgentFailure, pageFailure } from './agent-labels.js';

const ONLY_ON_KEY = 'ica--agent-list-only-on';
// SillyBunny: the rows are shared entity rows. Their sheet is a panel sheet, which the idle activation skips and which only a panel that needs it loads.
const ENTITY_LIST_STYLESHEET = { href: 'css/sillybunny-entity-list.css?v=761857ee46', id: 'deferred-entity-list-css' };

const AGENT_EDITOR_STYLESHEETS = [
    'css/sillybunny-persona-detail.css?v=0e8f153a15',
    'css/sillybunny-prompt-editor.css?v=3eefefab7a',
    'scripts/extensions/in-chat-agents/ui/agent-editor.css',
];

let adapter = null;
const mounts = new WeakMap();
const controllers = new Set();
let pendingDraft = null;

const activePanel = () => [...controllers].find(controller => controller.isVisible()) ?? [...controllers][0];

async function revealAgentsTab() {
    // Activating the tab draws the whole list. When its page already shows, that work only delays the first frame of the slide after it.
    if (activePanel()?.isShown()) return;
    await globalThis.SillyBunnyShell.openTab('left', 'agents');
    // The shell API opens the mobile category list; activating its tab reveals the content pane.
    document.querySelector('[data-sb-settings-tab="agents"]')?.click();
}

objectNavigation.register(
    'agent-editor',
    {
        exists: key => key === 'new-agent' || adapter?.getEntries().some(entry => entry.key === key),
        async open(target, { isCurrent }) {
            await revealAgentsTab();
            if (!isCurrent()) return false;
            return Boolean(await activePanel()?.openAgent(target.id, { isCurrent }));
        },
        captureState: () => activePanel()?.captureState(),
        current: () => ({
            kind: 'agent-editor',
            id: activePanel()?.currentKey(),
        }),
    },
);
objectNavigation.register(
    'agent-list',
    {
        async open(_target, {
            restore,
            isCurrent,
        }) {
            await revealAgentsTab();
            if (!isCurrent()) return false;
            const panel = activePanel();
            if (!panel) return false;
            await panel.closeDetail();
            panel.restoreState(restore);
            return isCurrent();
        },
        captureState: () => activePanel()?.captureState(),
    },
);

export async function openAgentDetail({
    entry = null,
    draft = null,
    autoOpenCompanionMaker = false,
    origin = 'agent-list',
} = {}) {
    pendingDraft = draft ? {
        agent: structuredClone(draft),
        maker: autoOpenCompanionMaker,
    } : null;
    return objectNavigation.navigate({
        kind: 'agent-editor',
        id: entry?.key ?? 'new-agent',
    }, { from: { kind: origin } });
}

export const closeAgentDetail = () => activePanel()?.closeDetail();

export const openCompanionsOverview = () => objectNavigation.navigate({ kind: 'companion-dashboard' }, { from: { kind: 'agent-list' } });

objectNavigation.register('companion-dashboard', {
    async open(_target, { restore, isCurrent }) {
        await revealAgentsTab();
        if (!isCurrent()) return false;
        const panel = activePanel();
        if (!panel || !await panel.openPage('companions')) return false;
        panel.restorePageState(restore);
        return isCurrent();
    },
    captureState: () => activePanel()?.capturePageState(),
});

export function registerAgentsPanelAdapter(value) {
    adapter = value;
    for (const controller of controllers) controller.connect();
}

export function refreshAgentsPanels() {
    for (const controller of controllers) controller.refresh();
}

const element = (tag, className = '', text = '') => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
};

function switchControl(label, checked, onChange) {
    const input = element('input', 'sb-switch');
    input.type = 'checkbox';
    input.checked = checked;
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-label', label);
    input.title = label;
    input.addEventListener('change', () => onChange(input.checked));
    return input;
}

function switchTarget(control) {
    const target = element('label', 'ica-agent-switch-target');
    target.append(control);
    target.addEventListener('click', event => event.stopPropagation());
    return target;
}

function menuLabel(item) {
    switch (item.id) {
        case 'pin': return t`Pin to Top`;
        case 'unpin': return t`Unpin`;
        case 'preview-prompt': return t`Preview Prompt in Context`;
        case 'preview-feedback': return t`Preview Feedback`;
        case 'run-last': return t`Run on Last Message`;
        case 'apply-last': return t`Apply to Last Reply`;
        case 'apply-target': return t`Apply To…`;
        case 'convert-companion': return t`Convert to Companion`;
        case 'convert-inline': return t`Convert to Inline`;
        case 'duplicate': return t`Duplicate`;
        case 'update': return t`Update to v${item.version}`;
        case 'export': return t`Export…`;
        case 'restore-default': return t`Restore Default…`;
        case 'delete': return t`Delete…`;
        default: throw new Error(`Unknown agent action: ${item.id}`);
    }
}

const ROW_MENU_GLYPHS = {
    pin: 'thumbtack', unpin: 'thumbtack',
    'preview-prompt': 'file-lines', 'preview-feedback': 'file-lines', 'run-last': 'play',
    'apply-last': 'paper-plane', 'apply-target': 'bullseye',
    'convert-companion': 'right-left', 'convert-inline': 'right-left', duplicate: 'clone', update: 'arrows-rotate',
    export: 'file-export', 'restore-default': 'rotate-left', delete: 'trash',
};

export function mountAgentsPanel(column) {
    if (mounts.has(column)) return mounts.get(column);
    let shell;
    let model;
    let pageController;
    let returnFocusKey = null;
    let selection;
    let bulkBusy = false;
    let destroyed = false;
    let dirtyWhileHidden = false;
    let frame = 0;
    let resolveReady;
    const ready = new Promise(resolve => {
        resolveReady = resolve;
    });
    const groups = new Map();
    const entities = new WeakMap();
    const busyKeys = new Set();
    const counts = new Map();
    const requests = new Set();
    let tokenizer = '';
    let activeTokenKeys = new Set();
    const filters = { categories: [], onlyOn: accountStorage.getItem(ONLY_ON_KEY) === 'true' };
    const filtersActive = () => filters.onlyOn || filters.categories.length > 0;
    const list = element('div', 'ica-agents-list');
    const body = element('div', 'ica-agents-body');
    const searchField = element('div', 'ica-agents-search');
    searchField.hidden = true;
    const searchEntry = createSearchEntry({
        variant: 'bar',
        className: 'ica-agents-search-field',
        inputClassName: 'ica-agents-search-input',
        placeholder: t`Search Agents…`,
        label: t`Search Agents`,
        clearLabel: t`Clear Entry`,
        clearOnEscape: false,
    });
    const input = searchEntry.input;
    /** @param {string} title What the user reads when it fails. */
    const run = (title, operation) => Promise.resolve().then(operation).catch(error => reportFailure(title, error));
    /** Draws the list after a change that is saved, so that a failure of the drawing does not read as one of the change. */
    const redraw = () => {
        try {
            refresh();
        } catch (error) {
            console.error('[InChatAgents] The list of agents could not be drawn:', error);
        }
    };
    const refreshSoon = () => {
        if (destroyed) return;
        if (!controller.isVisible()) {
            dirtyWhileHidden = true;
            return;
        }
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0; refresh();
        });
    };
    // Agents owns three popup implementations; dismiss competitors before opening, not on later focusout.
    const preparePopup = trigger => {
        closePicker({ animate: false, restoreFocus: false });
        if (!isActionMenuOpen(trigger)) closeActionMenu({ animate: false, restoreFocus: false });
    };
    const showMenu = (trigger, sections, title, how = {}) => {
        if (isPickerOpen(trigger)) {
            closePicker({ animate: false, restoreFocus: true });
            return;
        }
        preparePopup(trigger);
        openActionMenu({ trigger, sections, title, ...how });
    };
    const header = createListHeader({
        title: t`Agents`, actions: [
            { id: 'stop', label: t`Stop`, icon: 'stop', onActivate: () => run(t`The agents could not be stopped`, () => adapter.stop()) },
            { id: 'search', label: t`Search Agents`, icon: 'magnifying-glass', toggle: true, onActivate: () => search.toggle() },
            {
                id: 'add', label: t`Add Agent`, icon: 'plus', menu: true, onActivate: trigger => showMenu(trigger, [{
                    items: [
                        { label: t`New Agent`, icon: 'fa-solid fa-plus', onSelect: () => run(pageFailure(t`New Agent`), () => adapter.openEditor()) },
                        { label: t`New Companion`, icon: 'fa-solid fa-user-plus', onSelect: () => run(pageFailure(t`New Companion`), () => adapter.newCompanion(false)) },
                        { label: t`New Agent From Template…`, icon: 'fa-solid fa-folder-open', onSelect: () => openTemplates(false) },
                        { label: t`New Companion From Template…`, icon: 'fa-solid fa-folder-open', onSelect: () => openTemplates(true) },
                        { label: t`AI Maker…`, icon: 'fa-solid fa-wand-magic-sparkles', onSelect: () => run(pageFailure(t`AI Maker`), () => adapter.newCompanion(true)) },
                        { label: t`Import…`, icon: 'fa-solid fa-file-import', onSelect: () => adapter.importFile.click() },
                    ],
                }], t`Add Agent`),
            },
            { id: 'filter', label: t`Filter Agents`, icon: 'filter', className: 'ica-agents-filter', menu: true, toggle: true, onActivate: openFilterMenu },
            {
                id: 'more', label: t`Agents Menu`, icon: 'ellipsis-vertical', menu: true, onActivate: trigger => {
                    const state = adapter.state();
                    const count = state.updates;
                    showMenu(trigger, [{
                        items: [
                            ...foldedHeaderItems(filterButton, trigger, openFilterMenu),
                            { label: t`Settings`, icon: 'fa-solid fa-gear', onSelect: () => run(pageFailure(t`Settings`), () => openPage('settings')) },
                            { label: t`Companions Overview`, icon: 'fa-solid fa-comments', onSelect: () => run(pageFailure(t`Companions Overview`), openCompanionsOverview) },
                            { label: t`Agent Groups`, icon: 'fa-solid fa-layer-group', onSelect: () => run(pageFailure(t`Agent Groups`), () => openPage('groups')) },
                        ],
                    }, {
                        items: [
                            { label: t`Select`, icon: 'fa-solid fa-list-check', onSelect: () => selection.enter(null, trigger) },
                            ...(count ? [{ label: t`Update All (${count})…`, icon: 'fa-solid fa-arrows-rotate', onSelect: () => run(t`Not all agents could be updated`, adapter.updateAll) }] : []),
                            { label: t`Fix Trackers`, icon: 'fa-solid fa-screwdriver-wrench', disabled: state.running || state.fixRunning, onSelect: () => run(t`Fix Trackers could not finish`, adapter.fixTrackers) },
                            { label: t`Convert Trackers to Companions…`, icon: 'fa-solid fa-right-left', onSelect: () => run(bulkAgentFailure('convert-companion'), adapter.convertTrackers) },
                            { label: t`Export All…`, icon: 'fa-solid fa-file-export', onSelect: adapter.exportAll },
                        ],
                    }], t`Agents Menu`);
                },
            },
        ],
    });
    const setGlobalEnabled = enabled => run(agentFailure(enabled ? 'on' : 'off', t`Agents`), async () => {
        await adapter.setGlobalEnabled(enabled); redraw();
    });
    const globalSwitch = switchControl(t`Agents On`, false, setGlobalEnabled);
    const globalTarget = switchTarget(globalSwitch);
    header.element.insertBefore(globalTarget, header.button('stop'));
    const banner = createBanner({
        title: t`Agents are off`, actionLabel: t`Turn On`, onActivate: () => setGlobalEnabled(true),
    });
    function filterSections() {
        return [{
            items: [
                {
                    label: t`Only Agents That Are On`, kind: 'check', checked: filters.onlyOn, onSelect: () => {
                        filters.onlyOn = !filters.onlyOn;
                        accountStorage.setItem(ONLY_ON_KEY, String(filters.onlyOn));
                        if (filtersActive()) search.open({ focus: false, animate: false });
                        refresh();
                    },
                },
            ],
        }, {
            items: Object.entries(adapter.categories).map(([key, value]) => ({
                label: translate(value.label), kind: 'check', checked: filters.categories.includes(key), onSelect: () => {
                    filters.categories = filters.categories.includes(key) ? filters.categories.filter(category => category !== key) : [...filters.categories, key];
                    if (filtersActive()) search.open({ focus: false, animate: false });
                    refresh();
                },
            })),
        }];
    }
    function openFilterMenu(trigger) {
        showMenu(trigger, filterSections(), t`Filter Agents`);
    }
    const filterButton = header.button('filter');
    const stopFit = watchHeaderButton({
        bar: header.element, button: filterButton, title: header.element.querySelector('.sb-list-header__title'), menu: header.button('more'),
        controls: [header.button('search'), globalTarget, header.button('stop'), header.button('add'), header.button('more')],
    });
    searchField.append(searchEntry.element);
    const search = createListSearch({
        field: searchField, input, trigger: header.button('search'), scope: list, scroller: body, onChange: refreshSoon, closeEmptyOnBlur: true,
        filters: {
            active: filtersActive,
            reset() {
                filters.onlyOn = false;
                filters.categories = [];
                accountStorage.setItem(ONLY_ON_KEY, 'false');
                // The search ends on a press outside it, in the capture phase of the click. A redraw now would put the header's switch back
                // to its saved state after the click has toggled it, and the click would be lost.
                refreshSoon();
            },
        },
    });
    // The only-on filter is saved, so it can be on when the list is built: the bar opens to show it.
    if (filtersActive()) search.open({ focus: false, animate: false });

    function openTemplates(companionTemplates) {
        preparePopup(null);
        closeActionMenu({ animate: false, restoreFocus: false });
        const categories = Object.fromEntries(Object.entries(adapter.categories).map(([key, value]) => [key, { ...value, label: translate(value.label) }]));
        const subcategories = Object.fromEntries(Object.entries(adapter.subcategories).map(([key, value]) => [key, { ...value, label: translate(value.label) }]));
        const items = buildAgentTemplatePickerModel({ entries: adapter.getEntries(), categories, subcategories, companionTemplates });
        openPicker({
            trigger: header.button('add'),
            title: companionTemplates ? t`New Companion From Template` : t`New Agent From Template`,
            searchLabel: t`Search Templates`,
            searchPlaceholder: t`Search templates`,
            items: items.map(item => ({
                value: item.id, label: item.label, group: item.group,
                subtitle: item.added ? (item.description ? t`Added · ${item.description}` : t`Added`) : item.description,
            })),
            onSelect: (id) => {
                const { entry, label } = items.find(item => item.id === id);
                return run(agentFailure('open', label), () => adapter.openEditor(entry));
            },
            onClose: () => header.button('add').setAttribute('aria-haspopup', 'menu'),
        });
    }
    const selectionHeader = element('div', 'ica-agents-selection-header');
    const actionBar = element('div', 'ica-agents-selection-actions');

    function updateSelectionActions() {
        if (!selection?.isActive) return;
        header.element.hidden = true;
        const saved = adapter.getEntries().filter(entry => entry.kind === 'agent' && selection.selectedKeys.includes(entry.key));
        actionBar.querySelector('[data-action-id="delete"]').disabled = bulkBusy || saved.length === 0;
        for (const button of actionBar.querySelectorAll('button')) {
            if (bulkBusy) button.disabled = true;
        }
        let more = actionBar.querySelector('.ica-agents-selection-more');
        if (!more) {
            more = element('button', 'menu_button sb-selection-action ica-agents-selection-more');
            more.type = 'button';
            more.title = t`Selection Menu`;
            more.setAttribute('aria-label', t`Selection Menu`);
            more.setAttribute('aria-haspopup', 'menu');
            more.setAttribute('aria-expanded', 'false');
            more.append(element('i', 'fa-solid fa-ellipsis-vertical'));
            more.addEventListener('click', () => showMenu(more, [{
                items: [
                    { label: t`Run on Companion Outputs`, icon: 'fa-solid fa-share-nodes', onSelect: () => runBulk('companion-outputs') },
                    { label: t`Role: System`, icon: 'fa-solid fa-gear', onSelect: () => runBulk('role-system') },
                    { label: t`Role: User`, icon: 'fa-solid fa-user', onSelect: () => runBulk('role-user') },
                    { label: t`Convert to Companion`, icon: 'fa-solid fa-right-left', onSelect: () => runBulk('convert-companion') },
                    { label: t`Save as Group…`, icon: 'fa-solid fa-layer-group', onSelect: () => runBulk('group') },
                ],
            }], t`Selection Menu`));
            actionBar.append(more);
        }
        more.disabled = bulkBusy || selection.count === 0;
    }

    const runBulk = action => run(bulkAgentFailure(action), () => bulkAction(action));

    async function bulkAction(action) {
        if (bulkBusy || !selection.count) return;
        const keys = selection.selectedKeys;
        if (action === 'delete') {
            const count = adapter.getEntries().filter(entry => entry.kind === 'agent' && keys.includes(entry.key)).length;
            const text = count === 1 ? t`Delete this agent? This cannot be undone.` : t`Delete ${count} agents? This cannot be undone.`;
            const confirmLabel = count === 1 ? t`Delete Saved Agent` : t`Delete ${count} Saved Agents`;
            if (!count || !await confirmDestructiveAction({ text, confirmLabel })) return;
        }
        bulkBusy = true;
        updateSelectionActions();
        try {
            if (action === 'group') await adapter.createGroup(keys);
            else if (action === 'properties') await adapter.editProperties(keys);
            else await adapter.bulk(keys, action);
        } finally {
            bulkBusy = false;
            redraw();
            selection.decorate({ prune: action === 'delete' });
            updateSelectionActions();
        }
    }

    function focusRow(key, controlSelector = '') {
        requestAnimationFrame(() => {
            const row = body.querySelector(`[data-sb-list-key="${CSS.escape(key)}"]`);
            (controlSelector ? row?.querySelector(controlSelector) : row)?.focus({ preventScroll: true });
        });
    }

    async function mutate(row, operation) {
        const { entry, key } = rowEntry(row);
        if (busyKeys.has(entry.key)) return;
        const focusedSwitch = row.contains(document.activeElement) && document.activeElement.matches('input[role="switch"]');
        busyKeys.add(entry.key);
        refresh();
        try {
            await operation(entry);
            redraw();
            if (!pageController?.root?.contains(document.activeElement)) focusRow(key, focusedSwitch ? 'input[role="switch"]' : '');
        } finally {
            busyKeys.delete(entry.key); redraw();
        }
    }

    async function reorder(key, values) {
        const result = moveAgentWithinSubheading(model, { key, ...values });
        if (!result) return null;
        await adapter.reorder(result.orderedKeys.map(key => key.slice(6)));
        redraw();
        return result;
    }

    const move = (key, values) => run(t`The new agent order could not be saved`, async () => {
        const focusedGrip = document.activeElement?.matches('.ica-agent-grip');
        const result = await reorder(key, values);
        if (result) focusRow(result.focusKey, focusedGrip ? '.ica-agent-grip' : '');
    });

    function moveItems(current) {
        const position = agentMovePosition(model, current.key);
        if (!position) return [];
        return reorderMenuItems({
            ...position,
            name: current.entry.agent.name,
            move: async to => Boolean(await reorder(current.key, { direction: to > position.index ? 1 : -1 })),
            onError: error => reportFailure(t`The new agent order could not be saved`, error),
            focus: () => body.querySelector(`[data-sb-list-key="${CSS.escape(current.key)}"]`),
        });
    }

    function openRowMenu(row, trigger, how = {}) {
        const current = rowEntry(row);
        const select = selection.menuItem(row);
        const sections = [...(select ? [{ items: [select] }] : []), ...['organise', 'run', 'manage', 'destructive'].map(section => ({
            items: [
                ...getAgentRowMenuItems(current.entry, { model, rowKey: current.key }).filter(item => item.section === section && !item.id.startsWith('move-')).map(item => ({
                    label: menuLabel(item), icon: `fa-solid fa-${ROW_MENU_GLYPHS[item.id]}`, danger: item.danger, onSelect: () => run(agentFailure(item.id, current.entry.agent.name), async () => {
                        if (item.danger && !await confirmDestructiveAction(agentDestructiveActionCopy(item.id))) return;
                        await mutate(row, entry => adapter.perform(entry, item.id));
                    }),
                })),
                ...(section === 'organise' ? moveItems(current) : []),
            ],
        }))];
        showMenu(trigger, sections, current.entry.agent.name, how);
    }

    function makeRow(value) {
        const control = switchControl(t`Turn On Agent`, value.enabled, checked => run(agentFailure(checked ? 'on' : 'off', rowEntry(entity.row).entry.agent.name), () => mutate(entity.row, entry => adapter.setEnabled(entry, checked))));
        const more = element('button', 'ds-entity-row__button menu_button');
        more.type = 'button';
        more.title = t`Agent Menu`;
        more.setAttribute('aria-label', t`Agent Menu`);
        more.setAttribute('aria-haspopup', 'menu');
        more.setAttribute('aria-expanded', 'false');
        more.append(element('i', 'fa-solid fa-ellipsis-vertical'));
        more.addEventListener('click', () => openRowMenu(entity.row, more));
        const glyph = element('i', `fa-solid ${adapter.categories[value.entry.agent.category].icon}`);
        glyph.setAttribute('aria-hidden', 'true');
        const entity = createEntityRow({
            key: value.key, label: value.entry.agent.name, avatar: glyph,
            grip: true, suffix: [switchTarget(control), more], activation: 'activate',
            compatClasses: { row: ['ica-agent-row'] },
        });
        entities.set(entity.row, { entity, control });
        if (value.pinnedCopy) {
            entity.slots.grip.classList.add('ica-agent-grip-placeholder');
            entity.slots.grip.replaceChildren();
        } else {
            const grip = entity.slots.grip;
            grip.classList.add('ica-agent-grip');
            grip.removeAttribute('aria-hidden');
            grip.setAttribute('role', 'button');
            grip.tabIndex = 0;
            grip.title = t`Reorder Agent`;
            grip.setAttribute('aria-label', t`Reorder Agent`);
            grip.addEventListener('keydown', event => {
                if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                void move(rowEntry(entity.row).key, { direction: event.key === 'ArrowUp' ? -1 : 1 });
            });
        }
        return entity.row;
    }

    function tokenCount(prompt) {
        const key = `${tokenizer}:${prompt}`;
        if (counts.has(key)) return counts.get(key);
        if (!requests.has(key)) {
            requests.add(key);
            const remember = count => {
                if (activeTokenKeys.has(key)) counts.set(key, count);
            };
            getTokenCountAsync(prompt, 0).then(remember, () => remember('—')).finally(() => {
                requests.delete(key);
                if (activeTokenKeys.has(key)) refreshSoon();
            });
        }
        return '—';
    }

    function refresh({ force = false } = {}) {
        if (!shell || !adapter || destroyed) return;
        if (!force && !controller.isVisible()) {
            dirtyWhileHidden = true;
            return;
        }
        if (shell.isNavigating || shell.pointerActive) {
            shell.deferRefresh(); return;
        }
        dirtyWhileHidden = false;
        const state = adapter.state();
        if (['settings', 'companions', 'groups'].includes(shell.selectedKey)) pageController?.refresh?.();
        const entries = adapter.getEntries();
        const categories = Object.fromEntries(Object.entries(adapter.categories).map(([key, value]) => [key, { ...value, label: translate(value.label) }]));
        tokenizer = getTokenizerModel();
        activeTokenKeys = new Set(entries.map(entry => `${tokenizer}:${entry.agent.prompt || ''}`));
        for (const key of counts.keys()) {
            if (!activeTokenKeys.has(key)) counts.delete(key);
        }
        model = buildAgentListModel({ entries, categories, enabledKeys: state.enabledKeys, search: input.value, filters, tokenCount });
        filterButton.setAttribute('aria-pressed', String(filtersActive()));
        const on = model.onCount;
        const tokens = model.onTokens ?? '—';
        header.setSubtitle(t`${on} on · ${tokens} tokens`);
        globalSwitch.checked = state.enabled;
        header.button('stop').hidden = !state.running;
        banner.setRevealed(!state.enabled);
        const titles = { pinned: t`Pinned`, pre: t`Before Reply`, both: t`Before and After Reply`, post: t`After Reply`, companion: t`Companions` };
        const present = new Set();
        let cursor = body.firstElementChild;
        for (const section of model.sections) {
            for (const group of section.groups) {
                const key = `${section.key}:${group.key}`;
                present.add(key);
                let cached = groups.get(key);
                if (!cached) {
                    const root = element('section', 'ica-agents-group');
                    const stage = element('h3', 'ds-pref-group-heading ica-agents-stage', titles[section.key]);
                    const heading = element('h4', 'ica-agents-category', group.label);
                    const box = element('div', 'ica-agents-box');
                    box.setAttribute('role', 'list');
                    root.append(stage, heading, box);
                    cached = { root, stage, box, rows: new Map(), sortable: null };
                    groups.set(key, cached);
                }
                cached.stage.hidden = group !== section.groups[0];
                if (cached.root === cursor) cursor = cursor.nextElementSibling;
                else if (cached.root.nextElementSibling !== cursor || cached.root.parentElement !== body) body.insertBefore(cached.root, cursor);
                reconcileRows({
                    container: cached.box, cache: cached.rows, entries: group.rows, key: row => row.key, signature: row => row.key, create: makeRow,
                    update: (row, value) => {
                        const { entity, control } = entities.get(row);
                        const agent = value.entry.agent;
                        const badges = [];
                        if (value.entry.template && Number(value.entry.template.version) > Number(agent.version)) badges.push(element('span', 'ica-agent-update', t`Update available`));
                        const tokens = tokenCount(agent.prompt || '');
                        const description = agent.description || String(agent.prompt || '').slice(0, 80).replace(/\n/g, ' ') + (agent.prompt?.length > 80 ? '…' : '');
                        badges.push(element('span', 'ica-agent-token', String(tokens)));
                        entity.update({
                            label: agent.name, subtitle: description, badges,
                            attributes: { 'data-saved': 'true', 'data-agent-id': agent.id, 'aria-description': t`${description} · ${tokens} tokens` },
                        });
                        row.classList.toggle('is-selected', shell.isOpen && value.selectionKey === pageController?.getState?.().key);
                        control.checked = value.enabled;
                        control.disabled = busyKeys.has(value.selectionKey);
                        control.setAttribute('aria-label', t`Turn On ${agent.name}`);
                        control.title = t`Turn On ${agent.name}`;
                        if (row.querySelector('.ica-agent-grip')) entity.slots.grip.setAttribute('aria-disabled', String(model.filtered || selection?.isActive));
                    },
                });
                if (section.key !== 'pinned') cached.sortable = bindSortable(cached.box, {
                    handle: '.ica-agent-grip', items: '> .ica-agent-row[data-saved="true"]', disabled: model.filtered || selection?.isActive,
                    touch: () => matchMedia('(pointer: coarse)').matches,
                    update: (_event, ui) => void move(ui.item[0].dataset.sbListKey, { orderedKeys: [...cached.box.children].filter(row => row.dataset.saved === 'true').map(row => row.dataset.sbListKey) }),
                });
            }
        }
        for (const [key, cached] of groups) {
            if (present.has(key)) continue;
            cached.sortable?.destroy();
            cached.root.remove();
            groups.delete(key);
        }
        let empty = body.querySelector(':scope > .sb-status-page');
        const emptyState = model.savedCount ? 'no-results' : 'no-agents';
        if (empty && empty.dataset.emptyState !== emptyState) {
            empty.remove(); empty = null;
        }
        if (model.visibleKeys.length) empty?.remove();
        else if (!empty) {
            empty = createStatusPage({
                state: model.savedCount ? 'no-results' : 'empty',
                icon: model.savedCount ? 'magnifying-glass' : 'puzzle-piece',
                title: model.savedCount ? t`No Results Found` : t`No Agents`, compact: true,
                description: model.savedCount ? t`Try a different search` : undefined,
                actions: model.savedCount ? [] : [
                    { label: t`New Agent`, primary: true, onActivate: () => run(pageFailure(t`New Agent`), () => adapter.openEditor()) },
                    { label: t`New Agent From Template…`, onActivate: () => openTemplates(false) },
                ],
            }).element;
            empty.dataset.emptyState = emptyState;
            body.append(empty);
        }
        search.report(model.visibleKeys.length, model.savedCount);
        selection?.decorate();
        updateSelectionActions();
    }

    async function openPage(key) {
        await ready;
        if (!await confirmEditorLeave({ session: detailSession })) return false;
        return shell.selectItem(key, { guard: false });
    }

    shell = createListEditor({
        container: column, storageKey: 'sb-agents-list-width', rootTag: 'section', label: t`Agents`, escapeCloses: false,
        classNames: { root: 'ica-agents-editor' }, dragHandleSelector: '.ica-agent-grip[aria-disabled="false"]',
        renderList: refresh,
        focusTarget: detail => detail.querySelector('.ica-agent-detail .sb-persona-entry-name')
            ?? detail.querySelector('[autofocus], input, button'),
        // The router keeps its origin token; the mounted session owns the canonical saved identity.
        getKey: key => shell?.isOpen && key === pageController?.getState?.().key ? shell.selectedKey : key,
        isDirty: () => pageController?.isDirty?.() ?? false,
        onSave: () => pageController?.save?.() ?? true, onDiscard: () => pageController?.discard?.(),
        onDeselect: () => {
            pageController?.destroy(); pageController = null;
        },
        renderDetail: (host, key) => {
            pageController?.destroy();
            returnFocusKey = key;
            const onClose = leavePage;
            if (key === 'settings') pageController = mountAgentSettings({ host, services: adapter.settings, onClose, preparePopup });
            else if (key === 'groups') pageController = mountAgentGroups({ host, services: adapter.groups, onClose, preparePopup });
            else if (key === 'companions') pageController = mountCompanionsPage({ host, services: adapter.companions, onClose, preparePopup });
            else if (key === 'new-agent' || key.startsWith('agent:') || key.startsWith('agent-template:')) {
                const entry = adapter.getEntries().find(entry => entry.key === key);
                const creation = key === 'new-agent' ? pendingDraft : null;
                pendingDraft = null;
                pageController = mountAgentDetail({
                    host,
                    entry,
                    draft: creation?.agent,
                    adapter,
                    preparePopup,
                    requestClose: backToOrigin,
                    onSaved: saved => {
                        // Keep the mounted session and routing origin while the saved identity changes.
                        returnFocusKey = `agent:${saved.id}`;
                        refresh();
                    },
                });
                if (creation?.maker) queueMicrotask(() => pageController?.maker?.());
            }
        },
        findRow: key => {
            const current = returnFocusKey ?? key;
            return ['settings', 'companions', 'groups'].includes(current) || current.startsWith('agent-template:') || current === 'new-agent'
                ? header.button(current.startsWith('agent-template:') || current === 'new-agent' ? 'add' : 'more')
                : [...shell.sidebar.querySelectorAll('[data-sb-list-key]')].find(row => row.dataset.sbListKey === current);
        },
    });
    selection = createSelectionMode({
        root: shell.root, list: body, rowSelector: '.ica-agent-row', keySourceSelector: '.ica-agent-grip',
        getKey: row => getAgentSelectionKey(row.dataset.sbListKey), getAllKeys: () => getAgentSelectionKeys(model),
        header: selectionHeader, actionBar, title: count => t`${count} selected`, selectAllLabel: t`Select All`,
        canEnter: () => !bulkBusy && !shell.isOpen, iconOnlyAtNarrow: true,
        openRowMenu: (row, how) => openRowMenu(row, how.trigger, how),
        actions: [
            { id: 'on', label: t`Turn On`, icon: 'fa-solid fa-toggle-on', onActivate: () => runBulk('on') },
            { id: 'off', label: t`Turn Off`, icon: 'fa-solid fa-toggle-off', onActivate: () => runBulk('off') },
            { id: 'properties', label: t`Edit Properties…`, icon: 'fa-solid fa-sliders', onActivate: () => runBulk('properties') },
            { id: 'delete', label: t`Delete…`, icon: 'fa-solid fa-trash', danger: true, onActivate: () => runBulk('delete') },
        ],
        onChange: () => {
            updateSelectionActions(); refreshSoon();
        },
        onExit: () => {
            header.element.hidden = false; refreshSoon();
        },
    });
    const unbindRows = bindListKeyboard(body, {
        rowSelector: '.ica-agent-row', keySourceSelector: '.ica-agent-grip',
        onOpen: row => run(agentFailure('open', rowEntry(row).entry.agent.name), () => mutate(row, entry => adapter.openEditor(entry))), onMove: (row, direction) => void move(rowEntry(row).key, { direction }),
    });
    const detailSession = {
        isOpen: () => shell.isOpen,
        isDirty: () => pageController?.isDirty?.() ?? false,
        save: () => pageController?.save?.() ?? true,
        discard: () => pageController?.discard?.(),
        flushDraft: () => pageController?.flushDraft?.(),
    };
    const backToOrigin = () => objectNavigation.back({
        current: {
            kind: shell.selectedKey === 'companions' ? 'companion-dashboard' : 'agent-editor',
            ...(shell.selectedKey === 'companions' ? {} : { id: shell.selectedKey }),
        },
        fallback: () => shell.deselectItem(),
    });
    /** Back from a page is the way to the list, or to the page that it was opened from. */
    const leavePage = () => run(pageFailure(t`Agents`), backToOrigin);
    const unregisterNavigation = registerEditorNavigation({
        session: detailSession,
        isActive: () => !destroyed && !shell.root.hidden && !shell.root.closest('[hidden], [aria-hidden="true"]'),
        close: leavePage, escape: false,
        guardSelector: '[data-sb-settings-tab]:not([data-sb-settings-tab="agents"]), #sb-settings-close, [data-sb-drawer-close]',
    });
    shell.root.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !shell.isOpen) return;
        if (isPickerOpen() || isActionMenuOpen() || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.target.matches('input, select, textarea')) {
            event.target.blur();
            shell.detail.tabIndex = -1;
            shell.detail.focus({ preventScroll: true });
        } else void leavePage();
    });
    list.append(header.element, selectionHeader, searchField, banner.element, body, actionBar);
    shell.sidebar.append(list);
    shell.root.hidden = true;
    const controller = {
        ready, refresh, openPage,
        capturePageState: () => pageController?.captureState?.(),
        restorePageState: state => pageController?.restoreState?.(state),
        focusControl: id => pageController?.focusControl?.(id),
        isVisible: () => !destroyed && !shell.root.closest('[hidden], [aria-hidden="true"]'),
        // A phone that shows the category list keeps this page off screen, where it is inert and not hidden.
        isShown: () => controller.isVisible() && !shell.root.closest('[inert]'),
        currentKey: () => shell.selectedKey,
        captureState: () => ({
            query: input.value,
            filters: structuredClone(filters),
            scrollTop: body.scrollTop,
            focusKey: pageController?.getState?.().key ?? document.activeElement?.closest('[data-sb-list-key]')?.dataset.sbListKey,
        }),
        restoreState(state) {
            if (!state) return;
            search.setQuery(state.query ?? '', { notify: false });
            Object.assign(filters, state.filters);
            if (input.value || filtersActive()) search.open({ focus: false, animate: false });
            refresh();
            body.scrollTop = state.scrollTop ?? 0;
            const row = [...body.querySelectorAll('[data-sb-list-key]')].find(row => row.dataset.sbListKey === state.focusKey);
            if (!returnFocusKey || adapter.getEntries().some(entry => entry.key === returnFocusKey)) return;
            row?.focus({ preventScroll: true });
        },
        closeDetail: () => shell.deselectItem({ guard: false }),
        async openAgent(key, { isCurrent = () => true } = {}) {
            await ready;
            if (!isCurrent() || destroyed) return false;
            return shell.selectItem(key, { isCurrent });
        },
        async connect() {
            if (!adapter || destroyed) return;
            await Promise.all([
                loadListEditorStyles(),
                globalThis.SillyBunnyAssets?.loadStylesheetAsync?.(ENTITY_LIST_STYLESHEET.href, { id: ENTITY_LIST_STYLESHEET.id })
                    .catch(error => console.warn('Failed to load the entity list stylesheet:', error)),
            ]);
            // The sheets share selectors of equal specificity, so they must sit in this order; a sheet that another
            // surface already loaded earlier is moved after its predecessor.
            let previous = null;
            for (const href of AGENT_EDITOR_STYLESHEETS) {
                let link = document.querySelector(`link[href="${href}"]`);
                if (!link) {
                    link = document.createElement('link');
                    link.rel = 'stylesheet';
                    link.href = href;
                    document.head.append(link);
                } else if (previous && previous.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_PRECEDING) {
                    document.head.append(link);
                }
                previous = link;
            }
            // The editor is shown only once its rules apply: a textarea that opens before them has the height of an unstyled one.
            await Promise.all(AGENT_EDITOR_STYLESHEETS.map(href => globalThis.SillyBunnyAssets?.loadStylesheetAsync?.(href)
                .catch(error => console.warn('Failed to load an agent editor stylesheet:', error))));
            if (destroyed) return;
            shell.root.hidden = false;
            refresh();
            shell.scheduleLayout();
            resolveReady();
        },
        prepareReveal: () => refresh({ force: true }),
        onReveal: () => {
            if (dirtyWhileHidden) refresh({ force: true });
            shell.scheduleLayout();
        },
        destroy() {
            destroyed = true;
            cancelAnimationFrame(frame);
            if (isActionMenuOpen() && shell.root.contains(document.activeElement)) closeActionMenu({ animate: false });
            pageController?.destroy();
            groups.forEach(group => group.sortable?.destroy());
            stopFit();
            unregisterNavigation(); unbindRows(); selection.destroy(); search.destroy(); searchEntry.destroy(); header.destroy(); banner.destroy(); shell.destroy();
            controllers.delete(controller);
            mounts.delete(column);
        },
    };
    controllers.add(controller);
    mounts.set(column, controller);
    if (adapter) void controller.connect();
    return controller;
}

export function getAgentsPanelSearchEntries(tabState) {
    const controller = mounts.get(tabState.searchRoot);
    if (!controller || !adapter) return [];
    return adapter.settings.fields.map(field => {
        const label = translate(field.label);
        const help = translate(field.caption || field.title);
        return {
            element: null, searchText: `${label} ${help} ${translate(field.title)} ${field.id}`.toLowerCase(), displayText: label,
            description: help, locationLabel: [tabState.label, t`Settings`].join(' · '),
            sectionLabel: t`Settings`, tabId: 'agents', tabLabel: tabState.label, dedupeKey: `agents:settings:${field.id}`,
            action: async () => {
                await revealAgentsTab();
                if (!await controller.openPage('settings')) return;
                controller.focusControl(field.id);
            },
            failure: pageFailure(t`Settings`),
        };
    });
}
