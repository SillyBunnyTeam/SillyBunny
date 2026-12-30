/** @jest-environment jsdom */
import { afterEach, describe, expect, test } from '@jest/globals';
import { loadTtsModule } from '../../support/util/tts-module-harness.js';

let harness = null;

afterEach(() => {
    harness?.cleanup();
    harness = null;
});

/**
 * Narrates a message and returns each text that the provider was asked to speak.
 * @param {object} message
 * @param {object} settings TTS settings
 * @returns {Promise<string[]>}
 */
async function narrate(message, settings) {
    const spoken = [];
    class RecordingProvider {
        settings = {};
        settingsHtml = '';
        async loadSettings(settings) { this.settings = settings || {}; }
        async checkReady() {}
        async fetchTtsVoiceObjects() { return [{ name: 'Voice One', voice_id: 'v1', lang: 'en-US' }]; }
        async getVoice(name) { return { name, voice_id: 'v1' }; }
        async generateTts(text) {
            spoken.push(text);
            return 'data:audio/wav;base64,';
        }
    }
    harness = await loadTtsModule({
        ttsSettings: {
            enabled: true,
            currentProvider: 'Recording',
            Recording: { voiceMap: { '[Default Voice]': 'Voice One', Mona: 'Voice One' } },
            ...settings,
        },
    });
    harness.ttsModule.registerTtsProvider('Recording', RecordingProvider);
    await harness.ttsModule.init();
    await harness.ttsModule.narrateTtsMessage({ name: 'Mona', ...message }, { manual: true });
    for (let round = 0; round < 12; round++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    return spoken;
}

describe('the text filters of TTS', () => {
    const hiddenBlock = '<thinking>\n"Hidden"\n</thinking>\n';

    test.each([
        ['a skipped block that spans paragraphs', { mes: `${hiddenBlock}Answer\nNext` }, { skip_tags: true }, ['Answer', 'Next'], ['Answer Next']],
        ['nested and split skipped blocks', { mes: '<outer><inner>Hidden</inner></outer><scr<think>x</think>ipt>Bad</script>Answer\n<b>Dropped</b>\nNext' }, { skip_tags: true }, ['Answer', 'Next'], ['Answer Next']],
        ['a regex match that spans paragraphs', { mes: `${hiddenBlock}Answer\nNext` }, { apply_regex: true, regex_pattern: '/<thinking>.*?<\\/thinking>/gs' }, ['Answer', 'Next'], ['Answer Next']],
        ['only quotes', { mes: 'She said "One" and "Two".\n"Three", he said.' }, { narrate_quoted_only: true }, ['"One" ... "Two"', '"Three"'], ['"One" ... "Two" ... "Three"']],
        ['only quotes, with a skipped block and a quote in a formatting tag', { mes: `${hiddenBlock}<b>"Shown"</b> he said.\nThen "Next".` }, { narrate_quoted_only: true, skip_tags: true }, ['"Shown"', '"Next"'], ['"Shown" ... "Next"']],
        ['only quotes, with a regex that hides a block', { mes: `${hiddenBlock}"Shown"\nThen "Next".` }, { narrate_quoted_only: true, apply_regex: true, regex_pattern: '/<thinking>.*?<\\/thinking>/gs' }, ['"Shown"', '"Next"'], ['"Shown" ... "Next"']],
        ['no text in asterisks, with an unpaired asterisk in a skipped block', { mes: '<thinking>\nHidden *list\n</thinking>\nHello *waves* there\nNext' }, { narrate_dialogues_only: true, skip_tags: true }, ['Hello there', 'Next'], ['Hello there Next']],
        ['only the translation', { mes: 'One\nTwo', extra: { display_text: 'Uno\nDos' } }, { narrate_translated_only: true }, ['Uno', 'Dos'], ['Uno Dos']],
    ])('%s: by paragraph and as one text', async (_name, message, settings, byParagraph, asOneText) => {
        expect(await narrate(message, { ...settings, narrate_by_paragraphs: true })).toEqual(byParagraph);
        harness.cleanup();
        expect(await narrate(message, { ...settings, narrate_by_paragraphs: false })).toEqual(asOneText);
    });
});
