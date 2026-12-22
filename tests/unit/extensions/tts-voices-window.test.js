/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu: jest.fn(), closeActionMenu: jest.fn(), positionPopover: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({ closePicker: jest.fn(), openPicker: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: text => text,
}));

const { openTtsVoicesDialog } = await import('../../../public/scripts/sillybunny-editor/adapters/tts-voices-dialog.js');

const LANGUAGES = ['en-US', 'de-DE', 'ja-JP', 'fr-FR'];
const manyVoices = Array.from({ length: 2000 }, (_, index) => ({
    name: index === 1234 ? 'Marigold' : `Voice ${index}`,
    voice_id: `qa-voice-${index}`,
    lang: LANGUAGES[index % LANGUAGES.length],
}));

const settle = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
let dialog = null;

beforeEach(() => {
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    // jsdom has no media playback.
    jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});

afterEach(async () => {
    dialog?.forceClose();
    await settle();
    dialog = null;
    document.body.replaceChildren();
    jest.restoreAllMocks();
});

const rows = () => [...dialog.body.querySelectorAll('.voice_preview')];
const names = () => rows().map(row => row.querySelector('.voice_name').textContent);
const statusPage = () => dialog.body.querySelector('.sb-status-page');
const showMore = () => dialog.body.querySelector('.sb-list-show-more');

describe('openTtsVoicesDialog', () => {
    test('2,000 voices open as one batch of rows in a content-sized Window titled Available Voices', () => {
        dialog = openTtsVoicesDialog({ voices: manyVoices, onPreview: jest.fn() });
        expect(dialog.titleNode.textContent).toBe('Available Voices');
        expect(dialog.surface.classList.contains('sb-dialog--window')).toBe(true);
        expect(dialog.surface.classList.contains('sb-dialog--fill')).toBe(false);
        expect(rows()).toHaveLength(50);
        expect(names().slice(0, 2)).toEqual(['Voice 0', 'Voice 1']);
        expect(rows()[0].querySelector('.voice_lang').textContent).toBe('en-US');
        expect(showMore().hidden).toBe(false);
        expect(dialog.searchToggle).not.toBeNull();
        expect(statusPage().hidden).toBe(true);

        showMore().querySelector('button').click();
        expect(rows()).toHaveLength(100);
    });

    test('the search filters every voice by name, ID and language, and a preview of a match plays that voice', () => {
        const onPreview = jest.fn();
        dialog = openTtsVoicesDialog({ voices: manyVoices, onPreview });

        dialog.search.setQuery('MARIGOLD');
        expect(names()).toEqual(['Marigold']);
        expect(showMore().hidden).toBe(true);
        rows()[0].click();
        expect(onPreview).toHaveBeenCalledWith('qa-voice-1234');

        dialog.search.setQuery('qa-voice-1999');
        expect(names()).toEqual(['Voice 1999']);

        // Every word must match, each in the name, the ID or the language.
        dialog.search.setQuery('fr-fr 1999');
        expect(names()).toEqual(['Voice 1999']);
        dialog.search.setQuery('en-us 1999');
        expect(rows()).toHaveLength(0);

        dialog.search.setQuery('ja-JP');
        expect(rows()).toHaveLength(50);
        expect(rows().every(row => row.querySelector('.voice_lang').textContent === 'ja-JP')).toBe(true);
        expect(showMore().hidden).toBe(false);

        dialog.search.setQuery('no such voice');
        expect(rows()).toHaveLength(0);
        expect(statusPage().hidden).toBe(false);
        expect(statusPage().textContent).toContain('No Results Found');
        expect(showMore().hidden).toBe(true);

        dialog.search.setQuery('');
        expect(rows()).toHaveLength(50);
        expect(statusPage().hidden).toBe(true);
    });

    test('a short list shows every voice with no Show More, and keeps each voice in the Tab order', () => {
        dialog = openTtsVoicesDialog({ voices: manyVoices.slice(0, 3), onPreview: jest.fn() });
        expect(names()).toEqual(['Voice 0', 'Voice 1', 'Voice 2']);
        expect(showMore().hidden).toBe(true);
        expect(rows().map(row => row.getAttribute('tabindex'))).toEqual(['0', '0', '0']);
    });

    test('every voice row has a name, also a voice with no name or ID, and keeps the language apart from it', () => {
        dialog = openTtsVoicesDialog({ voices: [{ name: '', voice_id: '' }, { voice_id: 42 }, { name: 'Lyra', voice_id: 'lyra', lang: 'en-US' }], onPreview: jest.fn() });
        expect(rows().map(row => row.querySelector('.ds-row-label').textContent)).toEqual(['1', '42', 'en-US Lyra']);
    });

    test('an error is a status page that names it and gives the text, with no list or search', () => {
        dialog = openTtsVoicesDialog({ voices: [], error: 'Could not load voices list. Check your API key.', onPreview: jest.fn() });
        const page = dialog.body.querySelector('.sb-status-page');
        expect(page).not.toBeNull();
        expect(page.querySelector('.sb-status-page__title')?.textContent).toBe('Error');
        expect(page.querySelector('.sb-status-page__description')?.textContent).toBe('Could not load voices list. Check your API key.');
        expect(rows()).toHaveLength(0);
        expect(dialog.searchToggle).toBeNull();
        expect(dialog.surface.classList.contains('sb-dialog--window')).toBe(true);
    });

    test('closing stops a sample that still plays, also in a row that the search took out of the list', async () => {
        const voices = [
            { name: 'Lyra', voice_id: 'voice-lyra', lang: 'en-US', preview_url: 'https://example.test/lyra.mp3' },
            { name: 'Orin', voice_id: 'voice-orin', lang: 'de-DE', preview_url: 'https://example.test/orin.mp3' },
        ];
        dialog = openTtsVoicesDialog({ voices, onPreview: jest.fn() });
        const audio = dialog.body.querySelector('audio#voice-lyra');
        expect(audio.getAttribute('src')).toBe('https://example.test/lyra.mp3');
        audio.currentTime = 4;

        dialog.search.setQuery('orin');
        expect(audio.isConnected).toBe(false);
        dialog.close();
        await settle();

        expect(HTMLMediaElement.prototype.pause.mock.contexts).toContain(audio);
        expect(audio.currentTime).toBe(0);
        expect(audio.getAttribute('src')).toBeNull();
    });
});
