/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { importScriptModule } from '../../support/util/script-harness.js';

const LONG_CHUNK = 'a chunk that is long enough';

let loaded = null;
/** The auto-continue settings and chat that every test starts from: one that passes every gate. */
let autoContinue = null;

beforeEach(async () => {
    jest.spyOn(console, 'debug').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    loaded = await importScriptModule();
    await loaded.runReady();
    autoContinue = loaded.state.power_user.auto_continue;
    Object.assign(autoContinue, { enabled: true, allow_chat_completions: true, target_length: 400 });
    loaded.script.chat.length = 0;
    loaded.script.chat.push({ name: 'Bot', mes: 'The story so far.', is_user: false });
    loaded.script.changeMainAPI('textgenerationwebui');
    document.getElementById('send_textarea').value = '';
});

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

/** Asks `shouldAutoContinue()` with a count far below the target, so only the gates decide. */
const decides = (chunk = LONG_CHUNK, isImpersonate = false, options = {}) => loaded.script.shouldAutoContinue(chunk, isImpersonate, options, 10);

describe('shouldAutoContinue(): the checks that need no token count', () => {
    test('passes when every gate is open', () => {
        expect(decides()).toBe(true);
    });

    test('is closed while the setting is off', () => {
        autoContinue.enabled = false;

        expect(decides()).toBe(false);
    });

    test.each([[null], [{}], [42], [['text']]])('is closed for a chunk that is not a string (%p)', (chunk) => {
        expect(decides(chunk)).toBe(false);
    });

    test('is closed for an impersonation', () => {
        expect(decides(LONG_CHUNK, true)).toBe(false);
    });

    test('is closed while a message is being sent', () => {
        loaded.script.setSendButtonState(true);

        expect(decides()).toBe(false);
    });

    test('is closed once the generation was stopped', () => {
        loaded.script.setSendButtonState(true);
        loaded.script.stopGeneration();
        loaded.script.setSendButtonState(false);

        expect(decides()).toBe(false);
    });

    test.each([
        [false, false],
        [true, true],
    ])('on Chat Completion it follows "allow Chat Completion" (%p gives %p)', (allowed, expected) => {
        autoContinue.allow_chat_completions = allowed;
        loaded.script.changeMainAPI('openai');

        expect(decides()).toBe(expected);
    });

    test('is closed while the user has typed something', () => {
        document.getElementById('send_textarea').value = 'half a thought';

        expect(decides()).toBe(false);
    });

    test.each([
        ['abcde', false],
        ['  abcd  ', false],
        ['abcdef', true],
        ['  abcdef  ', true],
    ])('a chunk of %p counts as empty: %p', (chunk, expected) => {
        expect(decides(chunk)).toBe(expected);
    });

    test('is closed when a request says not to auto-continue', () => {
        expect(decides(LONG_CHUNK, false, { suppressAutoContinue: true })).toBe(false);
    });

    test('is closed for an empty chat', () => {
        loaded.script.chat.length = 0;

        expect(decides()).toBe(false);
    });
});

describe('shouldAutoContinue(): the length of the last message', () => {
    test.each([
        [399, true],
        [400, false],
        [401, false],
    ])('a last message of %i tokens against a target of 400 gives %p', (tokens, expected) => {
        expect(loaded.script.shouldAutoContinue(LONG_CHUNK, false, {}, tokens)).toBe(expected);
    });

    test('a closed gate wins over a short message', () => {
        autoContinue.enabled = false;

        expect(loaded.script.shouldAutoContinue(LONG_CHUNK, false, {}, 1)).toBe(false);
    });
});
