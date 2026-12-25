/** @jest-environment jsdom */

import { afterEach, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { loadTtsModule } from '../../support/util/tts-module-harness.js';

const pub = rel => fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url));

let activeHarness = null;

afterEach(() => {
    activeHarness?.cleanup();
    activeHarness = null;
    jest.restoreAllMocks();
});

test('a second press on Available voices while the list loads opens one window', async () => {
    let release;
    const loading = new Promise(resolve => { release = resolve; });
    const fetchVoices = jest.fn(async () => {
        await loading;
        return [{ name: 'Lyra', voice_id: 'voice-lyra' }];
    });
    class SlowVoiceProvider {
        constructor() {
            this.settings = {};
            this.settingsHtml = '';
        }
        async loadSettings(settings) { this.settings = settings || {}; }
        async checkReady() {}
        fetchTtsVoiceObjects() { return fetchVoices(); }
        async getVoice(name) { return { name, voice_id: 'voice-lyra' }; }
    }

    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({ openAlert: jest.fn() }));
    activeHarness = await loadTtsModule({
        skipProviders: ['speecht5.js'],
        ttsSettings: { enabled: true, currentProvider: 'SlowVoice', SlowVoice: { voiceMap: {} } },
    });
    activeHarness.ttsModule.registerTtsProvider('SlowVoice', SlowVoiceProvider);
    await activeHarness.ttsModule.init();
    await new Promise(resolve => setTimeout(resolve, 0));

    // The provider's load asks for the voices too, for the voice map; only the presses count here.
    const loads = fetchVoices.mock.calls.length;
    window.$('#tts_voices').trigger('click');
    window.$('#tts_voices').trigger('click');
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(fetchVoices).toHaveBeenCalledTimes(loads + 1);
    expect(activeHarness.openTtsVoicesDialog).toHaveBeenCalledTimes(1);

    window.$('#tts_voices').trigger('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(fetchVoices).toHaveBeenCalledTimes(loads + 2);
    expect(activeHarness.openTtsVoicesDialog).toHaveBeenCalledTimes(2);
});
