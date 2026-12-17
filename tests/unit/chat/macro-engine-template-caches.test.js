import { afterEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import * as chevrotain from 'chevrotain';
import Handlebars from 'handlebars';
import { loadDeclarations } from '../../support/util/load-declarations.js';

afterEach(() => {
    jest.restoreAllMocks();
});

describe('Macro Engine 512-entry CST LRU, {{if}} fast-path, and Handlebars 64-entry template LRU', () => {
    async function loadMacroModules() {
        jest.resetModules();
        await jest.unstable_mockModule('../../../public/lib.js', () => ({
            chevrotain,
            seedrandom: () => () => 0.5,
            droll: { roll: () => ({ total: 1 }) },
        }));
        await jest.unstable_mockModule('../../../public/script.js', () => ({
            chat_metadata: {},
            main_api: 'openai',
            getMaxPromptTokens: () => 4096,
            getMaxContextTokens: () => 4096,
            getMaxResponseTokens: () => 512,
            extension_prompts: {},
            getCurrentChatId: () => 'chat-1',
        }));
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
            getStringHash: () => 0,
            isFalseBoolean: value => ['false', 'off', '0'].includes(String(value).trim().toLowerCase()),
            isTrueBoolean: value => ['true', 'on', '1'].includes(String(value).trim().toLowerCase()),
        }));
        await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({
            textgenerationwebui_banned_in_macros: [],
        }));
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
        const { MacroParser } = await import('../../../public/scripts/macros/engine/MacroParser.js');
        const { registerCoreMacros, clearIfElseSplitCache } = await import('../../../public/scripts/macros/definitions/core-macros.js');
        registerCoreMacros();
        return { MacroEngine, MacroParser, clearIfElseSplitCache };
    }

    test('MacroEngine caches CST parses up to 512 entries and skips re-parsing repeated templates', async () => {
        const { MacroEngine, MacroParser } = await loadMacroModules();

        MacroEngine.clearParseCache();
        const parseSpy = jest.spyOn(MacroParser, 'parseDocument');

        const env = {
            names: { user: 'Alice', char: 'Bob' },
            dynamicMacros: {
                user: 'Alice',
                char: 'Bob',
            },
            functions: { postProcess: value => value },
        };

        expect(MacroEngine.evaluate('Hello {{user}} and {{char}}!', env)).toBe('Hello Alice and Bob!');
        expect(MacroEngine.evaluate('Hello {{user}} and {{char}}!', env)).toBe('Hello Alice and Bob!');
        expect(MacroEngine.evaluate('Hello {{user}} and {{char}}!', env)).toBe('Hello Alice and Bob!');
        expect(parseSpy).toHaveBeenCalledTimes(1);

        // Fill beyond 512 unique templates to verify bounded LRU eviction.
        for (let i = 0; i < 540; i++) {
            MacroEngine.evaluate(`Template #${i}: {{user}}`, env);
        }
        expect(MacroEngine.getParseCacheSize()).toBe(512);
        expect(MacroEngine.getParseCacheBytes()).toBeGreaterThan(0);
        expect(MacroEngine.getParseCacheBytes()).toBeLessThanOrEqual(16 * 1024 * 1024);

        MacroEngine.clearParseCache();
        expect(MacroEngine.getParseCacheBytes()).toBe(0);
        const denseBase = '{{user}}'.repeat(1800);
        for (let i = 0; i < 10; i++) {
            MacroEngine.evaluate(`${denseBase} #${i}`, env);
        }
        expect(MacroEngine.getParseCacheSize()).toBeLessThan(10);
        expect(MacroEngine.getParseCacheBytes()).toBeLessThanOrEqual(16 * 1024 * 1024);

        const sizeBeforeOversized = MacroEngine.getParseCacheSize();
        const bytesBeforeOversized = MacroEngine.getParseCacheBytes();
        const oversizedTemplate = '{{user}}'.repeat(4000);
        expect(MacroEngine.evaluate(oversizedTemplate, env)).toBe('Alice'.repeat(4000));
        expect(MacroEngine.getParseCacheSize()).toBe(sizeBeforeOversized);
        expect(MacroEngine.getParseCacheBytes()).toBe(bytesBeforeOversized);

        MacroEngine.clearParseCache();
        expect(MacroEngine.getParseCacheSize()).toBe(0);
        expect(MacroEngine.getParseCacheBytes()).toBe(0);
    });

    test('core-macros {{if}} avoids parsing bodies without {{else}} and caches top-level {{else}} splits', async () => {
        const { MacroEngine, MacroParser, clearIfElseSplitCache } = await loadMacroModules();

        MacroEngine.clearParseCache();
        clearIfElseSplitCache();

        const parseSpy = jest.spyOn(MacroParser, 'parseDocument');
        const env = {
            names: { user: 'Alice', char: 'Bob' },
            dynamicMacros: { show: 'true', hide: 'false', user: 'Alice' },
            functions: { postProcess: value => value },
        };

        // {{if}} without {{else}}: splitOnTopLevelElse must NOT call MacroParser.parseDocument on the body.
        const noElseResult = MacroEngine.evaluate('{{if {{show}}}}Welcome {{user}}!{{/if}}', env);
        expect(noElseResult).toBe('Welcome Alice!');
        // 1 outer parse + 1 condition ('{{show}}') + 1 chosen branch ('Welcome {{user}}!'), zero extra parse in splitOnTopLevelElse.
        const bodyOnlyCalls = parseSpy.mock.calls.filter(([text]) => text === 'Welcome {{user}}!');
        expect(bodyOnlyCalls).toHaveLength(1);

        // {{if}} with {{else}} and nested {{if}}: evaluates the right branch and caches the split.
        const withElseTemplate = '{{if {{hide}}}}{{if {{show}}}}inner{{/if}}{{else}}fallback {{user}}{{/if}}';
        expect(MacroEngine.evaluate(withElseTemplate, env)).toBe('fallback Alice');
        const callsAfterFirst = parseSpy.mock.calls.length;
        expect(MacroEngine.evaluate(withElseTemplate, env)).toBe('fallback Alice');
        expect(parseSpy.mock.calls.length).toBe(callsAfterFirst);
    });

    test('power-user Handlebars story string template LRU caches compiled templates up to 64 entries', () => {
        const compileSpy = jest.fn((tpl, opts) => Handlebars.compile(tpl, opts));
        const context = vm.createContext({
            Map,
            String,
            Handlebars: { compile: compileSpy },
        });
        loadDeclarations(context, 'scripts/power-user.js', [
            'STORY_STRING_TEMPLATE_CACHE_MAX',
            'storyStringTemplateCache',
            'clearStoryStringTemplateCache',
            'getStoryStringTemplateCacheSize',
            'getCompiledStoryStringTemplate',
        ]);

        const fn1 = context.getCompiledStoryStringTemplate('Hello {{char}}');
        const fn2 = context.getCompiledStoryStringTemplate('Hello {{char}}');
        expect(fn1).toBe(fn2);
        expect(fn1({ char: 'Reisen' })).toBe('Hello Reisen');
        expect(compileSpy).toHaveBeenCalledTimes(1);

        for (let i = 0; i < 70; i++) {
            context.getCompiledStoryStringTemplate(`Story template ${i}: {{char}}`);
        }
        expect(context.getStoryStringTemplateCacheSize()).toBe(64);
    });
});
