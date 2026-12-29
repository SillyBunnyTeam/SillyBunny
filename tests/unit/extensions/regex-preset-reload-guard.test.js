import { describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';

const regexSource = fs.readFileSync(
    fileURLToPath(new URL('../../../public/scripts/extensions/regex/index.js', import.meta.url)),
    'utf8',
);

function extractApplyPreset() {
    const start = regexSource.indexOf('async applyPreset(presetId)');
    expect(start).toBeGreaterThanOrEqual(0);
    const bodyStart = regexSource.indexOf('{', start);
    let depth = 0;
    for (let i = bodyStart; i < regexSource.length; i++) {
        if (regexSource[i] === '{') depth++;
        if (regexSource[i] === '}' && --depth === 0) {
            return regexSource.slice(start, i + 1);
        }
    }
    throw new Error('Could not extract applyPreset');
}

describe('regex preset reload guard (ST #6109)', () => {
    function runApplyPreset(currentChatId) {
        const loadRegexScripts = jest.fn(async () => {});
        const reloadCurrentChat = jest.fn(async () => {});
        const getCurrentChatId = jest.fn(() => currentChatId);
        const applyPresetList = jest.fn(async () => {});

        const methodSource = extractApplyPreset();
        const context = vm.createContext({
            extension_settings: {
                regex_presets: [{ id: 'preset-1', global: [], scoped: [], preset: [] }],
            },
            SCRIPT_TYPES: { GLOBAL: 1, SCOPED: 2, PRESET: 3 },
            getScriptsByType: () => [],
            saveScriptsByType: jest.fn(async () => {}),
            toastr: { error: jest.fn() },
            t: strings => strings.join(''),
            loadRegexScripts,
            reloadCurrentChat,
            getCurrentChatId,
        });
        const TestManager = vm.runInContext(`class TestManager {
            constructor(applyPresetListImpl) { this.applyPresetList = applyPresetListImpl; }
            ${methodSource}
        }
        TestManager`, context);

        const manager = new TestManager(applyPresetList);
        return {
            promise: manager.applyPreset('preset-1'),
            loadRegexScripts,
            reloadCurrentChat,
            applyPresetList,
        };
    }

    test('skips reloadCurrentChat when no chat is open', async () => {
        const { promise, loadRegexScripts, reloadCurrentChat, applyPresetList } = runApplyPreset(undefined);
        await promise;
        expect(applyPresetList).toHaveBeenCalledTimes(3);
        expect(loadRegexScripts).toHaveBeenCalledTimes(1);
        expect(reloadCurrentChat).not.toHaveBeenCalled();
    });

    test('calls reloadCurrentChat when a chat is open', async () => {
        const { promise, loadRegexScripts, reloadCurrentChat, applyPresetList } = runApplyPreset('active-chat');
        await promise;
        expect(applyPresetList).toHaveBeenCalledTimes(3);
        expect(loadRegexScripts).toHaveBeenCalledTimes(1);
        expect(reloadCurrentChat).toHaveBeenCalledTimes(1);
    });
});

describe('every chat reload of the regex extension needs an open chat', () => {
    function extractFunction(name) {
        const start = regexSource.indexOf(`async function ${name}(`);
        expect(start).toBeGreaterThanOrEqual(0);
        const bodyStart = regexSource.indexOf('{', start);
        let depth = 0;
        for (let i = bodyStart; i < regexSource.length; i++) {
            if (regexSource[i] === '{') depth++;
            if (regexSource[i] === '}' && --depth === 0) {
                return regexSource.slice(start, i + 1);
            }
        }
        throw new Error(`Could not extract ${name}`);
    }

    async function runReloadChatIfOpen(currentChatId) {
        const reloadCurrentChat = jest.fn(async () => {});
        const context = vm.createContext({ getCurrentChatId: () => currentChatId, reloadCurrentChat });
        await vm.runInContext(`(${extractFunction('reloadChatIfOpen')})`, context)();
        return reloadCurrentChat;
    }

    test('the helper reloads an open chat and leaves a closed one alone', async () => {
        expect(await runReloadChatIfOpen('active-chat')).toHaveBeenCalledTimes(1);
        expect(await runReloadChatIfOpen(undefined)).not.toHaveBeenCalled();
    });

    describe('a click on the message that offers the reload', () => {
        const STATE = { selected_group: null, this_chid: 0, characters: [{ avatar: 'Nova.png' }, { avatar: 'Orion.png' }], chatId: 'Main', preset: 'Preset', generating: false };

        function offer() {
            const reloadCurrentChat = jest.fn();
            const toastr = { info: jest.fn() };
            const context = vm.createContext({
                ...STATE, reloadCurrentChat, toastr,
                escapeHtml: text => text,
                getCurrentChatId: () => context.chatId,
                getCurrentPresetAPI: () => 'openai',
                getCurrentPresetName: () => context.preset,
                isGenerating: () => context.generating,
                t: strings => strings.join(''),
            });
            loadDeclarations(context, 'scripts/extensions/regex/index.js', ['notifyReloadCurrentChat']);
            context.notifyReloadCurrentChat('Preset');
            return { reloadCurrentChat, toastr, click: () => toastr.info.mock.calls.at(-1)[2].onclick(), set: state => Object.assign(context, STATE, state) };
        }

        test('reloads the chat', () => {
            const { click, reloadCurrentChat } = offer();
            click();
            expect(reloadCurrentChat).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['another chat is open', { chatId: 'Other' }],
            ['a chat of another character with the same name is open', { this_chid: 1 }],
            ['a group is open', { selected_group: 'crew' }],
            ['no chat is open', { this_chid: undefined, chatId: undefined }],
            ['another preset is chosen', { preset: 'Other preset' }],
        ])('does nothing once %s', (name, state) => {
            const { click, reloadCurrentChat, set } = offer();
            set(state);
            click();
            expect(reloadCurrentChat).not.toHaveBeenCalled();
        });

        test('stops no reply that is being written, and offers the reload again', () => {
            const { click, reloadCurrentChat, set, toastr } = offer();
            set({ generating: true });
            click();
            expect(reloadCurrentChat).not.toHaveBeenCalled();
            expect(toastr.info.mock.calls.map(([text]) => text)).toContain('Please stop the message generation first.');
            set({});
            click();
            expect(reloadCurrentChat).toHaveBeenCalledTimes(1);
        });
    });

    // The handlers are closures inside a large page script, so no unit test can reach them. A direct call must sit under its own check.
    test('a direct call of reloadCurrentChat() sits right after a check for an open chat', () => {
        const lines = regexSource.split('\n');
        const helperBody = extractFunction('reloadChatIfOpen');
        const unguarded = lines
            .map((line, index) => ({ line, number: index + 1 }))
            .filter(({ line }) => /\breloadCurrentChat\(\)/.test(line) && !/^\s*(import|\/\/)/.test(line))
            .filter(({ number }) => !lines.slice(Math.max(0, number - 4), number - 1).some(previous => /getCurrentChatId\(\)|currentChatId/.test(previous)))
            .filter(({ line }) => !helperBody.includes(line.trim()))
            .map(({ number, line }) => `${number}: ${line.trim()}`);
        expect(unguarded).toEqual([]);
    });
});
