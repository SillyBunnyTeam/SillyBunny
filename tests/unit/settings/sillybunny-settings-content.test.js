/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { describe, test, expect, beforeAll, afterAll, afterEach } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLASSIC_SCROLLBARS_ATTRIBUTE, SB_DATA_SECURITY_CONTAINER_ID, SB_USER_SETTINGS_CONTAINER_IDS, SB_FLAT_SECTION_CLASS, SB_FLAT_SECTION_TOP_CLASS, SB_SETTINGS_SECTION_ORDER, flattenNestedSettingsDrawers, measureScrollbarWidth, splitUserSettingsContent, syncClassicScrollbars } from '../../../public/scripts/sillybunny-settings-content.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const indexHtml = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');

/** Moves the authored settings block into a column the way the right shell does, then splits it. */
function splitAuthoredSettings() {
    const page = new DOMParser().parseFromString(indexHtml, 'text/html');
    const block = document.adoptNode(page.getElementById('user-settings-block'));
    const originalContent = document.createElement('div');
    originalContent.append(...block.childNodes);
    return splitUserSettingsContent(originalContent);
}

describe('Data & Security settings split', () => {
    let previousCSS;
    beforeAll(() => {
        previousCSS = globalThis.CSS;
        // jsdom does not supply `CSS.escape`. The split escapes only plain section ids, so a pass-through is enough.
        globalThis.CSS = { ...previousCSS, escape: value => String(value) };
    });
    afterAll(() => {
        globalThis.CSS = previousCSS;
    });

    test('hands every Data & Security row to the container, Import & Restore last', () => {
        const split = splitAuthoredSettings();
        expect(split.missing).toEqual([]);
        expect(split.dataSecurity.id).toBe(SB_DATA_SECURITY_CONTAINER_ID);

        const children = [...split.dataSecurity.children];
        const ids = children.map(child => child.id || child.querySelector('#version_display')?.id);
        expect(ids).toEqual([
            'UI-language-block',
            'account_controls',
            'user_stats_controls',
            'version_display',
            'user-settings-utility-actions',
            'user_backup_controls',
            'settings_snapshots_controls',
            'SillyTavernImportSection',
        ]);
    });

    test('leaves the grouping of the container to the Data & Security presenter', () => {
        const { dataSecurity } = splitAuthoredSettings();
        expect(dataSecurity.querySelector('[data-sb-category]')).toBeNull();
        expect(dataSecurity.querySelector('#SillyTavernImportSection')).not.toBeNull();
        expect(dataSecurity.querySelector('#sb-import-tools-outlet')).not.toBeNull();
    });
});

describe('Messages settings groups', () => {
    let previousCSS;
    beforeAll(() => {
        previousCSS = globalThis.CSS;
        globalThis.CSS = { ...previousCSS, escape: value => String(value) };
    });
    afterAll(() => {
        globalThis.CSS = previousCSS;
    });

    const bodyOf = (container, id) => container.querySelector(`[data-sb-category="${id}"] > .sb-settings-category-body`);

    test('moves every required section into the page', () => {
        expect(splitAuthoredSettings().missing).toEqual([]);
    });

    test.each([
        ['auto-swipe', '#auto_swipe', ['auto_swipe', 'auto_swipe_minimum_length', 'auto_swipe_blacklist', 'auto_swipe_blacklist_threshold']],
        ['auto-continue', '#auto_continue_enabled', ['auto_continue_enabled', 'auto_continue_allow_chat_completions', 'auto_continue_target_length']],
        ['smooth-streaming', '#smooth_streaming', ['smooth_streaming', 'smooth_streaming_no_think', 'smooth_streaming_speed']],
    ])('%s is its own group, led by the switch that enables it', (id, enabler, controls) => {
        const body = bodyOf(splitAuthoredSettings().replies, id);
        expect(body.dataset.sbEnabledBy).toBe(enabler);
        const ids = controls.map(control => body.querySelector(`#${control}`)?.id);
        expect(ids).toEqual(controls);
        const first = body.querySelector(':scope > :is(.checkbox_label, .ds-row, label)');
        expect(first.contains(body.querySelector(enabler))).toBe(true);
    });

    test('the swipes group is titled Swipes, and Smooth Streaming has no description of its own', () => {
        const { replies } = splitAuthoredSettings();
        const heading = id => replies.querySelector(`[data-sb-category="${id}"] .sb-settings-category-heading`);
        expect(heading('swipes').querySelector('.sb-settings-category-title').textContent).toBe('Swipes');
        expect(heading('swipes').querySelector('.sb-settings-category-title').dataset.i18n).toBe('Swipes');
        expect(heading('smooth-streaming').querySelector('.sb-settings-category-title').textContent).toBe('Smooth Streaming');
        expect(heading('smooth-streaming').querySelector('small')).toBeNull();
    });

    test('the Smooth Streaming slider is titled Speed', () => {
        const row = splitAuthoredSettings().replies.querySelector('#smooth_streaming_speed_control');
        expect(row.querySelector('.ds-row-label').textContent).toBe('Speed');
        expect(row.querySelector('.ds-row-label').dataset.i18n).toBe('Speed');
        expect(row.querySelector('#smooth_streaming_speed_counter').getAttribute('aria-label')).toBe('Speed');
    });

    test('Aggressive DOM Unloading is enabled by its own switch', () => {
        const group = splitAuthoredSettings().messages.querySelector('[name="AggressiveDomUnloadToggles"]');
        expect(group.dataset.sbEnabledBy).toBe('#aggressive_dom_unload');
    });

    test('the group titles of the tabs that follow the contract are group headings', () => {
        const split = splitAuthoredSettings();
        const titles = container => [...container.querySelectorAll('.sb-settings-category-title')];
        for (const tab of [split.messages, split.appearance]) {
            expect(titles(tab).length).toBeGreaterThan(0);
            expect(titles(tab).every(title => title.classList.contains('ds-pref-group-heading'))).toBe(true);
        }
    });
});

describe('Interface settings groups', () => {
    let previousCSS;
    beforeAll(() => {
        previousCSS = globalThis.CSS;
        globalThis.CSS = { ...previousCSS, escape: value => String(value) };
    });
    afterAll(() => {
        globalThis.CSS = previousCSS;
    });

    const order = SB_SETTINGS_SECTION_ORDER.interface;
    const byId = id => [...order.entries, ...SB_SETTINGS_SECTION_ORDER.bars.entries].find(entry => entry.id === id);

    test('is built to the page contract, with the page-level groups in reading order', () => {
        expect(order.contract).toBe(true);
        expect(order.entries.map(entry => entry.id ?? 'section')).toEqual([
            'interface', 'desktop', 'mobile',
            'typing', 'section', 'stscript', 'miscellaneous', 'settings-controls',
        ]);
    });

    test('titles the first group General, describes Mobile by its button size, and gives Bottom Bar no description', () => {
        expect(byId('interface')).toMatchObject({ title: 'General', description: 'Choose the splash character and Compact Mode' });
        expect(byId('mobile').description).toBe('Adjust the button size on phones');
        expect(byId('bottom-bar')).toMatchObject({ title: 'Bottom Bar', body: '#sb-bottom-bar-settings' });
        expect(byId('bottom-bar').description).toBeUndefined();
    });

    test('keeps the device of each group', () => {
        expect(byId('interface').className).toBeUndefined();
        expect(byId('bottom-bar').className).toBeUndefined();
        expect(byId('desktop').className).toBe('sb-desktop-setting');
        expect(byId('mobile').className).toBe('sb-mobile-setting');
    });

    test('the lists that the page builds at run time are named by their ids', () => {
        expect([...order.entries, ...SB_SETTINGS_SECTION_ORDER.bars.entries].filter(entry => entry.body).map(entry => entry.body)).toEqual([
            '#sb-interface-settings-body',
            '#sb-desktop-settings-outlet',
            '#sb-mobile-settings-outlet',
            '#sb-bottom-bar-settings',
        ]);
    });

    test('the markup holds no Desktop or Mobile drawer and no Parser Flags label any more', () => {
        const page = new DOMParser().parseFromString(indexHtml, 'text/html');
        expect(page.getElementById('DesktopSection')).toBeNull();
        expect(page.getElementById('MobileSection')).toBeNull();
        expect(page.querySelector('[data-i18n="Parser Flags"]')).toBeNull();
        expect(page.getElementById('stscript_parser_flag_strict_escaping')).not.toBeNull();
        expect(page.getElementById('stscript_parser_flag_replace_getvar')).not.toBeNull();
    });

    test('the groups that the order names from the markup are the group headings, once the order has run', () => {
        const split = splitAuthoredSettings();
        const titles = [...split.interface.querySelectorAll('.sb-settings-category-title')];
        expect(titles.map(title => title.textContent.trim())).toEqual(['Typing', 'STscript Settings', 'Miscellaneous', 'Settings Controls']);
        expect(titles.every(title => title.classList.contains('ds-pref-group-heading'))).toBe(true);
    });
});

describe('Interface and Bars settings groups', () => {
    const order = SB_SETTINGS_SECTION_ORDER.interface;

    test('puts Slider Mode in the place of the Zen Sliders and Mad Lab Mode switches', () => {
        const visual = order.entries.find(entry => entry.id === 'settings-controls');
        expect(visual.rows).toContain('#sb-slider-mode');
        expect(visual.rows).not.toContain('#enableZenSliders');
        expect(visual.rows).not.toContain('#enableLabMode');
        expect(visual.rows.indexOf('#sb-slider-mode')).toBe(0);
    });

    test('names one Top Bar Label group and one Custom Text group, with none for the phone', () => {
        const sections = SB_SETTINGS_SECTION_ORDER.bars.entries.map(entry => entry.section).filter(Boolean);
        expect(sections).toEqual(expect.arrayContaining(['#sb-topbar-label-drawer', '[data-sb-category="topbar-custom-text"]']));
        expect(sections.filter(section => /mobile/.test(section))).toEqual([]);
    });
});

describe('Account popup', () => {
    test('leaves Settings Snapshots and Download Backup to Data & Security', () => {
        const templateHtml = readFileSync(path.join(repoRoot, 'public', 'scripts', 'templates', 'userProfile.html'), 'utf8');
        const template = new DOMParser().parseFromString(templateHtml, 'text/html');
        expect(template.querySelector('.userSettingsSnapshotsButton')).toBeNull();
        expect(template.querySelector('.userBackupButton')).toBeNull();

        // With accounts off, Change Password hides, and an Account Actions heading over nothing would remain.
        const accountActions = template.querySelector('h3[data-i18n="Account Actions"]').parentElement;
        expect(accountActions.hasAttribute('data-require-accounts')).toBe(true);
        expect(accountActions.querySelector('.userChangePasswordButton')).not.toBeNull();
    });
});

describe('flattening settings drawers', () => {
    /** A drawer as the settings markup writes it: a header and a content wrapper. */
    function drawer(id) {
        const element = document.createElement('div');
        element.id = id;
        element.className = 'inline-drawer';
        element.innerHTML = '<div class="inline-drawer-toggle inline-drawer-header"><b></b><div class="inline-drawer-icon"></div></div><div class="inline-drawer-content"></div>';
        element.querySelector('b').textContent = id;
        return element;
    }

    const levelOf = element => ({
        flat: element.classList.contains(SB_FLAT_SECTION_CLASS),
        top: element.classList.contains(SB_FLAT_SECTION_TOP_CLASS),
    });

    test('the heading of a flattened drawer is no control, whether the keyboard and accessibility passes marked the toggle before or after', () => {
        const root = document.createElement('div');
        const marked = drawer('marked');
        const toggle = marked.querySelector('.inline-drawer-toggle');
        toggle.classList.add('interactable');
        toggle.setAttribute('tabindex', '0');
        toggle.setAttribute('role', 'button');
        toggle.setAttribute('aria-expanded', 'false');
        root.append(marked);

        flattenNestedSettingsDrawers(root, { includeTopLevel: true });

        expect(toggle.className).toBe('sb-settings-flat-header');
        expect(toggle.hasAttribute('tabindex')).toBe(false);
        expect(toggle.hasAttribute('role')).toBe(false);
        expect(toggle.hasAttribute('aria-expanded')).toBe(false);
    });

    test('a drawer inside another one is a subsection when both exist on the first run', () => {
        const root = document.createElement('div');
        const outer = drawer('outer');
        const inner = drawer('inner');
        outer.querySelector('.inline-drawer-content').append(inner);
        root.append(outer);

        flattenNestedSettingsDrawers(root, { includeTopLevel: true });

        expect(levelOf(outer)).toEqual({ flat: true, top: true });
        expect(levelOf(inner)).toEqual({ flat: true, top: false });
    });

    test('a drawer that is built inside a section after it was flattened is a subsection too', () => {
        const root = document.createElement('div');
        const outer = drawer('outer');
        root.append(outer);
        flattenNestedSettingsDrawers(root, { includeTopLevel: true });

        const inner = drawer('inner');
        outer.append(inner);
        flattenNestedSettingsDrawers(root, { includeTopLevel: true });

        expect(levelOf(outer)).toEqual({ flat: true, top: true });
        expect(levelOf(inner)).toEqual({ flat: true, top: false });
    });

    test('a drawer inside a boxed group or a row is a subsection, with no drawer around it', () => {
        const root = document.createElement('div');
        const group = document.createElement('div');
        group.className = 'ds-pref-group';
        const row = document.createElement('div');
        row.className = 'ds-row';
        const inGroup = drawer('in-group');
        const inRow = drawer('in-row');
        const free = drawer('free');
        row.append(inRow);
        group.append(row, inGroup);
        root.append(group, free);

        flattenNestedSettingsDrawers(root, { includeTopLevel: true });

        expect(levelOf(inGroup)).toEqual({ flat: true, top: false });
        expect(levelOf(inRow)).toEqual({ flat: true, top: false });
        expect(levelOf(free)).toEqual({ flat: true, top: true });
    });

    test('a section that is moved into a boxed row after it was flattened becomes a subsection on the next run', () => {
        const root = document.createElement('div');
        const moved = drawer('moved');
        const stays = drawer('stays');
        root.append(moved, stays);
        flattenNestedSettingsDrawers(root, { includeTopLevel: true });
        expect(levelOf(moved)).toEqual({ flat: true, top: true });

        const group = document.createElement('div');
        group.className = 'ds-pref-group';
        const row = document.createElement('div');
        row.className = 'ds-row';
        group.append(row);
        root.append(group);
        row.append(moved);
        flattenNestedSettingsDrawers(root, { includeTopLevel: true });

        expect(levelOf(moved)).toEqual({ flat: true, top: false });
        expect(levelOf(stays)).toEqual({ flat: true, top: true });
    });

    test('a root that sits inside a boxed group keeps its own sections at the top level', () => {
        const outside = document.createElement('div');
        outside.className = 'ds-pref-group';
        const outsideRow = document.createElement('div');
        outsideRow.className = 'ds-row';
        const root = document.createElement('div');
        const section = drawer('section');
        root.append(section);
        outsideRow.append(root);
        outside.append(outsideRow);

        flattenNestedSettingsDrawers(root, { includeTopLevel: true });
        expect(levelOf(section)).toEqual({ flat: true, top: true });

        flattenNestedSettingsDrawers(root, { includeTopLevel: true });
        expect(levelOf(section)).toEqual({ flat: true, top: true });
    });

    test('a run after everything is flattened and moved changes nothing', () => {
        const root = document.createElement('div');
        const group = document.createElement('div');
        group.className = 'ds-pref-group';
        const moved = drawer('moved');
        const stays = drawer('stays');
        root.append(moved, stays, group);
        flattenNestedSettingsDrawers(root, { includeTopLevel: true });
        group.append(moved);
        flattenNestedSettingsDrawers(root, { includeTopLevel: true });
        const before = root.innerHTML;

        expect(flattenNestedSettingsDrawers(root, { includeTopLevel: true })).toBe(0);
        expect(root.innerHTML).toBe(before);
        expect(levelOf(moved)).toEqual({ flat: true, top: false });
        expect(levelOf(stays)).toEqual({ flat: true, top: true });
    });

    test('a later run without top-level flattening unwraps a drawer inside a flattened section', () => {
        const root = document.createElement('div');
        const outer = drawer('outer');
        root.append(outer);
        flattenNestedSettingsDrawers(root, { includeTopLevel: true });

        const inner = drawer('inner');
        outer.append(inner);

        expect(flattenNestedSettingsDrawers(root)).toBe(1);
        expect(levelOf(inner)).toEqual({ flat: true, top: false });
    });
});

describe('Search aliases of regrouped settings', () => {
    let previousCSS;
    beforeAll(() => {
        previousCSS = globalThis.CSS;
        globalThis.CSS = { ...previousCSS, escape: value => String(value) };
    });
    afterAll(() => {
        globalThis.CSS = previousCSS;
    });

    const aliasesOf = (container, selector) => container.querySelector(selector)?.getAttribute('data-sb-search-aliases') ?? null;

    test('a group keeps the name it had before as a pipe-separated alias', () => {
        const { replies, interface: interfacePage } = splitAuthoredSettings();
        for (const id of ['swipes', 'auto-swipe', 'auto-continue']) {
            expect(aliasesOf(replies, `[data-sb-category="${id}"]`)).toBe('Swipes and Continue');
        }
        expect(aliasesOf(interfacePage, '[data-sb-category="stscript"]')).toBe('Parser Flags');
    });

    test('a group that the page builds at run time carries its alias in the order', () => {
        const entry = SB_SETTINGS_SECTION_ORDER.interface.entries.find(item => item.id === 'desktop');
        expect(entry.searchAliases).toEqual(['Desktop Navigation']);
    });

    test('a group without a former name has no alias attribute', () => {
        const { replies } = splitAuthoredSettings();
        expect(aliasesOf(replies, '[data-sb-category="smooth-streaming"]')).toBeNull();
    });
});

describe('classic scrollbars', () => {
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const originalClientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');

    /** jsdom has no layout, so a box that is 100px wide has the scrollbar that the test gives it. */
    function giveScrollbar(width) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 100 });
        Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get: () => 100 - width });
    }

    afterEach(() => {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
        Object.defineProperty(Element.prototype, 'clientWidth', originalClientWidth);
        document.documentElement.removeAttribute(CLASSIC_SCROLLBARS_ATTRIBUTE);
    });

    test('measures what a scrollbar takes from a box, and leaves no probe behind', () => {
        giveScrollbar(10);

        expect(measureScrollbarWidth()).toBe(10);
        expect(document.body.children).toHaveLength(0);
    });

    test('writes the attribute when scrollbars take room and removes it when they do not', () => {
        giveScrollbar(10);
        expect(syncClassicScrollbars()).toBe(true);
        expect(document.documentElement.hasAttribute(CLASSIC_SCROLLBARS_ATTRIBUTE)).toBe(true);

        giveScrollbar(0);
        expect(syncClassicScrollbars()).toBe(false);
        expect(document.documentElement.hasAttribute(CLASSIC_SCROLLBARS_ATTRIBUTE)).toBe(false);
    });

    test('writes nothing when the answer is the same', () => {
        giveScrollbar(10);
        const records = [];
        const observer = new MutationObserver(batch => records.push(...batch));
        observer.observe(document.documentElement, { attributes: true });

        syncClassicScrollbars();
        syncClassicScrollbars();
        records.push(...observer.takeRecords());
        observer.disconnect();

        expect(records).toHaveLength(1);
    });
});

describe('settings rows inventory guard', () => {
    const allowlist = JSON.parse(
        readFileSync(path.join(repoRoot, 'tests', 'support', 'fixtures', 'settings-rows-allowlist.json'), 'utf8'),
    );
    const controlSelector = 'input, select, textarea, button, .menu_button, toolcool-color-picker';
    let previousCSS;

    beforeAll(() => {
        previousCSS = globalThis.CSS;
        globalThis.CSS = { ...previousCSS, escape: value => String(value) };
    });

    afterAll(() => {
        globalThis.CSS = previousCSS;
    });

    function splitWithOriginal() {
        const page = new DOMParser().parseFromString(indexHtml, 'text/html');
        const block = document.adoptNode(page.getElementById('user-settings-block'));
        const originalContent = document.createElement('div');
        originalContent.append(...block.childNodes);
        return { originalContent, split: splitUserSettingsContent(originalContent) };
    }

    function describeControl(element) {
        const tag = element.tagName.toLowerCase();
        const id = element.id ? `#${element.id}` : '';
        const name = element.getAttribute('name') ? `[name="${element.getAttribute('name')}"]` : '';
        return `${tag}${id}${name}`;
    }

    function matchesAllowlist(control, root, entries) {
        for (const entry of entries) {
            for (const container of root.querySelectorAll(entry.selector)) {
                if (container === control || container.contains(control)) {
                    return entry.selector;
                }
            }
        }
        return null;
    }

    test.each(Object.keys(SB_USER_SETTINGS_CONTAINER_IDS))('every control in %s sits in an ordered group or the allow-list, with no stale allow-list entries', (tab) => {
        const { split } = splitWithOriginal();
        const root = split[tab];
        const order = SB_SETTINGS_SECTION_ORDER[tab];
        const orderedRoots = [];
        for (const entry of order.entries) {
            const target = entry.section
                ? root.querySelector(entry.section)
                : (entry.id ? root.querySelector(`.sb-settings-category[data-sb-category="${entry.id}"]`) : null);
            if (target) orderedRoots.push(target);
        }

        const tabAllowlist = allowlist.tabs[tab] ?? [];
        const matchedAllowlistSelectors = new Set();
        const unmapped = [];

        for (const control of root.querySelectorAll(controlSelector)) {
            if (orderedRoots.some(ordered => ordered.contains(control))) {
                continue;
            }
            const allowedSelector = matchesAllowlist(control, root, tabAllowlist);
            if (allowedSelector) {
                matchedAllowlistSelectors.add(allowedSelector);
            } else {
                unmapped.push(describeControl(control));
            }
        }

        expect(unmapped).toEqual([]);
        const staleAllowlist = tabAllowlist
            .map(entry => entry.selector)
            .filter(selector => !matchedAllowlistSelectors.has(selector));
        expect(staleAllowlist).toEqual([]);
    });

    test('leftover controls in #user-settings-block after split match the allow-list with no stale entries', () => {
        const { originalContent } = splitWithOriginal();
        const matched = new Set();
        const unexpected = [];

        for (const control of originalContent.querySelectorAll(controlSelector)) {
            const allowedSelector = matchesAllowlist(control, originalContent, allowlist.leftoverInUserSettingsBlock);
            if (allowedSelector) {
                matched.add(allowedSelector);
            } else {
                unexpected.push(describeControl(control));
            }
        }

        expect(unexpected).toEqual([]);
        const stale = allowlist.leftoverInUserSettingsBlock
            .map(entry => entry.selector)
            .filter(selector => !matched.has(selector));
        expect(stale).toEqual([]);
    });

    test('every rows selector in SB_SETTINGS_SECTION_ORDER resolves statically or is allow-listed as runtime-built', () => {
        const { split } = splitWithOriginal();
        const runtimeByKey = new Map(
            allowlist.runtimeBuiltRows.map(entry => [`${entry.tab}:${entry.entryId}:${entry.selector}`, entry]),
        );
        const matchedRuntimeKeys = new Set();
        const unresolved = [];

        for (const tab of Object.keys(SB_USER_SETTINGS_CONTAINER_IDS)) {
            const root = split[tab];
            for (const entry of SB_SETTINGS_SECTION_ORDER[tab].entries) {
                if (!Array.isArray(entry.rows)) continue;
                const categoryRoot = entry.id
                    ? root.querySelector(`.sb-settings-category[data-sb-category="${entry.id}"]`)
                    : null;
                const lookupRoot = categoryRoot ?? root;
                for (const selector of entry.rows) {
                    const key = `${tab}:${entry.id}:${selector}`;
                    const resolved = lookupRoot.querySelector(selector);
                    if (resolved) {
                        if (runtimeByKey.has(key)) {
                            unresolved.push(`stale runtimeBuiltRows entry (now exists in static markup): ${key}`);
                        }
                        continue;
                    }
                    if (runtimeByKey.has(key)) {
                        matchedRuntimeKeys.add(key);
                    } else {
                        unresolved.push(key);
                    }
                }
            }
        }

        expect(unresolved).toEqual([]);
        const staleRuntime = [...runtimeByKey.keys()].filter(key => !matchedRuntimeKeys.has(key));
        expect(staleRuntime).toEqual([]);
    });
});
