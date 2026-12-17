/**
 * @jest-environment jsdom
 */
import { describe, expect, test } from '@jest/globals';
import { getInputOptionsFromSelect } from '../../../public/scripts/sillybunny-model-options.js';

function createSelect(values) {
    const select = document.createElement('select');
    for (const value of values) {
        select.append(new Option(value, value));
    }
    return select;
}

function createInput(value) {
    const input = document.createElement('input');
    input.value = value;
    return input;
}

describe('getInputOptionsFromSelect', () => {
    test('lists the current value of the input, then the options of the select', () => {
        const options = getInputOptionsFromSelect(createInput('[SP]claude-custom'), createSelect(['model-a', 'model-b']));

        expect(options.map(option => option.value)).toEqual(['[SP]claude-custom', 'model-a', 'model-b']);
    });

    test('lists a select option that matches the current value once', () => {
        const options = getInputOptionsFromSelect(createInput('model-a'), createSelect(['model-a', 'model-b']));

        expect(options.map(option => option.value)).toEqual(['model-a', 'model-b']);
    });

    test('lists only the current value when the select is missing', () => {
        expect(getInputOptionsFromSelect(createInput('model-a'), null).map(option => option.value)).toEqual(['model-a']);
    });

    test('keeps the text of the select options so a suggestion can show a label', () => {
        const select = document.createElement('select');
        select.append(new Option('Model A', 'model-a'));

        const options = getInputOptionsFromSelect(createInput(''), select);

        expect(options.map(option => [option.value, option.text])).toEqual([['', ''], ['model-a', 'Model A']]);
    });
});
