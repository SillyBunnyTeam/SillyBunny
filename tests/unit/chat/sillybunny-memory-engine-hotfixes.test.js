/** @jest-environment jsdom */
/* global globalThis */
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder, TextEncoder } from 'node:util';
import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';
import * as chevrotain from 'chevrotain';
import express from 'express';
import nodeFetch from 'node-fetch';

import { parseChatJsonl } from '../../../src/chat-recovery.js';
import { STOP_MARKER, WHITESPACE_MARKER } from '../../../public/scripts/macros/sillybunny-whitespace-markers.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { importScriptModule } from '../../support/util/script-harness.js';

if (typeof globalThis.TextEncoder === 'undefined') {
    globalThis.TextEncoder = TextEncoder;
}
if (typeof globalThis.TextDecoder === 'undefined') {
    globalThis.TextDecoder = TextDecoder;
}
if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
}
const { createSettingsSync } = await import('../../../public/scripts/sillybunny-settings-sync.js');

const DEFAULT_CONFIG_PATH = fileURLToPath(new URL('../../../default/config.yaml', import.meta.url));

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

    test('chat save route skips rewriting identical content on disk', async () => {
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-chat-fastpath-'));
        const configPath = path.join(tempRoot, 'config.yaml');
        fs.copyFileSync(DEFAULT_CONFIG_PATH, configPath);
        const directories = {
            root: tempRoot,
            chats: path.join(tempRoot, 'chats'),
            backups: path.join(tempRoot, 'backups'),
        };
        fs.mkdirSync(path.join(directories.chats, 'Aster'), { recursive: true });
        fs.mkdirSync(directories.backups, { recursive: true });

        let server;
        let restoreConfigFilePath;
        try {
            const { setConfigFilePath } = await import('../../../src/util.js');
            restoreConfigFilePath = setConfigFilePath;
            setConfigFilePath(configPath);
            const { router: chatsRouter } = await import('../../../src/endpoints/chats.js');

            const app = express();
            app.use(express.json());
            app.use((req, _res, next) => {
                req.user = { directories, profile: { handle: 'test-user' } };
                next();
            });
            app.use('/api/chats', chatsRouter);

            await new Promise(resolve => {
                server = app.listen(0, '127.0.0.1', resolve);
            });
            const baseUrl = `http://127.0.0.1:${server.address().port}`;
            const payload = {
                avatar_url: 'Aster.png',
                file_name: 'unchanged-chat',
                chat: [
                    { user_name: 'User', character_name: 'Aster', chat_metadata: { integrity: 'slug-1' } },
                    { name: 'Aster', is_user: false, mes: 'Hello there.' },
                ],
                deferBackup: true,
            };

            const firstRes = await nodeFetch(`${baseUrl}/api/chats/save`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            expect(firstRes.status).toBe(200);

            const chatPath = path.join(directories.chats, 'Aster', 'unchanged-chat.jsonl');
            const sentinelTime = new Date(Date.now() - 60_000);
            fs.utimesSync(chatPath, sentinelTime, sentinelTime);
            const mtimeBefore = fs.statSync(chatPath).mtimeMs;

            const secondRes = await nodeFetch(`${baseUrl}/api/chats/save`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            expect(secondRes.status).toBe(200);
            expect(fs.statSync(chatPath).mtimeMs).toBe(mtimeBefore);
        } finally {
            if (server) {
                await new Promise(resolve => server.close(resolve));
            }
            restoreConfigFilePath?.(DEFAULT_CONFIG_PATH);
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    test('client chat listing sends simple metadata requests and bulk message delete unobserves removed resize targets', async () => {
        const chatsRequests = [];
        const unobservedNodes = [];
        const originalResizeObserver = globalThis.ResizeObserver;
        globalThis.ResizeObserver = class TrackingResizeObserver {
            observe() {}
            unobserve(node) {
                unobservedNodes.push(node);
            }
            disconnect() {}
        };

        const fetchMock = jest.fn(async (url, init) => {
            if (url === '/api/characters/chats') {
                chatsRequests.push(JSON.parse(init.body));
                return {
                    ok: true,
                    json: async () => ({
                        0: { file_name: 'chat-2.jsonl', last_mes: '2026-01-02T00:00:00.000Z' },
                    }),
                };
            }
            if (url === '/api/chats/delete') {
                return { ok: true, json: async () => ({ ok: true }) };
            }
            if (url === '/api/chats/get') {
                return {
                    ok: true,
                    json: async () => [
                        { user_name: 'User', character_name: 'Aster', chat_metadata: {} },
                        { name: 'Aster', is_user: false, mes: 'Msg 0' },
                        { name: 'User', is_user: true, mes: 'Msg 1' },
                        { name: 'Aster', is_user: false, mes: 'Msg 2' },
                    ],
                };
            }
            return { ok: true, json: async () => ({}) };
        });

        const loaded = await importScriptModule({
            fetch: fetchMock,
            keepReal: ['scripts/macros/engine/MacroEngine.js'],
            dom: `
                <select id="main_api"><option value="openai" selected>openai</option></select>
                <div id="chat"></div>
                <div id="message_template" hidden>
                    <div class="mes">
                        <input class="del_checkbox" type="checkbox">
                        <div class="mes_block">
                            <div class="ch_name"><span class="name_text"></span></div>
                            <div class="mes_text"></div>
                        </div>
                    </div>
                </div>
                <div id="send_form"></div>
                <div id="dialogue_del_mes"></div>
                <div id="options"><button id="option_delete_mes"></button></div>
                <button id="dialogue_del_mes_ok"></button>
            `,
            mocks: {
                'lib.js': base => ({
                    ...base,
                    chevrotain,
                    seedrandom: () => Math.random,
                    droll: {},
                }),
                'scripts/macros/engine/MacroDiagnostics.js': {
                    onboardingExperimentalMacroEngine: jest.fn(),
                    createMacroRuntimeError: ({ message }) => Object.assign(new Error(message), { name: 'MacroRuntimeError' }),
                    logMacroGeneralError: () => {},
                    logMacroInternalError: () => {},
                    logMacroRegisterError: () => {},
                    logMacroRegisterWarning: () => {},
                    logMacroRuntimeWarning: () => {},
                    logMacroSyntaxWarning: () => {},
                },
                'scripts/textgen-settings.js': base => ({
                    ...base,
                    textgenerationwebui_banned_in_macros: [],
                }),
                'scripts/sillybunny-message-selection.js': {
                    openMessageSelection: jest.fn(),
                },
            },
        });
        try {
            await loaded.runReady();
            loaded.script.characters.push({
                name: 'Aster',
                avatar: 'Aster.png',
                chat: 'chat-1',
                shallow: false,
            });

            await loaded.script.deleteCharacterChatByName(0, 'chat-1');
            expect(chatsRequests).toContainEqual({ avatar_url: 'Aster.png', simple: true });

            chatsRequests.length = 0;
            await loaded.script.selectCharacterById(0, { switchMenu: false });
            expect(chatsRequests.some(body => body.avatar_url === 'Aster.png' && body.simple === true && 'file_name' in body)).toBe(true);

            document.getElementById('chat').innerHTML = '';
            loaded.script.chat.splice(
                0,
                loaded.script.chat.length,
                { name: 'Aster', is_user: false, mes: 'Msg 0' },
                { name: 'User', is_user: true, mes: 'Msg 1' },
                { name: 'Aster', is_user: false, mes: 'Msg 2' },
            );
            loaded.script.addOneMessage(loaded.script.chat[0], { forceId: 0 });
            loaded.script.addOneMessage(loaded.script.chat[1], { forceId: 1 });
            loaded.script.addOneMessage(loaded.script.chat[2], { forceId: 2 });

            const firstBlock = document.querySelector('.mes[mesid="1"] .mes_block');
            const followingBlock = document.querySelector('.mes[mesid="2"] .mes_block');
            expect(firstBlock).not.toBeNull();
            expect(followingBlock).not.toBeNull();
            // jsdom has no layout boxes, so jQuery :visible checks client rects.
            for (const checkbox of document.querySelectorAll('.del_checkbox')) {
                checkbox.getClientRects = () => [{ width: 10, height: 10 }];
            }

            window.$('#option_delete_mes').trigger('click');
            await new Promise(resolve => setTimeout(resolve, (loaded.script.animation_duration || 0) + 50));
            window.$('.mes[mesid="1"]').trigger('click');
            unobservedNodes.length = 0;
            window.$('#dialogue_del_mes_ok').trigger('click');
            await new Promise(resolve => setTimeout(resolve, 25));

            expect(unobservedNodes).toContain(firstBlock);
            expect(unobservedNodes).toContain(followingBlock);
        } finally {
            loaded.cleanup();
            globalThis.ResizeObserver = originalResizeObserver;
        }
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
    async function loadMacroEngine() {
        jest.resetModules();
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
        return MacroEngine;
    }

    test('fast-returns plain strings while preserving legacy markers, escapes, whitespace markers, and custom processors', async () => {
        const MacroEngine = await loadMacroEngine();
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

    test.each([null, 7, { name: 'extension' }])('accepts a processor whose source is %j, and still counts and removes it', async (source) => {
        const MacroEngine = await loadMacroEngine();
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
