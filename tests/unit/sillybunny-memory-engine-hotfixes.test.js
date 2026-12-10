import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { describe, expect, jest, test } from '@jest/globals';
import * as chevrotain from 'chevrotain';
import { loadDeclarations } from '../util/load-declarations.js';

await jest.unstable_mockModule('../../public/lib.js', () => ({ chevrotain, seedrandom: () => Math.random, droll: {} }));
await jest.unstable_mockModule('../../public/script.js', () => ({
    chat_metadata: {},
    main_api: '',
    extension_prompts: {},
    getCurrentChatId: () => undefined,
    getMaxContextTokens: () => 0,
    getMaxPromptTokens: () => 0,
    getMaxResponseTokens: () => 0,
}));
await jest.unstable_mockModule('../../public/scripts/utils.js', () => ({
    getStringHash: () => 0,
    isFalseBoolean: arg => ['off', 'false', '0'].includes(arg?.trim()?.toLowerCase()),
    isTrueBoolean: arg => ['on', 'true', '1'].includes(arg?.trim()?.toLowerCase()),
}));
await jest.unstable_mockModule('../../public/scripts/textgen-settings.js', () => ({ textgenerationwebui_banned_in_macros: [] }));
await jest.unstable_mockModule('../../public/scripts/macros/engine/MacroDiagnostics.js', () => ({
    createMacroRuntimeError: ({ message }) => Object.assign(new Error(message), { name: 'MacroRuntimeError' }),
    logMacroGeneralError: () => {},
    logMacroInternalError: () => {},
    logMacroRegisterError: () => {},
    logMacroRegisterWarning: () => {},
    logMacroRuntimeWarning: () => {},
    logMacroSyntaxWarning: () => {},
}));

const { parseChatJsonl } = await import('../../src/chat-recovery.js');
const { createSettingsSync } = await import('../../public/scripts/sillybunny-settings-sync.js');
const { MacroEngine } = await import('../../public/scripts/macros/engine/MacroEngine.js');
const { STOP_MARKER, WHITESPACE_MARKER } = await import('../../public/scripts/macros/sillybunny-whitespace-markers.js');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readRepoFile(relativePath) {
    return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

describe('Slice 1E: chat recovery line-streaming validation without record retention', () => {
    test('parseChatJsonl validates without allocating records when collectRecords is false', () => {
        const jsonl = [
            JSON.stringify({ user_name: 'User', character_name: 'Bot', chat_metadata: {} }),
            JSON.stringify({ name: 'Bot', mes: 'Hello world' }),
            JSON.stringify({ name: 'User', mes: 'Second message' }),
        ].join('\n');

        const result = parseChatJsonl(jsonl, { collectRecords: false });
        expect(result.status).toBe('ok');
        expect(result.records).toBeNull();
    });

    test('parseChatJsonl still rejects malformed lines when collectRecords is false', () => {
        const badJsonl = [
            JSON.stringify({ chat_metadata: {} }),
            '{not valid json',
        ].join('\n');

        const result = parseChatJsonl(badJsonl, { collectRecords: false });
        expect(result).toMatchObject({ status: 'corrupt', reason: 'invalid-json', line: 2 });
    });

    test('chat save/delete routes keep identical-content fast path and simple listing metadata', () => {
        const chatsSource = readRepoFile('src/endpoints/chats.js');
        const scriptSource = readRepoFile('public/script.js');

        expect(chatsSource).toContain('isUnchanged = isSameChatSaveContentFast(');
        expect(scriptSource).toContain('body: JSON.stringify({ avatar_url: character.avatar, file_name: fileName, simple: true })');
        expect(scriptSource).toContain('body: JSON.stringify({ avatar_url: character.avatar, simple: true })');
        expect(scriptSource).toContain('unobserveChatMessageResize(firstDeleted);');
        expect(scriptSource).toContain('unobserveChatMessageResize(followingDeleted);');
    });
});

describe('Slice 1E: compact streaming SHA-256 settings sync fingerprints', () => {
    test('returns a fixed-size digest regardless of payload size while matching canonical equality', async () => {
        const sync = createSettingsSync();
        const hugeText = 'x'.repeat(250_000);
        const firstJson = JSON.stringify({ _version: 1, z: hugeText, a: { c: 3, b: [1, 2] } });
        const secondJson = JSON.stringify({ a: { b: [1, 2], c: 3 }, z: hugeText, _version: 99 });
        const changedJson = JSON.stringify({ a: { b: [1, 3], c: 3 }, z: hugeText, _version: 99 });

        const fp1 = await sync.getFingerprint(firstJson);
        const fp2 = await sync.getFingerprint(secondJson);
        const fp3 = await sync.getFingerprint(changedJson);

        expect(fp1).toMatch(/^v1:\d+:[a-f0-9]{64}$/);
        expect(fp1.length).toBeLessThan(100);
        expect(fp1).toBe(fp2);
        expect(fp1).not.toBe(fp3);

        sync.remember(fp1);
        expect(sync.isSynced(fp2)).toBe(true);
        expect(sync.isSynced(fp3)).toBe(false);
    });
});

describe('Slice 1E: MacroEngine plain-text fast path', () => {
    test('fast-returns plain strings while preserving legacy markers, escapes, whitespace markers, and custom processors', () => {
        expect(MacroEngine.canFastReturnPlainText('Plain message with 123 and <b>html</b>')).toBe(true);
        expect(MacroEngine.canFastReturnPlainText('Hello {{user}}')).toBe(false);
        expect(MacroEngine.canFastReturnPlainText('Hello <USER>')).toBe(false);
        expect(MacroEngine.canFastReturnPlainText('Hello <bot>')).toBe(false);
        expect(MacroEngine.canFastReturnPlainText('Escaped \\{brace\\}')).toBe(false);
        expect(MacroEngine.canFastReturnPlainText(`marked ${WHITESPACE_MARKER}`)).toBe(false);
        expect(MacroEngine.canFastReturnPlainText(`stopped ${STOP_MARKER}`)).toBe(false);

        const customHandler = jest.fn(text => text.replace('foo', 'bar'));
        MacroEngine.addPreProcessor(customHandler, { source: 'test:custom' });
        try {
            expect(MacroEngine.canFastReturnPlainText('foo')).toBe(false);
            expect(MacroEngine.evaluate('foo', { dynamicMacros: {} })).toBe('bar');
            expect(customHandler).toHaveBeenCalledTimes(1);
        } finally {
            MacroEngine.removePreProcessor(customHandler);
        }

        expect(MacroEngine.canFastReturnPlainText('foo')).toBe(true);
        expect(MacroEngine.evaluate('foo', { dynamicMacros: {} })).toBe('foo');
    });

    test.each([null, 7, { name: 'extension' }])('accepts a processor whose source is %j, and still counts and removes it', (source) => {
        const handler = jest.fn(text => text.replace('foo', 'bar'));

        for (const [add, remove] of [['addPreProcessor', 'removePreProcessor'], ['addPostProcessor', 'removePostProcessor']]) {
            expect(() => MacroEngine[add](handler, { source })).not.toThrow();
            try {
                expect(MacroEngine.canFastReturnPlainText('foo')).toBe(false);
                expect(MacroEngine.evaluate('foo', { dynamicMacros: {} })).toBe('bar');
            } finally {
                expect(MacroEngine[remove](handler)).toBe(true);
            }
            expect(MacroEngine.canFastReturnPlainText('foo')).toBe(true);
        }
    });
});

describe('Slice 1E: bounded session caches and World Info fast paths', () => {
    test('backgrounds thumbnail cache bounds blob URLs at 64, revokes evicted entries, and preserves the active background', () => {
        const revoked = [];
        const observed = [];
        class FakeHTMLElement {
            constructor(backgroundImage) {
                this.style = { backgroundImage };
                this.classes = new Set();
                this.classList = { add: name => this.classes.add(name) };
            }
        }
        const tiles = new Map();
        const context = vm.createContext({
            Map,
            HTMLElement: FakeHTMLElement,
            CSS: { escape: value => String(value) },
            URL: { revokeObjectURL: url => revoked.push(url) },
            background_settings: { name: 'bg-0.png' },
            lazyLoadObserver: { observe: tile => observed.push(tile) },
            document: {
                querySelector: selector => {
                    const match = selector.match(/bgfile="([^"]+)"/);
                    return match ? tiles.get(match[1]) ?? null : null;
                },
            },
        });
        loadDeclarations(context, 'scripts/backgrounds.js', [
            'THUMBNAIL_BLOBS',
            'MAX_THUMBNAIL_BLOB_URLS',
            'cacheThumbnailBlobUrl',
        ]);

        const tile1 = new FakeHTMLElement('url("blob:bg-1")');
        tiles.set('bg-1.png', tile1);

        for (let i = 0; i < 66; i++) {
            context.cacheThumbnailBlobUrl(`bg-${i}.png`, `blob:bg-${i}`);
        }

        const { THUMBNAIL_BLOBS, MAX_THUMBNAIL_BLOB_URLS } = vm.runInContext(
            '({ THUMBNAIL_BLOBS, MAX_THUMBNAIL_BLOB_URLS })',
            context,
        );
        expect(THUMBNAIL_BLOBS.size).toBe(MAX_THUMBNAIL_BLOB_URLS);
        expect(THUMBNAIL_BLOBS.has('bg-0.png')).toBe(true);
        expect(THUMBNAIL_BLOBS.has('bg-1.png')).toBe(false);
        expect(THUMBNAIL_BLOBS.has('bg-2.png')).toBe(false);
        expect(revoked).toEqual(['blob:bg-1', 'blob:bg-2']);
        expect(tile1.style.backgroundImage).toBe('');
        expect(tile1.classes.has('lazy-load-background')).toBe(true);
        expect(observed).toEqual([tile1]);

        context.cacheThumbnailBlobUrl('bg-65.png', 'blob:bg-65-v2');
        expect(revoked).toContain('blob:bg-65');
    });

    test('World Info regex fast path skips non-regex strings and WorldInfoBuffer memoizes whole-word matches', () => {
        let regexCompilations = 0;
        const CountingRegExp = new Proxy(RegExp, {
            construct(target, args, newTarget) {
                regexCompilations++;
                return Reflect.construct(target, args, newTarget);
            },
        });
        const context = vm.createContext({
            Map,
            Set,
            Array,
            RegExp: CountingRegExp,
            Math,
            Number,
            String,
            Object,
            escapeRegex: value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
            substituteParams: value => value,
            scan_state: { NONE: 0, INITIAL: 1, RECURSION: 2, MIN_ACTIVATIONS: 3 },
            world_info_case_sensitive: false,
            world_info_match_whole_words: true,
            world_info_depth: 4,
        });
        loadDeclarations(context, 'scripts/world-info.js', [
            'MAX_SCAN_DEPTH',
            'parseRegexFromString',
            'WorldInfoBuffer',
        ]);

        expect(context.parseRegexFromString('dragon')).toBeNull();
        expect(context.parseRegexFromString(null)).toBeNull();
        expect(regexCompilations).toBe(0);

        const parsed = context.parseRegexFromString('/dragon/gi');
        expect(parsed).toBeInstanceOf(RegExp);
        expect(parsed.test('Golden Dragon')).toBe(true);
        expect(regexCompilations).toBe(1);

        const WorldInfoBuffer = vm.runInContext('WorldInfoBuffer', context);
        const buffer = new WorldInfoBuffer(['The ancient dragon sleeps.', 'The knights ride at dawn.'], {
            characterDescription: '',
            characterPersonality: '',
            characterDepthPrompt: '',
            scenario: '',
            creatorNotes: '',
            personaDescription: '',
        });
        const entry = {
            caseSensitive: false,
            matchWholeWords: true,
        };
        const haystack = buffer.get(entry, 1);
        const beforeWholeWord = regexCompilations;
        expect(buffer.matchKeys(haystack, 'dragon', entry)).toBe(true);
        expect(regexCompilations).toBe(beforeWholeWord + 1);
        expect(buffer.matchKeys(haystack, 'dragon', entry)).toBe(true);
        expect(regexCompilations).toBe(beforeWholeWord + 1);
        expect(buffer.matchKeys(haystack, 'drag', entry)).toBe(false);
        const beforeRegexKey = regexCompilations;
        expect(buffer.matchKeys(haystack, '/knights\\s+ride/i', entry)).toBe(true);
        expect(regexCompilations).toBe(beforeRegexKey + 1);
        expect(buffer.matchKeys(haystack, '/knights\\s+ride/i', entry)).toBe(true);
        expect(regexCompilations).toBe(beforeRegexKey + 1);
    });
});
