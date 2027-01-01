/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANDROID_STREAMING_SETTING_DEFAULTS } from '../../../public/scripts/mobile-streaming.js';
import { splitUserSettingsContent } from '../../../public/scripts/sillybunny-settings-content.js';
import { installBroadcastChannel } from '../../support/util/broadcast-channel.js';
import { importPowerUserModule } from '../../support/util/power-user-harness.js';

installBroadcastChannel();

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const indexHtml = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');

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
    const restorers = [];
    const saveProperty = (target, key) => {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        restorers.push(() => {
            if (descriptor) {
                Object.defineProperty(target, key, descriptor);
            } else {
                delete target[key];
            }
        });
    };
    const saveAndSet = (target, key, value) => {
        saveProperty(target, key);
        Object.defineProperty(target, key, { configurable: true, writable: true, value });
    };

    saveAndSet(globalThis.navigator, 'userAgent', userAgent);
    for (const key of ['TextEncoder', 'TextDecoder', 'structuredClone', 'ResizeObserver', 'IntersectionObserver', '$', 'jQuery', 'toastr', 'WheelEvent']) {
        saveProperty(globalThis, key);
    }
    saveProperty(Element.prototype, 'getAnimations');
    saveProperty(AbortSignal.prototype, 'throwIfAborted');
    saveProperty(document, 'addEventListener');
    saveProperty(window, 'addEventListener');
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

    // The harness installs browser globals on import. Save their descriptors first.
    const { importScriptModule } = await import('../../support/util/script-harness.js');
    const makeHtml = jest.fn(text => `<div class="md">${String(text ?? '')}</div>`);
    const sanitize = jest.fn(html => String(html ?? '').replace(/<script[\s\S]*?<\/script>/gi, ''));
    const applyStreamDomPatch = jest.fn((element, html) => {
        element.innerHTML = html;
    });
    const applyStreamFadeIn = jest.fn((element, html) => {
        element.innerHTML = html;
    });

    class MockSlashCommandArgument {
        static fromProps = jest.fn(props => props);
        constructor(...args) { this.args = args; }
    }
    class MockSlashCommandNamedArgument {
        static fromProps = jest.fn(props => props);
        constructor(...args) { this.args = args; }
    }

    // The harness appends new mocks after all defaults. Use the next factory to keep the peer registration order.
    const registerBefore = (peers, overrides = {}) => base => {
        for (const [path, mock] of Object.entries(peers)) {
            jest.unstable_mockModule(fileURLToPath(new URL(`../../../public/${path}`, import.meta.url)), () => mock);
        }
        return { ...base, ...overrides };
    };
    const mocks = {
        'lib.js': base => {
            base.showdown.Converter.mockImplementation(() => ({
                makeHtml,
                setOption: jest.fn(),
                setFlavor: jest.fn(),
                addExtension: jest.fn(),
            }));
            base.DOMPurify.sanitize = sanitize;
            return base;
        },
        'scripts/RossAscends-mods.js': { initMovingUI: jest.fn() },
        'scripts/openai.js': base => {
            base.oai_settings.stream_openai = true;
            return {
                ...base,
                deferSettingsSaveForCustomConnection: jest.fn(() => false),
                prepareOpenAIMessages: jest.fn(async () => [[{ role: 'user', content: 'Hi' }], 10]),
                sendOpenAIRequest,
                chat_completion_sources: { OPENAI: 'openai', CUSTOM: 'custom' },
            };
        },
        'scripts/utils.js': {
            waitUntilCondition: jest.fn(async () => {}),
            getFileText: jest.fn(async () => ''),
            regexFromString: () => undefined,
            stringFormat: (str, ...args) => String(str).replace(/\{(\d+)\}/g, (_m, i) => args[i] ?? ''),
        },
        'scripts/tags.js': registerBefore({
            'scripts/autocomplete/AutoComplete.js': {
                AUTOCOMPLETE_SELECT_KEY: { TAB: 0, ENTER: 1 },
                AUTOCOMPLETE_STATE: { NONE: 0 },
                AUTOCOMPLETE_WIDTH: { SAME_AS_INPUT: 0 },
            },
        }, { tag_sort_mode: { DEFAULT: 0, MANUAL: 0 } }),
        'scripts/sillybunny-folders.js': {
            configureFolderStore: jest.fn(),
            normalizeFoldersData: jest.fn(data => data ?? {}),
        },
        'scripts/logprobs.js': registerBefore({
            'scripts/extensions/in-chat-agents/profile-utils.js': { populateConnectionProfileSelect: jest.fn() },
        }),
        'scripts/filters.js': registerBefore({
            'scripts/logit-bias.js': { BIAS_CACHE: { clear: jest.fn() } },
        }, { fuzzySearchCategories: {} }),
        'scripts/instruct-mode.js': {
            loadInstructMode: jest.fn(),
            names_behavior_types: { NONE: -1, DEFAULT: 0, COMPLETION: 1, CONTENT: 2, FORCE: 0 },
            updateBindModelTemplatesState: jest.fn(),
        },
        'scripts/tokenizers.js': {
            resetTokenCache: jest.fn(), tokenizers: { BEST_MATCH: 0, NONE: 1 },
        },
        'scripts/personas.js': {
            persona_description_positions: { IN_PROMPT: 0, TOP_AN: 2, BOTTOM_AN: 3, AT_DEPTH: 4, NONE: 9 },
        },
        'scripts/backgrounds.js': { getBackgroundPath: jest.fn(() => ''), isCustomBackgroundUrl: jest.fn(() => false) },
        'scripts/scrapers.js': registerBefore({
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
        }),
        'scripts/sysprompt.js': { checkForSystemPromptInInstructTemplate: jest.fn(), loadSystemPrompts: jest.fn(), system_prompts: [] },
        'scripts/tool-calling.js': registerBefore({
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
        }),
        'scripts/browser-fixes.js': registerBefore({
            'scripts/util/ThemeGenerator.js': { extractDominantColor: jest.fn(), generateThemePalette: jest.fn(), deriveBackgroundName: jest.fn(() => '') },
        }),
        'scripts/reasoning.js': registerBefore({
            'scripts/chat-templates.js': { bindModelTemplates: jest.fn() },
        }, { DEFAULT_REASONING_TEMPLATE: {}, loadReasoningTemplates: jest.fn(), reasoning_templates: [] }),
        'scripts/util/stream-fadein.js': { applyStreamDomPatch, applyStreamFadeIn },
        'scripts/macros/engine/MacroEngine.js': {
            MacroEngine: class {
                static canFastReturnPlainText() { return true; }
            },
        },
    };
    const runtime = await importScriptModule({
        dom: STREAMING_DOM,
        importBeforeScript: ['scripts/power-user.js'],
        keepReal: ['scripts/sillybunny-editor/adapters/misc-dialogs.js'],
        initMarkdown: false,
        mocks,
        fetch: jest.fn(async (url) => ({
            ok: true,
            status: 200,
            json: async () => (url === '/api/settings/save' ? { version: 2 } : {}),
            text: async () => '',
        })),
    });
    runtime.state.power_user.markdown_engine = 'showdown';
    runtime.script.reloadMarkdownProcessor();

    return {
        ...runtime,
        makeHtml,
        sanitize,
        applyStreamDomPatch,
        cleanup() {
            runtime.cleanup();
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

        runtime.state.power_user.markdown_engine = 'showdown';
        runtime.state.power_user.stream_fade_in = false;
        runtime.state.power_user.android_reduce_streaming_work = androidReduceStreamingWork;
        runtime.state.power_user.android_streaming_basic_markdown = androidStreamingBasicMarkdown;
        runtime.state.power_user.android_disable_stream_fade_in = true;
        runtime.state.power_user.android_conservative_streaming = true;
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
