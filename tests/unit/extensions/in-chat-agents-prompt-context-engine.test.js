import { jest } from '@jest/globals';
import * as chevrotain from 'chevrotain';

await jest.unstable_mockModule('../../../public/lib.js', () => ({ chevrotain, seedrandom: () => Math.random, droll: {} }));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    chat_metadata: {},
    main_api: '',
    extension_prompts: {},
    getCurrentChatId: () => undefined,
    getMaxContextTokens: () => 0,
    getMaxPromptTokens: () => 0,
    getMaxResponseTokens: () => 0,
}));
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    getStringHash: () => 0,
    isFalseBoolean: arg => ['off', 'false', '0'].includes(arg?.trim()?.toLowerCase()),
    isTrueBoolean: arg => ['on', 'true', '1'].includes(arg?.trim()?.toLowerCase()),
    escapeRegex: value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
}));
await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({ textgenerationwebui_banned_in_macros: [] }));
await jest.unstable_mockModule('../../../public/scripts/macros/engine/MacroDiagnostics.js', () => ({
    createMacroRuntimeError: ({ message }) => Object.assign(new Error(message), { name: 'MacroRuntimeError' }),
    logMacroGeneralError: () => {},
    logMacroInternalError: () => {},
    logMacroRegisterError: () => {},
    logMacroRegisterWarning: () => {},
    logMacroRuntimeWarning: () => {},
    logMacroSyntaxWarning: () => {},
}));

const { MacroEngine } = await import('../../../public/scripts/macros/engine/MacroEngine.js');
const { registerCoreMacros } = await import('../../../public/scripts/macros/definitions/core-macros.js');
const { buildAgentContextMacros } = await import('../../../public/scripts/extensions/in-chat-agents/agent-prompt-context.js');

registerCoreMacros();

// MacroEnvBuilder lower-cases the keys of dynamic macros before the engine reads them.
function evaluate(prompt, sources) {
    const dynamicMacros = Object.fromEntries(Object.entries(buildAgentContextMacros(sources)).map(([key, value]) => [key.toLowerCase(), value]));
    return MacroEngine.evaluate(prompt, { dynamicMacros, functions: { postProcess: x => x } });
}

describe('agent context macros in the default macro engine', () => {
    test('hyphenated and camel-case macro names resolve', () => {
        const sources = { agent: { settings: { lengthTarget: 'Short', targetLanguage: 'French' } }, authorsNote: 'Note' };
        expect(evaluate('{{active-authors-note}}|{{lengthTarget}}|{{targetLanguage}}|{{LENGTHTARGET}}', sources)).toBe('Note|Short|French|Short');
    });

    test('a macro without a source becomes empty text, not raw {{...}}', () => {
        expect(evaluate('[{{group-cards}}][{{active-lore}}][{{preset-prompts}}]', {})).toBe('[][][]');
    });

    test('an inserted value is not evaluated a second time', () => {
        const hostile = '{{user}} {{random::a::b}} {{setvar::leak::1}}{{getvar::leak}} {{//c}} {{outlet::x}}';
        const sources = {
            activatedLore: [hostile],
            authorsNote: hostile,
            groupMembers: [{ name: 'Ava', description: hostile }],
            agents: [{ name: 'T', postProcess: { enabled: true, type: 'extract', extractVariable: 'x' } }],
            chatMetadata: { agent_x: hostile },
            chat: [{ results: { c: { status: 'done', content: hostile } } }],
            agent: { settings: { lengthTarget: hostile } },
            readCompanionResults: message => message.results,
            chatCompletionSettings: {
                prompts: [{ identifier: 'main', name: 'Main', content: hostile }],
                prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
            },
        };
        sources.agents.push({ id: 'c', sourceTemplateId: 'tpl-continuity-companion' });

        const literal = '{{random::a::b}} {{setvar::leak::1}}{{getvar::leak}} {{//c}} {{outlet::x}}';
        for (const macro of ['active-lore', 'active-authors-note', 'group-cards', 'tracker-state', 'continuity-notes', 'lengthTarget', 'preset-prompts']) {
            const output = evaluate(`{{${macro}}}`, sources);
            // A preset prompt loses its {{// ...}} author notes on purpose; every other macro stays as written.
            expect(output).toContain(macro === 'preset-prompts' ? literal.replace('{{//c}} ', ' ') : literal);
            // No names are given here, so {{user}} stays as written as well.
            expect(output).toContain('{{user}}');
        }
    });
});
