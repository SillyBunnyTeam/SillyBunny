/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({ isMobile: () => false }));
jest.unstable_mockModule('../../../public/scripts/extensions/tts/index.js', () => ({ getPreviewString: () => '', saveTtsProviderSettings: () => {} }));
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

const { SystemTtsProvider } = await import('../../../public/scripts/extensions/tts/system.js');

/** What the browser was asked to speak. Its handlers are accessors of the class there too, so a copy of an utterance's own properties has none. */
let spoken;

beforeEach(() => {
    spoken = [];
    globalThis.SpeechSynthesisUtterance = class extends EventTarget {
        constructor(text) {
            super();
            this.text = text;
        }
        set onend(listener) { this.addEventListener('end', listener); }
        set onerror(listener) { this.addEventListener('error', listener); }
    };
    window.speechSynthesis = { getVoices: () => [{ voiceURI: 'urn:voice', name: 'Voice' }], speak: utterance => spoken.push(utterance) };
    globalThis.fetch = jest.fn(async () => 'silence');
    jest.spyOn(console, 'log').mockImplementation(() => {});
});

async function speak(text) {
    const provider = new SystemTtsProvider();
    provider.settings = {};
    const end = provider.generateTts(text, 'urn:voice').then(value => ({ value }), error => ({ error }));
    const settle = () => new Promise(resolve => setTimeout(resolve, 10));
    await settle();
    return { end, settle };
}
const tell = (type, error) => spoken.at(-1).dispatchEvent(Object.assign(new Event(type), { error }));

describe('a narration with a voice of the system', () => {
    test('ends with the last part of the text', async () => {
        const { end, settle } = await speak(`${'One sentence. '.repeat(10)}${'Another sentence. '.repeat(8)}`.trim());
        tell('end');
        await settle();
        expect(spoken).toHaveLength(2);
        tell('end');
        await expect(end).resolves.toEqual({ value: 'silence' });
    });

    test('ends with the reason when the browser cannot speak', async () => {
        const { end } = await speak('Hello there.');
        tell('error', 'synthesis-failed');
        expect((await end).error).toMatchObject({ name: 'SystemTtsError', message: 'System TTS failed: synthesis-failed' });
    });

    test.each(['canceled', 'interrupted'])('ends without an error when the page stops it, as %s', async (reason) => {
        const { end } = await speak('Hello there.');
        tell('error', reason);
        expect((await end).error.name).toBe('AbortError');
    });
});
