/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importScriptModule } from '../../support/util/script-harness.js';

let activeRuntime = null;

afterEach(() => {
    activeRuntime?.cleanup();
    activeRuntime = null;
    document.body.innerHTML = '';
    jest.restoreAllMocks();
});

const HIDDEN_WARNING = 'Cannot continue a hidden message. Unhide it first.';

/**
 * Starts script.js with a chat whose last message is `lastMessage`. A message with `extra.keptNote` hosts a Companion note
 * that stays in the prompt when the message is hidden.
 * @param {object} lastMessage
 * @param {{ toolsSupported?: boolean }} [options]
 */
async function createContinueRuntime(lastMessage, { toolsSupported = false } = {}) {
    const sendOpenAIRequest = jest.fn(async () => ({ choices: [{ message: { content: ' and more' } }] }));
    const runtime = await importScriptModule({
        mocks: {
            'scripts/openai.js': {
                sendOpenAIRequest,
                prepareOpenAIMessages: jest.fn(async () => [[{ role: 'user', content: 'Hi' }], 10]),
            },
            'scripts/extensions/in-chat-agents/companion/companion-shared.js': {
                hasCompanionChatHistoryForHiddenHost: jest.fn(message => Boolean(message?.is_system && message?.extra?.keptNote)),
            },
            'scripts/tool-calling.js': base => ({ ToolManager: { ...base.ToolManager, isToolCallingSupported: jest.fn(() => toolsSupported) } }),
        },
    });
    activeRuntime = runtime;
    Object.assign(runtime.state.oai_settings, { stream_openai: false, chat_completion_source: 'openai', openai_model: 'gpt-4o', continue_postfix: '' });
    const { script, $ } = runtime;
    await runtime.runReady();
    $('#main_api').val('openai').trigger('change');
    script.characters.push({ name: 'Aster', avatar: 'aster.png', chat: 'aster-chat', description: '', personality: '', scenario: '', first_mes: 'Hello', mes_example: '', data: { extensions: {} } });
    script.setCharacterId(0);
    script.setCharacterName('Aster');
    script.setOnlineStatus('connected');
    script.chat.push(
        { name: 'User', is_user: true, is_system: false, mes: 'Hello there', extra: {} },
        { name: 'Aster', is_user: false, ...lastMessage },
    );
    return { ...runtime, sendOpenAIRequest };
}

describe('Continue on a last message that hosts a kept Companion note', () => {
    test('refuses a hidden host and leaves its text alone', async () => {
        const runtime = await createContinueRuntime({ is_system: true, mes: 'Hidden reply', extra: { keptNote: true } });

        await runtime.script.Generate('continue');

        expect(runtime.sendOpenAIRequest).not.toHaveBeenCalled();
        expect(runtime.script.chat.at(-1).mes).toBe('Hidden reply');
        expect(runtime.toastr.warning).toHaveBeenCalledWith(HIDDEN_WARNING, undefined, { preventDuplicates: true });
    });

    test('continues a visible host', async () => {
        const runtime = await createContinueRuntime({ is_system: false, mes: 'Visible reply', extra: { keptNote: true } });

        await runtime.script.Generate('continue');

        expect(runtime.sendOpenAIRequest).toHaveBeenCalledTimes(1);
        expect(runtime.script.chat.at(-1).mes).toBe('Visible reply and more');
    });

    test('a hidden tool message as the last message is not refused by the hidden-host check', async () => {
        const toolMessage = { is_system: true, mes: 'Tool call', extra: { tool_invocations: [{ id: 'call-1', name: 'roll', parameters: '{}', result: '4' }] } };
        const runtime = await createContinueRuntime(toolMessage, { toolsSupported: true });

        await runtime.script.Generate('continue');

        expect(runtime.toastr.warning).not.toHaveBeenCalledWith(HIDDEN_WARNING, undefined, { preventDuplicates: true });
        expect(runtime.sendOpenAIRequest).toHaveBeenCalledTimes(1);
    });
});
