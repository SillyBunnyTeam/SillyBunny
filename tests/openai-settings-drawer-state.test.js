/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importOpenAiModule } from './util/openai-harness.js';

(0, eval)(readFileSync(fileURLToPath(new URL('../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8'));
$.fn.select2 = function () { return this; };
$.fn.sortable = function () { return this; };

const { openai, mocks } = await importOpenAiModule();

function mountSettings() {
    document.body.innerHTML = `
        <div id="openai_settings">
            <div id="range_block_openai">
                <div class="range-block"><input id="openai_max_context"></div>
                <div class="range-block"><input id="temp_openai"></div>
            </div>
        </div>`;
}

describe('the stored state of the Chat Completion settings drawers', () => {
    beforeEach(() => {
        mocks.accountStorage.getItem.mockClear();
        mocks.accountStorage.setItem.mockClear();
        mountSettings();
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    test('opens a drawer from the OpenAIDrawerState key of its id when the settings are built', () => {
        mocks.accountStorage.setItem('OpenAIDrawerState:sb-openai-budget', 'true');
        mocks.accountStorage.setItem.mockClear();

        openai.initOpenAI();

        const budget = document.getElementById('sb-openai-budget');
        expect(budget.querySelector(':scope > .inline-drawer-content').style.display).toBe('block');
        expect(budget.querySelector(':scope > .inline-drawer-header .inline-drawer-icon').classList.contains('up')).toBe(true);
        expect(mocks.accountStorage.getItem).toHaveBeenCalledWith('OpenAIDrawerState:sb-openai-sampling');
    });

    test('writes the state of a toggled drawer under OpenAIDrawerState and its id', () => {
        openai.initOpenAI();
        const sampling = document.getElementById('sb-openai-sampling');
        const icon = sampling.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');

        icon.classList.replace('down', 'up');
        $(sampling).trigger('inline-drawer-toggle');
        expect(mocks.accountStorage.setItem).toHaveBeenLastCalledWith('OpenAIDrawerState:sb-openai-sampling', 'true');

        icon.classList.replace('up', 'down');
        $(sampling).trigger('inline-drawer-toggle');
        expect(mocks.accountStorage.setItem).toHaveBeenLastCalledWith('OpenAIDrawerState:sb-openai-sampling', 'false');
    });
});
