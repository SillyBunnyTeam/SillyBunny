/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { describe, test, expect, beforeEach } from '@jest/globals';
import { applyKeyboardHints, initKeyboardHints, wantsPlainKeyboard } from '../../../public/scripts/sillybunny-keyboard-hints.js';

function field(attributes = {}, tag = 'input') {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
}

beforeEach(() => {
    document.body.replaceChildren();
});

describe('wantsPlainKeyboard', () => {
    test.each([
        ['an API key', { id: 'api_key_openai', type: 'text' }],
        ['a key whose id ends with the word', { id: 'horde_api_key', type: 'text' }],
        ['a key with a dash in its id', { id: 'api_key_openrouter-tg', type: 'text' }],
        ['a proxy access key', { id: 'openai_proxy_access_key', type: 'text' }],
        ['a token that only has a name', { name: 'hf_token', type: 'text' }],
        ['a masked secret', { class: 'text_pole masked-secret', type: 'text' }],
        ['a server URL', { id: 'textgenerationwebui_api_url_text' }],
        ['a base URL', { id: 'azure_base_url', type: 'text' }],
        ['an endpoint URL', { id: 'caption_altEndpoint_url', type: 'text' }],
        ['a URL field with a suffix', { id: 'assets-json-url-field' }],
        ['a field with server history', { 'data-server-history': 'kobold' }],
        ['a reverse proxy', { id: 'openai_reverse_proxy', type: 'text' }],
        ['a JSON field', { id: 'vertexai_service_account_json', type: 'text' }],
        ['a regex field', { id: 'instruct_activation_regex', type: 'text' }],
        ['a URL input', { type: 'url' }],
        ['a password input', { type: 'password' }],
    ])('matches %s', (_label, attributes) => {
        expect(wantsPlainKeyboard(field(attributes))).toBe(true);
    });

    test.each([
        ['a name', { id: 'custom_endpoint_preset_name', type: 'text' }],
        ['a proxy name', { id: 'openai_reverse_proxy_name', type: 'text' }],
        ['the test text of a regex', { id: 'regex_test_input', type: 'text' }],
        ['the chat box', { id: 'send_textarea' }],
        ['a search box', { id: 'character_search_bar', type: 'search' }],
        ['a number of tokens', { id: 'pf--prompt-max-tokens', type: 'number' }],
        ['a checkbox that names a key', { id: 'api_key_remember', type: 'checkbox' }],
        ['a field with no id, name or class', {}],
    ])('leaves %s alone', (_label, attributes) => {
        expect(wantsPlainKeyboard(field(attributes))).toBe(false);
    });

    test('never matches a textarea, which holds prose that autocorrect helps', () => {
        expect(wantsPlainKeyboard(field({ id: 'api_key_text' }, 'textarea'))).toBe(false);
    });

    test('ignores values that are not elements', () => {
        expect(wantsPlainKeyboard(null)).toBe(false);
        expect(wantsPlainKeyboard(document)).toBe(false);
    });
});

describe('applyKeyboardHints', () => {
    test('sets the three attributes of a plain keyboard', () => {
        const input = field({ id: 'api_key_claude', type: 'text' });

        expect(applyKeyboardHints(input)).toBe(true);

        expect(input.getAttribute('autocapitalize')).toBe('none');
        expect(input.getAttribute('autocorrect')).toBe('off');
        expect(input.getAttribute('spellcheck')).toBe('false');
    });

    test('never overwrites an attribute that the markup sets', () => {
        const input = field({ id: 'api_key_claude', type: 'text', autocapitalize: 'words', spellcheck: 'true' });

        applyKeyboardHints(input);

        expect(input.getAttribute('autocapitalize')).toBe('words');
        expect(input.getAttribute('spellcheck')).toBe('true');
        expect(input.getAttribute('autocorrect')).toBe('off');
    });

    test('leaves a field that does not match untouched', () => {
        const input = field({ id: 'custom_endpoint_preset_name', type: 'text' });

        expect(applyKeyboardHints(input)).toBe(false);

        expect(input.hasAttribute('autocapitalize')).toBe(false);
        expect(input.hasAttribute('autocorrect')).toBe(false);
        expect(input.hasAttribute('spellcheck')).toBe(false);
    });
});

describe('initKeyboardHints', () => {
    test('sets the attributes when a matching field first gets the focus, also for a field that is added later', () => {
        const stop = initKeyboardHints(document);
        const input = field({ id: 'api_key_groq', type: 'text' });
        document.body.append(input);
        expect(input.hasAttribute('autocorrect')).toBe(false);

        input.focus();

        expect(input.getAttribute('autocapitalize')).toBe('none');
        expect(input.getAttribute('autocorrect')).toBe('off');
        expect(input.getAttribute('spellcheck')).toBe('false');
        stop();
    });

    test('does not touch a field that does not match', () => {
        const stop = initKeyboardHints(document);
        const input = field({ id: 'character_search_bar', type: 'search' });
        document.body.append(input);

        input.focus();

        expect(input.hasAttribute('autocorrect')).toBe(false);
        stop();
    });

    test('binds one listener per document however often it runs, and the cleanup removes it', () => {
        const stop = initKeyboardHints(document);
        expect(initKeyboardHints(document)).toBe(stop);
        const input = field({ id: 'api_key_groq', type: 'text' });
        document.body.append(input);
        stop();

        input.focus();

        expect(input.hasAttribute('autocorrect')).toBe(false);
    });
});
