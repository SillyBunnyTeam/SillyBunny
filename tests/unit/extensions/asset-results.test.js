/** @jest-environment jsdom */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { loadUpstreamExtension, settled } from '../../support/util/upstream-extension-harness.js';

const TEMPLATES = {
    window: '<div><input id="assets-json-url-field"><button id="assets-connect-button"></button><button id="assets-characters-button"></button><div id="assets_filters"></div><select id="assets_type_select"></select><input id="assets_search"><div id="assets_menu"></div></div>',
    installation: '<div class="assets-list-extensions-official"><div class="assets-list-extensions"></div></div><div class="assets-list-extensions-community"><div class="assets-list-extensions"></div></div>',
};

let deleteExtension;
let processDroppedFiles;
let downloadAnswer;
let deleteAnswer;

/**
 * Shows the catalogue with one asset.
 * @param {{ type: string, id: string, name: string }} asset
 * @param {{ isInstalled?: boolean }} [options]
 */
async function showCatalogue(asset, { isInstalled = false } = {}) {
    global.fetch = jest.fn(async (url) => {
        if (url === '/api/assets/get') return { ok: true, json: async () => ({ ambient: isInstalled ? [asset.id] : [] }) };
        if (url === '/api/assets/delete') return deleteAnswer;
        if (url === '/api/assets/download') return downloadAnswer;
        return { ok: true, json: async () => [{ ...asset, url: `https://example.invalid/${asset.id}` }] };
    });
    const loaded = await loadUpstreamExtension('assets', {
        html: '<div id="assets_container"></div>',
        context: { characters: [] },
        script: { processDroppedFiles },
        extensions: {
            deleteExtension,
            EMPTY_AUTHOR: {},
            extensionNames: isInstalled && asset.type === 'extension' ? [`third-party/${asset.id}`] : [],
            getAuthorFromUrl: () => ({}),
            installExtension: jest.fn(),
            isOfficialExtension: () => false,
            renderExtensionTemplateAsync: async (_extension, name) => TEMPLATES[name],
        },
        modules: {
            'lib.js': { DOMPurify: { sanitize: text => text } },
            'scripts/popup.js': { POPUP_TYPE: {}, Popup: { show: { confirm: async () => true } }, callGenericPopup: jest.fn() },
            'scripts/sillybunny-delete-confirm.js': { confirmVerb: () => ({}) },
            'scripts/sillybunny-editor/status-page.js': { setIconBusy: jest.fn() },
            'scripts/util/AccountStorage.js': { accountStorage: { getItem: () => null, setItem: jest.fn() } },
            'scripts/utils.js': { escapeHtml: text => text, flashHighlight: jest.fn(), getStringHash: text => text, isValidUrl: () => true },
        },
    });
    document.getElementById('assets-connect-button').click();
    await settled(() => expect(button()).not.toBeNull());
    return loaded;
}

const button = () => document.querySelector('.asset-download-button');
const showsInstalled = () => button().querySelector('.fa-check, .fa-trash') !== null;

beforeEach(() => {
    jest.spyOn(console, 'debug').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    deleteExtension = jest.fn(async () => true);
    processDroppedFiles = jest.fn(async () => ['Rabbit.png']);
    downloadAnswer = { ok: true, blob: async () => new Blob(['card'], { type: 'image/png' }) };
    deleteAnswer = { ok: true };
});

describe('deleting an asset of the catalogue', () => {
    const SOUND = { type: 'ambient', id: 'rain.mp3', name: 'Rain' };

    test('keeps showing it as installed and names it when the server could not delete it', async () => {
        deleteAnswer = { ok: false };
        const { toastr } = await showCatalogue(SOUND, { isInstalled: true });

        button().click();
        await settled(() => expect(toastr.error).toHaveBeenCalledWith('Rain', 'Could not delete file'));

        expect(showsInstalled()).toBe(true);
        button().click();
        await settled(() => expect(global.fetch.mock.calls.filter(([url]) => url === '/api/assets/delete')).toHaveLength(2));
    });

    test('offers it for download again after the server deleted it', async () => {
        const { toastr } = await showCatalogue(SOUND, { isInstalled: true });

        button().click();
        await settled(() => expect(button().querySelector('.fa-download')).not.toBeNull());

        expect(toastr.error).not.toHaveBeenCalled();
    });

    test('keeps showing an extension as installed when it could not be deleted, and leaves the error to the extension list', async () => {
        deleteExtension = jest.fn(async () => false);
        const { toastr } = await showCatalogue({ type: 'extension', id: 'Rabbit', name: 'Rabbit' }, { isInstalled: true });

        button().click();
        await settled(() => expect(deleteExtension).toHaveBeenCalled());
        await settled(() => expect($._data(button(), 'events').click).toHaveLength(1));

        expect(showsInstalled()).toBe(true);
        expect(toastr.error).not.toHaveBeenCalled();
    });
});

describe('downloading a character of the catalogue', () => {
    const CHARACTER = { type: 'character', id: 'rabbit.png', name: 'Rabbit' };

    test('offers it for download again when its card could not be imported', async () => {
        processDroppedFiles.mockResolvedValue([]);
        await showCatalogue(CHARACTER);

        button().click();
        await settled(() => expect(processDroppedFiles).toHaveBeenCalled());
        await settled(() => expect(button().classList.contains('asset-download-button-loading')).toBe(false));

        expect(showsInstalled()).toBe(false);
        expect(button().querySelector('.fa-download')).not.toBeNull();
    });

    test('shows it as installed after the import', async () => {
        await showCatalogue(CHARACTER);

        button().click();

        await settled(() => expect(showsInstalled()).toBe(true));
    });
});
