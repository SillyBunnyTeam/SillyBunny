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

test('a provider loads its settings when the layout of its form throws', async () => {
    const loaded = jest.fn();
    class LayoutProvider {
        constructor() {
            this.settings = {};
            this.settingsHtml = '<div id="qa_layout_provider"></div>';
        }
        async loadSettings(settings) {
            loaded(settings);
            this.settings = settings || {};
        }
        async checkReady() {}
        async fetchTtsVoiceObjects() { return []; }
        async getVoice(name) { return { name, voice_id: name }; }
    }
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/dialog.js'), () => ({ openAlert: jest.fn() }));
    activeHarness = await loadTtsModule({
        skipProviders: ['speecht5.js'],
        ttsSettings: { enabled: true, currentProvider: 'LayoutProvider', LayoutProvider: { voiceMap: {} } },
        adoptTtsProviderSettings: () => { throw new TypeError('the form has another shape'); },
    });
    activeHarness.ttsModule.registerTtsProvider('LayoutProvider', LayoutProvider);
    await activeHarness.ttsModule.init();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(loaded).toHaveBeenCalledTimes(1);
    expect(document.getElementById('qa_layout_provider')).not.toBeNull();
    expect(logged).toHaveBeenCalledWith('Could not lay out the TTS provider settings', expect.any(TypeError));
});
