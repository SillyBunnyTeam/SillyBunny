/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom DOM assertions. */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: text => text,
}));
jest.unstable_mockModule('../../../public/script.js', () => ({
    event_types: { SECRET_WRITTEN: 'secret_written', SECRET_DELETED: 'secret_deleted', SECRET_ROTATED: 'secret_rotated' },
    eventSource: { on: jest.fn(), removeListener: jest.fn() },
    getRequestHeaders: () => ({}),
    saveSettingsDebounced: jest.fn(),
}));
// What secrets.js does for a field it lists in INPUT_MAP: the write clears the field and the placeholder then says a key is stored.
const writeSecret = jest.fn(async () => {
    for (const input of document.querySelectorAll('#fish_audio_api_key')) {
        input.value = '';
        input.setAttribute('placeholder', '✔️ Key saved (QA)');
    }
    return 'id';
});
jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    SECRET_KEYS: { FISH_AUDIO: 'api_key_fish_audio' },
    secret_state: {},
    writeSecret,
    updateSecretDisplay: jest.fn(),
}));
jest.unstable_mockModule('../../../public/scripts/extensions/tts/index.js', () => ({
    getPreviewString: () => 'Preview line',
    initVoiceMap: jest.fn(async () => {}),
    saveTtsProviderSettings: jest.fn(),
}));
jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ getBase64Async: jest.fn(), escapeHtml: text => text }));
jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ Popup: {} }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmVerb: jest.fn() }));

const { adoptTtsProviderSettings } = await import('../../../public/scripts/sillybunny-editor/adapters/utility-dialogs.js');
const { normalizeExtensionSettings } = await import('../../../public/scripts/sillybunny-settings-presentation.js');
const { FishAudioTtsProvider } = await import('../../../public/scripts/extensions/tts/fish-audio.js');
const { VoxSherpaTtsProvider } = await import('../../../public/scripts/extensions/tts/voxsherpa.js');
const { AzureTtsProvider } = await import('../../../public/scripts/extensions/tts/azure.js');
const { ElevenLabsTtsProvider } = await import('../../../public/scripts/extensions/tts/elevenlabs.js');
const { ChutesTtsProvider } = await import('../../../public/scripts/extensions/tts/chutes.js');
const { ElectronHubTtsProvider } = await import('../../../public/scripts/extensions/tts/electronhub.js');
const { MiniMaxTtsProvider } = await import('../../../public/scripts/extensions/tts/minimax.js');
const { OpenAICompatibleTtsProvider } = await import('../../../public/scripts/extensions/tts/openai-compatible.js');
const { VolcengineTtsProvider } = await import('../../../public/scripts/extensions/tts/volcengine.js');

beforeAll(() => {
    // jsdom has no CSS object; the settings normaliser escapes ids with it.
    window.CSS ??= { escape: value => String(value).replace(/([^\w-])/g, '\\$1') };
    // A browser that can mask a text input, where the secret row offers Reveal.
    window.CSS.supports = () => true;
    new Function(readFileSync(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8')).call(window);
});

afterEach(() => {
    document.body.replaceChildren();
    writeSecret.mockClear();
});

/** The provider's settings in the TTS page's form, as `loadTtsProviderInternal()` appends them, then adopted. */
function mount(provider) {
    document.body.innerHTML = '<a id="viewSecrets" missing_key_text="❌ Missing key" key_saved_text="✔️ Key saved"></a><div id="tts_container"><form id="tts_provider_settings"></form></div>';
    const form = document.querySelector('#tts_provider_settings');
    form.insertAdjacentHTML('beforeend', provider.settingsHtml);
    adoptTtsProviderSettings(form);
    return form;
}

const headings = form => [...form.querySelectorAll('.sb-editor-section > .ds-pref-group-header > .ds-pref-group-heading')].map(node => node.textContent);

test.each([
    ['Azure', 'api_key_azure_tts', AzureTtsProvider, 'azure_tts_api_key'],
    ['ElevenLabs', 'api_key_elevenlabs', ElevenLabsTtsProvider, 'elevenlabs_tts_api_key'],
    ['Chutes', 'api_key_chutes', ChutesTtsProvider, 'chutes_tts_api_key'],
    ['Electron Hub', 'api_key_electronhub', ElectronHubTtsProvider, 'electronhub_tts_api_key'],
    ['MiniMax', 'api_key_minimax', MiniMaxTtsProvider, 'minimax_tts_api_key'],
    ['OpenAI Compatible', 'api_key_custom_openai_tts', OpenAICompatibleTtsProvider, 'openai_compatible_tts_api_key'],
    ['Volcengine', 'volcengine_app_id', VolcengineTtsProvider, 'volcengine_tts_app_id', 'App ID'],
    ['Volcengine', 'volcengine_access_key', VolcengineTtsProvider, 'volcengine_tts_access_key', 'Access Key'],
])('%s keeps its controls and writes only %s from a masked key row', async (name, secret, Provider, id, title = 'API Key') => {
    const provider = new Provider();
    const original = document.createElement('div');
    original.innerHTML = provider.settingsHtml;
    const form = mount(provider);
    adoptTtsProviderSettings(form);
    expect(headings(form)[0]).toBe(name);
    normalizeExtensionSettings(document.querySelector('#tts_container'));
    for (const control of original.querySelectorAll('[id]')) expect(form.querySelectorAll(`#${control.id}`)).toHaveLength(1);
    for (const control of form.querySelectorAll('input:not([type="file"]), textarea, select')) {
        expect(control.closest('.ds-pref-group .ds-row, .ds-pref-group .ds-field')?.contains(control) ?? Boolean(control.closest('[hidden], [style*="display: none"]'))).toBe(true);
    }
    const input = form.querySelector('.sb-editor-section > .ds-pref-group').querySelector(`#${id}`);
    const row = input.closest('.ds-row-entry--floating');
    expect(input.type).toBe('text');
    expect(input.classList.contains('is-masked')).toBe(true);
    expect(row.querySelector('.ds-row-entry__title').textContent).toBe(title);
    expect(row.querySelector('.ds-row-entry__reveal')).not.toBeNull();
    expect(row.querySelector('.manage-api-keys').dataset.key).toBe(secret);
    row.querySelector('.ds-row-entry__apply').click();
    input.value = '   ';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await new Promise(resolve => setTimeout(resolve));
    expect(writeSecret).not.toHaveBeenCalled();
    input.value = ' qa-tts ';
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    await new Promise(resolve => setTimeout(resolve));
    expect(writeSecret).toHaveBeenCalledTimes(1);
    expect(writeSecret).toHaveBeenCalledWith(secret, 'qa-tts');
    expect(input.value).toBe('');
});

describe('the Fish Audio settings', () => {
    test('are two groups, Fish Audio and Saved Voices, and keep every control the provider binds by id', () => {
        const form = mount(new FishAudioTtsProvider());
        expect(headings(form)).toEqual(['Fish Audio', 'Saved Voices']);
        for (const id of ['fish_audio_key', 'fish_audio_model', 'fish_audio_latency', 'fish_audio_speed', 'fish_audio_temperature', 'fish_audio_top_p',
            'fish_audio_speed_output', 'fish_audio_voice_name', 'fish_audio_voice_id', 'fish_audio_add_voice', 'fish_audio_voices', 'fish_audio_status']) {
            expect(form.querySelectorAll(`#${id}`)).toHaveLength(1);
        }
        const [main, voices] = form.querySelectorAll('.sb-editor-section > .ds-pref-group');
        expect(main.querySelector('#fish_audio_model')).not.toBeNull();
        expect(voices.querySelector('#fish_audio_voice_id')).not.toBeNull();
        expect(voices.querySelector('#fish_audio_status')).not.toBeNull();
        expect(form.querySelector('h4')).toBeNull();
        expect([...form.querySelectorAll('hr')].every(rule => rule.hidden)).toBe(true);
    });

    test('the key is a secret entry row titled API Key, as the Connections key rows, with the key button at its end, and the key page is a link row', () => {
        const form = mount(new FishAudioTtsProvider());
        const input = form.querySelector('#fish_audio_api_key');
        const row = input.closest('.ds-row-entry--floating');
        expect(input.type).toBe('text');
        expect(input.classList.contains('is-masked')).toBe(true);
        expect(input.autocomplete).toBe('off');
        expect(row.querySelector('.ds-row-entry__title').textContent).toBe('API Key');
        expect([...row.querySelector('.ds-row-suffix').children].map(node => node.className || node.id)).toEqual(['ds-row-entry__reveal', 'ds-row-entry__apply', expect.stringContaining('manage-api-keys')]);
        expect(row.querySelector('.ds-row-entry__reveal').getAttribute('aria-label')).toBe('Reveal API Key');
        expect(row.querySelector('.ds-row-entry__caps-lock')).not.toBeNull();
        expect(row.querySelector('.ds-row-entry__field > .ds-row-entry__status + .ds-row-entry__edit')).not.toBeNull();
        expect(row.querySelector('.ds-row-entry__apply').matches('.menu_button')).toBe(false);
        const link = form.querySelector('a.ds-row.sb-link-row');
        expect(link.getAttribute('href')).toBe('https://fish.audio/app/api-keys');
        expect(link.target).toBe('_blank');
        expect(link.rel).toBe('noopener noreferrer');
        expect(link.querySelector('.ds-row-label').textContent).toBe('Fish Audio API Key');
    });

    test('Enter writes the key to the Fish Audio secret, empties the field and shows the stored state', async () => {
        const form = mount(new FishAudioTtsProvider());
        const input = form.querySelector('#fish_audio_api_key');
        input.value = ' fa-secret ';
        input.dispatchEvent(new Event('input'));
        const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
        input.dispatchEvent(enter);
        expect(enter.defaultPrevented).toBe(true);
        await new Promise(resolve => setTimeout(resolve));
        expect(writeSecret).toHaveBeenCalledWith('api_key_fish_audio', 'fa-secret');
        expect(input.value).toBe('');
        expect(form.innerHTML).not.toContain('fa-secret');
        const status = input.closest('.ds-row-entry--floating').querySelector('.ds-row-entry__status');
        expect(status.dataset.state).toBe('saved');
        expect(status.hidden).toBe(false);
    });

    test('an empty Apply writes nothing, and a key that the focus leaves stays in the field, unsaved', async () => {
        const form = mount(new FishAudioTtsProvider());
        const input = form.querySelector('#fish_audio_api_key');
        const apply = input.closest('.ds-row-entry--floating').querySelector('.ds-row-entry__apply');
        expect(apply.hidden).toBe(true);
        apply.click();
        input.value = '   ';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
        input.value = 'left-behind';
        input.dispatchEvent(new Event('input'));
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
        await new Promise(resolve => setTimeout(resolve));
        expect(writeSecret).not.toHaveBeenCalled();
        expect(input.value).toBe('left-behind');
        expect(apply.hidden).toBe(false);
    });

    test('Saved Voices takes its title and its hint with the link from the provider, and Add Voice is a button row', () => {
        const form = mount(new FishAudioTtsProvider());
        const section = form.querySelector('[data-sb-editor-field="fish-audio-voices"]');
        expect(section.querySelector('.ds-pref-group-subtitle a[href="https://fish.audio/app/discovery/"]')).not.toBeNull();
        const add = form.querySelector('#fish_audio_add_voice');
        expect(add.matches('.ds-row.ds-button-row')).toBe(true);
        expect(add.querySelector('.ds-row-label').textContent).toBe('Add Voice');
        const onAdd = jest.fn();
        add.addEventListener('click', onAdd);
        add.click();
        expect(onAdd).toHaveBeenCalledTimes(1);
    });

    test('a slider is titled without the colon and has a number field, which the settings normaliser binds to the range', async () => {
        const form = mount(new FishAudioTtsProvider());
        const range = form.querySelector('#fish_audio_temperature');
        const label = range.labels[0];
        expect(label.textContent.replace(/\s+/g, ' ').trim().startsWith('Temperature')).toBe(true);
        expect(label.querySelector('#fish_audio_temperature_output').hidden).toBe(true);
        const counter = form.querySelector('#fish_audio_temperature_counter');
        expect(counter.dataset.for).toBe('fish_audio_temperature');
        expect([counter.min, counter.max, counter.step]).toEqual([range.min, range.max, range.step]);

        normalizeExtensionSettings(document.querySelector('#tts_container'));
        expect(counter.closest('.ds-row-slider')).toBe(range.closest('.ds-row-slider'));
        expect(range.closest('.ds-row-slider').querySelector('.ds-row-label').firstChild.nodeValue.trim()).toBe('Temperature');
        const onInput = jest.fn();
        // Fish Audio saves a slider on the range's change event, after the value has reached the range.
        const onChange = jest.fn(() => range.value);
        $(range).on('input', onInput).on('change', onChange);
        counter.value = '0.4';
        counter.dispatchEvent(new Event('change'));
        expect(range.value).toBe('0.4');
        expect(onInput).toHaveBeenCalledTimes(1);
        await new Promise(resolve => setTimeout(resolve));
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveReturnedWith('0.4');
    });

    test('adopting the settings twice leaves them as they are', () => {
        const form = mount(new FishAudioTtsProvider());
        const html = form.innerHTML;
        adoptTtsProviderSettings(form);
        expect(form.innerHTML).toBe(html);
    });
});

describe('the VoxSherpa settings', () => {
    test('are one group titled by the provider, with a status row whose value the provider writes', () => {
        const form = mount(new VoxSherpaTtsProvider());
        expect(headings(form)).toEqual(['VoxSherpa TTS']);
        const status = form.querySelector('#voxsherpa_tts_status');
        const row = status.closest('.ds-row');
        expect(row.querySelector('.ds-row-label').textContent).toBe('Status');
        expect(status.parentElement.matches('.ds-row-suffix')).toBe(true);
        expect(form.querySelector('h4')).toBeNull();
    });

    test('the token is a password entry row, and the language override has its note as a caption', () => {
        const form = mount(new VoxSherpaTtsProvider());
        const token = form.querySelector('#voxsherpa_tts_api_key');
        expect(token.type).toBe('password');
        expect(token.closest('.ds-row-entry--floating').querySelector('.ds-row-entry__title').textContent).toBe('API Token (optional)');
        const language = form.querySelector('#voxsherpa_tts_language');
        const row = language.closest('.ds-row-entry--floating');
        expect(row.querySelector('.ds-row-entry__title').textContent).toBe('Language Override');
        expect(row.querySelector('.ds-row-entry__caption').textContent).toBe('Optional, Supertonic');
        expect(form.querySelectorAll('label[for="voxsherpa_tts_api_key"], label[for="voxsherpa_tts_language"]')).toHaveLength(2);
    });

    test('the status takes the theme\'s success and error colours, not fixed ones', () => {
        mount(new VoxSherpaTtsProvider());
        const provider = new VoxSherpaTtsProvider();
        const status = document.querySelector('#voxsherpa_tts_status');
        provider.updateStatus('Connected', true);
        expect(status.textContent).toBe('Connected');
        expect(status.dataset.state).toBe('success');
        provider.updateStatus('HTTP 500', false);
        expect(status.dataset.state).toBe('error');
        expect(status.getAttribute('style')).toBeNull();

        // The words keep the text colour; the state's glyph before them takes the theme's status colour.
        const sheet = readFileSync(new URL('../../../public/css/sillybunny-settings/250-extension-provider-groups.css', import.meta.url), 'utf8');
        const glyphOf = state => new RegExp(`#voxsherpa_tts_status\\[data-state='${state}'\\]::before\\s*\\{([^}]*)\\}`).exec(sheet)?.[1] ?? '';
        expect(glyphOf('success')).toContain('color: var(--sb-color-success);');
        expect(glyphOf('success')).toContain('content: \'\\f058\' / \'\';');
        expect(glyphOf('error')).toContain('color: var(--sb-color-danger);');
        expect(glyphOf('error')).toContain('content: \'\\f06a\' / \'\';');
        expect(sheet).not.toMatch(/#voxsherpa_tts_status\[data-state='(success|error)'\]\s*\{/);
        const source = readFileSync(new URL('../../../public/scripts/extensions/tts/voxsherpa.js', import.meta.url), 'utf8');
        expect(source).not.toMatch(/#4caf50|#f44336/i);
    });
});
