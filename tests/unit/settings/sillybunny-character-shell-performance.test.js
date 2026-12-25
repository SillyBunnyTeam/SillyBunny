/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importTabsModule } from '../../support/util/tabs-harness.js';
import { importScriptModule } from '../../support/util/script-harness.js';

const pub = rel => fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url));
const css = readFileSync(pub('css/sillybunny-tabs.css'), 'utf8');

const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

let loaded = null;
const extraCleanups = [];

afterEach(() => {
    while (extraCleanups.length) extraCleanups.pop()();
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

describe('Characters tab shell', () => {
    // Run real script.js and sillybunny-character-editor.js tests before importTabsModule registers sticky mocks for them.
    test.each([
        ['edit', true], ['edit', false], ['create', true],
    ])('%s mode schedules one focus to #right-nav-panel and writes version once (switchMenu=%s)', async (mode, switchMenu) => {
        const frames = [];
        const dom = `
            <form id="send_form"><input id="chat_input"></form>
            <div id="right-nav-panel" class="sb-settings-mounted-shell" tabindex="-1">
                <button id="rm_button_create" type="button"></button>
                <div id="rm_characters_block" class="right_menu"></div>
                <div id="rm_ch_create_block" class="right_menu"></div>
                <input id="character_name_pole">
                <textarea id="description_textarea"></textarea>
                <textarea id="firstmessage_textarea"></textarea>
                <textarea id="character_version_textarea"></textarea>
                <input id="avatar_url_pole">
                <img id="avatar_load_preview">
            </div>
            <div id="chat"></div>
            <textarea id="send_textarea"></textarea>
        `;
        loaded = await importScriptModule({ dom });
        if (mode === 'create') {
            await loaded.runReady();
        }
        const origRaf = window.requestAnimationFrame;
        window.requestAnimationFrame = cb => { frames.push(cb); return frames.length; };
        extraCleanups.push(() => { window.requestAnimationFrame = origRaf; });

        loaded.script.characters.push({ name: 'Name', avatar: 'avatar.png', data: { character_version: 'v2' } });
        const versionEl = /** @type {HTMLTextAreaElement} */ (document.getElementById('character_version_textarea'));
        const valWrites = [];
        const origValDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
        Object.defineProperty(versionEl, 'value', {
            configurable: true,
            get() { return origValDesc.get.call(this); },
            set(v) {
                valWrites.push(v);
                origValDesc.set.call(this, v);
            },
        });

        const chatInput = document.getElementById('chat_input');
        chatInput.focus();
        frames.length = 0;

        if (mode === 'edit') {
            loaded.script.select_selected_character(0, { switchMenu });
        } else {
            loaded.$('#rm_button_create').trigger('click');
        }

        expect(document.activeElement).not.toBe(chatInput);
        expect(frames).toHaveLength(1);
        frames[0]();
        expect(document.activeElement).toBe(document.getElementById('right-nav-panel'));
        expect(valWrites).toEqual(mode === 'edit' ? ['v2'] : ['']);
        const expectedMenuType = switchMenu ? (mode === 'edit' ? 'character_edit' : 'create') : '';
        expect(document.getElementById('right-nav-panel').dataset.menuType ?? '').toBe(expectedMenuType);
    });

    test.each([true, false])('right-menu opacity is immediate only when shell hosted (%s)', async hosted => {
        const dom = `<div id="right-nav-panel" class="${hosted ? 'sb-settings-mounted-shell' : ''}"><div id="rm_characters_block" class="right_menu"></div><div id="rm_ch_create_block" class="right_menu"></div></div>`;
        loaded = await importScriptModule({ dom });
        const raf = jest.fn();
        const origRaf = window.requestAnimationFrame;
        window.requestAnimationFrame = raf;
        extraCleanups.push(() => { window.requestAnimationFrame = origRaf; });

        loaded.script.selectRightMenuWithAnimation('rm_characters_block');

        expect(document.getElementById('rm_characters_block').style.opacity).toBe(hosted ? '1' : '0');
        expect(raf).toHaveBeenCalledTimes(hosted ? 0 : 1);
    });

    test('animation cleanup transitions .sb-settings-page--opening to --closing and cancels active animations cleanly', async () => {
        loaded = await importTabsModule({
            mocks: {
                'scripts/sillybunny-motion.js': {
                    animateIn: jest.fn(),
                    animateOut: jest.fn((_el, _frames, onFinish) => onFinish?.()),
                    animateHeightFrom: jest.fn(),
                    endTransitionMark: jest.fn(),
                    play: jest.fn(),
                    prefersReducedMotion: jest.fn(() => false),
                    promoteTransitionClass: jest.fn((_elements, _target, _willChange, options) => {
                        options?.onFrame?.();
                        return jest.fn();
                    }),
                    stopMotion: jest.fn(),
                    transitionChange: jest.fn((_el, fn) => fn?.()),
                    MOTION_FAST: 200,
                    MOTION_SLOW: 250,
                    MOTION_POPOVER_CLOSE: 150,
                    MOTION_EASE_OUT_CUBIC: 'linear',
                    MOTION_EASE_OUT_QUAD: 'linear',
                    originFrom: jest.fn(() => '50% 50%'),
                    SPRING_SHEET: {},
                },
            },
        });

        const page = document.getElementById('sb-settings-page');
        const createdAnimations = [];
        page.animate = jest.fn(() => {
            const anim = { onfinish: null, cancel: jest.fn() };
            createdAnimations.push(anim);
            return anim;
        });

        loaded.shell.openTab('characters', 'characters');
        expect(page.classList.contains('sb-settings-page--opening')).toBe(true);
        expect(createdAnimations).toHaveLength(1);

        const observer = new MutationObserver(() => {});
        observer.observe(page, { attributes: true, attributeFilter: ['class'] });

        loaded.shell.closeCharacters();
        const records = observer.takeRecords();
        expect(records).toHaveLength(2);
        expect(page.classList.contains('sb-settings-page--opening')).toBe(false);
        expect(page.classList.contains('sb-settings-page--closing')).toBe(true);
        expect(createdAnimations).toHaveLength(2);
        expect(createdAnimations[0].cancel).toHaveBeenCalledTimes(1);
        expect(createdAnimations[0].onfinish).toBeNull();

        loaded.shell.closeCharacters();
        expect(observer.takeRecords()).toHaveLength(0);
        observer.disconnect();
    });

    test('Characters active colour/aria is synchronous and drawer observers cannot overwrite it', async () => {
        loaded = await importTabsModule();
        const button = document.getElementById('sb-character-toggle');
        const legacyIcon = document.getElementById('rightNavDrawerIcon');

        loaded.shell.openTab('characters', 'characters');
        expect(button.classList.contains('sb-settings-active')).toBe(true);
        expect(button.getAttribute('aria-expanded')).toBe('true');

        legacyIcon.classList.remove('closedIcon');
        legacyIcon.classList.add('openIcon');
        await loaded.flush();
        expect(button.classList.contains('is-open')).toBe(false);

        loaded.shell.closeCharacters();
        await loaded.flush();
        expect(button.classList.contains('sb-settings-active')).toBe(false);
        expect(button.getAttribute('aria-expanded')).toBe('false');
        expect(css).toMatch(/\.sb-proxy-button i\s*\{[^}]*color: inherit;\s*transition: transform/);
        expect(css).toMatch(/\.sb-settings-tab\s*\{[^}]*transition: none;/);
    });

    test.each([
        ['persona', 'scripts/sillybunny-persona-editor.js', 'mountPersonaEditor', 'sb_character_persona_panel'],
        ['world-info', 'scripts/sillybunny-world-info-editor.js', 'mountWorldInfoEditor', 'sb_character_world_info_panel'],
        ['import', 'scripts/sillybunny-character-import.js', 'mountCharacterImport', 'sb_character_import_panel'],
    ])('%s stays on one loading surface through ready and prepare; stale navigation never reveals it', async (tab, modulePath, mountName, panelId) => {
        const ready = deferred();
        const prepared = deferred();
        const controller = { ready: ready.promise, prepareReveal: jest.fn(() => prepared.promise), onReveal: jest.fn() };
        const mountFn = jest.fn(() => controller);

        loaded = await importTabsModule({
            mocks: {
                [modulePath]: {
                    [mountName]: mountFn,
                    loadPersonaEditorStyles: jest.fn(async () => {}),
                    loadCharacterImportStyles: jest.fn(async () => {}),
                    openPersonaEditor: jest.fn(async () => {}),
                },
            },
        });

        const first = loaded.shell.openTab('characters', tab);
        await loaded.flush();
        const host = document.getElementById(panelId);
        expect(host).not.toBeNull();
        const status = host.nextElementSibling;
        expect(host.hidden).toBe(true);
        expect(status).not.toBeNull();
        expect(status.classList.contains('sb-character-panel-loading')).toBe(true);
        expect(status.hidden).toBe(false);

        ready.resolve();
        await loaded.flush();
        expect(controller.prepareReveal).toHaveBeenCalledTimes(1);
        expect(host.hidden).toBe(true);

        loaded.shell.openTab('characters', 'characters');
        prepared.resolve();
        expect(await first).toBe(false);
        expect(host.hidden).toBe(true);
        expect(status.isConnected).toBe(false);
        expect(controller.onReveal).not.toHaveBeenCalled();

        const second = loaded.shell.openTab('characters', tab);
        expect(await second).toBe(controller);
        expect(host.hidden).toBe(false);
        expect(document.querySelector('.sb-character-panel-loading')).toBeNull();
        expect(host.getAttribute('aria-hidden')).toBe('false');
        expect(controller.onReveal).toHaveBeenCalledTimes(1);
    });

    test('closing Characters retains ready World Info layout while cancelling stale reveals', async () => {
        let nextReady = Promise.resolve();
        const mountWorldInfoEditor = jest.fn(() => ({ ready: nextReady }));
        loaded = await importTabsModule({
            mocks: {
                'scripts/sillybunny-world-info-editor.js': { mountWorldInfoEditor },
            },
        });

        await loaded.shell.openTab('characters', 'world-info');
        const host = document.getElementById('sb_character_world_info_panel');
        const root = document.getElementById('right-nav-panel');
        expect(host.hidden).toBe(false);

        loaded.shell.closeCharacters();
        expect(host.hidden).toBe(false);
        expect(host.getAttribute('aria-hidden')).toBe('true');
        expect(root.getAttribute('aria-hidden')).toBe('true');
        expect(root.classList.contains('sb-settings-active-root')).toBe(false);

        loaded.assets.loadStylesheetAsync.mockClear();
        loaded.shell.openTab('characters', 'characters');
        expect(host.hidden).toBe(true);
        expect(mountWorldInfoEditor).toHaveBeenCalledTimes(1);
        expect(document.querySelectorAll('#sb_character_world_info_panel')).toHaveLength(1);
        const loadedStylesheetIds = loaded.assets.loadStylesheetAsync.mock.calls.map(([, opts]) => opts?.id);
        expect(loadedStylesheetIds).not.toContain('deferred-world-info-css');
        expect(loadedStylesheetIds).not.toContain('deferred-world-info-editor-css');
    });

    test('cold character-panel load deduplicates failure toasts and cancels stale observer, import-preserve, and list-view work', async () => {
        const { createDeferredModule, createLoadGate, createLazyController, importOrReport } = await import('../../../public/scripts/deferred-module.js');
        const loadError = new Error('chunk failed');
        let characterPanelImporter = () => Promise.reject(loadError);

        const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const runWithImporter = async importer => {
            characterPanelImporter = importer;
            return importTabsModule({
                mocks: {
                    'scripts/deferred-module.js': {
                        createDeferredModule,
                        createLoadGate,
                        importOrReport,
                        createLazyController: (url, create, importModule) => createLazyController(
                            url,
                            create,
                            String(url).includes('character-panel.js') ? () => characterPanelImporter() : importModule,
                        ),
                    },
                },
            });
        };

        loaded = await runWithImporter(() => Promise.reject(loadError));
        consoleErrorSpy.mockClear();

        const pending = loaded.shell.openTab('characters', 'world-info');
        await expect(pending).rejects.toBe(loadError);
        await loaded.flush();

        expect(loaded.toastr.error).toHaveBeenCalledTimes(1);
        expect(loaded.toastr.error).toHaveBeenCalledWith('chunk failed', undefined, { preventDuplicates: true });
        expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
        loaded.cleanup();
        loaded = null;

        const closeGate = deferred();
        const closeStub = {
            syncForMenuType: jest.fn(),
            preserveCharacterImportTab: jest.fn(),
            openCharacterImportTab: jest.fn(() => Promise.resolve(true)),
            showCharacterListView: jest.fn(() => Promise.resolve(true)),
            hidePanelsOnClose: jest.fn(),
            bumpListViewRevision: jest.fn(),
            syncCharacterListControls: jest.fn(),
        };
        loaded = await runWithImporter(() => closeGate.promise.then(() => ({ createCharacterPanelController: () => closeStub })));

        const pendingImport = loaded.shell.openTab('characters', 'import');
        await loaded.flush();
        document.dispatchEvent(new CustomEvent('sillybunny:character-import-tab-preserve'));
        await loaded.flush();

        loaded.shell.closeCharacters();
        closeGate.resolve();
        expect(await pendingImport).toBe(false);
        await loaded.flush();

        expect(closeStub.openCharacterImportTab).not.toHaveBeenCalled();
        expect(closeStub.syncForMenuType).not.toHaveBeenCalled();
        expect(closeStub.preserveCharacterImportTab).not.toHaveBeenCalled();
        loaded.cleanup();
        loaded = null;

        const listGate = deferred();
        const listStub = {
            syncForMenuType: jest.fn(),
            preserveCharacterImportTab: jest.fn(),
            showCharacterListView: jest.fn(() => Promise.resolve(true)),
            hidePanelsOnClose: jest.fn(),
            bumpListViewRevision: jest.fn(),
            syncCharacterListControls: jest.fn(),
        };
        loaded = await runWithImporter(() => listGate.promise.then(() => ({ createCharacterPanelController: () => listStub })));

        const pendingList = loaded.shell.openTab('characters', 'characters');
        await loaded.flush();

        document.getElementById('right-nav-panel').dataset.menuType = 'character_edit';
        await loaded.flush();

        listGate.resolve();
        expect(await pendingList).toBe(false);
        await loaded.flush();

        expect(listStub.showCharacterListView).not.toHaveBeenCalled();
        loaded.cleanup();
        loaded = null;

        const worldInfoGate = deferred();
        const worldInfoStub = {
            syncForMenuType: jest.fn(),
            preserveCharacterImportTab: jest.fn(),
            openCharacterWorldInfoTab: jest.fn(() => Promise.resolve(true)),
            showCharacterListView: jest.fn(() => Promise.resolve(true)),
            hidePanelsOnClose: jest.fn(),
            bumpListViewRevision: jest.fn(),
            syncCharacterListControls: jest.fn(),
        };
        loaded = await runWithImporter(() => worldInfoGate.promise.then(() => ({ createCharacterPanelController: () => worldInfoStub })));

        const pendingWorldInfo = loaded.shell.openTab('characters', 'world-info');
        await loaded.flush();
        document.getElementById('right-nav-panel').dataset.menuType = 'character_edit';
        await loaded.flush();

        worldInfoGate.resolve();
        expect(await pendingWorldInfo).toBe(false);
        await loaded.flush();
        expect(worldInfoStub.openCharacterWorldInfoTab).not.toHaveBeenCalled();
        loaded.cleanup();
        loaded = null;

        const editorRuntimeError = new Error('editor runtime failure');
        const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const editorErrorStub = {
            syncForMenuType: jest.fn(),
            openCharacterEditorTab: jest.fn(() => Promise.reject(editorRuntimeError)),
            hidePanelsOnClose: jest.fn(),
            bumpListViewRevision: jest.fn(),
            syncCharacterListControls: jest.fn(),
        };
        loaded = await runWithImporter(() => Promise.resolve({ createCharacterPanelController: () => editorErrorStub }));
        loaded.toastr.error.mockClear();
        consoleWarnSpy.mockClear();

        const editorBtn = document.getElementById('sb_character_tab_editor');
        editorBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await loaded.flush();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(editorErrorStub.openCharacterEditorTab).toHaveBeenCalledTimes(1);
        expect(loaded.toastr.error).not.toHaveBeenCalled();
        expect(consoleWarnSpy).toHaveBeenCalledWith('[SillyBunny] Could not open character editor.', editorRuntimeError);

        consoleWarnSpy.mockClear();
        editorBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await loaded.flush();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(editorErrorStub.openCharacterEditorTab).toHaveBeenCalledTimes(2);
        expect(loaded.toastr.error).not.toHaveBeenCalled();
        expect(consoleWarnSpy).toHaveBeenCalledWith('[SillyBunny] Could not open character editor.', editorRuntimeError);
        loaded.cleanup();
        loaded = null;

        const switchGate = deferred();
        const switchStub = {
            syncForMenuType: jest.fn(),
            openCharacterWorldInfoTab: jest.fn(() => Promise.resolve(true)),
            openCharacterPersonaTab: jest.fn(() => Promise.resolve(true)),
            hidePanelsOnClose: jest.fn(),
            bumpListViewRevision: jest.fn(),
            syncCharacterListControls: jest.fn(),
        };
        loaded = await runWithImporter(() => switchGate.promise.then(() => ({ createCharacterPanelController: () => switchStub })));

        const pendingWorldInfoFirst = loaded.shell.openTab('characters', 'world-info');
        document.getElementById('sb_character_tab_persona').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await loaded.flush();

        switchGate.resolve();
        expect(await pendingWorldInfoFirst).toBe(false);
        await loaded.flush();
        expect(switchStub.openCharacterWorldInfoTab).not.toHaveBeenCalled();
        expect(switchStub.openCharacterPersonaTab).toHaveBeenCalledTimes(1);
        expect(switchStub.syncForMenuType).not.toHaveBeenCalled();
    });
});
