/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest DOM assertions. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { stylesheetHref } from '../../support/util/stylesheet-keys.js';

const runCharacterImport = jest.fn();
const selectCharacterById = jest.fn();
const characters = [{ avatar: 'card.png', name: 'Card' }];
await jest.unstable_mockModule('../../../public/script.js', () => ({ characters, default_avatar: 'img/ai4.png', runCharacterImport, selectCharacterById, getThumbnailUrl: (_type, id) => `/thumbnail?file=${id}` }));
const extensionNames = ['assets'];
const extension_settings = { disabledExtensions: [] };
await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extensionNames, extension_settings }));
const emit = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({ eventSource: { emit }, event_types: { OPEN_CHARACTER_LIBRARY: 'library' } }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const providerMarkup = '<div class="sources_list"><span>Supported sources:</span><ul><li><span>Chub</span><br>Example</li></ul></div>';
const renderTemplateAsync = jest.fn(async () => providerMarkup);
await jest.unstable_mockModule('../../../public/scripts/templates.js', () => ({ renderTemplateAsync }));
const navigate = jest.fn();
const register = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/object-navigation.js', () => ({ objectNavigation: { navigate, register } }));
const confirmActiveEditorLeave = jest.fn(async () => true);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/navigation.js', () => ({ confirmActiveEditorLeave }));
const rememberOpenedEntity = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-auto-load.js', () => ({ rememberOpenedEntity }));
const { mountCharacterImport, loadCharacterImportStyles } = await import('../../../public/scripts/sillybunny-character-import.js');
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
let host;
beforeEach(() => {
    jest.clearAllMocks();
    extension_settings.disabledExtensions.length = 0;
    document.body.innerHTML = '<div id="sb_character_import_panel"><div id="sb_character_import_content" hidden></div></div>';
    host = document.getElementById('sb_character_import_panel');
    runCharacterImport.mockResolvedValue([]);
    globalThis.requestAnimationFrame = callback => { callback(); };
});
const character = { kind: 'character', id: 'card.png', name: 'Card', ok: true, error: null };

describe('Import tab', () => {
    test('ready waits for provider labels before revealing content', async () => {
        let finish;
        renderTemplateAsync.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const controller = mountCharacterImport(host);
        expect(host.querySelector('#sb_character_import_content').hidden).toBe(true);
        expect(host.dataset.mounted).toBeUndefined();
        await tick();
        expect(host.querySelector('#sb_character_import_content').hidden).toBe(true);
        finish(providerMarkup);
        await controller.ready;
        expect(host.querySelector('#sb_character_import_content').hidden).toBe(false);
        expect(host.querySelector('.sb-import-source-botbooru')).not.toBeNull();
        expect(host.dataset.mounted).toBe('true');
    });

    test('failed readiness releases the mount and removes old host drop listeners before retry', async () => {
        renderTemplateAsync.mockRejectedValueOnce(new Error('Provider labels unavailable'));
        const failed = mountCharacterImport(host);
        await expect(failed.ready).rejects.toThrow('Provider labels unavailable');
        expect(host.querySelector('#sb_character_import_content').hidden).toBe(true);
        const retry = mountCharacterImport(host);
        expect(retry).not.toBe(failed);
        await retry.ready;
        const drop = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['{}'], 'retry.json')] } });
        host.dispatchEvent(drop);
        await tick();
        expect(runCharacterImport).toHaveBeenCalledTimes(1);
    });

    test('shows loading, then partial results safely, and always uses stay', async () => {
        let finish;
        runCharacterImport.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const controller = mountCharacterImport(host);
        expect(host.querySelector('#sb_character_import_results').hidden).toBe(true);
        const running = controller.run({ files: [] });
        expect(host.querySelector('#sb_character_import_results').dataset.state).toBe('loading');
        expect(host.querySelector('#sb_character_import_content').getAttribute('aria-busy')).toBe('true');
        expect(host.querySelector('#sb_character_import_drop').disabled).toBe(true);
        finish([character, { kind: 'character', name: '<bad>', ok: false, error: '<script>server error</script>' }]);
        await running;
        expect(runCharacterImport).toHaveBeenCalledWith({ files: [], policy: 'stay' });
        expect(host.querySelector('#sb_character_import_results').dataset.state).toBe('partial');
        expect(host.querySelectorAll('[data-import-status]')).toHaveLength(2);
        expect(host.querySelector('script')).toBeNull();
        expect(host.textContent).toContain('<script>server error</script>');
        expect(host.querySelector('#sb_character_import_drop').disabled).toBe(false);
    });
    test('Chat selects without opening the editor; Edit records Import as the Back destination', async () => {
        runCharacterImport.mockResolvedValue([character]);
        selectCharacterById.mockResolvedValueOnce(true);
        await mountCharacterImport(host).run({});
        const actions = host.querySelectorAll('.ds-entity-row button');
        actions[0].click();
        await tick();
        expect(selectCharacterById).toHaveBeenCalledWith(0, { switchMenu: false });
        expect(rememberOpenedEntity.mock.calls).toEqual([['character', 'card.png']]);
        actions[1].click();
        await tick();
        expect(navigate).toHaveBeenCalledWith({ kind: 'character-editor', id: 'card.png', via: 'import' }, { from: { kind: 'import' } });
        expect(register).toHaveBeenCalledWith('import', expect.objectContaining({ open: expect.any(Function) }));
    });
    test('a refused Chat leaves the Auto-load Last Chat entity alone', async () => {
        runCharacterImport.mockResolvedValue([character]);
        selectCharacterById.mockResolvedValueOnce(false);
        await mountCharacterImport(host).run({});
        host.querySelector('.ds-entity-row button').click();
        await tick();
        expect(selectCharacterById).toHaveBeenCalledTimes(1);
        expect(rememberOpenedEntity).not.toHaveBeenCalled();
    });
    test('lorebooks route to World Info and never offer character actions', async () => {
        runCharacterImport.mockResolvedValue([{ kind: 'lorebook', id: 'Book', name: 'Book', ok: true }]);
        await mountCharacterImport(host).run({});
        const actions = host.querySelectorAll('.ds-entity-row button');
        expect(actions).toHaveLength(1);
        actions[0].click();
        await tick();
        expect(navigate).toHaveBeenCalledWith({ kind: 'world-info', id: 'Book', via: 'import' }, { from: { kind: 'import' } });
    });
    test('the library row requires Assets enabled and uses its existing hook', () => {
        const controller = mountCharacterImport(host);
        const library = host.querySelector('#sb_character_import_library');
        expect(library.hidden).toBe(false);
        expect(library.textContent).toBe('Browse Characters');
        expect(library.querySelector('[role="group"]').getAttribute('aria-label')).toBe('Browse Characters');
        library.querySelector('button').click();
        expect(emit).toHaveBeenCalledWith('library', false);
        extension_settings.disabledExtensions.push('assets');
        controller.refreshLibrary();
        expect(library.hidden).toBe(true);
    });
    test('headings are outside preference boxes, Botbooru has marked placeholder copy, and avatars fall back once', async () => {
        runCharacterImport.mockResolvedValue([character]);
        await mountCharacterImport(host).run({});
        await tick();
        expect(host.querySelector('.ds-pref-group h3')).toBeNull();
        expect(host.querySelectorAll('.sb-import-section > .ds-pref-group-header > h3')).toHaveLength(3);
        expect(host.querySelector('.sb-import-source-botbooru').textContent).toBe('BotBooru');
        const img = host.querySelector('.ds-entity-row img');
        expect(img.getAttribute('src')).toBe('/thumbnail?file=card.png');
        img.dispatchEvent(new Event('error'));
        expect(img.getAttribute('src')).toBe('img/ai4.png');
        img.src = 'last-attempt.png';
        img.dispatchEvent(new Event('error'));
        expect(img.getAttribute('src')).toBe('last-attempt.png');
        for (const action of host.querySelectorAll('.sb-import-result-action')) {
            expect(action.title).toBe(action.getAttribute('aria-label'));
            expect(action.querySelector('i').getAttribute('aria-hidden')).toBe('true');
        }
    });
    test('origin restores the page\'s own scroller after reveal, never the legacy inner container', async () => {
        const legacyScroller = document.createElement('div');
        legacyScroller.className = 'scrollableInner';
        document.body.append(legacyScroller);
        legacyScroller.append(host);
        mountCharacterImport(host);
        // The panel scrolls itself as a settings page does, so it is the shell scroller that the position belongs to.
        expect(host.classList.contains('sb-shell-panel-scroller')).toBe(true);
        const destination = register.mock.calls[0][1];
        host.scrollTop = 250;
        legacyScroller.scrollTop = 7;
        expect(destination.captureState()).toEqual({ scrollTop: 250 });
        globalThis.SillyBunnyShell = { openTab: jest.fn(async () => { host.scrollTop = 0; }) };
        expect(await destination.open({}, { restore: { scrollTop: 250 }, isCurrent: () => true })).toBe(true);
        expect(host.scrollTop).toBe(250);
        expect(legacyScroller.scrollTop).toBe(7);
        delete globalThis.SillyBunnyShell;
    });
    test('scoped drops run once, stop propagation and ignore reentrant imports', async () => {
        const controller = mountCharacterImport(host);
        const bodyDrop = jest.fn();
        document.body.addEventListener('drop', bodyDrop, { once: true });
        const drop = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['{}'], 'test.json')] } });
        host.querySelector('#sb_character_import_drop').dispatchEvent(drop);
        await controller.run({ urls: ['ignored'] });
        await tick();
        expect(bodyDrop).not.toHaveBeenCalled();
        document.body.removeEventListener('drop', bodyDrop);
        expect(runCharacterImport).toHaveBeenCalledTimes(1);
    });
    test('URL lines are trimmed and loading errors restore controls', async () => {
        mountCharacterImport(host);
        runCharacterImport.mockRejectedValue(new TypeError('Failed to fetch'));
        host.querySelector('textarea').value = '\n first \n\nsecond\n';
        host.querySelector('#sb_character_import_url_action').click();
        await tick();
        expect(runCharacterImport).toHaveBeenCalledWith({ urls: ['first', 'second'], policy: 'stay' });
        expect(host.querySelector('#sb_character_import_results').dataset.state).toBe('error');
        expect(host.textContent).toContain('Check the server connection, then try again');
        expect(host.textContent).not.toContain('Failed to fetch');
        expect(host.querySelector('#sb_character_import_url_action').disabled).toBe(false);
    });
    test('failed deferred styles are removed so the next opening can retry', async () => {
        globalThis.SillyBunnyAssets = { loadStylesheetAsync: jest.fn((_href, { id }) => {
            const link = document.createElement('link');
            link.id = id;
            document.head.append(link);
            return Promise.reject(new Error('CSS offline'));
        }) };
        await expect(loadCharacterImportStyles([{ href: 'import.css', id: 'import-css' }])).rejects.toThrow('CSS offline');
        expect(document.getElementById('import-css')).toBeNull();
        delete globalThis.SillyBunnyAssets;
    });

    describe('code face', () => {
        const sheets = [{ href: 'import.css', id: 'import-css' }];
        let load;
        let loader;
        beforeEach(() => {
            loader = jest.fn(async () => undefined);
            globalThis.SillyBunnyAssets = { loadStylesheetAsync: loader };
            document.documentElement.style.setProperty('--monoFontFamily', '\'Adwaita Mono\', monospace');
            load = jest.fn();
            Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
        });
        afterEach(() => {
            jest.useRealTimers();
            delete globalThis.SillyBunnyAssets;
            delete document.fonts;
            document.documentElement.style.removeProperty('--monoFontFamily');
        });

        test('the sheets resolve only after the code face the page prints file names in has loaded', async () => {
            let finish;
            load.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
            let settled = false;
            const loading = loadCharacterImportStyles(sheets).then(() => { settled = true; });
            await tick();
            expect(load).toHaveBeenCalledWith('1em \'Adwaita Mono\', monospace');
            expect(settled).toBe(false);
            finish([]);
            await loading;
            expect(settled).toBe(true);
        });

        test('the font sheets are activated before the face is requested, because a deferred sheet has no face until it is active', async () => {
            load.mockResolvedValueOnce([]);
            await loadCharacterImportStyles(sheets);
            const hrefs = loader.mock.calls.map(([href]) => href);
            expect(hrefs).toEqual(expect.arrayContaining([stylesheetHref('webfonts/AdwaitaMono/stylesheet.css'), stylesheetHref('webfonts/NotoSansMono/stylesheet.css')]));
            const lastFontSheet = Math.max(...loader.mock.calls.flatMap(([href], index) => (href.startsWith('webfonts/') ? [loader.mock.invocationCallOrder[index]] : [])));
            expect(load.mock.invocationCallOrder[0]).toBeGreaterThan(lastFontSheet);
        });

        test('a font sheet that fails to load does not fail the page and is removed so that the next opening retries it', async () => {
            loader.mockImplementation((href, { id }) => {
                if (!href.startsWith('webfonts/')) return Promise.resolve();
                const link = document.createElement('link');
                link.id = id;
                document.head.append(link);
                return Promise.reject(new Error('font sheet offline'));
            });
            load.mockResolvedValue([]);
            await expect(loadCharacterImportStyles(sheets)).resolves.toBeUndefined();
            expect(document.getElementById('deferred-adwaita-mono-css')).toBeNull();
            expect(document.getElementById('deferred-noto-sans-mono-css')).toBeNull();
        });

        test('a face that fails to load does not fail the page', async () => {
            load.mockRejectedValueOnce(new SyntaxError('bad family'));
            await expect(loadCharacterImportStyles(sheets)).resolves.toBeUndefined();
        });

        test('a face that stays pending cannot hold the page for longer than the bound', async () => {
            jest.useFakeTimers();
            load.mockReturnValueOnce(new Promise(() => {}));
            let settled = false;
            const loading = loadCharacterImportStyles(sheets).then(() => { settled = true; });
            await jest.advanceTimersByTimeAsync(1400);
            expect(settled).toBe(false);
            await jest.advanceTimersByTimeAsync(200);
            await loading;
            expect(settled).toBe(true);
        });

        test('a page without the font loading API is not held', async () => {
            delete document.fonts;
            await expect(loadCharacterImportStyles(sheets)).resolves.toBeUndefined();
        });
    });
});
