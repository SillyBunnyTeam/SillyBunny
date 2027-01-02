/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { importTabsModule } from '../../support/util/tabs-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const cssSource = readFileSync(path.join(repoRoot, 'public', 'css', 'sillybunny-tabs.css'), 'utf8');
const mobileCss = readFileSync(path.join(repoRoot, 'public', 'css', 'sillybunny-mobile-shell.css'), 'utf8');

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

async function openInterfaceSettings(options = {}) {
    loaded?.cleanup();
    loaded = await importTabsModule(options);
    loaded.shell.openTab('right', 'appearance');
    await loaded.flush();
    loaded.shell.openTab('right', 'interface');
    await loaded.flush();
    return loaded;
}

describe('Customize shortcut routes', () => {
    test.each([['settings', 'appearance'], ['background', 'backgrounds']])('the %s slot and openTab open %s', async (stored, expected) => {
        loaded = await importTabsModule({ storage: { 'sb-shortcut-left': `right:${stored}`, 'sb-right-tab': 'messages' } });
        const selected = () => document.querySelector('.sb-settings-tab[aria-selected="true"]')?.dataset.sbSettingsTab;
        document.getElementById('sb-shortcut-left').click();
        await loaded.flush();
        expect(selected()).toBe(expected);
        loaded.shell.openTab('right', 'interface');
        loaded.shell.openTab('right', stored);
        await loaded.flush();
        expect(selected()).toBe(expected);
        expect(document.getElementById('sb-shortcut-left-select').value).toBe(`right:${stored}`);
    });
});

describe('Backend shortcut routes', () => {
    test.each([
        ['left:presets', 'left:prompting'],
        ['left:api', 'left:connections'],
        ['left:advanced-formatting', 'left:context'],
        ['left:world-info', 'characters:world-info'],
        ['left:editor', 'left:editor'],
        ['right:extensions', 'right:extensions'],
    ])('migrates stored shortcut %s to %s without crossing shell boundaries', async (stored, expected) => {
        await openInterfaceSettings({
            storage: { 'sb-shortcut-left': stored },
        });
        const select = /** @type {HTMLSelectElement} */ (document.querySelector('#sb-quick-access-shortcuts-drawer select[data-sb-shortcut-slot="left"], #sb-shortcut-slot-left, #sb-quick-access-shortcuts-drawer select'));
        expect(select).toBeInstanceOf(HTMLSelectElement);
        expect(select.value).toBe(expected);
    });

    test('keeps characters:editor inside the Characters section without remapping it to Backend', async () => {
        loaded = await importTabsModule();
        loaded.shell.openTab('characters', 'editor');
        expect(document.getElementById('sb-character-toggle').classList.contains('sb-settings-active')).toBe(true);
        expect(document.querySelector('#sb-settings-tab-list [data-sb-settings-tab="editor"]')?.getAttribute('aria-selected')).toBe('true');

        loaded.shell.openTab('left', 'editor');
        expect(document.getElementById('sb-left-shell-toggle').classList.contains('sb-settings-active')).toBe(true);
        expect(document.querySelector('#sb-settings-tab-list [data-sb-settings-tab="editor"]')?.getAttribute('aria-selected')).toBe('true');
    });

    test('lists the canonical Backend targets in the Quick Access slot selector', async () => {
        await openInterfaceSettings();
        const select = /** @type {HTMLSelectElement} */ (document.querySelector('#sb-quick-access-shortcuts-drawer select'));
        expect(select).toBeInstanceOf(HTMLSelectElement);
        const leftValues = [...select.options]
            .map(opt => opt.value)
            .filter(value => value.startsWith('left:'));
        expect(leftValues).toEqual([
            'left:connections', 'left:sampling', 'left:prompting', 'left:editor', 'left:context', 'left:agents',
        ]);
        const allValues = [...select.options].map(opt => opt.value);
        expect(allValues).toContain('action:search');
    });
});

describe('topbar label title', () => {
    test('flushes configured label settings immediately after storage writes and renders one shared label group', async () => {
        await openInterfaceSettings();

        const labelDrawer = document.getElementById('sb-topbar-label-drawer');
        expect(labelDrawer).not.toBeNull();
        expect(labelDrawer.classList.contains('sb-desktop-setting')).toBe(false);
        expect(labelDrawer.classList.contains('sb-mobile-setting')).toBe(false);
        expect(labelDrawer.textContent).toContain('Choose what the center label shows');
        expect(document.getElementById('sb-topbar-label-mobile-group')).toBeNull();
        expect(document.getElementById('sb-topbar-custom-text-input-mobile')).toBeNull();
        expect(document.querySelector('#sb-topbar-label-desktop-char')?.closest('.ds-row-switch')).not.toBeNull();
        expect(document.body.textContent).toContain('This only appears in the top bar when the Custom Text switch is enabled above');

        const shortcutsDrawer = document.getElementById('sb-quick-access-shortcuts-drawer');
        expect(shortcutsDrawer).not.toBeNull();
        expect(shortcutsDrawer.classList.contains('sb-desktop-setting')).toBe(true);

        const ctxInput = /** @type {HTMLInputElement} */ (document.getElementById('sb-topbar-label-desktop-ctx'));
        expect(ctxInput.checked).toBe(true);
        ctxInput.checked = false;
        ctxInput.dispatchEvent(new Event('change', { bubbles: true }));
        expect(window.localStorage.getItem('sb-topbar-label-desktop-parts')).toBe('["char"]');
        ctxInput.checked = true;
        ctxInput.dispatchEvent(new Event('change', { bubbles: true }));
        expect(window.localStorage.getItem('sb-topbar-label-desktop-parts')).toBe('["ctx","char"]');

        const customInput = /** @type {HTMLInputElement} */ (document.getElementById('sb-topbar-custom-text-input'));
        customInput.value = 'Immediate';
        customInput.dispatchEvent(new Event('input', { bubbles: true }));
        expect(window.localStorage.getItem('sb-topbar-label-custom-text')).toBe('Immediate');
    });

    test('renders context size and character name by default on desktop, and character name alone on mobile', async () => {
        const chatContext = {
            mainApi: 'openai',
            characterId: 0,
            characters: [{ name: 'Lyra' }],
            name2: 'Lyra',
            chat: [{ mes: 'Hello' }],
            promptManager: { tokenUsage: 17899, tryGenerate: jest.fn(async () => {}) },
        };

        loaded = await importTabsModule({ storage: {}, mobile: false, context: chatContext });
        await loaded.flush();
        expect(document.getElementById('sb-topbar-title')?.textContent).toBe(`${(17899).toLocaleString()} · Lyra`);

        loaded.cleanup();
        loaded = await importTabsModule({ storage: {}, mobile: true, context: chatContext });
        await loaded.flush();
        expect(document.getElementById('sb-topbar-title')?.textContent).toBe('Lyra');

        const nonOpenAiTryGenerate = jest.fn(async () => {});
        loaded.cleanup();
        loaded = await importTabsModule({
            storage: {},
            mobile: false,
            context: {
                ...chatContext,
                mainApi: 'textgenerationwebui',
                promptManager: { tokenUsage: 17899, tryGenerate: nonOpenAiTryGenerate },
            },
        });
        await loaded.flush();
        expect(document.getElementById('sb-topbar-title')?.textContent).toBe('Lyra');
        expect(nonOpenAiTryGenerate).not.toHaveBeenCalled();
    });

    test('the title opens and closes the notification centre by a click, Enter or Space, and leaves the page behind it as it is', async () => {
        loaded = await importTabsModule({ context: { characterId: 0, name2: 'Lyra', chat: [{ mes: 'Hello' }] } });
        const title = document.getElementById('sb-topbar-title');
        const { createNotificationCentre } = loaded.mocks['scripts/sillybunny-notification-centre.js'];
        expect(title.getAttribute('role')).toBe('button');
        expect(title.getAttribute('tabindex')).toBe('0');
        expect(title.getAttribute('aria-haspopup')).toBe('dialog');
        const label = title.textContent;
        loaded.shell.openTab('left', 'connections');
        expect(createNotificationCentre).not.toHaveBeenCalled();

        title.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        await loaded.flush();
        const centre = createNotificationCentre.mock.results[0].value;
        expect(centre.open).toHaveBeenLastCalledWith({ keyboard: false, returnFocusTo: null });

        for (const key of ['Enter', ' ']) {
            const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            title.dispatchEvent(press);
            await loaded.flush();
            expect(press.defaultPrevented).toBe(true);
            expect(centre.open).toHaveBeenLastCalledWith({ keyboard: true, returnFocusTo: null });
        }
        expect(centre.open).toHaveBeenCalledTimes(3);

        centre.isOpen = true;
        title.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        await loaded.flush();
        expect(centre.close).toHaveBeenCalledWith({ restoreFocus: true });
        expect(centre.open).toHaveBeenCalledTimes(3);
        expect(createNotificationCentre).toHaveBeenCalledTimes(1);

        expect(document.documentElement.dataset.sbSettingsOpen).toBe('true');
        expect(title.textContent).toBe(label);
    });

    test('the mark beside the title and the name of the title say what the list holds', async () => {
        loaded = await importTabsModule({ context: { characterId: 0, name2: 'Lyra', chat: [{ mes: 'Hello' }] } });
        const title = document.getElementById('sb-topbar-title');
        const brand = title.parentElement;
        const { notificationStore } = loaded.mocks['scripts/sillybunny-toast-motion.js'];
        const change = (indicator) => {
            notificationStore.indicator = indicator;
            notificationStore.subscribe.mock.calls.forEach(([listener]) => listener());
            return [brand.dataset.sbNotifications, title.getAttribute('aria-label'), title.title];
        };
        const label = title.textContent;
        expect(title.getAttribute('aria-label')).toBe(`${label}, Notifications`);
        expect(change('unseen')).toEqual(['unseen', `${label}, New Notifications`, `${label}, New Notifications`]);
        // The strike moves only with the switch.
        expect(brand.dataset.sbBell).toBeUndefined();
        expect(change('dnd')).toEqual(['dnd', `${label}, Notifications, Do Not Disturb`, `${label}, Notifications, Do Not Disturb`]);
        expect(brand.dataset.sbBell).toBe('struck');
        expect(change('none')).toEqual(['none', `${label}, Notifications`, `${label}, Notifications`]);
        expect(brand.dataset.sbBell).toBe('freed');
    });

    test('the ring around the mark says that work runs and how far it is, and the name of the title says that it runs', async () => {
        loaded = await importTabsModule({ context: { characterId: 0, name2: 'Lyra', chat: [{ mes: 'Hello' }] } });
        const title = document.getElementById('sb-topbar-title');
        const brand = title.parentElement;
        const { notificationStore } = loaded.mocks['scripts/sillybunny-toast-motion.js'];
        const change = (running, indicator = 'none') => {
            Object.assign(notificationStore, { running, indicator });
            notificationStore.subscribe.mock.calls.forEach(([listener]) => listener());
            return [brand.dataset.sbWork, title.getAttribute('aria-label')];
        };
        const label = title.textContent;
        expect(brand.querySelector('.sb-topbar-ring').getAttribute('aria-hidden')).toBe('true');
        expect(brand.dataset.sbWork).toBe('none');
        expect(change({ count: 2, share: null })).toEqual(['runs', `${label}, Notifications, In Progress`]);
        expect(change({ count: 1, share: 1 / 3 }, 'unseen')).toEqual(['counts', `${label}, New Notifications, In Progress`]);
        expect(brand.style.getPropertyValue('--sb-work-share')).toBe('33%');
        expect(change({ count: 1, share: 0 }, 'dnd')).toEqual(['counts', `${label}, Notifications, Do Not Disturb, In Progress`]);
        expect(change({ count: 0, share: null })).toEqual(['none', `${label}, Notifications`]);
    });

    test('Ctrl+Shift+M opens the notification centre while the user types, and Ctrl+M still switches the chat mode', async () => {
        loaded = await importTabsModule();
        const { createNotificationCentre } = loaded.mocks['scripts/sillybunny-notification-centre.js'];
        const field = document.createElement('textarea');
        document.body.append(field);
        field.focus();
        const press = (init) => {
            const event = new KeyboardEvent('keydown', { key: 'M', ctrlKey: true, bubbles: true, cancelable: true, ...init });
            field.dispatchEvent(event);
            return event;
        };
        const mode = jest.fn();
        window.addEventListener('sb:open-conversation-workspace', mode);

        expect(press({ shiftKey: true }).defaultPrevented).toBe(true);
        await loaded.flush();
        const centre = createNotificationCentre.mock.results[0].value;
        expect(centre.open).toHaveBeenCalledWith({ keyboard: true, returnFocusTo: field });
        expect(mode).not.toHaveBeenCalled();
        press({ shiftKey: true, repeat: true });
        await loaded.flush();
        expect(centre.open).toHaveBeenCalledTimes(1);

        press({ key: 'm' });
        await loaded.flush();
        expect(mode).toHaveBeenCalledTimes(1);
        expect(centre.open).toHaveBeenCalledTimes(1);
        window.removeEventListener('sb:open-conversation-workspace', mode);
    });

    test('the last way that the user opens the notification centre decides where the focus goes, while it still loads', async () => {
        loaded = await importTabsModule();
        const { createNotificationCentre } = loaded.mocks['scripts/sillybunny-notification-centre.js'];
        const field = document.createElement('textarea');
        document.body.append(field);
        document.getElementById('sb-topbar-title').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        field.focus();
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        await loaded.flush();
        const centre = createNotificationCentre.mock.results[0].value;
        expect(centre.open.mock.calls).toEqual([[{ keyboard: true, returnFocusTo: field }]]);
    });

    test('marks the title as a visible tappable affordance in CSS without negative margin', () => {
        const titleRuleMatch = cssSource.match(/\.sb-brand-title\s*\{[^}]*\}/);
        expect(titleRuleMatch).not.toBeNull();

        const titleRule = titleRuleMatch[0];
        expect(titleRule).toContain('cursor: pointer;');
        expect(titleRule).toContain('touch-action: manipulation;');
        expect(titleRule).toContain('-webkit-user-select: none;');
        expect(titleRule).toContain('user-select: none;');
        expect(titleRule).toContain('padding: 0 6px;');
        expect(titleRule).not.toMatch(/margin:\s*-/);
        expect(cssSource).toContain('.sb-brand-title:focus-visible');
        expect(cssSource).not.toContain('.sb-brand-title.is-previewing');
    });
});

describe('icons only top bar', () => {
    test('builds one child order for every width and mode, with all controls present and no retired rails', async () => {
        const expectedLeft = [
            'sb-left-shell-toggle',
            'sb-right-shell-toggle',
            'sb-topbar-divider-search-mobile',
            'sb-topbar-search-toggle',
            'sb-topbar-divider-quick-left',
            'sb-shortcut-left',
            'sb-shortcut-slot3',
            'sb-shortcut-slot4',
        ];
        const expectedRight = [
            'sb-topbar-extension-slot',
            'sb-shortcut-slot6',
            'sb-shortcut-slot5',
            'sb-shortcut-right',
            'sb-topbar-overflow-toggle',
            'sb-topbar-divider-quick-right',
            'sb-mode-toggle',
            'sb-topbar-divider-mode-mobile',
            'sb-home-toggle',
            'sb-character-toggle',
        ];

        loaded = await importTabsModule();
        const inner = document.getElementById('sb-topbar-inner');
        const readOrder = () => ({
            left: [...inner.querySelector('.sb-topbar-group-left').children].map(el => el.id),
            right: [...inner.querySelector('.sb-topbar-group-right').children].map(el => el.id),
        });

        expect(readOrder()).toEqual({ left: expectedLeft, right: expectedRight });

        loaded.shell.setTopbarIconsOnly('desktop', true);
        expect(document.getElementById('sb-topbar-inner')).toBe(inner);
        expect(readOrder()).toEqual({ left: expectedLeft, right: expectedRight });
        expect(document.documentElement.dataset.sbTopbarIconsOnly).toBe('true');

        loaded.setViewport({ width: 390, height: 844 });
        expect(readOrder()).toEqual({ left: expectedLeft, right: expectedRight });
        expect(document.documentElement.dataset.sbTopbarIconsOnly).toBe('false');

        loaded.setViewport({ width: 1440, height: 900 });
        expect(document.documentElement.dataset.sbTopbarIconsOnly).toBe('true');

        for (const removed of ['sb-topbar-pages', 'sb-topbar-cluster-lead', 'sb-topbar-page-button', 'sb-topbar-cluster-workspace', 'data-sb-topbar-brand-cramped', 'data-sb-topbar-scroll']) {
            expect(cssSource).not.toContain(removed);
            expect(mobileCss).not.toContain(removed);
        }
    });

    test('opens Characters, Backend, and Customize from their lead buttons and yields Home while open', async () => {
        let fakeNow = 1000;
        jest.spyOn(performance, 'now').mockImplementation(() => fakeNow);

        loaded = await importTabsModule();

        const leftBtn = document.getElementById('sb-left-shell-toggle');
        const rightBtn = document.getElementById('sb-right-shell-toggle');
        const charBtn = document.getElementById('sb-character-toggle');
        const homeBtn = document.getElementById('sb-home-toggle');

        fakeNow += 500;
        charBtn.click();
        expect(document.documentElement.dataset.sbSettingsOpen).toBe('true');
        expect(charBtn.classList.contains('sb-settings-active')).toBe(true);
        expect(homeBtn.classList.contains('is-active')).toBe(false);
        expect(document.querySelectorAll('#sb-settings-tab-list [data-sb-settings-tab]').length).toBeGreaterThanOrEqual(5);

        fakeNow += 500;
        leftBtn.click();
        expect(leftBtn.classList.contains('sb-settings-active')).toBe(true);
        expect(charBtn.classList.contains('sb-settings-active')).toBe(false);
        const leftTabIds = [...document.querySelectorAll('#sb-settings-tab-list [data-sb-settings-tab]')].map(b => b.dataset.sbSettingsTab);
        expect(leftTabIds).toEqual(['connections', 'sampling', 'prompting', 'editor', 'context', 'agents']);

        fakeNow += 500;
        rightBtn.click();
        const rightTabIds = [...document.querySelectorAll('#sb-settings-tab-list [data-sb-settings-tab]')].map(b => b.dataset.sbSettingsTab);
        expect(rightTabIds).toContain('data-security');
        expect(rightTabIds).toContain('logs');

        fakeNow += 500;
        rightBtn.click();
        expect(document.documentElement.dataset.sbSettingsOpen).toBeUndefined();
        expect(rightBtn.classList.contains('sb-settings-active')).toBe(false);

        loaded.shell.setTopbarIconsOnly('desktop', true);
        fakeNow += 500;
        charBtn.click();
        expect(document.documentElement.dataset.sbSettingsOpen).toBe('true');
        expect(charBtn.classList.contains('sb-settings-active')).toBe(true);
        fakeNow += 500;
        charBtn.click();
        expect(document.documentElement.dataset.sbSettingsOpen).toBeUndefined();
        await loaded.flush();
    });

    test('mounts one Desktop Icons Only toggle, seeds from legacy key without rewriting it, and clears retired nav attributes', async () => {
        window.localStorage.clear();
        window.localStorage.setItem('sb-topbar-icons-only', 'true');
        const setItemSpy = jest.spyOn(Storage.prototype, 'setItem');

        loaded = await importTabsModule({ storage: null, autoInit: false });
        for (const retired of [
            'data-sb-mobile-nav-layout', 'data-sb-mobile-nav-mode', 'data-sb-mobile-nav-customize',
            'data-sb-mobile-nav-quick-actions', 'data-sb-mobile-nav-replacement',
            'data-sb-desktop-nav-layout', 'data-sb-desktop-nav-mode', 'data-sb-desktop-nav-customize',
            'data-sb-desktop-nav-quick-actions', 'data-sb-desktop-nav-replacement',
        ]) {
            document.documentElement.setAttribute(retired, 'vertical');
        }

        await loaded.eventSource.emit(loaded.event_types.APP_READY);
        loaded.shell.openTab('right', 'appearance');
        await loaded.flush();
        loaded.shell.openTab('right', 'interface');
        await loaded.flush();

        expect(document.documentElement.hasAttribute('data-sb-mobile-nav-layout')).toBe(false);
        expect(document.documentElement.hasAttribute('data-sb-desktop-nav-layout')).toBe(false);
        expect(document.documentElement.dataset.sbTopbarIconsOnly).toBe('true');

        const toggle = /** @type {HTMLInputElement} */ (document.getElementById('sb-desktop-topbar-icons-only-input'));
        expect(toggle).toBeInstanceOf(HTMLInputElement);
        expect(toggle.checked).toBe(true);
        expect(document.getElementById('sb-mobile-topbar-icons-only-input')).toBeNull();
        expect(document.getElementById('sb-desktop-settings-outlet').contains(toggle)).toBe(true);

        toggle.checked = false;
        toggle.dispatchEvent(new Event('change', { bubbles: true }));
        window.dispatchEvent(new Event('pagehide'));
        expect(window.localStorage.getItem('sb-desktop-topbar-icons-only')).toBe('false');
        expect(setItemSpy.mock.calls.map(([k]) => k)).not.toContain('sb-topbar-icons-only');
        expect(document.documentElement.dataset.sbTopbarIconsOnly).toBe('false');

        loaded.shell.setTopbarIconsOnly('mobile', true);
        expect(document.documentElement.dataset.sbTopbarIconsOnly).toBe('false');
    });

    test('registers proxy button touchstart handlers as passive so WebKit keeps compositor scrolling', async () => {
        const touchStartOptions = [];
        const origAdd = EventTarget.prototype.addEventListener;
        jest.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (type, listener, opts) {
            if (type === 'touchstart' && this instanceof HTMLElement && this.classList?.contains('sb-proxy-button')) {
                touchStartOptions.push(opts);
            }
            return origAdd.call(this, type, listener, opts);
        });

        loaded = await importTabsModule();
        expect(touchStartOptions.length).toBeGreaterThan(0);
        expect(touchStartOptions.every(opts => opts && typeof opts === 'object' && opts.passive === true)).toBe(true);
    });

    test('declares topbar grid, title truncation, divider, control radius, and overflow CSS contracts', () => {
        const baseRule = cssSource.match(/^\.sb-topbar-cluster-divider \{[^}]*\}/m);
        expect(baseRule).not.toBeNull();
        expect(baseRule[0]).toContain('display: none;');
        expect(baseRule[0]).toContain('width: 0;');
        expect(baseRule[0]).toContain('border-inline-start: 1px solid var(--sb-shell-border);');
        expect(cssSource).toMatch(/> #sb-topbar-divider-quick-left,\n\.sb-topbar-group-right:has\([^\n]*> #sb-topbar-divider-quick-right \{\n\s*display: inline-block;\n\}/);
        expect(cssSource).not.toMatch(/data-sb-topbar-icons-only='true'\][^{]*\.sb-topbar-cluster-divider/);
        expect(mobileCss).toMatch(/\.sb-topbar-cluster-divider \{\n\s*height: calc\(var\(--sb-mobile-toggle-size\) \* 0\.5\);\n\s*\}/);

        const innerRule = cssSource.match(/#sb-topbar-inner \{[^}]*\}/)[0];
        expect(innerRule).toContain('grid-template-columns: minmax(min-content, 1fr) minmax(0, auto) minmax(min-content, 1fr);');
        expect(innerRule).toContain('min-width: 0;');
        expect(cssSource).toMatch(/#sb-topbar-primary \{[^}]*min-width: 0;/);
        expect(cssSource).toMatch(/#sb-topbar-stack \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
        expect(mobileCss).not.toMatch(/#sb-topbar-inner \{[^}]*grid-template-columns/);
        expect(cssSource).toMatch(/\.sb-topbar-group \{[^}]*flex-wrap: nowrap;/);

        const brandRule = cssSource.match(/^\.sb-topbar-brand \{[^}]*\}/m)[0];
        expect(brandRule).toContain('min-width: 0;');
        expect(brandRule).toContain('overflow: hidden;');

        const titleRule = cssSource.match(/\.sb-brand-title \{[^}]*\}/)[0];
        expect(titleRule).toContain('text-overflow: ellipsis;');
        expect(titleRule).toContain('font-size: var(--sb-type-title);');
        expect(titleRule).toContain('font-weight: var(--sb-weight-title);');
        expect(cssSource).not.toContain('.sb-brand-title.is-chat');
        expect(mobileCss).not.toContain('.sb-brand-title');

        expect(cssSource).not.toContain('data-sb-topbar-title=\'hidden\'');
        expect(cssSource).toMatch(/#sb-topbar-overflow-toggle \{\n\s*display: none;\n\}/);
        expect(cssSource).toMatch(/:root\[data-sb-topbar-overflow='true'\] #sb-topbar-overflow-toggle \{\n\s*display: inline-flex;\n\}/);
        const hide = cssSource.match(/:root\[data-sb-topbar-overflow='true'\] :is\(([^)]*)\) \{\n\s*display: none;/)[1];
        for (const id of ['sb-shortcut-left', 'sb-shortcut-slot3', 'sb-shortcut-slot4', 'sb-shortcut-slot5', 'sb-shortcut-slot6', 'sb-shortcut-right']) {
            expect(hide).toContain(`#${id}`);
        }
        expect(mobileCss).not.toContain('sb-topbar-overflow');
    });
});

describe('top bar fit', () => {
    const readStyle = window.getComputedStyle.bind(window);
    const FORMS = {
        labelled: { start: 340, end: 340, title: 400 },
        icons: { start: 190, end: 190, title: 400 },
        overflow: { start: 90, end: 140, title: 400 },
    };

    async function setupFitHarness({ forced = false, canOverflow = true, forms = FORMS, gap = 10 } = {}) {
        const storage = {};
        if (!canOverflow) {
            for (const slot of ['left', 'right', 'slot3', 'slot4', 'slot5', 'slot6']) {
                storage[`sb-shortcut-${slot}`] = 'none';
            }
        }
        if (forced) {
            storage['sb-desktop-topbar-icons-only'] = 'true';
        }
        loaded?.cleanup();
        loaded = await importTabsModule({ storage });

        const inner = document.getElementById('sb-topbar-inner');
        const startGroup = inner.querySelector(':scope > .sb-topbar-group-left');
        const endGroup = inner.querySelector(':scope > .sb-topbar-group-right');
        const title = document.getElementById('sb-topbar-title');

        // The stylesheet takes the gaps away in the tight form, so the harness does too.
        jest.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
            if (element !== inner) return readStyle(element, pseudo);
            const isTight = document.documentElement.dataset.sbTopbarTight === 'true';
            return /** @type {any} */ ({ columnGap: isTight ? '0px' : `${gap}px`, getPropertyValue: name => (name === '--sb-title-mark-room' ? '38px' : '') });
        });
        let availableWidth = 1000;
        inner.getBoundingClientRect = () => ({ width: availableWidth, height: 44, top: 0, left: 0, right: availableWidth, bottom: 44 });

        const currentForm = () => {
            const ds = document.documentElement.dataset;
            if (ds.sbTopbarOverflow === 'true') return forms.overflow;
            if (ds.sbTopbarLabels === 'off') return forms.icons;
            return forms.labelled;
        };

        // Wire the first child of each group to report the group's natural width for the active fit state.
        const startProbe = startGroup.firstElementChild;
        const endProbe = endGroup.firstElementChild;
        startProbe.getClientRects = () => [{}];
        endProbe.getClientRects = () => [{}];
        startProbe.getBoundingClientRect = () => ({ width: currentForm().start, height: 32, top: 0, left: 0, right: currentForm().start, bottom: 32 });
        endProbe.getBoundingClientRect = () => ({ width: currentForm().end, height: 32, top: 0, left: 0, right: currentForm().end, bottom: 32 });
        Object.defineProperty(title, 'scrollWidth', { configurable: true, get: () => currentForm().title });
        // The title as a button with a bell.
        title.getBoundingClientRect = () => ({ width: document.documentElement.dataset.sbTopbarTitle === 'icon' ? 32 : 400, height: 32, top: 0, left: 0, right: 32, bottom: 32 });

        const measureAt = width => {
            availableWidth = width;
            loaded.triggerResizeObservers(el => el === inner);
            const ds = document.documentElement.dataset;
            return {
                labelsOff: ds.sbTopbarLabels === 'off',
                overflow: ds.sbTopbarOverflow === 'true',
                titleIcon: ds.sbTopbarTitle === 'icon',
                tight: ds.sbTopbarTight === 'true',
            };
        };

        return { measureAt, loaded };
    }

    test('degrades monotonically through labelled -> icons with title -> icons with a bell -> overflow', async () => {
        const { measureAt } = await setupFitHarness();

        // 340 + 340 + 2*10 + 60 + 38 = 798
        expect(measureAt(1000)).toEqual({ labelsOff: false, overflow: false, titleIcon: false, tight: false });
        expect(measureAt(798)).toEqual({ labelsOff: false, overflow: false, titleIcon: false, tight: false });
        // Drops labels at 797 while keeping title; 190 + 190 + 2*10 + 60 + 38 = 498
        expect(measureAt(797)).toEqual({ labelsOff: true, overflow: false, titleIcon: false, tight: false });
        expect(measureAt(498)).toEqual({ labelsOff: true, overflow: false, titleIcon: false, tight: false });
        // The title is a bell at 497; 190 + 190 + 2*10 + 32 = 432
        expect(measureAt(497)).toEqual({ labelsOff: true, overflow: false, titleIcon: true, tight: false });
        expect(measureAt(432)).toEqual({ labelsOff: true, overflow: false, titleIcon: true, tight: false });
        expect(measureAt(431)).toEqual({ labelsOff: true, overflow: true, titleIcon: true, tight: true });
        // The form on screen does not decide the next one: the bar that has given up its gaps is measured with them.
        expect(measureAt(431)).toEqual({ labelsOff: true, overflow: true, titleIcon: true, tight: true });
        expect(measureAt(240)).toEqual({ labelsOff: true, overflow: true, titleIcon: true, tight: true });

        const setItemSpy = jest.spyOn(Storage.prototype, 'setItem');
        measureAt(500);
        measureAt(300);
        expect(setItemSpy).not.toHaveBeenCalled();
    });

    test('respects forced icons-only mode, empty Quick Access (no overflow), and short titles', async () => {
        const forcedHarness = await setupFitHarness({ forced: true });
        expect(forcedHarness.measureAt(1000)).toEqual({ labelsOff: true, overflow: false, titleIcon: false, tight: false });
        expect(forcedHarness.measureAt(389)).toEqual({ labelsOff: true, overflow: true, titleIcon: true, tight: true });

        const noOverflowHarness = await setupFitHarness({ canOverflow: false });
        expect(noOverflowHarness.measureAt(200)).toEqual({ labelsOff: true, overflow: false, titleIcon: true, tight: true });

        const shortTitleHarness = await setupFitHarness({
            forms: { ...FORMS, labelled: { start: 340, end: 340, title: 40 } },
        });
        expect(shortTitleHarness.measureAt(778)).toEqual({ labelsOff: false, overflow: false, titleIcon: false, tight: false });
        expect(shortTitleHarness.measureAt(777).labelsOff).toBe(true);
    });

    test('opens the Quick Access overflow menu with the active shortcut targets and activates the chosen target', async () => {
        loaded = await importTabsModule();
        const overflowBtn = document.getElementById('sb-topbar-overflow-toggle');
        expect(overflowBtn).not.toBeNull();
        expect(overflowBtn.getAttribute('aria-haspopup')).toBe('menu');
        expect(overflowBtn.title).toBe('Quick Access');

        overflowBtn.click();

        const openActionMenu = loaded.mocks['scripts/sillybunny-action-menu.js'].openActionMenu;
        expect(openActionMenu).toHaveBeenCalledTimes(1);
        const menuConfig = openActionMenu.mock.calls[0][0];
        expect(menuConfig.trigger).toBe(overflowBtn);
        expect(menuConfig.title).toBe('Quick Access');
        expect(menuConfig.sections[0].items.length).toBeGreaterThan(0);

        const extensionsItem = menuConfig.sections[0].items.find(item => item.label === 'Extensions');
        expect(extensionsItem).toBeDefined();
        extensionsItem.onSelect();
        expect(document.documentElement.dataset.sbSettingsOpen).toBe('true');
    });
});
