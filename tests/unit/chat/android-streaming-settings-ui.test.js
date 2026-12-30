/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder, TextEncoder } from 'node:util';
import v8 from 'node:v8';

import { EventEmitter } from '../../../public/lib/eventemitter.js';
import { event_types } from '../../../public/scripts/events.js';
import { ANDROID_STREAMING_SETTING_DEFAULTS } from '../../../public/scripts/mobile-streaming.js';
import { splitUserSettingsContent } from '../../../public/scripts/sillybunny-settings-content.js';
import { installBroadcastChannel } from '../../support/util/broadcast-channel.js';
import { importPowerUserModule } from '../../support/util/power-user-harness.js';

installBroadcastChannel();

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));
const indexHtml = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
const jquerySource = readFileSync(pub('lib/jquery-3.5.1.min.js'), 'utf8');

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';

const androidSettingIds = [
    'android_conservative_streaming',
    'android_reduce_streaming_work',
    'android_disable_smooth_streaming',
    'android_disable_stream_fade_in',
    'android_streaming_basic_markdown',
];

const STREAMING_DOM = `
    <div id="options_button"></div>
    <div id="options"></div>
    <div id="export_button"></div>
    <div id="export_format_popup"></div>
    <div id="online_status_indicator"></div>
    <div id="online_status_text"></div>
    <select id="main_api"><option value="openai" selected>openai</option></select>
    <div id="send_form">
        <textarea id="send_textarea"></textarea>
        <div id="send_but"></div>
        <div id="mes_stop" style="display: none;"></div>
    </div>
    <div id="chat"></div>
    <div id="message_template" hidden>
        <div class="mes">
            <div class="mes_block">
                <div class="ch_name"><span class="name_text"></span></div>
                <div class="mes_text"></div>
                <div class="mes_timer"></div>
                <div class="tokenCounterDisplay"></div>
            </div>
            <div class="swipe_left"></div>
            <div class="swipe_right"></div>
            <div class="swipes-counter"></div>
        </div>
    </div>
    ${androidSettingIds.map(id => `<input id="${id}" type="checkbox" />`).join('\n')}
`;

const defaultTag = (strings, ...values) => (
    Array.isArray(strings)
        ? strings.reduce((out, part, index) => out + part + (values[index] ?? ''), '')
        : String(strings ?? '')
);

function createDeferred() {
    let resolve;
    const promise = new Promise(res => {
        resolve = res;
    });
    return { promise, resolve };
}

async function waitForCalls(mockFn, expectedCount) {
    for (let i = 0; i < 40 && mockFn.mock.calls.length < expectedCount; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

function createLocalForageStore() {
    const map = new Map();
    return {
        getItem: jest.fn(async key => (map.has(key) ? map.get(key) : null)),
        setItem: jest.fn(async (key, val) => { map.set(key, val); return val; }),
        removeItem: jest.fn(async key => { map.delete(key); }),
        clear: jest.fn(async () => { map.clear(); }),
        keys: jest.fn(async () => [...map.keys()]),
    };
}

/**
 * Boots real `public/scripts/power-user.js` and `public/script.js` together in browser boot order
 * (`power-user.js` first, which evaluates `script.js` before `power-user.js` reads `extension_prompt_types`).
 * Keeping both modules unmocked lets the streaming preview tests and the standalone `importPowerUserModule`
 * test run in the same file without Jest ESM mock stickiness conflicts.
 */
async function bootRealScriptAndPowerUser({
    userAgent,
    sendOpenAIRequest,
}) {
    jest.resetModules();

    const restorers = [];
    const saveAndSet = (target, key, value) => {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        restorers.push(() => {
            if (descriptor) {
                Object.defineProperty(target, key, descriptor);
            } else {
                delete target[key];
            }
        });
        Object.defineProperty(target, key, { configurable: true, writable: true, value });
    };

    saveAndSet(globalThis.navigator, 'userAgent', userAgent);
    if (typeof globalThis.TextEncoder === 'undefined') saveAndSet(globalThis, 'TextEncoder', TextEncoder);
    if (typeof globalThis.TextDecoder === 'undefined') saveAndSet(globalThis, 'TextDecoder', TextDecoder);
    if (typeof globalThis.structuredClone !== 'function') {
        saveAndSet(globalThis, 'structuredClone', value => v8.deserialize(v8.serialize(value)));
    }
    saveAndSet(globalThis, 'CSS', {
        supports: () => true,
        escape: value => String(value).replace(/([^\w-])/g, '\\$1'),
    });
    const syncRaf = callback => {
        callback(0);
        // Return null so createFrameWriteScheduler does not treat a synchronously flushed frame as still pending.
        return null;
    };
    const noopCaf = () => {};
    saveAndSet(globalThis, 'requestAnimationFrame', syncRaf);
    saveAndSet(globalThis, 'cancelAnimationFrame', noopCaf);
    saveAndSet(window, 'requestAnimationFrame', syncRaf);
    saveAndSet(window, 'cancelAnimationFrame', noopCaf);
    saveAndSet(window, 'matchMedia', () => ({
        matches: false,
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
    }));
    saveAndSet(globalThis, 'ResizeObserver', class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    });
    saveAndSet(globalThis, 'IntersectionObserver', class IntersectionObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    });
    if (typeof Element.prototype.getAnimations !== 'function') {
        saveAndSet(Element.prototype, 'getAnimations', () => []);
    }

    document.body.innerHTML = STREAMING_DOM;

    const trackedNativeListeners = [];
    const origDocAdd = document.addEventListener.bind(document);
    const origWinAdd = window.addEventListener.bind(window);
    saveAndSet(document, 'addEventListener', (type, listener, options) => {
        trackedNativeListeners.push([document, type, listener, options]);
        return origDocAdd(type, listener, options);
    });
    saveAndSet(window, 'addEventListener', (type, listener, options) => {
        trackedNativeListeners.push([window, type, listener, options]);
        return origWinAdd(type, listener, options);
    });

    if (typeof globalThis.$ !== 'function' || !globalThis.$.fn) {
        (0, eval)(jquerySource);
    }
    const real$ = window.jQuery || globalThis.$;
    if (real$.fx) {
        real$.fx.off = true;
    }
    for (const plugin of ['sortable', 'select2', 'transition', 'pagination', 'draggable', 'resizable']) {
        if (!real$.fn[plugin]) {
            real$.fn[plugin] = jest.fn(function () { return this; });
        }
    }

    const readyCallbacks = [];
    const wrapped$ = new Proxy(real$, {
        apply(target, thisArg, argArray) {
            if (argArray.length === 1 && typeof argArray[0] === 'function') {
                readyCallbacks.push(argArray[0]);
                return target(document);
            }
            return Reflect.apply(target, thisArg, argArray);
        },
    });
    saveAndSet(globalThis, '$', wrapped$);
    saveAndSet(globalThis, 'jQuery', wrapped$);
    saveAndSet(window, '$', wrapped$);
    saveAndSet(window, 'jQuery', wrapped$);

    const toastr = {
        options: {},
        subscribe: jest.fn(),
        getContainer: jest.fn(() => real$()),
        info: jest.fn(),
        success: jest.fn(),
        warning: jest.fn(),
        error: jest.fn(),
        clear: jest.fn(),
        remove: jest.fn(),
    };
    saveAndSet(globalThis, 'toastr', toastr);
    saveAndSet(window, 'toastr', toastr);

    saveAndSet(globalThis, 'fetch', jest.fn(async (url) => ({
        ok: true,
        status: 200,
        json: async () => (url === '/api/settings/save' ? { version: 2 } : {}),
        text: async () => '',
    })));

    const eventSource = new EventEmitter();
    const storageMap = new Map();
    const accountStorage = {
        init: jest.fn(),
        getState: jest.fn(() => Object.fromEntries(storageMap.entries())),
        getItem: jest.fn(key => (storageMap.has(key) ? storageMap.get(key) : null)),
        setItem: jest.fn((key, value) => storageMap.set(key, String(value))),
        removeItem: jest.fn(key => storageMap.delete(key)),
    };

    const oai_settings = {
        chat_completion_source: 'openai',
        openai_model: 'gpt-4o',
        stream_openai: true,
        openai_max_context: 8192,
        openai_max_tokens: 300,
        send_if_empty: '',
        impersonation_prompt: '[Impersonate]',
        prompts: [],
        prompt_order: [],
    };
    const extension_settings = { note: { allowWIScan: false } };

    const makeHtml = jest.fn(text => `<div class="md">${String(text ?? '')}</div>`);
    const sanitize = jest.fn(html => String(html ?? '').replace(/<script[\s\S]*?<\/script>/gi, ''));
    const applyStreamDomPatch = jest.fn((element, html) => {
        element.innerHTML = html;
    });
    const applyStreamFadeIn = jest.fn((element, html) => {
        element.innerHTML = html;
    });

    const momentFactory = Object.assign(jest.fn(() => {
        const inst = {
            format: () => '2026-01-01',
            toISOString: () => '2026-01-01T00:00:00.000Z',
            valueOf: () => 0,
            isValid: () => true,
            unix: () => 0,
            diff: () => 0,
            locale: () => inst,
        };
        return inst;
    }), {
        unix: () => ({ format: () => '2026-01-01', valueOf: () => 0, diff: () => 0, isValid: () => true }),
        invalid: () => ({ format: () => '', valueOf: () => NaN, diff: () => 0, isValid: () => false }),
        duration: ms => ({
            asSeconds: () => Number(ms) / 1000,
            locale: () => ({ humanize: () => `${Math.round(Number(ms) / 1000)}s` }),
        }),
    });

    const libs = {
        showdown: {
            Converter: jest.fn(() => ({
                makeHtml,
                setOption: jest.fn(),
                setFlavor: jest.fn(),
                addExtension: jest.fn(),
            })),
            setFlavor: jest.fn(),
            extension: jest.fn(),
            helper: { replaceRecursiveRegExp: jest.fn(v => v) },
        },
        markdownit: jest.fn(() => ({ render: jest.fn(v => String(v ?? '')), use: jest.fn().mockReturnThis() })),
        markdownItEmoji: jest.fn(),
        markdownItCjkFriendly: jest.fn(),
        moment: momentFactory,
        DOMPurify: { sanitize, addHook: jest.fn(), removeAllHooks: jest.fn() },
        hljs: { highlightElement: jest.fn(), highlightAuto: jest.fn(v => ({ value: v })) },
        Handlebars: { compile: jest.fn(tpl => () => String(tpl ?? '')), registerHelper: jest.fn() },
        localforage: Object.assign(createLocalForageStore(), {
            createInstance: jest.fn(() => createLocalForageStore()),
            dropInstance: jest.fn(async () => {}),
        }),
        SVGInject: Object.assign(jest.fn(), { setOptions: jest.fn() }),
        Popper: { createPopper: jest.fn(() => ({ update: jest.fn(), destroy: jest.fn() })) },
        lodash: {
            debounce: fn => Object.assign((...args) => fn(...args), { cancel: jest.fn(), flush: jest.fn() }),
            throttle: fn => Object.assign((...args) => fn(...args), { cancel: jest.fn(), flush: jest.fn() }),
            cloneDeep: v => v,
            isPlainObject: v => Boolean(v) && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype,
            isEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b),
            merge: Object.assign,
            range: (start, end, step = 1) => {
                const out = [];
                for (let value = start; value < end; value += step) out.push(value);
                return out;
            },
            get: () => undefined,
            set: () => {},
            uniq: arr => [...new Set(arr)],
        },
        Fuse: class FakeFuse {
            constructor(list = []) { this.list = list; }
            search() { return []; }
        },
        Readability: class FakeReadability {},
        isProbablyReaderable: () => false,
    };

    const activeDebounceTimers = new Set();
    let scriptRef = null;
    class MockSlashCommandArgument {
        static fromProps = jest.fn(props => props);
        constructor(...args) { this.args = args; }
    }
    class MockSlashCommandNamedArgument {
        static fromProps = jest.fn(props => props);
        constructor(...args) { this.args = args; }
    }

    const peerMocks = {
        'lib.js': { ...libs, initLibraryShims: jest.fn(), default: libs },
        'scripts/events.js': { event_types, eventSource },
        'scripts/RossAscends-mods.js': {
            RA_CountCharTokens: jest.fn(),
            dragElement: jest.fn(),
            humanizedDateTime: jest.fn(() => '2026-01-01@00h00m00s'),
            favsToHotswap: jest.fn(),
            getMessageTimeStamp: jest.fn(() => '2026-01-01 00:00:00'),
            isMobile: jest.fn(() => false),
            initRossMods: jest.fn(),
            initMovingUI: jest.fn(),
        },
        'scripts/stats.js': { userStatsHandler: jest.fn(), statMesProcess: jest.fn(), initStats: jest.fn() },
        'scripts/kai-settings.js': {
            generateKoboldWithStreaming: jest.fn(),
            kai_settings: { streaming_kobold: false },
            loadKoboldSettings: jest.fn(),
            getKoboldGenerationData: jest.fn(() => ({})),
            kai_flags: { can_use_streaming: false },
            koboldai_settings: [],
            koboldai_setting_names: [],
            initKoboldSettings: jest.fn(),
        },
        'scripts/textgen-settings.js': {
            textgenerationwebui_settings: { streaming: false, type: 'ooba' },
            loadTextGenSettings: jest.fn(),
            generateTextGenWithStreaming: jest.fn(),
            getTextGenGenerationData: jest.fn(() => ({})),
            textgen_types: { OOBA: 'ooba', LLAMACPP: 'llamacpp', KOBOLDCPP: 'koboldcpp' },
            parseTextgenLogprobs: jest.fn(),
            parseTabbyLogprobs: jest.fn(),
            initTextGenSettings: jest.fn(),
            getTextGenServer: jest.fn(() => ''),
            getStatusTextgen: jest.fn(async () => {}),
            SERVER_INPUTS: {},
        },
        'scripts/world-info.js': {
            world_info: { globalSelect: [] },
            getWorldInfoPrompt: jest.fn(async () => ({
                worldInfoString: '', worldInfoBefore: '', worldInfoAfter: '',
                worldInfoExamples: [], worldInfoDepth: [], anBefore: [], anAfter: [],
                outletEntries: {}, allActivatedEntries: new Set(),
            })),
            getWorldInfoSettings: jest.fn(() => ({})),
            setWorldInfoSettings: jest.fn(),
            world_names: [],
            importEmbeddedWorldInfo: jest.fn(async () => {}),
            checkEmbeddedWorld: jest.fn(async () => false),
            setWorldInfoButtonClass: jest.fn(),
            wi_anchor_position: { before: 0, after: 1 },
            world_info_include_names: true,
            initWorldInfo: jest.fn(),
            charUpdatePrimaryWorld: jest.fn(),
            charSetAuxWorlds: jest.fn(),
            importWorldInfo: jest.fn(),
            createWorldInfoEntry: jest.fn(() => ({ uid: 1 })),
            syncWIOriginalDataEntry: jest.fn(),
            deleteWIOriginalDataValue: jest.fn(),
            reloadEditor: jest.fn(),
            loadWorldInfo: jest.fn(async () => ({ entries: {} })),
            saveWorldInfo: jest.fn(async () => {}),
        },
        'scripts/group-chats.js': {
            groups: [], selected_group: null, saveGroupChat: jest.fn(async () => {}),
            getGroups: jest.fn(async () => {}), generateGroupWrapper: jest.fn(async () => {}),
            is_group_generating: false, resetSelectedGroup: jest.fn(), select_group_chats: jest.fn(),
            regenerateGroup: jest.fn(async () => {}), group_generation_id: null,
            renameGroupMember: jest.fn(async () => {}), createNewGroupChat: jest.fn(async () => {}),
            getGroupAvatar: jest.fn(() => ''), deleteGroupChat: jest.fn(async () => {}),
            renameGroupChat: jest.fn(async () => {}), importGroupChat: jest.fn(async () => {}),
            getGroupBlock: jest.fn(() => real$('<div></div>')), getGroupCharacterCardsLazy: jest.fn(() => ({})),
            getGroupDepthPrompts: jest.fn(() => []), deleteGroupChatByName: jest.fn(async () => {}),
            waitForQueuedGroupChatSaves: jest.fn(async () => {}), findGroupMemberId: jest.fn(),
            openGroupById: jest.fn(async () => true), getGroupMembers: jest.fn(() => []),
            runGroupMemberActionByChid: jest.fn(async () => {}),
            runGroupMemberCommand: jest.fn(async () => {}),
        },
        'scripts/sillybunny-editor/dialog.js': { openAlert: jest.fn(async () => {}) },
        'scripts/sillybunny-chat-dialogs.js': { openChatHistoryDialog: jest.fn(async () => {}) },
        'scripts/sillybunny-connection-notices.js': { notifyNotConnected: jest.fn() },
        'scripts/sillybunny-connection-state.js': { setConnectionStatus: jest.fn(), setStatusCheckPending: jest.fn() },
        'scripts/openai.js': {
            deferSettingsSaveForCustomConnection: jest.fn(() => false),
            isCustomConnectionTransition: jest.fn(() => false),
            setOpenAIMessageExamples: jest.fn(() => []),
            setOpenAIMessages: jest.fn(() => []),
            setupChatCompletionPromptManager: jest.fn(),
            prepareOpenAIMessages: jest.fn(async () => [[{ role: 'user', content: 'Hi' }], 10]),
            sendOpenAIRequest,
            loadOpenAISettings: jest.fn(),
            oai_settings,
            openai_messages_count: 0,
            chat_completion_sources: { OPENAI: 'openai', CUSTOM: 'custom' },
            getChatCompletionModel: jest.fn(() => oai_settings.openai_model),
            getCurrentReasoningEffort: jest.fn(() => null),
            getEffectivePromptBias: jest.fn(() => ''),
            proxies: [],
            loadProxyPresets: jest.fn(),
            selected_proxy: '',
            custom_endpoint_presets: [],
            loadCustomEndpointPresets: jest.fn(),
            selected_custom_endpoint_preset: '',
            initOpenAI: jest.fn(),
            reconnectOpenAi: jest.fn(),
            getStatusOpen: jest.fn(async () => {}),
            MINIMAX_ENDPOINT: '', POLLINATIONS_ENDPOINT: '', SILICONFLOW_ENDPOINT: '', ZAI_ENDPOINT: '',
            promptManager: {},
        },
        'scripts/nai-settings.js': {
            generateNovelWithStreaming: jest.fn(), getNovelGenerationData: jest.fn(() => ({})),
            getKayraMaxContextTokens: jest.fn(() => 8192), loadNovelSettings: jest.fn(),
            nai_settings: { streaming_novel: false }, adjustNovelInstructionPrompt: jest.fn(v => v),
            parseNovelAILogprobs: jest.fn(), novelai_settings: [], novelai_setting_names: [],
            initNovelAISettings: jest.fn(),
        },
        'scripts/bookmarks.js': { initBookmarks: jest.fn(), showBookmarksButtons: jest.fn(), updateBookmarkDisplay: jest.fn() },
        'scripts/horde.js': {
            horde_settings: {}, loadHordeSettings: jest.fn(), generateHorde: jest.fn(),
            getStatusHorde: jest.fn(), getHordeModels: jest.fn(), adjustHordeGenerationParams: jest.fn(),
            isHordeGenerationNotAllowed: jest.fn(() => false), MIN_LENGTH: 16, initHorde: jest.fn(),
        },
        'scripts/utils.js': {
            cancelDebounce: jest.fn(fn => fn?.cancel?.()),
            debounce: (fn, timeout = 0) => {
                let timer;
                const wrapped = (...args) => {
                    if (timer) {
                        clearTimeout(timer);
                        activeDebounceTimers.delete(timer);
                    }
                    timer = setTimeout(() => {
                        activeDebounceTimers.delete(timer);
                        fn(...args);
                    }, timeout);
                    activeDebounceTimers.add(timer);
                };
                wrapped.cancel = () => {
                    if (timer) {
                        clearTimeout(timer);
                        activeDebounceTimers.delete(timer);
                        timer = null;
                    }
                };
                return wrapped;
            },
            delay: ms => new Promise(resolve => setTimeout(resolve, ms)),
            trimToEndSentence: v => v,
            trimToStartSentence: v => v,
            countOccurrences: (str, sub) => (String(str).split(sub).length - 1),
            isOdd: n => n % 2 !== 0,
            sortMoments: () => 0,
            timestampToMoment: () => momentFactory(),
            download: jest.fn(),
            isDataURL: v => typeof v === 'string' && v.startsWith('data:'),
            getCharaFilename: () => 'char',
            PAGINATION_TEMPLATE: '',
            waitUntilCondition: jest.fn(async () => {}),
            escapeRegex: s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
            resetScrollHeight: jest.fn(async () => {}),
            onlyUnique: (v, i, a) => a.indexOf(v) === i,
            getBase64Async: jest.fn(async () => ''),
            getFileText: jest.fn(async () => ''),
            humanFileSize: n => `${n} B`,
            Stopwatch: class {
                start() {}
                stop() { return 0; }
                async tick(callback) { await callback(); }
            },
            isValidUrl: () => true,
            ensureImageFormatSupported: jest.fn(async v => v),
            flashHighlight: jest.fn(),
            toggleDrawer: jest.fn(),
            isElementInViewport: jest.fn(() => true),
            copyText: jest.fn(async () => {}),
            escapeHtml: s => String(s ?? ''),
            saveBase64AsFile: jest.fn(async () => ({ path: '' })),
            equalsIgnoreCaseAndAccents: (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase(),
            localizePagination: jest.fn(),
            renderPaginationDropdown: jest.fn(),
            paginationDropdownChangeHandler: jest.fn(),
            importFromExternalUrl: jest.fn(),
            shiftUpByOne: arr => arr,
            shiftDownByOne: arr => arr,
            canUseNegativeLookbehind: () => true,
            trimSpaces: s => String(s ?? '').trim(),
            clamp: (v, min, max) => Math.min(Math.max(v, min), max),
            shakeElement: jest.fn(),
            createTimeout: jest.fn(() => ({ signal: new AbortController().signal, clear: jest.fn() })),
            loadFileToDocument: jest.fn(async () => {}),
            getSanitizedFilename: s => String(s ?? ''),
            getStringHash: () => 0,
            uuidv4: jest.fn(() => '00000000-0000-4000-8000-000000000000'),
            isTrueBoolean: v => ['true', 'on', '1', 'yes'].includes(String(v ?? '').toLowerCase().trim()),
            isFalseBoolean: v => ['false', 'off', '0', 'no'].includes(String(v ?? '').toLowerCase().trim()),
            findChar: jest.fn(),
            getCharIndex: jest.fn(() => -1),
            regexFromString: () => undefined,
            showFontAwesomePicker: jest.fn(),
            stringToRange: jest.fn(),
            stringFormat: (str, ...args) => String(str).replace(/\{(\d+)\}/g, (_m, i) => args[i] ?? ''),
            findPersona: jest.fn(),
            resolveAvatarData: jest.fn(),
            shuffle: jest.fn(arr => arr),
            createThumbnail: jest.fn(async v => v),
            extractAllWords: () => [],
            initScrollHeight: jest.fn(),
            includesIgnoreCaseAndAccents: (a, b) => String(a ?? '').toLowerCase().includes(String(b ?? '').toLowerCase()),
        },
        'scripts/extensions.js': {
            cancelDebouncedMetadataSave: jest.fn(),
            doDailyExtensionUpdatesCheck: jest.fn(),
            extension_settings,
            initExtensions: jest.fn(async () => {}),
            loadExtensionSettings: jest.fn(),
            runGenerationInterceptors: jest.fn(async () => false),
            getContext: jest.fn(() => ({
                extensionSettings: extension_settings,
                extensionPrompts: scriptRef?.extension_prompts ?? {},
                characters: scriptRef?.characters ?? [],
                chat: scriptRef?.chat ?? [],
                characterId: scriptRef?.this_chid,
                groupId: null,
                groups: [],
                chatMetadata: scriptRef?.chat_metadata ?? {},
                getCurrentChatId: () => scriptRef?.getCurrentChatId?.() ?? null,
            })),
            saveMetadataDebounced: jest.fn(),
        },
        'scripts/slash-commands.js': {
            COMMENT_NAME_DEFAULT: 'Note',
            CONNECT_API_MAP: {},
            executeSlashCommandsOnChatInput: jest.fn(async () => ({ isAborted: false })),
            executeSlashCommandsWithOptions: jest.fn(async () => ({ pipe: '' })),
            initDefaultSlashCommands: jest.fn(),
            initSlashCommandAutoComplete: jest.fn(),
            isExecutingCommandsFromChatInput: jest.fn(() => false),
            pauseScriptExecution: jest.fn(),
            stopScriptExecution: jest.fn(),
            UNIQUE_APIS: [],
        },
        'scripts/autocomplete/MacroAutoComplete.js': { initMacroAutoComplete: jest.fn() },
        'scripts/autocomplete/AutoComplete.js': {
            AUTOCOMPLETE_SELECT_KEY: { TAB: 0, ENTER: 1 },
            AUTOCOMPLETE_STATE: { NONE: 0 },
            AUTOCOMPLETE_WIDTH: { SAME_AS_INPUT: 0 },
        },
        'scripts/tags.js': {
            tag_map: {}, tags: [], filterByTagState: jest.fn(list => list),
            isBogusFolder: jest.fn(() => false), isBogusFolderOpen: jest.fn(() => false),
            chooseBogusFolder: jest.fn(), getTagBlock: jest.fn(() => real$('<span></span>')),
            loadTagsSettings: jest.fn(), printTagFilters: jest.fn(), getTagKeyForEntity: jest.fn(() => ''),
            printTagList: jest.fn(), createTagMapFromList: jest.fn(), renameTagKey: jest.fn(),
            importTags: jest.fn(), tag_filter_type: {}, compareTagsForSort: jest.fn(() => 0),
            initTags: jest.fn(), applyTagsOnCharacterSelect: jest.fn(), applyTagsOnGroupSelect: jest.fn(),
            tag_import_setting: { ASK: 0, ALL: 1, ONLY_EXISTING: 2, NONE: 3 },
            tag_sort_mode: { DEFAULT: 0, MANUAL: 0 },
            applyCharacterTagsToMessageDivs: jest.fn(), getTagsList: jest.fn(() => []),
        },
        'scripts/sillybunny-folders.js': {
            convertLegacyTagFolders: jest.fn(),
            getFolderId: jest.fn(() => null),
            removeEntityKey: jest.fn(),
            setFolder: jest.fn(async () => {}),
            configureFolderStore: jest.fn(),
            normalizeFoldersData: jest.fn(data => data ?? {}),
        },
        'scripts/sillybunny-first-run-defaults.js': { seedQuickImageGenFirstRun: jest.fn(), showFirstRunWelcome: jest.fn() },
        'scripts/sillybunny-request-errors.js': { noteRefusedSave: jest.fn(async () => false), noteServerAnswer: jest.fn(), noteSignedOut: jest.fn(), followNotificationStore: jest.fn(), isWorkHeld: () => false, raiseNotice: jest.fn(), runContinue: jest.fn((_chat, generate) => generate()), withdrawNotice: jest.fn(), extractProviderMessage: jest.fn(() => ''), getThrownResponseFailure: jest.fn(() => null), showRequestError: jest.fn() },
        'scripts/secrets.js': { checkOpenRouterAuth: jest.fn(), initSecrets: jest.fn(), readSecretState: jest.fn(async () => {}) },
        'scripts/showdown-exclusion.js': { markdownExclusionExt: jest.fn(() => []) },
        'scripts/showdown-underscore.js': { markdownUnderscoreExt: jest.fn(() => []) },
        'scripts/authors-note.js': {
            NOTE_MODULE_NAME: 'note', getAuthorsNoteDepth: jest.fn(() => 4),
            getAuthorsNotePosition: jest.fn(() => 1), getAuthorsNoteRole: jest.fn(() => 0),
            initAuthorsNote: jest.fn(), setFloatingPrompt: jest.fn(), setNoteWorldInfo: jest.fn(), setNotePersonaDescription: jest.fn(), shouldWIAddPrompt: false,
        },
        'scripts/PromptManager.js': { registerPromptManagerMigration: jest.fn() },
        'scripts/extensions/regex/engine.js': {
            getRegexedString: jest.fn(v => v),
            hasApplicableRegexScripts: jest.fn(() => false),
            regex_placement: { USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 },
        },
        'scripts/extensions/in-chat-agents/regex-scripts.js': { AGENT_REGEX_PLACEMENT: {}, applyRegexScriptList: jest.fn(v => v) },
        'scripts/extensions/in-chat-agents/regex-snapshot-store.js': { resolveRegexScriptsForSnapshot: jest.fn(() => []) },
        'scripts/extensions/in-chat-agents/companion/companion-shared.js': {
            consolidateCompanionChatHistory: jest.fn(() => ({ host: null, entries: [] })),
            hasCompanionChatHistoryForHiddenHost: jest.fn(() => false),
            selectCompanionChatHistory: jest.fn(() => new Map()),
        },
        'scripts/extensions/in-chat-agents/profile-utils.js': { populateConnectionProfileSelect: jest.fn() },
        'scripts/logprobs.js': { initLogprobs: jest.fn(), saveLogprobsForActiveMessage: jest.fn() },
        'scripts/logit-bias.js': { BIAS_CACHE: { clear: jest.fn() } },
        'scripts/filters.js': {
            FILTER_STATES: {}, FILTER_TYPES: {}, fuzzySearchCategories: {},
            FilterHelper: class {
                setFilterData() {}
                getFilterData() { return null; }
                applyFilters() { return []; }
                clearFuzzySearchCaches() {}
            },
            isFilterState: () => false,
        },
        'scripts/cfg-scale.js': { getCfgPrompt: jest.fn(() => ({ value: '', depth: 0 })), getGuidanceScale: jest.fn(() => null), initCfg: jest.fn() },
        'scripts/instruct-mode.js': {
            force_output_sequence: jest.fn(v => v), formatInstructModeChat: jest.fn(v => v),
            formatInstructModePrompt: jest.fn(v => v), formatInstructModeExamples: jest.fn(v => v),
            formatInstructModeStoryString: jest.fn(v => v), getInstructStoppingSequences: jest.fn(() => []),
            instruct_presets: [], loadInstructMode: jest.fn(),
            names_behavior_types: { NONE: -1, DEFAULT: 0, COMPLETION: 1, CONTENT: 2, FORCE: 0 },
            selectContextPreset: jest.fn(), selectInstructPreset: jest.fn(), updateBindModelTemplatesState: jest.fn(),
        },
        'scripts/i18n.js': { initLocales: jest.fn(async () => {}), t: defaultTag, translate: v => String(v ?? ''), getCurrentLocale: () => 'en' },
        'scripts/tokenizers.js': {
            getFriendlyTokenizerName: jest.fn(() => 'OpenAI'), getTokenCount: jest.fn(() => 0),
            getTokenCountAsync: jest.fn(async () => 0), initTokenizers: jest.fn(), saveTokenCache: jest.fn(),
            decodeTextTokens: jest.fn(async () => ''), getAvailableTokenizers: jest.fn(() => []),
            getTextTokens: jest.fn(async () => []), selectTokenizer: jest.fn(),
            resetTokenCache: jest.fn(), tokenizers: { BEST_MATCH: 0, NONE: 1 },
        },
        'scripts/personas.js': {
            user_avatar: 'user-default.png', getUserAvatars: jest.fn(async () => []),
            getUserAvatar: jest.fn(() => 'img/user-default.png'), setUserAvatar: jest.fn(),
            initPersonas: jest.fn(), setPersonaDescription: jest.fn(), initUserAvatar: jest.fn(),
            updatePersonaConnectionsAvatarList: jest.fn(), isPersonaPanelOpen: jest.fn(() => false),
            persona_description_positions: { IN_PROMPT: 0, TOP_AN: 2, BOTTOM_AN: 3, AT_DEPTH: 4, NONE: 9 },
        },
        'scripts/backgrounds.js': {
            ensureBackgroundsLoaded: jest.fn(async () => {}), getBackgrounds: jest.fn(async () => {}),
            initBackgrounds: jest.fn(), loadBackgroundSettings: jest.fn(), background_settings: {},
            getBackgroundTargets: jest.fn(() => []), getBackgroundPath: jest.fn(() => ''),
            isCustomBackgroundUrl: jest.fn(() => false),
        },
        'scripts/action-loader.js': {
            dismissPreloader: jest.fn(),
            loader: {
                show: jest.fn(), hide: jest.fn(),
                ToastMode: { STATIC: 'static', PROGRESS: 'progress' },
                start: jest.fn(() => ({ finish: jest.fn(), fail: jest.fn(), update: jest.fn(), dismiss: jest.fn() })),
            },
        },
        'scripts/BulkEditOverlay.js': { BulkEditOverlay: class { getState() { return false; } stop() {} } },
        'scripts/textgen-models.js': { initTextGenModels: jest.fn() },
        'scripts/chats.js': {
            appendFileContent: jest.fn((_msg, text = '') => text), hasPendingFileAttachment: jest.fn(() => false),
            attachFiles: jest.fn(), clearPendingFileAttachments: jest.fn(), getPendingFileAttachments: jest.fn(() => []),
            populateFileAttachment: jest.fn(), decodeStyleTags: jest.fn(v => v), encodeStyleTags: jest.fn(v => v),
            isExternalMediaAllowed: jest.fn(() => true), preserveNeutralChat: jest.fn(), restoreNeutralChat: jest.fn(),
            formatCreatorNotes: jest.fn(v => v), initChatUtilities: jest.fn(), addDOMPurifyHooks: jest.fn(),
            hideChatMessageRange: jest.fn(async () => {}),
        },
        'scripts/preset-manager.js': { getPresetManager: jest.fn(() => null), initPresetManager: jest.fn() },
        'scripts/macros.js': { evaluateMacros: jest.fn(v => v), getLastMessageId: jest.fn(() => 0), initMacros: jest.fn() },
        'scripts/user.js': { currentUser: { handle: 'default-user', name: 'User' }, setUserControls: jest.fn() },
        'scripts/popup.js': {
            POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
            POPUP_TYPE: { TEXT: 1, CONFIRM: 2, INPUT: 3, DISPLAY: 4 },
            Popup: Object.assign(class { async show() { return 1; } }, {
                show: { confirm: jest.fn(async () => 1), input: jest.fn(async () => '') },
            }),
            callGenericPopup: jest.fn(async () => 1),
            fixToastrForDialogs: jest.fn(),
        },
        'scripts/templates.js': { renderTemplate: jest.fn(() => ''), renderTemplateAsync: jest.fn(async () => '') },
        'scripts/sillybunny-editor/adapters/window-content-dialogs.js': { scenarioOverrideOptions: jest.fn(() => ({})) },
        'scripts/sillybunny-editor/adapters/misc-dialogs.js': {
            messageScreenshotOptions: jest.fn(() => ({ onOpening: jest.fn() })),
            customCssAiOptions: jest.fn(() => ({})),
        },
        'scripts/sillybunny-editor/adapters/window-tools-dialogs.js': { adaptDebugMenu: jest.fn() },
        'scripts/sillybunny-editor/side-panel.js': {
            applyMovingUIState: jest.fn(), configureMovingUIState: jest.fn(), resetSidePanelSides: jest.fn(),
        },
        'scripts/sillybunny-editor/status-page.js': { setIconBusy: jest.fn() },
        'scripts/sillybunny-editor/banner.js': { createBanner: jest.fn(() => ({ element: document.createElement('div') })) },
        'scripts/sillybunny-custom-css-ai.js': { generateCustomCssWithAI: jest.fn(), resolveCustomCssAIRequestProfile: jest.fn() },
        'scripts/sillybunny-fonts.js': { applyGoogleFont: jest.fn(), populateFontSelect: jest.fn(), initFonts: jest.fn() },
        'scripts/scrapers.js': { initScrapers: jest.fn() },
        'scripts/samplerSelect.js': { initCustomSelectedSamplers: jest.fn(), validateDisabledSamplers: jest.fn() },
        'scripts/dragdrop.js': { DragAndDropHandler: class {} },
        'scripts/keyboard.js': { INTERACTABLE_CONTROL_CLASS: 'interactable', initKeyboard: jest.fn() },
        'scripts/dynamic-styles.js': { loadStylesheetAsync: jest.fn(async () => {}), initDynamicStyles: jest.fn() },
        'scripts/input-md-formatting.js': { initInputMarkdown: jest.fn() },
        'scripts/sysprompt.js': { initSystemPrompts: jest.fn(), checkForSystemPromptInInstructTemplate: jest.fn(), loadSystemPrompts: jest.fn(), system_prompts: [] },
        'scripts/extensions-slashcommands.js': { registerExtensionSlashCommands: jest.fn() },
        'scripts/slash-commands/SlashCommand.js': { SlashCommand: { fromProps: jest.fn(props => props) } },
        'scripts/slash-commands/SlashCommandArgument.js': {
            ARGUMENT_TYPE: { STRING: 'string', NUMBER: 'number', BOOLEAN: 'boolean', LIST: 'list', DICTIONARY: 'dictionary' },
            SlashCommandArgument: MockSlashCommandArgument,
            SlashCommandNamedArgument: MockSlashCommandNamedArgument,
        },
        'scripts/slash-commands/SlashCommandParser.js': {
            PARSER_FLAG: { STRICT_ESCAPING: 1, REPLACE_GETVAR: 2 },
            SlashCommandParser: { addCommandObject: jest.fn() },
        },
        'scripts/slash-commands/SlashCommandEnumValue.js': { SlashCommandEnumValue: class {}, enumTypes: {} },
        'scripts/slash-commands/SlashCommandCommonEnumsProvider.js': {
            commonEnumProviders: new Proxy({}, { get: () => () => () => [] }),
            enumIcons: {},
        },
        'scripts/slash-commands/SlashCommandParserConfig.js': { setSlashCommandParserSettingsGetter: jest.fn() },
        'scripts/tool-calling.js': {
            ToolManager: {
                RECURSE_LIMIT: 5, initToolSlashCommands: jest.fn(), isToolCallingSupported: jest.fn(() => false),
                canPerformToolCalls: jest.fn(() => false), recurse: jest.fn(async () => false),
                parseToolCalls: jest.fn(() => []), hasToolCalls: jest.fn(() => false),
                registerFunctionTool: jest.fn(), unregisterFunctionTool: jest.fn(),
            },
        },
        'scripts/util/showdown-patch.js': { addShowdownPatch: jest.fn() },
        'scripts/util/ThemeGenerator.js': { extractDominantColor: jest.fn(), generateThemePalette: jest.fn(), deriveBackgroundName: jest.fn(() => '') },
        'scripts/browser-fixes.js': { applyBrowserFixes: jest.fn() },
        'scripts/sortable-handle-classes.js': { batchSortableHandleClasses: jest.fn() },
        'scripts/sillybunny-editor/reorder-menu.js': { adoptUpstreamSortables: jest.fn(), reorderMenuItems: jest.fn(() => []) },
        'scripts/server-history.js': { initServerHistory: jest.fn(), onServerConnectClick: jest.fn() },
        'scripts/setting-search.js': { initSettingsSearch: jest.fn() },
        'scripts/bulk-edit.js': { initBulkEdit: jest.fn() },
        'scripts/st-context.js': { getContext: jest.fn(() => ({ extensionSettings: extension_settings })) },
        'scripts/chat-templates.js': { bindModelTemplates: jest.fn() },
        'scripts/reasoning.js': {
            DEFAULT_REASONING_TEMPLATE: {}, loadReasoningTemplates: jest.fn(), reasoning_templates: [],
            extractReasoningFromData: jest.fn(() => ''), extractReasoningSignatureFromData: jest.fn(() => ''),
            initReasoning: jest.fn(), parseReasoningInSwipes: jest.fn(),
            PromptReasoning: class {
                static getLatestPrefix() { return ''; }
                prefixIncomplete = false;
                prefixReasoning = '';
                prefixReasoningFormatted = '';
                addToMessage(message) { return message; }
                isLimitReached() { return false; }
                removePrefix(text) { return text; }
            },
            ReasoningHandler: class {
                reasoning = '';
                initContinue() {}
                async process() {}
                updateDom() {}
                updateReasoning() {}
                hasReasoningContent() { return false; }
                getDuration() { return 0; }
                async finish() {}
            },
            removeReasoningFromString: jest.fn(v => v),
            updateReasoningUI: jest.fn(),
        },
        'scripts/util/AccountStorage.js': { accountStorage },
        'scripts/welcome-screen.js': {
            initWelcomeScreen: jest.fn(), openPermanentAssistantChat: jest.fn(async () => {}),
            openPermanentAssistantCard: jest.fn(async () => {}), getPermanentAssistantAvatar: jest.fn(() => ''),
        },
        'scripts/data-maid.js': { initDataMaid: jest.fn() },
        'scripts/itemized-prompts.js': {
            clearItemizedPrompts: jest.fn(), deleteItemizedPromptForMessage: jest.fn(), deleteItemizedPrompts: jest.fn(),
            findItemizedPromptSet: jest.fn(() => null), initItemizedPrompts: jest.fn(), itemizedParams: {},
            itemizedPrompts: [], loadItemizedPrompts: jest.fn(async () => {}), markItemizedPromptsDirty: jest.fn(),
            promptItemize: jest.fn(), replaceItemizedPromptText: jest.fn(), saveItemizedPrompts: jest.fn(async () => {}),
            swapItemizedPrompts: jest.fn(), trimItemizedPrompts: jest.fn(list => list),
        },
        'scripts/system-messages.js': {
            getSystemMessageByType: jest.fn(() => null), initSystemMessages: jest.fn(), SAFETY_CHAT: [],
            sendSystemMessage: jest.fn(async () => {}),
            system_message_types: { NARRATOR: 'narrator', GENERIC: 'generic', WELCOME: 'welcome' },
            system_messages: {},
        },
        'scripts/a11y.js': { initAccessibility: jest.fn() },
        'scripts/quick-context-size-enhancer.js': { initQuickContextSizeEnhancer: jest.fn() },
        'scripts/util/stream-fadein.js': {
            applyStreamDomPatch,
            applyStreamFadeIn,
            createIncrementalBlockFormatter: jest.fn(formatFn => ({ format: text => formatFn(text), reset: jest.fn() })),
        },
        'scripts/dom-handlers.js': { initDomHandlers: jest.fn() },
        'scripts/audio-player.js': { AudioPlayer: class {} },
        'scripts/macros/engine/MacroEnvBuilder.js': { MacroEnvBuilder: class {} },
        'scripts/message-formatter.js': {
            MessageFormatter: {
                stage: { BEFORE_REGEX: 'before_regex', AFTER_REGEX: 'after_regex', BEFORE_MARKDOWN: 'before_markdown', AFTER_MARKDOWN: 'after_markdown' },
                hasHooks: jest.fn(() => false),
                runStage: jest.fn((_stage, text) => text),
            },
        },
        'scripts/macros/engine/MacroEngine.js': {
            MacroEngine: class {
                static canFastReturnPlainText() { return true; }
            },
        },
        'scripts/chat-backups.js': { addChatBackupsBrowser: jest.fn() },
        'scripts/macros/engine/MacroDiagnostics.js': { onboardingExperimentalMacroEngine: jest.fn() },
        'scripts/request-compression.js': { compressRequest: jest.fn(async req => req), setRequestCompressionConfig: jest.fn() },
        'scripts/swipe-picker.js': { canJumpToSwipeForMessage: jest.fn(() => false), canOpenSwipePickerForMessage: jest.fn(() => false), initSwipePicker: jest.fn() },
        'scripts/mobile-send-button.js': { bindIOSFastTapSendButton: jest.fn(), isIOSWebKitPlatform: jest.fn(() => false), isLegacyIOSWebKitPlatform: jest.fn(() => false), keepTextareaFocusOnPress: jest.fn(() => false) },
        'scripts/sillybunny-delete-confirm.js': { DELETE_CHOICE: { CANCEL: 0, CONFIRM: 1 }, confirmMessageDeletion: jest.fn(async () => 1), confirmVerb: jest.fn(async () => true) },
        'scripts/sillybunny-temporary-chat.js': {
            beginTemporaryChat: jest.fn(async () => {}), endTemporaryChat: jest.fn(async () => {}),
            leaveTemporaryChat: jest.fn(async () => {}), showTemporaryChatError: jest.fn(),
        },
        'scripts/sillybunny-editor/adapters/preset-lorebook-dialogs.js': {
            presetChoicesOptions: jest.fn(() => ({})), embeddedLorebookOptions: jest.fn(() => ({})),
            lorebookSortingOptions: jest.fn(() => ({})), lorebookSelectOptions: jest.fn(() => ({})),
        },
        'scripts/sillybunny-character-editor.js': {
            beginCharacterEditorLoad: jest.fn(), loadCharacterEditorGreetings: jest.fn(async () => {}),
            openCharacterEditorSession: jest.fn(), openCharacterEditorCreateSession: jest.fn(),
            captureCharacterEditorSave: jest.fn(), markCharacterEditorSaved: jest.fn(),
            getCharacterEditorAlternateGreetings: jest.fn(() => []), getCharacterEditorGroupGreetings: jest.fn(() => []),
            syncCharacterEditorFavorite: jest.fn(), discardCharacterEditorForEntity: jest.fn(),
        },
        'scripts/resumable-generation.js': {
            fetchResumable: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ results: [{ text: 'AI reply' }] }), text: async () => '' })),
            registerGenerationCommitPlan: jest.fn(),
            settleGenerationCommit: jest.fn(),
        },
        'scripts/server-generations.js': {
            describeOpenChat: jest.fn(), createGenerationCommitPlan: jest.fn(() => null),
            initServerGenerations: jest.fn(),
            reloadServerCommittedReply: jest.fn(async () => false),
        },
        'scripts/card-script-detection.js': {
            CARD_SCRIPT_MARKER_TAG: 'data-sb-card-script',
            buildCardScriptToastKey: jest.fn(() => ''),
            containsEmbeddedCardScript: jest.fn(() => false),
            forgetAllCardScripts: jest.fn(),
            getCardScriptSnapshot: jest.fn(() => ({})),
            hasCardScriptToastBeenShown: jest.fn(() => false),
            markCardScriptHtml: jest.fn(v => v),
            markCardScriptToastShown: jest.fn(),
        },
        'scripts/card-script-runtime.js': { configureCardScriptRuntime: jest.fn(), initCardScriptRuntime: jest.fn() },
    };

    for (const [relPath, mockExports] of Object.entries(peerMocks)) {
        await jest.unstable_mockModule(pub(relPath), () => mockExports);
    }

    const powerUser = await import('../../../public/scripts/power-user.js');
    const script = await import('../../../public/script.js');
    scriptRef = script;
    powerUser.power_user.markdown_engine = 'showdown';
    script.reloadMarkdownProcessor();

    return {
        script,
        powerUser,
        $: real$,
        makeHtml,
        sanitize,
        applyStreamDomPatch,
        async runReady() {
            while (readyCallbacks.length) {
                const fn = readyCallbacks.shift();
                await fn(real$);
            }
        },
        cleanup() {
            try {
                real$(document).off();
                real$(window).off();
            } catch {
                // Ignore teardown errors if jsdom is already gone.
            }
            for (const [target, type, listener, options] of trackedNativeListeners) {
                try {
                    target.removeEventListener(type, listener, options);
                } catch {
                    // Ignore teardown errors if jsdom is already gone.
                }
            }
            trackedNativeListeners.length = 0;
            for (const timer of activeDebounceTimers) {
                clearTimeout(timer);
            }
            activeDebounceTimers.clear();
            script.cancelDebouncedChatSave?.();
            while (restorers.length) {
                restorers.pop()();
            }
            document.body.innerHTML = '';
            delete document.body.dataset.generating;
        },
    };
}

describe('Android streaming preview path in script.js', () => {
    let activeRuntime = null;

    afterEach(() => {
        activeRuntime?.cleanup();
        activeRuntime = null;
    });

    async function setupStreamingScenario({
        userAgent,
        androidReduceStreamingWork = true,
        androidStreamingBasicMarkdown = false,
        sendOpenAIRequest,
    }) {
        const runtime = await bootRealScriptAndPowerUser({ userAgent, sendOpenAIRequest });
        activeRuntime = runtime;

        runtime.powerUser.power_user.markdown_engine = 'showdown';
        runtime.powerUser.power_user.stream_fade_in = false;
        runtime.powerUser.power_user.android_reduce_streaming_work = androidReduceStreamingWork;
        runtime.powerUser.power_user.android_streaming_basic_markdown = androidStreamingBasicMarkdown;
        runtime.powerUser.power_user.android_disable_stream_fade_in = true;
        runtime.powerUser.power_user.android_conservative_streaming = true;
        runtime.script.reloadMarkdownProcessor();

        await runtime.runReady();
        runtime.$('#main_api').val('openai').trigger('change');
        runtime.script.characters.push({
            name: 'Aster',
            avatar: 'aster.png',
            chat: 'aster-chat',
            description: '',
            personality: '',
            scenario: '',
            first_mes: 'Hello',
            mes_example: '',
            data: { extensions: {} },
        });
        runtime.script.setCharacterId(0);
        runtime.script.setCharacterName('Aster');
        runtime.script.setOnlineStatus('connected');
        runtime.script.chat.push({
            name: 'User',
            is_user: true,
            is_system: false,
            mes: 'Hello there',
            extra: {},
        });

        runtime.makeHtml.mockClear();
        runtime.sanitize.mockClear();
        runtime.applyStreamDomPatch.mockClear();

        return runtime;
    }

    test('uses plain-text preview on Android intermediate ticks, respects isSystem for OOC collapsing, and runs full markdown on final render', async () => {
        const firstRendered = createDeferred();
        const allowSecondChunk = createDeferred();
        const secondRendered = createDeferred();
        const allowFinish = createDeferred();
        let runtime = null;

        const sendOpenAIRequest = jest.fn(async () => async function* () {
            // Clear the initial "..." placeholder render from onStartStreaming so assertions only measure stream ticks.
            runtime.makeHtml.mockClear();
            runtime.sanitize.mockClear();
            yield { text: '**Bold** <script>bad()</script>\n((hidden note))', swipes: [], logprobs: null, toolCalls: [], state: {} };
            firstRendered.resolve();
            await allowSecondChunk.promise;
            yield { text: 'System ((literal ooc))', swipes: [], logprobs: null, toolCalls: [], state: {} };
            secondRendered.resolve();
            await allowFinish.promise;
        });

        runtime = await setupStreamingScenario({
            userAgent: ANDROID_UA,
            androidReduceStreamingWork: true,
            androidStreamingBasicMarkdown: false,
            sendOpenAIRequest,
        });

        const genPromise = runtime.script.Generate('normal');
        try {
            await firstRendered.promise;
            await waitForCalls(runtime.applyStreamDomPatch, 1);

            const mesId = runtime.script.chat.length - 1;
            const mesText = document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_text`);
            expect(mesText).not.toBeNull();

            expect(runtime.makeHtml).not.toHaveBeenCalled();
            expect(mesText.innerHTML).toContain('**Bold** &lt;script&gt;bad()&lt;/script&gt;<br>');
            expect(mesText.innerHTML).toContain('<details class="ooc_block">');
            expect(mesText.innerHTML).toContain('<div class="ooc_content">hidden note</div>');

            runtime.script.chat[mesId].is_system = true;
            runtime.script.chat[mesId].name = runtime.script.systemUserName;
            allowSecondChunk.resolve();
            await secondRendered.promise;
            await waitForCalls(runtime.applyStreamDomPatch, 2);

            expect(runtime.makeHtml).not.toHaveBeenCalled();
            expect(mesText.innerHTML).toContain('System ((literal ooc))');
            expect(mesText.innerHTML).not.toContain('ooc_block');

            runtime.script.chat[mesId].is_system = false;
            runtime.script.chat[mesId].name = 'Aster';
            allowFinish.resolve();
            await genPromise;

            expect(runtime.makeHtml).toHaveBeenCalledTimes(1);
            expect(runtime.sanitize).toHaveBeenCalledWith(
                expect.stringContaining('<div class="md">'),
                expect.objectContaining({ MESSAGE_SANITIZE: true }),
            );
        } finally {
            allowSecondChunk.resolve();
            allowFinish.resolve();
            await genPromise.catch(() => {});
        }
    });

    test('passes sanitizeMessageHtml through basic-markdown Android preview while collapsing OOC blocks', async () => {
        const firstRendered = createDeferred();
        const allowFinish = createDeferred();
        let runtime = null;

        const sendOpenAIRequest = jest.fn(async () => async function* () {
            runtime.makeHtml.mockClear();
            runtime.sanitize.mockClear();
            yield { text: '**Bold** <script>evil()</script>\n((basic ooc))', swipes: [], logprobs: null, toolCalls: [], state: {} };
            firstRendered.resolve();
            await allowFinish.promise;
        });

        runtime = await setupStreamingScenario({
            userAgent: ANDROID_UA,
            androidReduceStreamingWork: true,
            androidStreamingBasicMarkdown: true,
            sendOpenAIRequest,
        });

        const genPromise = runtime.script.Generate('normal');
        try {
            await firstRendered.promise;
            await waitForCalls(runtime.applyStreamDomPatch, 1);

            const mesId = runtime.script.chat.length - 1;
            const mesText = document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_text`);

            expect(runtime.makeHtml).toHaveBeenCalledTimes(1);
            expect(runtime.sanitize).toHaveBeenCalledWith(
                expect.stringContaining('<div class="md">'),
                expect.objectContaining({ MESSAGE_SANITIZE: true }),
            );
            expect(mesText.innerHTML).toContain('&lt;script&gt;evil()&lt;/script&gt;');
            expect(mesText.innerHTML).toContain('<details class="ooc_block">');
            expect(mesText.innerHTML).toContain('<div class="ooc_content">basic ooc</div>');

            allowFinish.resolve();
            await genPromise;
        } finally {
            allowFinish.resolve();
            await genPromise.catch(() => {});
        }
    });

    test('keeps full markdown rendering on non-Android intermediate stream ticks even when Android reduction is enabled', async () => {
        const firstRendered = createDeferred();
        const allowFinish = createDeferred();
        let runtime = null;

        const sendOpenAIRequest = jest.fn(async () => async function* () {
            runtime.makeHtml.mockClear();
            runtime.sanitize.mockClear();
            yield { text: '**Desktop** streaming chunk', swipes: [], logprobs: null, toolCalls: [], state: {} };
            firstRendered.resolve();
            await allowFinish.promise;
        });

        runtime = await setupStreamingScenario({
            userAgent: DESKTOP_UA,
            androidReduceStreamingWork: true,
            androidStreamingBasicMarkdown: false,
            sendOpenAIRequest,
        });

        const genPromise = runtime.script.Generate('normal');
        try {
            await firstRendered.promise;
            await waitForCalls(runtime.applyStreamDomPatch, 1);

            const mesId = runtime.script.chat.length - 1;
            const mesText = document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_text`);

            expect(runtime.makeHtml).toHaveBeenCalledTimes(1);
            expect(mesText.innerHTML).toContain('<div class="md">');

            allowFinish.resolve();
            await genPromise;
        } finally {
            allowFinish.resolve();
            await genPromise.catch(() => {});
        }
    });
});

describe('Android streaming settings UI', () => {
    test('keeps a persistent Android streaming settings section', () => {
        expect(indexHtml).toContain('name="AndroidStreamingToggles" data-sb-persistent-menu="true"');
        expect(indexHtml).toContain('Applies when the browser is Android, even if the server runs on another machine.');

        for (const settingId of androidSettingIds) {
            expect(indexHtml).toContain(`id="${settingId}"`);
        }
    });

    test('moves Android streaming settings into the Replies tab with the rest of streaming', () => {
        const previousCss = globalThis.CSS;
        globalThis.CSS = { ...previousCss, escape: value => String(value) };
        try {
            const page = new DOMParser().parseFromString(indexHtml, 'text/html');
            const block = document.adoptNode(page.getElementById('user-settings-block'));
            const originalContent = document.createElement('div');
            originalContent.append(...block.childNodes);

            const split = splitUserSettingsContent(originalContent);
            expect(split).not.toBeNull();
            expect(split.missing).toEqual([]);

            const androidSection = split.replies.querySelector('[name="AndroidStreamingToggles"]');
            expect(androidSection).not.toBeNull();
            expect(split.appearance.querySelector('[name="AndroidStreamingToggles"]')).toBeNull();
            expect(split.interface.querySelector('[name="AndroidStreamingToggles"]')).toBeNull();

            for (const settingId of androidSettingIds) {
                expect(split.replies.querySelector(`#${settingId}`)).not.toBeNull();
            }

            const categories = [...split.replies.querySelectorAll('[data-sb-category]')].map(el => el.dataset.sbCategory);
            expect(categories).toContain('streaming');
            expect(categories).toContain('smooth-streaming');
            expect(categories).toContain('ios-streaming');
            expect(categories).toContain('android-streaming');
            expect(categories.indexOf('android-streaming')).toBe(categories.indexOf('ios-streaming') + 1);
        } finally {
            globalThis.CSS = previousCss;
        }
    });

    test('backs Android streaming controls with saved power-user settings and live checkbox handlers', async () => {
        expect(Object.isFrozen(ANDROID_STREAMING_SETTING_DEFAULTS)).toBe(true);
        for (const settingId of androidSettingIds) {
            expect(ANDROID_STREAMING_SETTING_DEFAULTS[settingId]).toBe(settingId !== 'android_streaming_basic_markdown');
        }

        jest.resetModules();
        document.body.innerHTML = androidSettingIds.map(id => `<input id="${id}" type="checkbox" />`).join('\n');
        const { powerUser, mocks, runReady, cleanup } = await importPowerUserModule();
        try {
            await runReady();

            await powerUser.loadPowerUserSettings(
                { power_user: {} },
                { themes: [], context: [], instruct: [], sysprompt: [], reasoning: [] },
            );

            for (const settingId of androidSettingIds) {
                const expectedDefault = settingId !== 'android_streaming_basic_markdown';
                expect(powerUser.power_user[settingId]).toBe(expectedDefault);
                expect($(`#${settingId}`).prop('checked')).toBe(expectedDefault);

                mocks.script.saveSettingsDebounced.mockClear();
                $(`#${settingId}`).prop('checked', !expectedDefault).trigger('input');
                expect(powerUser.power_user[settingId]).toBe(!expectedDefault);
                expect(mocks.script.saveSettingsDebounced).toHaveBeenCalledTimes(1);
            }
        } finally {
            cleanup();
            document.body.innerHTML = '';
        }
    });
});
