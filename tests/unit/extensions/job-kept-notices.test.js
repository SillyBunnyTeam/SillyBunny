/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';
import { noteAutomaticSummary, raiseNotice, summaryNoticeOf, withdrawNotice } from '../../../public/scripts/sillybunny-request-errors.js';
import { isAbortLikeError, isStopError } from '../../../public/scripts/util/abort-error.js';

const { t } = createI18nMock();
const openExtensionSettings = jest.fn();
let toastr;

beforeEach(() => {
    toastr = globalThis.toastr = createToastrRecorder();
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

const shared = () => ({ console, noteAutomaticSummary, openExtensionSettings, raiseNotice, summaryNoticeOf, t, toastr, withdrawNotice });
/** jQuery where a chain of calls does nothing. */
const inert = () => new Proxy(() => {}, { get: (_target, name, chain) => (name === 'then' ? undefined : () => chain) });

describe('Vectorize All', () => {
    const syncVectorizingWork = jest.fn();
    const DONE = 'success | Vectorization successful | All messages of “Chat A” vectorized';
    const STOPPED = 'warning | Vectorization of “Chat A” stopped | Open the chat and run Vectorize All again';

    /** @param {(number|undefined|null|Promise<number>)[]} steps What each step of the synchronisation answers: what is left, or undefined when it was blocked. */
    function load(steps, { leave = false, leaveOwner = false, switchOff = false, skipped = [], reply = null } = {}) {
        let chatId = 'Chat A';
        let owner = 'Nova';
        const settings = { enabled_chats: true };
        const skippedHashes = new Set();
        const context = vm.createContext({
            ...shared(),
            $: inert,
            syncVectorizingWork,
            cachedSummaries: new Map(), skippedHashes,
            describeOpenChat: () => ({ key: `${owner} ${chatId}`, name: chatId }),
            getBatchSize: () => 5,
            getCurrentChatId: () => chatId,
            is_send_press: reply === 'before',
            settings,
            synchronizeChat: async () => {
                skipped.forEach(hash => skippedHashes.add(hash));
                chatId = leave ? 'Chat B' : chatId;
                owner = leaveOwner ? 'Orion' : owner;
                settings.enabled_chats = !switchOff;
                context.is_send_press = reply === 'during';
                return steps.shift();
            },
        });
        loadDeclarations(context, 'scripts/extensions/vectors/index.js', ['isVectorizingAll', 'onVectorizeAllClick']);
        return context.onVectorizeAllClick;
    }

    const vectorize = (steps, options) => load(steps, options)();

    test('that finished says so once, and a click opens the settings of Vector Storage', async () => {
        await vectorize([4, -1]);
        await vectorize([-5]);
        expect(toastr.lines()).toEqual([DONE]);
        toastr.live[0].options.onclick();
        expect(openExtensionSettings).toHaveBeenCalledWith('.vectors_settings');
    });

    test.each([['was blocked', [4, undefined], {}], ['lost its chat', [4], { leave: true }], ['lost its chat to one of another character with the same name', [4], { leaveOwner: true }], ['was switched off', [-1], { switchOff: true }], ['met a reply that started in it', [4, 0], { reply: 'during' }]])('that %s says that it stopped, until it is run again', async (name, steps, options) => {
        await vectorize([...steps], options);
        await vectorize([...steps], options);
        expect(toastr.lines()).toEqual([STOPPED]);
        await vectorize([-1]);
        expect(toastr.lines()).toEqual([DONE]);
    });

    test('that was pressed during a reply starts nothing and says why', async () => {
        await vectorize([4], { reply: 'before' });
        expect(toastr.lines()).toEqual(['warning | Vectorization aborted | Message generation is in progress.']);
    });

    test.each([['to its end', [5, 0], [0, 0.5, 1]], ['until it was blocked', [5, undefined], [0, 0.5]]])('runs %s as work that says how far it is', async (_name, steps, shares) => {
        syncVectorizingWork.mockClear();
        await vectorize(steps);
        const works = syncVectorizingWork.mock.calls.map(([work]) => work);
        expect(works.pop()).toBeNull();
        expect(works.map(({ title, progress = 0 }) => [title, progress])).toEqual(shares.map(share => ['Vectorizing “Chat A”', share]));
    });

    test('pressed again while a batch is slow starts nothing, and works again after the run', async () => {
        syncVectorizingWork.mockClear();
        let finish;
        const press = load([new Promise((resolve) => { finish = resolve; }), undefined, -1]);
        const run = press();
        await press();
        expect(syncVectorizingWork.mock.calls).toEqual([[{ title: 'Vectorizing “Chat A”' }]]);
        expect(toastr.live).toEqual([]);
        finish(-1);
        await run;
        expect(toastr.lines()).toEqual([DONE]);
        await press();
        expect(toastr.lines()).toEqual([STOPPED]);
    });

    test('that skipped messages is no success', async () => {
        await vectorize([-1], { skipped: [1] });
        expect(toastr.lines()).toEqual(['warning | Vectorization partial | 1 message(s) skipped due to errors. Click Vectorize All again to retry.']);
    });
});

describe('Summarize', () => {
    const FAILED = 'error | Your chat could not be summarized | Check the connection, then summarize “Chat A” again';

    function load(summarizeChatMain) {
        const context = vm.createContext({
            ...shared(),
            describeOpenChat: () => ({ key: 'a', name: 'Chat A' }),
            extension_settings: { memory: { source: 'main' } },
            getContext: () => ({}),
            isExtensionActive: true,
            isStopError,
            jQuery: () => 'none',
            summarizeChatMain,
            summary_sources: { extras: 'extras', main: 'main' },
        });
        loadDeclarations(context, 'scripts/extensions/memory/index.js', ['skipReasons', 'EmptySummaryError', 'forceSummarizeChat']);
        return context.forceSummarizeChat;
    }

    test('that failed ends its progress and says so once, until a summary works, which is a toast', async () => {
        const fail = load(async () => { throw new Error('offline'); });
        await expect(fail(false)).rejects.toThrow('offline');
        await expect(fail(false)).rejects.toThrow('offline');
        expect(toastr.lines()).toEqual([FAILED]);

        await expect(load(async () => 'A summary')(false)).resolves.toBe('A summary');
        expect(toastr.lines()).toEqual(['success |  | Your chat summary was updated']);
    });

    test.each([
        ['had nothing to summarize', async () => null, false],
        ['was stopped by the user', async () => { throw 'Clicked stop button'; }, false],
        ['ran quietly', async () => 'A summary', true],
        ['ran quietly and failed, which its script hears', async () => { throw new Error('offline'); }, true],
    ])('that %s shows nothing', async (name, summarize, quiet) => {
        await load(summarize)(quiet).catch(() => {});
        expect(toastr.live).toEqual([]);
    });

    test('that did nothing says so by its title alone when the user asked for it, until a summary works', async () => {
        await expect(load(async () => undefined)(false)).resolves.toBe('');
        expect(toastr.lines()).toEqual(['error | Your chat could not be summarized | ']);
        await load(async () => 'A summary')(false);
        expect(toastr.lines()).toEqual(['success |  | Your chat summary was updated']);
        toastr.live.splice(0);
        await load(async () => undefined)(true);
        expect(toastr.live).toEqual([]);
    });

    describe('that has a request', () => {
        /** The extension from the button or a new message down to the request, whose answer the test gives. */
        function loadExtension(request) {
            const app = { chat: [{ mes: 'Hello' }], chatId: 'Chat A' };
            const listeners = new Map();
            const context = vm.createContext({
                ...shared(),
                describeOpenChat: () => ({ key: app.chatId, name: app.chatId }),
                eventSource: { on: (event, listener) => listeners.set(event, listener), removeListener: event => listeners.delete(event) },
                event_types: { GENERATION_STOPPED: 'stopped' },
                extension_settings: { memory: { source: 'main', prompt_builder: 0 } },
                generateQuietPrompt: () => request({ app, stop: () => listeners.get('stopped')() }),
                getContext: () => ({ chat: app.chat, chatId: app.chatId }),
                getLatestMemoryFromChat: () => '',
                getStringHash: text => text,
                getSummaryPromptForNow: async () => 'Summarize',
                inApiCall: false,
                isExtensionActive: true,
                isStopError,
                jQuery: () => 'none',
                lastMessageHash: null,
                lastMessageId: null,
                prompt_builders: { DEFAULT: 0, RAW_BLOCKING: 1, RAW_NON_BLOCKING: 2 },
                setMemoryContext: jest.fn(),
                streamingProcessor: null,
                summary_sources: { extras: 'extras', main: 'main', webllm: 'webllm' },
            });
            loadDeclarations(context, 'scripts/extensions/memory/index.js', ['EmptySummaryError', 'forceSummarizeChat', 'isContextChanged', 'onChatEvent', 'summarizeChat', 'summarizeChatMain']);
            return {
                press: () => context.forceSummarizeChat(false).catch(() => {}),
                async receive() {
                    app.chat.push({ mes: `Message ${app.chat.length}` });
                    await context.onChatEvent();
                    await new Promise(resolve => setTimeout(resolve));
                },
            };
        }

        test.each([
            ['Stop during it', () => { throw 'Clicked stop button'; }],
            ['Stop before it goes out', ({ stop }) => { stop(); }],
            ['another chat', ({ app }) => { app.chatId = 'Chat B'; app.chat = []; return 'A summary'; }],
            ['another chat, which ends the request', ({ app }) => { app.chatId = 'Chat B'; app.chat = []; }],
        ])('is no failure when it ends by %s, for the button and for the summaries that run by themselves', async (name, end) => {
            await loadExtension(async answer => end(answer)).press();
            const { receive } = loadExtension(async answer => end(answer));
            for (let count = 0; count < 3; count++) await receive();
            expect(toastr.live).toEqual([]);
        });

        test('and fails is a failure, also when the text of its error has the word "aborted"', async () => {
            const fail = async () => { throw new Error('The operation was aborted due to timeout'); };
            await loadExtension(fail).press();
            expect(toastr.lines()).toEqual([FAILED]);
            const { receive } = loadExtension(fail);
            await receive();
            await receive();
            expect(toastr.lines()).toEqual(['warning | Your chat could not be summarized | The last 2 automatic summaries for “Chat A” failed']);
            noteAutomaticSummary('Chat A', 'Chat A', true);
        });
    });

    test('a request that the user stopped is known by the reason that the app gives, for each kind of request', () => {
        const reasons = ['Clicked stop button', new Error('Cancelled by stop event'), new DOMException('Left', 'AbortError')];
        expect(reasons.map(reason => [isStopError(reason), isAbortLikeError(reason)])).toEqual(reasons.map(() => [true, true]));
        const failures = [new Error('Request aborted by the provider'), new Error('offline'), undefined];
        expect(failures.map(isStopError)).toEqual([false, false, false]);
    });

    test('that runs by itself is reported from the second failure in a row on, for its own chat', () => {
        const failed = count => `warning | Your chat could not be summarized | The last ${count} automatic summaries for “Chat A” failed`;
        const note = worked => noteAutomaticSummary('a', 'Chat A', worked);
        note(false);
        noteAutomaticSummary('b', 'Chat B', false);
        note(true);
        note(false);
        expect(toastr.live).toEqual([]);
        note(false);
        note(false);
        expect(toastr.lines()).toEqual([failed(3)]);
        note(true);
        expect(toastr.live).toEqual([]);
    });
});

describe('Character Expressions', () => {
    test('sprites that were generated stay in the notification centre, and a click opens the settings', async () => {
        const context = vm.createContext({
            ...shared(),
            $: () => ({ data: () => 'Nova' }),
            confirmVerb: () => ({}),
            EXPRESSION_SPRITE_GENERATION_MODE: { sheet: 'sheet' },
            generateAndUploadExpressionSprite: async label => label === 'joy',
            getExpressionSpriteGenerationMode: () => 'single',
            getMissingSpriteLabels: async () => ['joy', 'anger'],
            Popup: { show: { confirm: async () => true } },
            withExpressionGenerationLock: run => run(),
        });
        loadDeclarations(context, 'scripts/extensions/expressions/index.js', ['onClickGenerateMissingSprites']);
        const progress = [];
        const { info } = toastr;
        toastr.info = (...call) => Object.assign(info(...call), { attr: (_name, share) => progress.push(share) });
        await context.onClickGenerateMissingSprites({ stopPropagation() {}, preventDefault() {} });
        // Two sprites, and the second one failed.
        expect(progress).toEqual([0.5, 1]);
        expect(toastr.lines()[0]).toBe('success | Sprite generation | Generated 1 expression sprite(s)');
        toastr.live[0].options.onclick();
        expect(openExtensionSettings).toHaveBeenCalledWith('.expression_settings');
    });

    test.each([[0, ['warning |  | No images were found in the sprite pack']], [2, ['success |  | Uploaded 2 image(s) for Nova']], [undefined, []]])('a sprite pack of which %s images were used', async (count, lines) => {
        let change;
        const input = { off: () => input, on: (_type, handler) => { change = handler; return input; }, trigger: () => input, data: () => 'Nova' };
        const context = vm.createContext({ ...shared(), $: () => input, FormData, handleFileUpload: async () => ({ count }) });
        loadDeclarations(context, 'scripts/extensions/expressions/index.js', ['onClickExpressionUploadPackButton']);
        await context.onClickExpressionUploadPackButton();
        await change({ target: { files: [new Blob(['zip'])], form: { reset() {} } } });
        expect(toastr.lines()).toEqual(lines);
    });
});
