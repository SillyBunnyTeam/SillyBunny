/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createOpenAIModelSearchController } from '../../../public/scripts/openai-preset-utils.js';

if (typeof globalThis.$ !== 'function') {
    (0, eval)(readFileSync(fileURLToPath(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8'));
}

if (typeof globalThis.CSS === 'undefined') {
    globalThis.CSS = {
        escape: value => String(value).replace(/([^\w-])/g, '\\$1'),
    };
}

const SOURCES = {
    OPENAI: 'openai',
    OPENAI_RESPONSES: 'openai_responses',
    CLAUDE: 'claude',
    AI21: 'ai21',
    COHERE: 'cohere',
    PERPLEXITY: 'perplexity',
    MAKERSUITE: 'makersuite',
    VERTEXAI: 'vertexai',
    CUSTOM: 'custom',
    ZAI: 'zai',
    LINKAPI: 'linkapi',
};

function mountModelSearchDom() {
    document.body.innerHTML = `
        <div class="sb-connections-panel">
            <div>
                <input id="openai_model_id" type="text" value="">
                <button id="model_openai_favorite_toggle" type="button"></button>
                <select id="model_openai_select">
                    <optgroup label="GPT">
                        <option value="gpt-4o">GPT-4o</option>
                        <option value="gpt-4.1">GPT-4.1</option>
                    </optgroup>
                </select>
            </div>
            <div>
                <input id="claude_model_id" type="text" value="">
                <select id="model_claude_select">
                    <optgroup label="Claude">
                        <option value="claude-sonnet-4" data-tier="main">Claude Sonnet 4</option>
                        <option value="claude-haiku-4">Claude Haiku 4</option>
                    </optgroup>
                    <optgroup id="claude_other_models" label="Other"></optgroup>
                </select>
            </div>
            <div>
                <input id="custom_model_id" type="text" value="" list="model_custom_select_fill">
                <datalist id="model_custom_select_fill"></datalist>
                <select id="model_custom_select"></select>
            </div>
            <div>
                <input id="linkapi_model_id" type="text" value="">
                <select id="model_linkapi_select"></select>
            </div>
        </div>
    `;
}

describe('createOpenAIModelSearchController', () => {
    let select2Spy;

    beforeEach(() => {
        mountModelSearchDom();
        select2Spy = jest.fn(function () { return this; });
        globalThis.$.fn.select2 = select2Spy;
    });

    afterEach(() => {
        jest.useRealTimers();
        document.body.innerHTML = '';
        delete globalThis.$.fn.select2;
    });

    function createHarness({
        settings = {},
        modelList = [],
        useNativeSelects = true,
    } = {}) {
        const liveSettings = {
            chat_completion_source: SOURCES.OPENAI,
            openai_model: 'gpt-4o',
            show_external_models: true,
            claude_model: 'claude-sonnet-4',
            custom_url: 'https://a.example/v1',
            custom_model: '',
            linkapi_model: '',
            model_favorites: {},
            ...settings,
        };
        let liveModelList = modelList;
        const saveSettingsDebounced = jest.fn();
        const textValueMatcher = jest.fn();

        const controller = createOpenAIModelSearchController({
            sources: SOURCES,
            getSettings: () => liveSettings,
            getModelList: () => liveModelList,
            defaultOpenAIModel: 'gpt-4o',
            shouldUseNativeApiSelects: () => useNativeSelects,
            getDropdownParent: () => globalThis.$('.sb-connections-panel'),
            textValueMatcher,
            saveSettingsDebounced,
            $: globalThis.$,
        });

        return {
            controller,
            settings: liveSettings,
            saveSettingsDebounced,
            textValueMatcher,
            setModelList: next => { liveModelList = next; },
        };
    }

    test('init rebuilds OpenAI select with favorites, sorted external models, and live model_list reads', () => {
        const { controller, settings, setModelList } = createHarness({
            settings: {
                openai_model: 'gpt-4.1',
                model_favorites: { openai: ['gpt-4.1'] },
            },
            modelList: [{ id: 'z-ext' }, { id: 'a-ext' }],
            useNativeSelects: false,
        });

        controller.init();

        const groups = Array.from(document.querySelectorAll('#model_openai_select optgroup'));
        expect(groups.map(group => group.label)).toEqual(['Favorites', 'GPT', 'External']);
        expect(Array.from(groups[0].children).map(opt => opt.value)).toEqual(['gpt-4.1']);
        expect(Array.from(groups[1].children).map(opt => opt.value)).toEqual(['gpt-4o']);
        expect(Array.from(groups[2].children).map(opt => opt.value)).toEqual(['a-ext', 'z-ext']);
        expect(document.getElementById('openai_model_id').value).toBe('gpt-4.1');
        expect(select2Spy).toHaveBeenCalledTimes(1);

        setModelList([{ id: 'b-ext' }]);
        controller.rebuildOpenAISelect();
        const externalOptions = Array.from(document.querySelectorAll('#openai_external_category option')).map(opt => opt.value);
        expect(externalOptions).toEqual(['b-ext']);
        expect(settings.openai_model).toBe('gpt-4.1');
    });

    test('skips Select2 when shouldUseNativeApiSelects returns true', () => {
        const { controller } = createHarness({ useNativeSelects: true });

        controller.init();

        expect(select2Spy).not.toHaveBeenCalled();
    });

    test('toggles OpenAI favorites via the bound star button and supports custom model fallback options', () => {
        const { controller, settings, saveSettingsDebounced } = createHarness();

        controller.init();
        settings.openai_model = 'custom-gpt-5';
        controller.ensureOpenAIOption('custom-gpt-5');
        document.getElementById('openai_model_id').value = 'custom-gpt-5';
        controller.updateOpenAIFavoriteButton();

        const favButton = document.getElementById('model_openai_favorite_toggle');
        expect(favButton.getAttribute('aria-pressed')).toBe('false');
        expect(favButton.title).toBe('Add Current Model to Favorites');

        globalThis.$('#model_openai_favorite_toggle').trigger('click');

        expect(settings.model_favorites.openai).toEqual(['custom-gpt-5']);
        expect(favButton.getAttribute('aria-pressed')).toBe('true');
        expect(favButton.title).toBe('Remove Current Model From Favorites');
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);

        controller.init();
        globalThis.$('#model_openai_favorite_toggle').trigger('click');
        expect(settings.model_favorites.openai).toEqual([]);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(2);
    });

    test('filters Claude options live on input, restores on blur, preserves attributes, and injects 44px favorite star', () => {
        jest.useFakeTimers();
        const { controller, settings, saveSettingsDebounced } = createHarness({
            settings: { chat_completion_source: SOURCES.CLAUDE },
            modelList: [{ id: 'claude-extra-1', name: 'Claude Extra 1' }],
        });

        controller.init();

        const star = document.querySelector('[data-sb-model-id-favorite-source="claude"]');
        expect(star).toBeInstanceOf(HTMLButtonElement);
        expect(star.style.getPropertyValue('width')).toBe('44px');
        expect(star.style.getPropertyPriority('width')).toBe('important');

        const input = document.getElementById('claude_model_id');
        input.value = 'haiku';
        input.dispatchEvent(new Event('input'));

        const filteredValues = Array.from(document.querySelectorAll('#model_claude_select option')).map(opt => opt.value);
        expect(filteredValues).toContain('claude-haiku-4');
        expect(filteredValues).not.toContain('claude-extra-1');

        input.dispatchEvent(new Event('blur'));
        jest.advanceTimersByTime(160);

        const restoredSonnet = document.querySelector('#model_claude_select option[value="claude-sonnet-4"]');
        expect(restoredSonnet.getAttribute('data-tier')).toBe('main');

        star.click();
        expect(settings.model_favorites.claude).toEqual(['claude-sonnet-4']);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('populates Custom datalist with URL-scoped favorites and keeps dynamicGroupId on dynamic-only LinkAPI', () => {
        const { controller, settings, setModelList } = createHarness({
            settings: {
                chat_completion_source: SOURCES.CUSTOM,
                custom_url: 'https://a.example/v1',
                custom_model: 'model-a',
                model_favorites: {
                    'custom::https://a.example/v1': ['fav-a'],
                    'custom::https://b.example/v1': ['fav-b'],
                },
            },
            modelList: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }],
        });

        controller.init();

        const datalistValuesA = Array.from(document.querySelectorAll('#model_custom_select_fill option')).map(opt => opt.value);
        expect(datalistValuesA[0]).toBe('fav-a');
        expect(datalistValuesA).toContain('model-a');
        expect(datalistValuesA).not.toContain('fav-b');

        settings.custom_url = 'https://b.example/v1';
        controller.refreshSource(SOURCES.CUSTOM);
        const datalistValuesB = Array.from(document.querySelectorAll('#model_custom_select_fill option')).map(opt => opt.value);
        expect(datalistValuesB[0]).toBe('fav-b');

        settings.chat_completion_source = SOURCES.LINKAPI;
        settings.linkapi_model = 'link-1';
        setModelList([{ id: 'link-1', name: 'Link 1' }]);
        controller.refreshSource(SOURCES.LINKAPI);

        const dynamicGroup = document.querySelector('#model_linkapi_select optgroup#linkapi_other_models');
        expect(dynamicGroup).not.toBeNull();
        expect(Array.from(dynamicGroup.children).map(opt => opt.value)).toEqual(['link-1']);
    });

    test('updateOpenAIFavoriteButton does not create empty favorite buckets for unrelated sources', () => {
        const { controller, settings } = createHarness({
            settings: { model_favorites: {} },
        });

        controller.updateOpenAIFavoriteButton();

        expect(Object.keys(settings.model_favorites)).toEqual(['openai']);
    });

    test('WeakMap static cache survives repeated rebuilds on the same select and reads fresh markup on remount', () => {
        const { controller } = createHarness();

        controller.init();
        controller.rebuildOpenAISelect();
        const valuesBeforeRemount = Array.from(document.querySelectorAll('#model_openai_select option')).map(opt => opt.value);
        expect(valuesBeforeRemount).toEqual(['gpt-4o', 'gpt-4.1']);

        document.body.innerHTML = `
            <div class="sb-connections-panel">
                <input id="openai_model_id" type="text" value="">
                <button id="model_openai_favorite_toggle" type="button"></button>
                <select id="model_openai_select">
                    <optgroup label="Fresh">
                        <option value="gpt-5-fresh">GPT-5 Fresh</option>
                    </optgroup>
                </select>
            </div>
        `;
        controller.rebuildOpenAISelect();
        const valuesAfterRemount = Array.from(document.querySelectorAll('#model_openai_select option')).map(opt => opt.value);
        expect(valuesAfterRemount).toContain('gpt-5-fresh');
        expect(valuesAfterRemount).not.toContain('gpt-4.1');
    });

    test('destroys an existing Select2 instance before reinitializing with dropdownParent and textValueMatcher', () => {
        const { controller, textValueMatcher } = createHarness({ useNativeSelects: false });
        document.getElementById('model_openai_select').classList.add('select2-hidden-accessible');

        controller.init();

        expect(select2Spy).toHaveBeenNthCalledWith(1, 'destroy');
        expect(select2Spy).toHaveBeenNthCalledWith(2, expect.objectContaining({
            matcher: textValueMatcher,
            placeholder: 'Select a model',
            searchInputPlaceholder: 'Search models...',
        }));
        expect(select2Spy.mock.calls[1][0].dropdownParent[0]).toBe(document.querySelector('.sb-connections-panel'));
    });

    test('handles empty filter matches, blur-to-select focus guard, select change reset, and toggling a non-OpenAI favorite off', () => {
        jest.useFakeTimers();
        const { controller, settings, saveSettingsDebounced } = createHarness({
            settings: {
                chat_completion_source: SOURCES.CLAUDE,
                claude_model: '',
                model_favorites: { claude: ['claude-sonnet-4'] },
            },
        });
        controller.init();

        const input = document.getElementById('claude_model_id');
        const select = document.getElementById('model_claude_select');
        const star = document.querySelector('[data-sb-model-id-favorite-source="claude"]');

        input.value = 'does-not-exist';
        input.dispatchEvent(new Event('input'));
        expect(select.options).toHaveLength(1);
        expect(select.options[0].textContent).toBe('No matching models');
        expect(select.options[0].disabled).toBe(true);

        select.focus();
        input.dispatchEvent(new Event('blur'));
        jest.advanceTimersByTime(160);
        expect(select.options[0].textContent).toBe('No matching models');

        settings.claude_model = 'claude-sonnet-4';
        select.dispatchEvent(new Event('change'));
        jest.advanceTimersByTime(0);
        expect(Array.from(select.options).map(opt => opt.value)).toContain('claude-sonnet-4');

        star.click();
        expect(settings.model_favorites.claude).toEqual([]);
        expect(star.getAttribute('aria-pressed')).toBe('false');
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('covers syncOpenAIInput, updateSearchFavoriteButtons, disabled empty titles, OPENAI_RESPONSES external visibility, ensureOpenAIOption replace, and untrusted text escaping', () => {
        const { controller, settings } = createHarness({
            settings: {
                chat_completion_source: SOURCES.OPENAI_RESPONSES,
                openai_model: '',
                show_external_models: false,
                claude_model: '',
            },
            modelList: [{ id: '<img src=x onerror=alert(1)>' }],
        });

        controller.init();
        const externalGroup = document.getElementById('openai_external_category');
        expect(externalGroup.style.display).toBe('none');
        expect(externalGroup.querySelector('img')).toBeNull();
        expect(Array.from(externalGroup.querySelectorAll('option')).map(opt => opt.value)).toEqual(['<img src=x onerror=alert(1)>']);

        controller.syncOpenAIInput('synced-model');
        expect(document.getElementById('openai_model_id').value).toBe('synced-model');

        controller.ensureOpenAIOption('first-custom');
        controller.ensureOpenAIOption('second-custom');
        const currentOptions = Array.from(document.querySelectorAll('optgroup[data-sb-current-model="true"] option')).map(opt => opt.value);
        expect(currentOptions).toEqual(['second-custom']);

        settings.openai_model = '';
        document.getElementById('openai_model_id').value = '';
        document.getElementById('model_openai_select').value = '';
        controller.updateOpenAIFavoriteButton();
        const openAiStar = document.getElementById('model_openai_favorite_toggle');
        expect(openAiStar.disabled).toBe(true);
        expect(openAiStar.title).toBe('Select a Model First');

        document.getElementById('claude_model_id').value = '';
        settings.claude_model = '';
        controller.updateSearchFavoriteButtons();
        const claudeStar = document.querySelector('[data-sb-model-id-favorite-source="claude"]');
        expect(claudeStar.disabled).toBe(true);
        expect(claudeStar.title).toBe('Enter a Model First');

        settings.chat_completion_source = SOURCES.CLAUDE;
        controller.rebuildOpenAISelect();
        expect(document.querySelectorAll('#openai_external_category option')).toHaveLength(0);
    });
});
