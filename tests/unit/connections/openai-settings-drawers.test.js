/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importOpenAiModule } from '../../support/util/openai-harness.js';

(0, eval)(readFileSync(fileURLToPath(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url)), 'utf8'));
$.fn.select2 = function () { return this; };
$.fn.sortable = function () { return this; };

const { openai, mocks } = await importOpenAiModule();

describe('the Chat Completion settings drawers', () => {
    beforeEach(() => {
        document.body.innerHTML = `
            <div id="openai_settings">
                <div id="range_block_openai">
                    <div class="range-block"><input id="openai_max_context"></div>
                    <div class="range-block"><input id="temp_openai"></div>
                </div>
            </div>`;
        mocks.accountStorage.getItem.mockClear();
        mocks.accountStorage.setItem.mockClear();
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    test('keep no open state: building them and toggling one reads and writes no OpenAIDrawerState key', () => {
        mocks.accountStorage.setItem('OpenAIDrawerState:sb-openai-budget', 'true');
        mocks.accountStorage.setItem.mockClear();

        openai.initOpenAI();
        const budget = document.getElementById('sb-openai-budget');
        budget.querySelector(':scope > .inline-drawer-header .inline-drawer-icon').classList.replace('down', 'up');
        $(budget).trigger('inline-drawer-toggle');

        const keys = [...mocks.accountStorage.getItem.mock.calls, ...mocks.accountStorage.setItem.mock.calls].map(([key]) => String(key));
        expect(keys.filter(key => key.startsWith('OpenAIDrawerState:'))).toEqual([]);
        expect(budget.querySelector(':scope > .inline-drawer-content').style.display).toBe('none');
    });
});
