/** @jest-environment jsdom */

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SB_COLLAPSIBLE_DRAWER_TAB_IDS } from '../../../public/scripts/sillybunny-settings-subpage-descriptors.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const resolvePublic = (relativePath) => fileURLToPath(new URL(`../../../public/${relativePath}`, import.meta.url));
const readSource = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');

const tabsSource = readSource('public', 'scripts', 'sillybunny-tabs.js');
const scriptSource = readSource('public', 'script.js');
// The settings-only rules are in a second sheet, which the settings page loads when it opens.
const tabsCss = readSource('public', 'css', 'sillybunny-tabs.css') + readSource('public', 'css', 'sillybunny-settings.css');
const themeCss = readSource('public', 'css', 'sillybunny-theme.css');

const listeners = new Map();
const eventSourceMock = {
    on: jest.fn((name, handler) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(handler);
    }),
    off: jest.fn((name, handler) => {
        listeners.get(name)?.delete(handler);
    }),
    emit: (name, ...args) => {
        for (const handler of [...(listeners.get(name) ?? [])]) {
            handler(...args);
        }
    },
};

const openActionMenuMock = jest.fn();
const closeActionMenuMock = jest.fn();
let actionMenuOpen = false;

await jest.unstable_mockModule(resolvePublic('script.js'), () => ({
    eventSource: eventSourceMock,
    event_types: { MAIN_API_CHANGED: 'main_api_changed' },
}));
await jest.unstable_mockModule(resolvePublic('scripts/i18n.js'), () => ({
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
    translate: text => text,
}));
await jest.unstable_mockModule(resolvePublic('scripts/sillybunny-action-menu.js'), () => ({
    openActionMenu: openActionMenuMock,
    closeActionMenu: closeActionMenuMock,
    isActionMenuOpen: () => actionMenuOpen,
    positionPopover: jest.fn(() => '0px 0'),
}));
const dirtySubscribers = new Set();
const subscribeProfileDirtyState = jest.fn(listener => {
    dirtySubscribers.add(listener);
    listener({ dirty: false, animate: false });
    return () => dirtySubscribers.delete(listener);
});
await jest.unstable_mockModule(resolvePublic('scripts/sillybunny-editor/list-shell.js'), () => ({
    loadListEditorStyles: jest.fn(),
}));
await jest.unstable_mockModule(resolvePublic('scripts/sillybunny-connections-form.js'), () => ({
    applyConnectionsFormPass: jest.fn(),
    presentButtonRow: jest.fn(),
}));
await jest.unstable_mockModule(resolvePublic('scripts/sillybunny-connections-groups.js'), () => ({
    applyConnectionsGroups: jest.fn(() => ({ sync: jest.fn() })),
}));

const { createConnectionsPanel, reinitConnectionsSelect2 } = await import('../../../public/scripts/sillybunny-connections-panel.js');
const { closePicker } = await import('../../../public/scripts/sillybunny-editor/picker.js');

function createElement(tagName, { className, attrs } = {}) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    if (attrs) {
        for (const [name, value] of Object.entries(attrs)) {
            element.setAttribute(name, value);
        }
    }
    return element;
}

function buildUpstreamDom() {
    document.body.innerHTML = `
        <div id="rm_api_block">
            <select id="main_api">
                <option value="openai">Chat Completion</option>
                <option value="textgenerationwebui">Text Completion</option>
                <option value="novel">NovelAI</option>
                <option value="koboldhorde">AI Horde</option>
                <option value="kobold">KoboldAI</option>
            </select>
            <div class="wide100p" id="profile_card_root">
                <select id="connection_profiles" aria-describedby="sb-connection-profile-sets">
                    <option value="">&lt;None&gt;</option>
                    <option value="prof-1">My Profile</option>
                </select>
                <span id="connection_profile_spinner"></span>
                <div id="sb-connection-profile-sets">Using preset Alpha</div>
                <button id="update_connection_profile"><i class="fa-solid fa-save"></i></button>
                <button id="reload_connection_profile"><i class="fa-solid fa-rotate"></i></button>
                <button id="create_connection_profile"><i class="fa-solid fa-plus"></i></button>
                <button id="edit_connection_profile"><i class="fa-solid fa-pen"></i></button>
                <button id="view_connection_profile"><i class="fa-solid fa-eye"></i></button>
                <button id="toggle_profile_favorite" aria-pressed="true"><i class="fa-solid fa-star"></i></button>
                <button id="manage_profile_folders"><i class="fa-solid fa-folder"></i></button>
                <button id="delete_connection_profile"><i class="fa-solid fa-trash"></i></button>
            </div>
            <div id="openai_api">
                <h4>Chat Completion Source</h4>
                <select id="chat_completion_source">
                    <option value="openai">OpenAI</option>
                    <option value="openrouter">OpenRouter</option>
                </select>
                <div class="flex-container" id="openai_connect_row">
                    <div class="online_status"><span class="online_status_text">Connected</span></div>
                    <button class="api_button" id="api_button_openai">Connect</button>
                    <button class="api_loading">Cancel</button>
                    <button id="test_api_button">Test Message</button>
                    <button class="openrouter_authorize">Authorize OpenRouter</button>
                    <button id="customize_additional_parameters">Additional Parameters</button>
                </div>
            </div>
            <div id="textgenerationwebui_api" style="display: none;">
                <h4>API Type</h4>
                <select id="textgen_type">
                    <option value="koboldcpp">KoboldCpp</option>
                    <option value="llamacpp">llama.cpp</option>
                </select>
                <div class="flex-container">
                    <div class="online_status"><span class="online_status_text">Disconnected</span></div>
                    <button class="api_button" id="api_button_textgenerationwebui">Connect</button>
                </div>
            </div>
            <div id="novel_api" style="display: none;">
                <div class="flex-container">
                    <div class="online_status"><span class="online_status_text">Offline</span></div>
                    <button class="api_button">Connect</button>
                </div>
            </div>
            <div id="kobold_horde" style="display: none;">
                <form>
                    <div class="online_status"><span class="online_status_text">Horde</span></div>
                </form>
            </div>
            <div id="kobold_api" style="display: none;">
                <div class="flex-container">
                    <div class="online_status"><span class="online_status_text">Offline</span></div>
                    <button class="api_button">Connect</button>
                </div>
            </div>
            <div class="flex-container alignitemscenter spaceBetween wide100p" id="upstream_general_footer">
                <input type="checkbox" id="auto-connect-checkbox" />
                <button id="viewSecrets">View API Keys</button>
            </div>
        </div>
        <div id="panel_host"></div>
    `;
}

function mountPanel(initialApi = 'openai', deps = {}) {
    buildUpstreamDom();
    const mainApiSelect = document.getElementById('main_api');
    mainApiSelect.value = initialApi;
    const applyPanelApiVisibility = jest.fn();
    const panel = createConnectionsPanel({
        createElement,
        getActiveApi: () => mainApiSelect.value,
        applyPanelApiVisibility,
        subscribeProfileDirtyState,
        ...deps,
    });
    document.getElementById('panel_host').append(panel.column);
    return { panel, mainApiSelect, applyPanelApiVisibility };
}

const flushTasks = () => new Promise(resolve => setTimeout(resolve, 0));

describe('SillyBunny Connections panel', () => {
    let activePanel = null;

    beforeEach(() => {
        listeners.clear();
        eventSourceMock.on.mockClear();
        eventSourceMock.off.mockClear();
        openActionMenuMock.mockReset();
        closeActionMenuMock.mockReset();
        actionMenuOpen = false;
        activePanel = null;
    });

    afterEach(() => {
        activePanel?.teardown();
        document.body.innerHTML = '';
    });

    test('mounts its own panel into the base tab of the backend shell', () => {
        expect(tabsSource).toMatch(/import\s*\{[^}]*\bcreateConnectionsPanel\b[^}]*\}\s*from\s*'\.\/sillybunny-connections-panel\.js';/);
        expect(tabsSource).toContain('createConnectionsPanel({');
        expect(tabsSource).toContain('basePanel.scroller.appendChild(connectionsPanel.column);');
    });

    test('keeps the five groups in profile, backend, provider, general order', () => {
        const { panel } = mountPanel('openai');
        activePanel = panel;

        const children = [...panel.column.children];
        expect(children[0].dataset.sbEditorField).toBe('profile');
        expect(children[0].querySelector('.ds-pref-group-heading').textContent).toBe('Connection Profile');
        expect(children[1].dataset.sbEditorField).toBe('backend');
        expect(children[1].querySelector('.ds-pref-group-heading').textContent).toBe('Backend');

        const providerOrder = children.slice(2, 7).map(node => node.dataset.sbProvider);
        expect(providerOrder).toEqual(['openai', 'textgenerationwebui', 'novel', 'koboldhorde', 'kobold']);

        expect(children[7].dataset.sbEditorField).toBe('general');
        expect(children[7].querySelector('.ds-pref-group-heading').textContent).toBe('General');
    });

    test('uses the shared radio toggle and three shared source picker rows', async () => {
        const { panel, mainApiSelect } = mountPanel('openai');
        activePanel = panel;

        const toggleRow = panel.column.querySelector('[data-sb-editor-field="backend-type"]');
        expect(toggleRow).not.toBeNull();
        expect(toggleRow.querySelector('[role="radiogroup"]')).not.toBeNull();
        const choiceLabels = [...toggleRow.querySelectorAll('[role="radiogroup"] label')];
        const choiceInputs = [...toggleRow.querySelectorAll('input[type="radio"]')];
        expect(choiceLabels.map(label => label.textContent.trim())).toEqual([
            'Chat Completions',
            'Text Completions',
            'Other',
        ]);

        const sourceRows = [...panel.column.querySelectorAll('[data-sb-backend-source]')];
        expect(sourceRows.map(row => row.dataset.sbBackendSource).sort()).toEqual(['chat', 'other', 'text']);
        expect(sourceRows.at(-1).dataset.sbBackendSource).toBe('chat');
        for (const row of sourceRows) {
            expect(row.querySelector('.ds-row-label').textContent).toBe('Source');
        }
        expect(sourceRows.find(r => r.dataset.sbBackendSource === 'chat').hidden).toBe(false);
        expect(sourceRows.find(r => r.dataset.sbBackendSource === 'text').hidden).toBe(true);
        expect(sourceRows.find(r => r.dataset.sbBackendSource === 'other').hidden).toBe(true);

        choiceInputs[2].click();
        await flushTasks();
        expect(mainApiSelect.value).toBe('novel');
        const otherRow = panel.column.querySelector('[data-sb-backend-source="other"]');
        expect(otherRow.hidden).toBe(false);
        const otherSelect = otherRow.querySelector('select.sb-connections-other-source');
        expect([...otherSelect.options].map(opt => opt.value)).toEqual(['novel', 'koboldhorde', 'kobold']);
    });

    test('uses the profile row and proxies every menu action to its original button', () => {
        const { panel } = mountPanel('openai');
        activePanel = panel;

        const profileRow = panel.column.querySelector('[data-sb-editor-field="connection-profile"]');
        expect(profileRow).not.toBeNull();
        expect(profileRow.querySelector('#connection_profile_spinner')).not.toBeNull();
        const summary = profileRow.querySelector('#sb-connection-profile-sets');
        expect(summary).not.toBeNull();
        expect(profileRow.querySelector('.ds-select-row__trigger').getAttribute('aria-describedby')).toBe('sb-connection-profile-sets');

        document.getElementById('update_connection_profile').classList.add('disabled');

        const menuButton = profileRow.querySelector('.ds-select-row__menu');
        menuButton.click();
        expect(openActionMenuMock).toHaveBeenCalledTimes(1);

        const menuArg = openActionMenuMock.mock.calls[0][0];
        const items = menuArg.sections.flatMap(section => section.items);
        const labels = items.map(item => item.label);
        expect(labels).not.toContain('Update');
        expect(labels).toContain('View Details');
        expect(labels).toContain('Manage Folders…');
        expect(labels).not.toContain('Delete All…');
        expect(items.find(item => item.label === 'Favorite').checked).toBe(true);
        expect(items.find(item => item.label === 'Delete…').danger).toBe(true);

        const viewSpy = jest.fn();
        document.getElementById('view_connection_profile').addEventListener('click', viewSpy);
        items.find(item => item.label === 'View Details').onSelect();
        expect(viewSpy).toHaveBeenCalledTimes(1);
    });

    test('the profile menu offers no Delete All, also where a page still has its button', () => {
        const { panel } = mountPanel('openai');
        activePanel = panel;
        document.getElementById('delete_connection_profile').insertAdjacentHTML('afterend', '<button id="delete_all_connection_profiles"></button>');
        panel.column.querySelector('[data-sb-editor-field="connection-profile"] .ds-select-row__menu').click();
        const items = openActionMenuMock.mock.calls[0][0].sections.flatMap(section => section.items);
        expect(items.filter(item => item.danger).map(item => item.label)).toEqual(['Delete…']);
    });

    describe('unsaved-changes mark on the profile row', () => {
        const setDirty = (dirty, animate = true) => { for (const listener of [...dirtySubscribers]) listener({ dirty, animate }); };
        const markOf = panel => panel.column.querySelector('.ds-select-row__trigger > .sb-editor-dirty');

        function mountActive() {
            const mounted = mountPanel('openai');
            mounted.panel.setActive(true);
            return mounted;
        }

        test('sits in the trigger after the value and before the chevron, hidden while clean', () => {
            const { panel } = mountActive();
            activePanel = panel;

            const trigger = panel.column.querySelector('.ds-profile-row .ds-select-row__trigger');
            const children = [...trigger.children];
            expect(children.map(node => node.className.split(' ')[0])).toEqual([
                'ds-select-row__value', 'sb-editor-dirty', 'fa-solid',
            ]);
            expect(children[2].classList.contains('ds-select-row__arrow')).toBe(true);
            expect(children[1].hidden).toBe(true);
            expect(dirtySubscribers.size).toBe(1);
        });

        test('follows the tab: the mark is mounted, and the subscription exists only while the tab is shown', () => {
            const { panel } = mountPanel('openai');
            activePanel = panel;
            expect(markOf(panel)).not.toBeNull();
            expect(dirtySubscribers.size).toBe(0);

            panel.setActive(true);
            expect(dirtySubscribers.size).toBe(1);
            panel.setActive(true);
            expect(dirtySubscribers.size).toBe(1);

            setDirty(true);
            panel.setActive(false);
            expect(dirtySubscribers.size).toBe(0);
            expect(markOf(panel)).not.toBeNull();
            expect(markOf(panel).hidden).toBe(false);

            panel.setActive(true);
            expect(dirtySubscribers.size).toBe(1);
        });

        test('a panel that is told it is shown before its mark exists subscribes when the mark is mounted', () => {
            buildUpstreamDom();
            const mainApiSelect = document.getElementById('main_api');
            const panel = createConnectionsPanel({
                createElement,
                getActiveApi: () => mainApiSelect.value,
                applyPanelApiVisibility: jest.fn(),
                subscribeProfileDirtyState,
                deferMount: true,
            });
            activePanel = panel;
            document.getElementById('panel_host').append(panel.column);
            panel.setActive(true);
            expect(dirtySubscribers.size).toBe(0);
            panel.onActivate();
            expect(dirtySubscribers.size).toBe(1);
        });

        test('shows while dirty, and the dot adds nothing to the accessibility tree by itself', () => {
            const { panel } = mountActive();
            activePanel = panel;
            const mark = markOf(panel);

            setDirty(true);

            expect(mark.hidden).toBe(false);
            expect(mark.getAttribute('aria-hidden')).toBe('true');
            expect(mark.hasAttribute('role')).toBe(false);
            expect(mark.hasAttribute('aria-live')).toBe(false);
            expect(mark.hasAttribute('aria-label')).toBe(false);
        });

        describe('transition', () => {
            let animate;

            beforeEach(() => {
                animate = jest.fn(() => ({ finished: new Promise(() => {}), cancel: jest.fn() }));
                HTMLElement.prototype.animate = animate;
            });

            afterEach(() => {
                delete HTMLElement.prototype.animate;
            });

            test('fades in for a change, and not for a state the subscriber starts with', () => {
                const { panel } = mountActive();
                activePanel = panel;

                setDirty(true, false);
                expect(markOf(panel).hidden).toBe(false);
                expect(animate).not.toHaveBeenCalled();

                setDirty(false, false);
                expect(markOf(panel).hidden).toBe(true);
                setDirty(true, true);
                expect(animate).toHaveBeenCalledTimes(1);
            });

            test('a state that was already true is shown without a fade when the tab opens again', () => {
                const { panel } = mountPanel('openai');
                activePanel = panel;
                subscribeProfileDirtyState.mockImplementationOnce(listener => {
                    dirtySubscribers.add(listener);
                    listener({ dirty: true, animate: false });
                    return () => dirtySubscribers.delete(listener);
                });
                panel.setActive(true);
                expect(markOf(panel).hidden).toBe(false);
                expect(animate).not.toHaveBeenCalled();
            });
        });

        test('the trigger is described by "Unsaved Changes" only while dirty, before the other descriptions', () => {
            const { panel } = mountActive();
            activePanel = panel;
            const trigger = panel.column.querySelector('.ds-select-row__trigger');
            const describedBy = () => (trigger.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
            const textOf = id => document.getElementById(id)?.textContent;

            expect(describedBy()).toEqual(['sb-connection-profile-sets']);

            setDirty(true);
            expect(describedBy()).toEqual(['sb-connections-profile-dirty-description', 'sb-connection-profile-sets']);
            expect(textOf('sb-connections-profile-dirty-description')).toBe('Unsaved Changes');

            // The row rebuilds the trigger's description from the select on every change.
            document.getElementById('connection_profiles').dispatchEvent(new Event('change'));
            expect(describedBy()).toEqual(['sb-connections-profile-dirty-description', 'sb-connection-profile-sets']);

            setDirty(false);
            expect(describedBy()).toEqual(['sb-connection-profile-sets']);
            expect(textOf('sb-connections-profile-dirty-description')).toBe('');
            expect(markOf(panel).hidden).toBe(true);
        });

        test('teardown unsubscribes, removes the dot and the description, and leaves the select as it was', () => {
            const { panel } = mountActive();
            const select = document.getElementById('connection_profiles');
            setDirty(true);
            expect(select.getAttribute('aria-describedby')).toContain('sb-connections-profile-dirty-description');

            panel.teardown();

            expect(dirtySubscribers.size).toBe(0);
            expect(document.querySelector('.sb-editor-dirty')).toBeNull();
            expect(document.getElementById('sb-connections-profile-dirty-description')).toBeNull();
            expect(select.getAttribute('aria-describedby')).toBe('sb-connection-profile-sets');
        });
    });

    describe('the empty choice of the Profile row', () => {
        const valueOf = panel => panel.column.querySelector('.ds-profile-row .ds-select-row__value');

        beforeEach(() => {
            Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: jest.fn(() => ({ matches: false })) });
        });

        afterEach(() => {
            closePicker({ animate: false });
        });

        test('reads None in the placeholder colour while no profile is selected, and a profile name as a value', () => {
            const { panel } = mountPanel('openai');
            activePanel = panel;
            const select = document.getElementById('connection_profiles');
            expect(select.value).toBe('');
            expect(valueOf(panel).textContent).toBe('None');
            expect(valueOf(panel).classList.contains('is-placeholder')).toBe(true);

            select.value = 'prof-1';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            expect(valueOf(panel).textContent).toBe('My Profile');
            expect(valueOf(panel).classList.contains('is-placeholder')).toBe(false);

            select.value = '';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            expect(valueOf(panel).textContent).toBe('None');
            expect(valueOf(panel).classList.contains('is-placeholder')).toBe(true);
        });

        test('the picker lists None, and the native option keeps its own text and value', () => {
            const { panel } = mountPanel('openai');
            activePanel = panel;
            panel.column.querySelector('.ds-profile-row .ds-select-row__trigger').click();
            const labels = [...document.querySelectorAll('.sb-picker__list [role="option"]')].map(option => option.textContent.trim());
            expect(labels).toContain('None');
            expect(labels.some(label => label.includes('<None>'))).toBe(false);

            const [none] = document.getElementById('connection_profiles').options;
            expect(none.value).toBe('');
            expect(none.textContent).toBe('<None>');
        });

        test('the picker ends with Manage Profiles, which replaced Delete All', () => {
            const { panel } = mountPanel('openai');
            activePanel = panel;
            panel.column.querySelector('.ds-profile-row .ds-select-row__trigger').click();
            const footer = [...document.querySelectorAll('.sb-picker__footer-item')].map(item => item.textContent.trim());
            expect(footer).toEqual(['Manage Profiles']);
        });

        test('the picker search finds None, and a profile name still finds the profile', async () => {
            const { panel } = mountPanel('openai');
            activePanel = panel;
            panel.column.querySelector('.ds-profile-row .ds-select-row__trigger').click();
            const search = document.querySelector('.sb-picker__search');
            const shown = () => [...document.querySelectorAll('.sb-picker__list [role="option"]')]
                .filter(option => !option.hidden).map(option => option.textContent.trim());
            const type = async text => {
                search.value = text;
                search.dispatchEvent(new Event('input', { bubbles: true }));
                await new Promise(resolve => setTimeout(resolve, 400));
            };
            await type('non');
            expect(shown()).toEqual(['None']);
            await type('my prof');
            expect(shown()).toEqual(['My Profile']);
        });
    });

    describe('the switch guard on the Profile row', () => {
        const flush = () => new Promise(resolve => setTimeout(resolve, 0));
        const profileSelect = () => document.getElementById('connection_profiles');

        beforeEach(() => {
            Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: jest.fn(() => ({ matches: false })) });
        });

        afterEach(() => {
            closePicker({ animate: false });
        });

        function mountWithGuard(confirmProfileSwitch) {
            buildUpstreamDom();
            const mainApiSelect = document.getElementById('main_api');
            const panel = createConnectionsPanel({
                createElement,
                getActiveApi: () => mainApiSelect.value,
                applyPanelApiVisibility: jest.fn(),
                subscribeProfileDirtyState,
                confirmProfileSwitch,
            });
            document.getElementById('panel_host').append(panel.column);
            activePanel = panel;
            return panel;
        }

        async function pick(panel, label) {
            panel.column.querySelector('.ds-profile-row .ds-select-row__trigger').click();
            [...document.querySelectorAll('.sb-picker__list [role="option"]')]
                .find(option => option.textContent.includes(label)).click();
            await flush();
        }

        test('a pick of another saved profile asks first, and the answer decides whether the select changes', async () => {
            const guard = jest.fn(async () => false);
            const panel = mountWithGuard(guard);
            const changes = jest.fn();
            profileSelect().addEventListener('change', changes);

            await pick(panel, 'My Profile');
            expect(guard).toHaveBeenCalledWith('prof-1');
            expect(profileSelect().value).toBe('');
            expect(changes).not.toHaveBeenCalled();

            guard.mockResolvedValue(true);
            await pick(panel, 'My Profile');
            expect(profileSelect().value).toBe('prof-1');
            expect(changes).toHaveBeenCalledTimes(1);
        });

        test('<None> and the profile that is already selected never ask, and picking the active profile dispatches no change', async () => {
            const guard = jest.fn(async () => false);
            const panel = mountWithGuard(guard);
            const changes = jest.fn();
            profileSelect().value = 'prof-1';
            profileSelect().addEventListener('change', changes);

            await pick(panel, 'My Profile');
            expect(guard).not.toHaveBeenCalled();
            expect(changes).not.toHaveBeenCalled();
            expect(profileSelect().value).toBe('prof-1');

            await pick(panel, 'None');
            expect(guard).not.toHaveBeenCalled();
            expect(changes).toHaveBeenCalledTimes(1);
            expect(profileSelect().value).toBe('');
        });

        test('a panel built without the guard switches as before', async () => {
            const { panel } = mountPanel('openai');
            activePanel = panel;
            await pick(panel, 'My Profile');
            expect(profileSelect().value).toBe('prof-1');
        });
    });

    test('records adopted upstream nodes and restores them on teardown', () => {
        const { panel } = mountPanel('openai');
        activePanel = panel;

        const root = document.getElementById('rm_api_block');
        const profileCard = document.getElementById('profile_card_root');
        const profileSelect = document.getElementById('connection_profiles');
        const openaiBlock = document.getElementById('openai_api');
        const chatSource = document.getElementById('chat_completion_source');
        const autoConnect = document.getElementById('auto-connect-checkbox');

        expect(panel.column.contains(profileSelect)).toBe(true);
        expect(panel.column.contains(openaiBlock)).toBe(true);
        expect(panel.column.contains(chatSource)).toBe(true);
        expect(panel.column.contains(autoConnect)).toBe(true);

        panel.teardown();
        activePanel = null;

        expect(panel.isMounted()).toBe(false);
        expect(profileCard.parentElement).toBe(root);
        expect(profileSelect.parentElement).toBe(profileCard);
        expect(openaiBlock.parentElement).toBe(root);
        expect(chatSource.parentElement).toBe(openaiBlock);
        expect(autoConnect.parentElement).toBe(document.getElementById('upstream_general_footer'));
    });

    test('keeps native API and source selects as the source of truth', () => {
        const { panel, mainApiSelect, applyPanelApiVisibility } = mountPanel('openai');
        activePanel = panel;

        expect(panel.column.hasAttribute('data-sb-connections-panel')).toBe(true);

        const changeEvents = [];
        mainApiSelect.addEventListener('change', () => changeEvents.push(mainApiSelect.value));
        applyPanelApiVisibility.mockClear();

        panel.selectBackend('chat');
        expect(changeEvents).toEqual([]);
        expect(applyPanelApiVisibility).toHaveBeenCalledWith('openai');

        panel.selectBackend('text');
        expect(mainApiSelect.value).toBe('textgenerationwebui');
        expect(changeEvents).toEqual(['textgenerationwebui']);
        expect(applyPanelApiVisibility).toHaveBeenCalledWith('textgenerationwebui');

        expect(scriptSource).toContain('export function changePanelApiVisibility(selectedVal)');
    });

    test('follows MAIN_API_CHANGED and keeps the legacy drawer attached', () => {
        const { panel, mainApiSelect, applyPanelApiVisibility } = mountPanel('openai');
        activePanel = panel;
        applyPanelApiVisibility.mockClear();

        mainApiSelect.value = 'textgenerationwebui';
        eventSourceMock.emit('main_api_changed');

        expect(panel.getBackend()).toBe('text');
        expect(panel.column.querySelector('[data-sb-provider="openai"]').hidden).toBe(true);
        expect(panel.column.querySelector('[data-sb-provider="textgenerationwebui"]').hidden).toBe(false);
        expect(panel.column.querySelector('[data-sb-backend-source="text"]').hidden).toBe(false);
        expect(applyPanelApiVisibility).toHaveBeenCalledWith('textgenerationwebui');
        expect(document.getElementById('rm_api_block')).not.toBeNull();

        panel.teardown();
        activePanel = null;
        expect(eventSourceMock.off).toHaveBeenCalledWith('main_api_changed', expect.any(Function));

        expect(tabsSource).toContain('prepareEmbeddedDrawer(\'sys-settings-button\')');
        expect(tabsSource).toContain('sb-legacy-api-drawer');
        expect(themeCss).not.toContain('#rm_api_block');
        expect(tabsCss).toContain('.sb-legacy-api-drawer');
    });

    test('keeps a selected profile on every manual backend or source pick', async () => {
        const { panel, mainApiSelect } = mountPanel('openai');
        activePanel = panel;

        const profileSelect = document.getElementById('connection_profiles');
        const profileChanges = [];
        profileSelect.addEventListener('change', () => profileChanges.push(profileSelect.value));

        profileSelect.value = 'prof-1';
        const [, textRadio, otherRadio] = panel.column.querySelectorAll('[data-sb-editor-field="backend-type"] input[type="radio"]');
        textRadio.click();
        await flushTasks();
        expect(mainApiSelect.value).toBe('textgenerationwebui');
        expect(profileSelect.value).toBe('prof-1');

        otherRadio.click();
        await flushTasks();
        const otherSelect = panel.column.querySelector('select.sb-connections-other-source');
        otherSelect.value = 'kobold';
        otherSelect.dispatchEvent(new Event('change', { bubbles: true }));
        expect(mainApiSelect.value).toBe('kobold');
        expect(panel.column.querySelector('[data-sb-provider="kobold"]').hidden).toBe(false);
        expect(profileSelect.value).toBe('prof-1');
        expect(profileChanges).toEqual([]);
    });

    describe('keeping the profile\'s unsaved edits before a Backend Type change by hand', () => {
        const radios = panel => [...panel.column.querySelectorAll('[data-sb-editor-field="backend-type"] input[type="radio"]')];

        test('the Backend Type toggle keeps the edits first, with the live backend still unchanged, and then applies the change', async () => {
            const seen = [];
            let mainApiSelect = null;
            const captureProfileEdits = jest.fn(async target => { seen.push([target, mainApiSelect.value]); });
            const mounted = mountPanel('openai', { captureProfileEdits });
            mainApiSelect = mounted.mainApiSelect;
            activePanel = mounted.panel;

            radios(mounted.panel)[1].click();
            await flushTasks();
            expect(seen).toEqual([['text', 'openai']]);
            expect(mainApiSelect.value).toBe('textgenerationwebui');
        });

        test('the change waits for the capture to finish', async () => {
            let release;
            const captureProfileEdits = jest.fn(() => new Promise(resolve => { release = resolve; }));
            const { panel, mainApiSelect } = mountPanel('openai', { captureProfileEdits });
            activePanel = panel;

            radios(panel)[1].click();
            await flushTasks();
            expect(mainApiSelect.value).toBe('openai');
            release();
            await flushTasks();
            expect(mainApiSelect.value).toBe('textgenerationwebui');
        });

        test('a slower earlier Backend Type capture cannot snap the backend back after a newer click', async () => {
            let releaseFirst;
            let calls = 0;
            const captureProfileEdits = jest.fn(() => {
                calls += 1;
                if (calls === 1) {
                    return new Promise(resolve => { releaseFirst = resolve; });
                }
                return Promise.resolve();
            });
            const { panel, mainApiSelect } = mountPanel('openai', { captureProfileEdits });
            activePanel = panel;

            radios(panel)[1].click();
            radios(panel)[2].click();
            await flushTasks();
            expect(mainApiSelect.value).toBe('novel');

            releaseFirst();
            await flushTasks();
            expect(mainApiSelect.value).toBe('novel');
        });

        test('a profile change during capture aborts the backend switch and snaps the Backend Type radio back', async () => {
            let release;
            const captureProfileEdits = jest.fn(() => new Promise(resolve => { release = resolve; }));
            const { panel, mainApiSelect } = mountPanel('openai', { captureProfileEdits });
            activePanel = panel;
            const profileSelect = document.getElementById('connection_profiles');
            profileSelect.value = 'prof-1';

            radios(panel)[1].click();
            expect(radios(panel)[1].checked).toBe(true);
            await flushTasks();
            profileSelect.value = '';
            release();
            await flushTasks();

            expect(mainApiSelect.value).toBe('openai');
            expect(radios(panel)[0].checked).toBe(true);
            expect(radios(panel)[1].checked).toBe(false);
        });

        test('teardown during capture prevents applying the backend switch', async () => {
            let release;
            const captureProfileEdits = jest.fn(() => new Promise(resolve => { release = resolve; }));
            const { panel, mainApiSelect } = mountPanel('openai', { captureProfileEdits });

            radios(panel)[1].click();
            await flushTasks();
            panel.teardown();
            release();
            await flushTasks();

            expect(mainApiSelect.value).toBe('openai');
        });

        test('a capture that fails still lets the change through, and warns in the console', async () => {
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const captureProfileEdits = jest.fn(async () => { throw new Error('read'); });
            const { panel, mainApiSelect } = mountPanel('openai', { captureProfileEdits });
            activePanel = panel;

            radios(panel)[1].click();
            await flushTasks();
            expect(mainApiSelect.value).toBe('textgenerationwebui');
            expect(warn).toHaveBeenCalledTimes(1);
            warn.mockRestore();
        });

        test('a panel built without the dependency still changes the Backend Type', async () => {
            const { panel, mainApiSelect } = mountPanel('openai');
            activePanel = panel;
            radios(panel)[2].click();
            await flushTasks();
            expect(mainApiSelect.value).toBe('novel');
        });

        test('a change that is not by hand applies at once and keeps nothing', () => {
            const captureProfileEdits = jest.fn(async () => {});
            const { panel, mainApiSelect } = mountPanel('openai', { captureProfileEdits });
            activePanel = panel;

            panel.selectBackend('text');
            expect(mainApiSelect.value).toBe('textgenerationwebui');
            expect(captureProfileEdits).not.toHaveBeenCalled();
        });

        test('a pick in a Source row keeps nothing, because it does not change the Backend Type', async () => {
            const captureProfileEdits = jest.fn(async () => {});
            const { panel, mainApiSelect } = mountPanel('openai', { captureProfileEdits });
            activePanel = panel;

            radios(panel)[2].click();
            await flushTasks();
            captureProfileEdits.mockClear();
            const otherSelect = panel.column.querySelector('select.sb-connections-other-source');
            otherSelect.value = 'kobold';
            otherSelect.dispatchEvent(new Event('change', { bubbles: true }));
            await flushTasks();
            expect(mainApiSelect.value).toBe('kobold');
            expect(captureProfileEdits).not.toHaveBeenCalled();
        });
    });

    test('a Source row pick leaves the profile selection alone', () => {
        const { panel } = mountPanel('openai');
        activePanel = panel;

        const profileSelect = document.getElementById('connection_profiles');
        profileSelect.value = 'prof-1';
        const sourceRow = panel.column.querySelector('[data-sb-backend-source="chat"]');
        sourceRow.querySelector('.ds-select-row__trigger').click();
        const options = [...document.querySelectorAll('.sb-picker [role="option"]')];
        expect(options.length).toBeGreaterThan(1);
        const other = options.find(option => option.getAttribute('aria-selected') !== 'true');
        other.click();
        expect(profileSelect.value).toBe('prof-1');
    });

    test('puts provider status first and keeps the C2a secondary status row', () => {
        const { panel } = mountPanel('openai');
        activePanel = panel;

        const openaiSlot = panel.column.querySelector('[data-sb-provider="openai"]');
        const statusRow = openaiSlot.querySelector('.sb-connections-status-row');
        expect(statusRow).not.toBeNull();
        expect(statusRow.getAttribute('role')).toBe('group');
        expect(statusRow.getAttribute('aria-label')).toBe('Status');
        expect(statusRow.querySelector('.online_status')).not.toBeNull();

        const connectButton = statusRow.querySelector('#api_button_openai');
        expect(connectButton.classList.contains('suggested-action')).toBe(true);
        expect(connectButton.classList.contains('menu_button_primary')).toBe(true);
        expect(statusRow.querySelector('#test_api_button')).not.toBeNull();

        const extras = [...openaiSlot.querySelectorAll('.sb-connections-status-extra')];
        expect(extras).toHaveLength(2);
        expect(extras[0].querySelector('.openrouter_authorize')).not.toBeNull();
        expect(extras[1].querySelector('#customize_additional_parameters')).not.toBeNull();
        expect(panel.column.querySelector('[class*="sb-combo-"]')).toBeNull();
    });

    test('the shell leaves Connections provider expanders under upstream control', () => {
        expect(SB_COLLAPSIBLE_DRAWER_TAB_IDS.has('connections')).toBe(true);
        expect(SB_COLLAPSIBLE_DRAWER_TAB_IDS.has('extensions')).toBe(true);
    });

    test('the mobile model filter skips shared searchable picker rows and filters standalone selects', () => {
        document.body.innerHTML = `
            <div class="sb-connections-panel">
                <div class="ds-select-row">
                    <select id="openrouter_model">
                        <option value="claude">Claude</option>
                    </select>
                </div>
                <select id="ollama_model">
                    <option value="llama3">Llama 3</option>
                    <option value="qwen2">Qwen 2</option>
                </select>
            </div>
        `;
        const destroyed = [];
        const origJQuery = window.jQuery;
        window.jQuery = selector => {
            const nodes = typeof selector === 'string'
                ? [...document.querySelectorAll(selector)]
                : selector instanceof Element
                    ? [selector]
                    : [];
            const wrapper = Object.assign(nodes, {
                data: () => ({ options: { options: {}, get: () => null } }),
                select2: action => { if (action === 'destroy') destroyed.push(nodes[0]?.id); },
                prev: cls => {
                    const prev = nodes[0]?.previousElementSibling;
                    return prev?.matches(cls) ? [prev] : [];
                },
                before: el => { nodes[0]?.before(el); },
            });
            return wrapper;
        };

        try {
            reinitConnectionsSelect2({ isMobileViewport: true });
            expect(destroyed).toContain('openrouter_model');
            expect(destroyed).toContain('ollama_model');
            expect(document.querySelector('.ds-select-row .sb-model-filter')).toBeNull();

            const filter = document.getElementById('ollama_model').previousElementSibling;
            expect(filter?.classList.contains('sb-model-filter')).toBe(true);
            filter.value = 'qwen';
            filter.dispatchEvent(new Event('input'));
            expect([...document.getElementById('ollama_model').options].map(opt => opt.value)).toEqual(['qwen2']);
        } finally {
            window.jQuery = origJQuery;
        }
    });

    test('reinitConnectionsSelect2 re-anchors desktop Select2 menus to the Connections panel', () => {
        document.body.innerHTML = `
            <div id="rm_api_block"></div>
            <div class="sb-connections-panel">
                <select id="openrouter_model"></select>
                <select id="model_openai_select"></select>
            </div>
        `;
        const panelEl = document.querySelector('.sb-connections-panel');
        const oldParent = document.getElementById('rm_api_block');
        const calls = [];
        const origJQuery = window.jQuery;
        const makeJq = nodes => {
            const list = [...nodes];
            return Object.assign([...list], {
                find: sel => makeJq(list.flatMap(n => [...n.querySelectorAll(sel)])),
                filter: fn => makeJq(list.filter((el, idx) => fn(idx, el))),
                toArray: () => [...list],
                data: () => ({
                    options: {
                        options: { width: '100%' },
                        get: key => (key === 'dropdownParent' ? [oldParent] : null),
                    },
                }),
                select2: arg => { calls.push({ id: list[0]?.id, arg }); },
            });
        };
        window.jQuery = selector => {
            const nodes = typeof selector === 'string'
                ? [...document.querySelectorAll(selector)]
                : selector instanceof Element
                    ? [selector]
                    : [];
            return makeJq(nodes);
        };

        try {
            reinitConnectionsSelect2({ isMobileViewport: false });
            expect(calls).toContainEqual({ id: 'openrouter_model', arg: 'destroy' });
            expect(calls).toContainEqual({ id: 'model_openai_select', arg: 'destroy' });
            const reinitOpenAI = calls.find(c => c.id === 'model_openai_select' && typeof c.arg === 'object');
            expect(reinitOpenAI?.arg.dropdownParent?.[0]).toBe(panelEl);
        } finally {
            window.jQuery = origJQuery;
        }
    });

    test('renders the General controls as shared rows while retaining the hidden key viewer', () => {
        const { panel } = mountPanel('openai');
        activePanel = panel;

        const generalSection = panel.column.querySelector('[data-sb-editor-field="general"]');
        const autoConnect = generalSection.querySelector('#auto-connect-checkbox');
        expect(autoConnect).not.toBeNull();
        expect(autoConnect.getAttribute('role')).toBe('switch');

        const viewSecretsClick = jest.fn();
        document.getElementById('viewSecrets').addEventListener('click', viewSecretsClick);
        const keyButton = generalSection.querySelector('[data-sb-editor-field="view-hidden-api-keys"]');
        expect(keyButton).not.toBeNull();
        keyButton.click();
        expect(viewSecretsClick).toHaveBeenCalledTimes(1);
        expect(panel.column.querySelector('.sb-connections-footer')).toBeNull();
    });

    test('does not retain the old sticky, tab, combo, or stacked-outline implementation', () => {
        const { panel } = mountPanel('openai');
        activePanel = panel;

        expect(panel.column.querySelector('[role="tablist"], [role="tab"]')).toBeNull();
        expect(panel.column.querySelector('.sb-backend-switch-button, .sb-other-backend-button')).toBeNull();
        expect(tabsCss).not.toContain('.sb-connections-switcher');
        expect(tabsCss).not.toContain('.sb-combo-list');
        expect(tabsCss).not.toContain('position: sticky');
        expect(tabsCss).not.toContain('position: -webkit-sticky');
    });
});
