/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
    OPENAI_SETTINGS_DRAWER_STATE_KEY_PREFIX,
    OPENAI_SETTINGS_GROUPS,
    createSettingsDrawer,
    groupSettingsIntoDrawers,
    syncGroupedSettingsVisibility,
} from '../../public/scripts/sillybunny-settings-content.js';

const pub = relative => fileURLToPath(new URL(`../../public/${relative}`, import.meta.url));

beforeAll(() => {
    (0, globalThis.eval)(readFileSync(pub('lib/jquery-3.5.1.min.js'), 'utf8'));
});

beforeEach(() => {
    // jsdom has no `CSS`; a stored open state asks it whether the engine sizes text areas by their text.
    globalThis.CSS = { supports: () => true };
});

afterEach(() => {
    document.body.replaceChildren();
    delete globalThis.CSS;
});

function createStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem: jest.fn(key => (values.has(key) ? values.get(key) : null)),
        setItem: jest.fn((key, value) => { values.set(key, String(value)); }),
        values,
    };
}

function mountBlock() {
    document.body.innerHTML = `
        <div id="range_block_openai">
            <div class="range-block" id="context-row"><input id="ctx"></div>
            <div class="range-block" id="temp-row"><textarea id="note" class="autoSetHeight"></textarea><input id="temp"></div>
        </div>`;
    return globalThis.$('#range_block_openai');
}

const GROUPS = [
    {
        id: 'g-one',
        title: 'One',
        description: 'First group',
        searchAliases: ['Old One', 'Older One'],
        selectors: ['#range_block_openai > .range-block:has(#ctx)', '#range_block_openai > .range-block:has(#missing)'],
    },
    {
        id: 'g-two',
        title: 'Two',
        description: '',
        selectors: ['#range_block_openai > .range-block:has(#temp)'],
    },
    {
        id: 'g-empty',
        title: 'Empty',
        description: 'No live block matches',
        selectors: ['#range_block_openai > .range-block:has(#nothing)'],
    },
];

function group(container, options = {}) {
    groupSettingsIntoDrawers(container, GROUPS, {
        drawerClass: 'test-drawer',
        persistence: { keyPrefix: 'TestDrawerState:', storage: createStorage(), resetScrollHeight: jest.fn() },
        ...options,
    });
}

describe('the Chat Completion drawer groups', () => {
    test('keep the drawer ids and the stored-state prefix that saved settings name', () => {
        expect(OPENAI_SETTINGS_GROUPS.map(each => each.id)).toEqual([
            'sb-openai-budget',
            'sb-openai-sampling',
            'sb-openai-names',
            'sb-openai-prefill',
            'sb-openai-request',
            'sb-openai-prompts',
            'sb-openai-prompt-manager',
        ]);
        expect(OPENAI_SETTINGS_DRAWER_STATE_KEY_PREFIX).toBe('OpenAIDrawerState:');
    });

    test('mark every heading as a settings category except the Prompt Manager one', () => {
        expect(OPENAI_SETTINGS_GROUPS.filter(each => !each.categoryHeading).map(each => each.id)).toEqual(['sb-openai-prompt-manager']);
    });

    test('keep the former title of System Messages for the settings search', () => {
        expect(OPENAI_SETTINGS_GROUPS.find(each => each.id === 'sb-openai-names').searchAliases).toEqual(['Character Names & Prompt Formatting']);
    });
});

describe('groupSettingsIntoDrawers', () => {
    test('moves the live nodes into drawers without cloning them, so listeners and jQuery data survive', () => {
        const $block = mountBlock();
        const contextRow = document.getElementById('context-row');
        const onClick = jest.fn();
        globalThis.$(contextRow).on('click', onClick).data('kept', 'yes');

        group($block);

        const drawer = document.getElementById('g-one');
        const content = drawer.querySelector(':scope > .inline-drawer-content');
        expect(content.firstElementChild).toBe(contextRow);
        expect(globalThis.$(contextRow).data('kept')).toBe('yes');
        contextRow.click();
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    test('builds one drawer per group in order, empty ones included, with the drawer class and header', () => {
        const $block = mountBlock();

        group($block);

        const ids = [...document.querySelectorAll('#range_block_openai > .inline-drawer')].map(each => each.id);
        expect(ids).toEqual(['g-one', 'g-two', 'g-empty']);
        const drawer = document.getElementById('g-one');
        expect(drawer.classList.contains('test-drawer')).toBe(true);
        expect(drawer.querySelector(':scope > .inline-drawer-header b').textContent).toBe('One');
        expect(drawer.querySelector('.sb-group-meta').textContent).toBe('First group');
        expect(drawer.querySelector(':scope > .inline-drawer-content').style.display).toBe('none');
    });

    test('skips a selector that matches nothing and still builds the rest of the group', () => {
        const $block = mountBlock();

        group($block);

        expect(document.getElementById('g-one').querySelectorAll(':scope > .inline-drawer-content > *')).toHaveLength(1);
        expect(document.getElementById('g-empty').querySelectorAll(':scope > .inline-drawer-content > *')).toHaveLength(0);
    });

    test('does nothing the second time, so the drawers and their listeners stay', () => {
        const $block = mountBlock();
        group($block);
        const first = document.getElementById('g-one');

        group($block);

        expect(document.querySelectorAll('#g-one')).toHaveLength(1);
        expect(document.getElementById('g-one')).toBe(first);
        expect($block.data('sb-grouped')).toBe(true);
    });

    test('does nothing when the container is missing', () => {
        document.body.innerHTML = '';
        expect(() => group(globalThis.$('#range_block_openai'))).not.toThrow();
        expect(document.querySelector('.inline-drawer')).toBeNull();
    });

    test('sets the search aliases of a regrouped group, joined by a bar', () => {
        group(mountBlock());

        expect(document.getElementById('g-one').getAttribute('data-sb-search-aliases')).toBe('Old One|Older One');
        expect(document.getElementById('g-two').hasAttribute('data-sb-search-aliases')).toBe(false);
    });

    test('hides the groups that hold nothing visible once it has built them', () => {
        group(mountBlock());

        expect(document.getElementById('g-empty').style.display).toBe('none');
        expect(document.getElementById('g-one').style.display).not.toBe('none');
    });
});

describe('the stored state of a drawer', () => {
    test('opens a drawer that was stored as expanded, and closes one stored as collapsed', () => {
        const storage = createStorage({
            'TestDrawerState:g-one': 'true',
            'TestDrawerState:g-two': 'false',
        });

        group(mountBlock(), { persistence: { keyPrefix: 'TestDrawerState:', storage, resetScrollHeight: jest.fn() } });

        const open = document.getElementById('g-one');
        expect(open.querySelector(':scope > .inline-drawer-content').style.display).toBe('block');
        expect(open.querySelector(':scope > .inline-drawer-header .inline-drawer-icon').classList.contains('up')).toBe(true);
        const closed = document.getElementById('g-two');
        expect(closed.querySelector(':scope > .inline-drawer-content').style.display).toBe('none');
        expect(closed.querySelector(':scope > .inline-drawer-header .inline-drawer-icon').classList.contains('down')).toBe(true);
    });

    test('writes the state when the toggle event fires, under the prefix and the drawer id', () => {
        const storage = createStorage();
        group(mountBlock(), { persistence: { keyPrefix: 'TestDrawerState:', storage, resetScrollHeight: jest.fn() } });
        const drawer = document.getElementById('g-one');
        const icon = drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');

        icon.classList.replace('down', 'up');
        globalThis.$(drawer).trigger('inline-drawer-toggle');
        expect(storage.setItem).toHaveBeenLastCalledWith('TestDrawerState:g-one', 'true');

        icon.classList.replace('up', 'down');
        globalThis.$(drawer).trigger('inline-drawer-toggle');
        expect(storage.setItem).toHaveBeenLastCalledWith('TestDrawerState:g-one', 'false');
    });

    test('keeps no state when the grouping has no persistence', () => {
        group(mountBlock(), { persistence: undefined });
        const drawer = document.getElementById('g-one');
        drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon').classList.replace('down', 'up');

        expect(() => globalThis.$(drawer).trigger('inline-drawer-toggle')).not.toThrow();

        expect(globalThis.$(drawer).data('sbDrawerPersistenceBound')).toBeUndefined();
        expect(drawer.querySelector(':scope > .inline-drawer-content').style.display).toBe('none');
    });
});

describe('createSettingsDrawer', () => {
    test('marks a Chat Completion heading as a settings category and translates its description', () => {
        const $drawer = createSettingsDrawer({ id: 'x-names', title: 'Names', description: 'Pick one', categoryHeading: true }, { drawerClass: 'test-drawer' });

        const drawer = $drawer.get(0);
        expect(drawer.querySelector('b').classList.contains('sb-settings-category-title')).toBe(true);
        expect(drawer.querySelector('b').parentElement.classList.contains('sb-settings-category-heading')).toBe(true);
        expect(drawer.querySelector('.sb-group-meta').getAttribute('data-i18n')).toBe('Pick one');
    });

    test('keeps the heading of a group without the flag plain', () => {
        const $drawer = createSettingsDrawer({ id: 'x-editor', title: 'Editor', description: 'Edit it' }, { drawerClass: 'test-drawer' });

        const drawer = $drawer.get(0);
        expect(drawer.querySelector('b').classList.contains('sb-settings-category-title')).toBe(false);
        expect(drawer.querySelector('.sb-group-meta').hasAttribute('data-i18n')).toBe(false);
    });

    test('draws a plain heading by default, the way a Text Completion drawer has it', () => {
        const $drawer = createSettingsDrawer({ id: 'x-text', title: 'Text', description: 'Plain' }, { drawerClass: 'sb-textgen-settings-drawer' });

        const drawer = $drawer.get(0);
        expect(drawer.className).toBe('inline-drawer wide100p flexFlowColumn sb-textgen-settings-drawer');
        expect(drawer.querySelector('b').className).toBe('');
        expect(drawer.querySelector('.sb-group-meta').hasAttribute('data-i18n')).toBe(false);
    });

    test('adds the sampling help link, and a click on it does not toggle the drawer', () => {
        const $drawer = createSettingsDrawer({ id: 'x-sampling', title: 'Sampling', description: '', samplingDocsLink: true }, { drawerClass: 'test-drawer' });
        const drawer = $drawer.get(0);
        const link = drawer.querySelector('.sb-sampling-docs-link');
        const onHeaderClick = jest.fn();
        drawer.querySelector('.inline-drawer-header').addEventListener('click', onHeaderClick);

        link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

        expect(link.getAttribute('href')).toBe('https://docs.sillytavern.app/usage/common-settings/');
        expect(drawer.querySelector('.sb-sampling-title-row b').textContent).toBe('Sampling');
        expect(onHeaderClick).not.toHaveBeenCalled();
    });

    test('binds no persistence without the persistence option', () => {
        const $drawer = createSettingsDrawer({ id: 'x-text', title: 'Text', description: '' }, { drawerClass: 'd' });

        expect($drawer.data('sbDrawerPersistenceBound')).toBeUndefined();
    });
});

describe('syncGroupedSettingsVisibility', () => {
    function mountGroups() {
        document.body.innerHTML = `
            <div id="host">
                <div id="shown-by-content" class="drawer">
                    <div class="inline-drawer-content"><div data-source="openai"></div></div>
                </div>
                <div id="hidden-by-content" class="drawer">
                    <div class="inline-drawer-content"><div style="display:none"></div></div>
                </div>
                <div id="boxed-body" class="drawer">
                    <div class="sb-prompting-group-body"><div data-source="claude" style="display:none"></div></div>
                </div>
                <div id="flattened" class="drawer">
                    <div class="sb-settings-flat-header"><b>Heading</b></div>
                    <div class="range-block"><div data-source="claude"></div><div data-source="openai" style="display:none"></div></div>
                </div>
                <div id="flattened-empty" class="drawer">
                    <div class="sb-settings-flat-header"><b>Heading</b></div>
                    <div class="range-block"><div data-source="claude" style="display:none"></div></div>
                </div>
                <div id="sourceless-block" class="drawer">
                    <div class="inline-drawer-content"><div class="range-block"><input></div></div>
                </div>
            </div>`;
    }

    test('shows a group that holds a visible drawer block, and hides one whose blocks are all hidden', () => {
        mountGroups();

        syncGroupedSettingsVisibility('#host .drawer');

        expect(document.getElementById('shown-by-content').style.display).not.toBe('none');
        expect(document.getElementById('hidden-by-content').style.display).toBe('none');
        expect(document.getElementById('sourceless-block').style.display).not.toBe('none');
    });

    test('reads the blocks of a boxed Prompting group from its body', () => {
        mountGroups();

        syncGroupedSettingsVisibility('#host .drawer');

        expect(document.getElementById('boxed-body').style.display).toBe('none');
    });

    test('reads the blocks of a flattened group from its own children after the header', () => {
        mountGroups();

        syncGroupedSettingsVisibility('#host .drawer');

        expect(document.getElementById('flattened').style.display).not.toBe('none');
        expect(document.getElementById('flattened-empty').style.display).toBe('none');
    });

    test('shows a hidden group again when a block becomes visible', () => {
        mountGroups();
        syncGroupedSettingsVisibility('#host .drawer');
        expect(document.getElementById('hidden-by-content').style.display).toBe('none');

        document.querySelector('#hidden-by-content .inline-drawer-content > div').style.display = '';
        syncGroupedSettingsVisibility('#host .drawer');

        expect(document.getElementById('hidden-by-content').style.display).not.toBe('none');
    });
});
