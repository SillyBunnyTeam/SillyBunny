import { beforeEach, describe, expect, jest, test } from '@jest/globals';

import { MEMORY_SUMMARY_MIN_RESPONSE_TOKENS, MEMORY_SUMMARY_RESPONSE_TOKENS } from '../../../public/scripts/sillybunny-conversation/constants.js';

const PRESET_RESPONSE_LENGTH = 512;
const PRESET_CONTEXT_LENGTH = 32768;
const HORDE_MIN_LENGTH = 16;

const adjustHordeGenerationParams = jest.fn();
const horde_settings = { auto_adjust_response_length: false };

// Each active API gets its own module load, because a mocked `main_api` export cannot change after the import.
async function loadForApi(mainApi) {
    jest.resetModules();
    await jest.unstable_mockModule('../../../public/script.js', () => ({
        amount_gen: PRESET_RESPONSE_LENGTH,
        main_api: mainApi,
        max_context: PRESET_CONTEXT_LENGTH,
    }));
    await jest.unstable_mockModule('../../../public/scripts/horde.js', () => ({
        MIN_LENGTH: HORDE_MIN_LENGTH,
        adjustHordeGenerationParams,
        horde_settings,
    }));
    const { getActiveApiResponseLength } = await import('../../../public/scripts/sillybunny-conversation/response-length.js');
    return getActiveApiResponseLength;
}

const presets = { openai: new Map(), textgenerationwebui: new Map() };
const oaiSettings = { openai_max_tokens: 1200 };

// The length that a scoped profile asks for is read from its preset, so the three modules that know profiles are mocked.
async function loadProfileLength(mainApi) {
    jest.resetModules();
    await jest.unstable_mockModule('../../../public/script.js', () => ({
        amount_gen: PRESET_RESPONSE_LENGTH,
        main_api: mainApi,
        max_context: PRESET_CONTEXT_LENGTH,
    }));
    await jest.unstable_mockModule('../../../public/scripts/horde.js', () => ({ MIN_LENGTH: HORDE_MIN_LENGTH, adjustHordeGenerationParams, horde_settings }));
    await jest.unstable_mockModule('../../../public/scripts/slash-commands.js', () => ({
        CONNECT_API_MAP: { openai: { selected: 'openai' }, ooba: { selected: 'textgenerationwebui' } },
    }));
    await jest.unstable_mockModule('../../../public/scripts/preset-manager.js', () => ({
        getPresetManager: apiId => ({ getCompletionPresetByName: name => presets[apiId]?.get(name) }),
    }));
    await jest.unstable_mockModule('../../../public/scripts/openai.js', () => ({ oai_settings: oaiSettings }));
    return import('../../../public/scripts/sillybunny-conversation/response-length.js');
}

function useWorkerLimit(maxLength) {
    horde_settings.auto_adjust_response_length = true;
    adjustHordeGenerationParams.mockResolvedValue({ maxContextLength: PRESET_CONTEXT_LENGTH, maxLength });
}

describe('Conversation Mode response length for the active API', () => {
    beforeEach(() => {
        adjustHordeGenerationParams.mockReset();
        horde_settings.auto_adjust_response_length = false;
    });

    describe('on AI Horde', () => {
        let getActiveApiResponseLength;

        beforeEach(async () => {
            getActiveApiResponseLength = await loadForApi('koboldhorde');
        });

        test('asks for the preset response length instead of a longer Conversation Mode length', async () => {
            await expect(getActiveApiResponseLength(16000)).resolves.toBe(PRESET_RESPONSE_LENGTH);
            expect(adjustHordeGenerationParams).not.toHaveBeenCalled();
        });

        test('lowers the length to the worker limit when Horde adjusts the response length', async () => {
            useWorkerLimit(256);

            await expect(getActiveApiResponseLength(32000)).resolves.toBe(256);
            expect(adjustHordeGenerationParams).toHaveBeenCalledWith(PRESET_CONTEXT_LENGTH, PRESET_RESPONSE_LENGTH);
        });

        test('keeps a length below the preset and the worker limit', async () => {
            useWorkerLimit(PRESET_RESPONSE_LENGTH);

            await expect(getActiveApiResponseLength(80)).resolves.toBe(80);
        });

        test('never asks for less than the Horde minimum', async () => {
            useWorkerLimit(8);

            await expect(getActiveApiResponseLength(80)).resolves.toBe(HORDE_MIN_LENGTH);
        });

        test('gives a request without a length the preset response length', async () => {
            await expect(getActiveApiResponseLength(undefined)).resolves.toBe(PRESET_RESPONSE_LENGTH);
        });

        test('rejects when the worker limits cannot be read', async () => {
            horde_settings.auto_adjust_response_length = true;
            adjustHordeGenerationParams.mockRejectedValue(new Error('No Horde model available'));

            await expect(getActiveApiResponseLength(16000)).rejects.toThrow('No Horde model available');
        });
    });

    test.each(['openai', 'textgenerationwebui', 'kobold', 'novel'])('keeps the length on %s', async (mainApi) => {
        const getActiveApiResponseLength = await loadForApi(mainApi);
        useWorkerLimit(256);

        await expect(getActiveApiResponseLength(16000)).resolves.toBe(16000);
        await expect(getActiveApiResponseLength(undefined)).resolves.toBeUndefined();
        expect(adjustHordeGenerationParams).not.toHaveBeenCalled();
    });
});

describe('Conversation Mode response length for a scoped connection profile', () => {
    beforeEach(() => {
        presets.openai.clear();
        presets.textgenerationwebui.clear();
        oaiSettings.openai_max_tokens = 1200;
    });

    test('is the response length of the preset of a Chat Completion profile', async () => {
        presets.openai.set('Warm', { openai_max_tokens: 700 });
        const { getProfileResponseLength } = await loadProfileLength('openai');

        await expect(getProfileResponseLength({ api: 'openai', preset: 'Warm' })).resolves.toBe(700);
    });

    test('is the response length of the preset of a Text Completion profile', async () => {
        presets.textgenerationwebui.set('Short', { genamt: 350 });
        const { getProfileResponseLength } = await loadProfileLength('openai');

        await expect(getProfileResponseLength({ api: 'ooba', preset: 'Short' })).resolves.toBe(350);
    });

    test('is the response length of the active connection for a profile without a preset, or whose preset is gone', async () => {
        const { getProfileResponseLength: onChat } = await loadProfileLength('openai');
        await expect(onChat({ api: 'openai', preset: '' })).resolves.toBe(1200);
        await expect(onChat({ api: 'openai', preset: 'Missing' })).resolves.toBe(1200);

        const { getProfileResponseLength: onText } = await loadProfileLength('textgenerationwebui');
        await expect(onText({ api: 'ooba', preset: '' })).resolves.toBe(PRESET_RESPONSE_LENGTH);
    });
});

describe('Conversation Mode request that names a ceiling for its response length', () => {
    beforeEach(() => {
        presets.openai.clear();
        presets.textgenerationwebui.clear();
        oaiSettings.openai_max_tokens = 1200;
    });

    test.each([
        ['openai', 1200],
        ['textgenerationwebui', PRESET_RESPONSE_LENGTH],
        ['kobold', PRESET_RESPONSE_LENGTH],
        ['koboldhorde', PRESET_RESPONSE_LENGTH],
    ])('is lowered to the response length of the preset on %s', async (mainApi, presetLength) => {
        const { capToPresetResponseLength } = await loadProfileLength(mainApi);

        await expect(capToPresetResponseLength(32000)).resolves.toBe(presetLength);
        await expect(capToPresetResponseLength(8000)).resolves.toBe(presetLength);
    });

    test('keeps a ceiling that is below the preset', async () => {
        const { capToPresetResponseLength } = await loadProfileLength('openai');

        await expect(capToPresetResponseLength(300)).resolves.toBe(300);
    });

    test('is lowered to the preset of the scoped profile, not the active connection', async () => {
        presets.openai.set('Warm', { openai_max_tokens: 700 });
        const { capToPresetResponseLength } = await loadProfileLength('textgenerationwebui');

        await expect(capToPresetResponseLength(32000, { api: 'openai', preset: 'Warm' })).resolves.toBe(700);
    });

    test.each([
        [512, 2048],
        [2048, 2048],
        [4096, 4096],
        [16000, 8000],
    ])('with a floor of 2048 and a ceiling of 8000, a preset of %i tokens gives %i', async (presetLength, expected) => {
        oaiSettings.openai_max_tokens = presetLength;
        const { capToPresetResponseLength } = await loadProfileLength('openai');

        await expect(capToPresetResponseLength(8000, undefined, 2048)).resolves.toBe(expected);
    });

    test.each([
        [300, 2048],
        [8192, 8192],
        [64000, 32000],
    ])('with the floor and the ceiling of the memory summary, a preset of %i tokens gives %i', async (presetLength, expected) => {
        oaiSettings.openai_max_tokens = presetLength;
        const { capToPresetResponseLength } = await loadProfileLength('openai');

        await expect(capToPresetResponseLength(MEMORY_SUMMARY_RESPONSE_TOKENS, undefined, MEMORY_SUMMARY_MIN_RESPONSE_TOKENS)).resolves.toBe(expected);
    });

    test('never lets a floor lift a request above its ceiling', async () => {
        oaiSettings.openai_max_tokens = 100;
        const { capToPresetResponseLength } = await loadProfileLength('openai');

        await expect(capToPresetResponseLength(1000, undefined, 2048)).resolves.toBe(1000);
    });

    test('keeps the ceiling when no response length of a preset is known', async () => {
        oaiSettings.openai_max_tokens = 0;
        const { capToPresetResponseLength } = await loadProfileLength('openai');

        await expect(capToPresetResponseLength(8000)).resolves.toBe(8000);
    });
});
