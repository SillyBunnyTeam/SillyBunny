/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importTabsModule } from '../../support/util/tabs-harness.js';

const AVATAR_ID = 'avatar-0.png';
const LIST_SHEETS = ['deferred-entity-list-css', 'deferred-editor-shell-css', 'deferred-editor-chrome-css', 'deferred-character-list-css'];
const EDITOR_SHEETS = [
    'deferred-editor-shell-css', 'deferred-editor-chrome-css', 'deferred-entity-list-css', 'deferred-persona-editor-css', 'deferred-persona-detail-css',
];

let loaded = null;

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    for (const id of [...LIST_SHEETS, ...EDITOR_SHEETS]) document.getElementById(id)?.remove();
    jest.restoreAllMocks();
});

async function boot({ useRealDynamicStyles = false } = {}) {
    const list = { ready: Promise.resolve(), prepareReveal: jest.fn(), onReveal: jest.fn(), reveal: jest.fn() };
    const mountPersonaList = jest.fn(() => list);
    const mountDetail = jest.fn(({ host }) => {
        const input = document.createElement('input');
        host.append(input);
        return {
            isDirty: () => false, save: jest.fn(async () => true), discard: jest.fn(), destroy: jest.fn(() => input.remove()),
            refresh: jest.fn(), focusTarget: () => input, scrollToSection: jest.fn(),
        };
    });
    const editorRegistrations = [];
    loaded = await importTabsModule({
        keepReal: ['scripts/sillybunny-persona-editor.js', 'scripts/sillybunny-editor/list-shell.js', 'scripts/dynamic-styles.js'],
        mocks: {
            'scripts/personas.js': { getPersonaRecord: id => (id === AVATAR_ID ? { avatarId: id, name: 'Persona', descriptor: {} } : null) },
            'scripts/sillybunny-persona-views.js': { registerPersonaView: jest.fn(() => jest.fn()) },
            'scripts/sillybunny-folders.js': { subscribe: jest.fn(() => jest.fn()) },
            'scripts/sillybunny-editor/object-navigation.js': { objectNavigation: { back: jest.fn(({ fallback }) => fallback()) } },
            'scripts/sillybunny-editor/navigation.js': {
                confirmActiveEditorLeave: jest.fn(async () => true),
                confirmEditorLeave: jest.fn(async () => true),
                registerEditorNavigation: jest.fn(registration => { editorRegistrations.push(registration); return jest.fn(); }),
                characterTabGuardSelector: tab => `guard-${tab}`,
            },
            'scripts/sillybunny-persona-list.js': { mountPersonaList },
            'scripts/sillybunny-persona-detail.js': { mountPersonaDetail: mountDetail },
        },
    });
    if (useRealDynamicStyles) {
        const { loadStylesheetAsync } = await import('../../../public/scripts/dynamic-styles.js');
        loaded.assets.loadStylesheetAsync = loadStylesheetAsync;
    } else {
        loaded.assets.loadStylesheetAsync = jest.fn(async () => {});
    }
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { openPersonaEditor } = await import('../../../public/scripts/sillybunny-persona-editor.js');
    return { env: loaded, list, mountPersonaList, mountDetail, openPersonaEditor };
}

/**
 * In a browser every sheet that started loading ends with a load or an error event, and `loadStylesheetAsync()` waits for
 * all of them. The tab also starts a sheet of its own that these tests never answer, so they end them all.
 */
function finishLoadingSheets() {
    document.querySelectorAll('link[data-sb-style-state="loading"]').forEach(link => link.dispatchEvent(new Event('load')));
}

const panel = id => document.getElementById(`sb_character_${id}_panel`);
const pages = {
    'the Personas tab': { sheets: LIST_SHEETS, open: ({ env }) => env.shell.openTab('characters', 'persona'), host: () => panel('persona') },
    'a persona in the Editor tab': { sheets: EDITOR_SHEETS, open: ({ openPersonaEditor }) => openPersonaEditor({ avatarId: AVATAR_ID }), host: () => panel('persona_editor') },
};

describe('persona pages of the Characters window', () => {
    test.each(Object.entries(pages).flatMap(([name, page]) => page.sheets.map(id => [name, id, page])))('%s replaces %s when it failed to load, and opens on the next try', async (_name, failedId, page) => {
        const app = await boot({ useRealDynamicStyles: true });
        const firstAttempt = page.open(app);
        await app.env.flush();

        const links = new Map(page.sheets.map(id => [id, document.getElementById(id)]));
        expect([...links.values()]).not.toContain(null);
        const failure = new Event('error');
        for (const [id, link] of links) link.dispatchEvent(id === failedId ? failure : new Event('load'));
        await expect(firstAttempt).rejects.toBe(failure);
        expect(links.get(failedId).isConnected).toBe(false);

        app.env.shell.openTab('characters', 'characters');
        const retry = page.open(app);
        await app.env.flush();
        // Only the sheet that failed has a new link.
        expect(page.sheets.filter(id => document.getElementById(id) !== links.get(id))).toEqual([failedId]);
        finishLoadingSheets();
        await expect(retry).resolves.toBeTruthy();
        expect(page.host().hidden).toBe(false);
    });

    test('a list that could not be read is mounted anew on the next open', async () => {
        const failure = new Error('Persona readiness failed');
        const { env, list, mountPersonaList } = await boot();
        mountPersonaList.mockReturnValueOnce({ ready: Promise.reject(failure) });

        await expect(env.shell.openTab('characters', 'persona')).rejects.toBe(failure);
        expect(console.warn).toHaveBeenCalledWith('[SillyBunny] Could not reveal the character panel.', failure);

        env.shell.openTab('characters', 'characters');
        await expect(env.shell.openTab('characters', 'persona')).resolves.toBe(list);
        expect(mountPersonaList).toHaveBeenCalledTimes(2);
    });

    test('the Editor tab keeps the persona until it is closed', async () => {
        const { env, mountDetail, openPersonaEditor } = await boot();
        await expect(openPersonaEditor({ avatarId: AVATAR_ID })).resolves.toBe(true);
        expect(panel('persona_editor').hidden).toBe(false);
        expect(document.getElementById('right-nav-panel').dataset.menuType).toBe('persona_edit');

        await env.shell.openTab('characters', 'persona');
        expect([panel('persona').hidden, panel('persona_editor').hidden]).toEqual([false, true]);
        env.shell.openTab('characters', 'editor');
        await env.flush();
        expect([panel('persona').hidden, panel('persona_editor').hidden]).toEqual([true, false]);
        expect(mountDetail).toHaveBeenCalledTimes(1);

        env.shell.releasePersonaEditor();
        env.shell.openTab('characters', 'editor');
        await env.flush();
        expect(panel('persona_editor').hidden).toBe(true);
    });
});
