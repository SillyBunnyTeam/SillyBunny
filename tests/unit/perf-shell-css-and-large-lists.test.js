/* eslint-disable playwright/no-standalone-expect -- Jest unit tests for PR 7 shell deferral, CSS isolation, and chat-list caching. */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tabsSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'sillybunny-tabs.js'), 'utf8').replace(/\r\n/g, '\n');

function extractFunctionSource(source, name) {
    const pattern = new RegExp(`(?:^|\\n)[ \\t]*((?:async\\s+)?function\\s+${name}\\s*\\()`);
    const match = pattern.exec(source);
    if (!match) {
        throw new Error(`Function ${name} not found`);
    }
    const start = match.index + (match[0].startsWith('\n') ? 1 : 0) + (match[0].length - (match[0].startsWith('\n') ? 1 : 0) - match[1].length);
    const paramsStart = source.indexOf('(', start);
    let parenDepth = 0;
    let paramsEnd = paramsStart;
    for (let i = paramsStart; i < source.length; i += 1) {
        if (source[i] === '(') parenDepth += 1;
        else if (source[i] === ')') {
            parenDepth -= 1;
            if (parenDepth === 0) {
                paramsEnd = i;
                break;
            }
        }
    }
    const bodyStart = source.indexOf('{', paramsEnd);
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let escaped = false;
    for (let i = bodyStart; i < source.length; i += 1) {
        const ch = source[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (!inDouble && !inTemplate && ch === '\'') {
            inSingle = !inSingle;
            continue;
        }
        if (!inSingle && !inTemplate && ch === '"') {
            inDouble = !inDouble;
            continue;
        }
        if (!inSingle && !inDouble && ch === '`') {
            inTemplate = !inTemplate;
            continue;
        }
        if (inSingle || inDouble || inTemplate) {
            continue;
        }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
                return source.slice(start, i + 1);
            }
        }
    }
    throw new Error(`Unbalanced braces in ${name}`);
}

describe('PR 7 shell boot diet & topbar layout', () => {
    test('initAll drops Select2 reinit and formatting drawer grouping, and sets icons-only before buildTopBar', () => {
        const initSource = extractFunctionSource(tabsSource, 'initAll');
        expect(initSource).not.toContain('reinitSelect2AfterShell()');
        expect(initSource).not.toContain('groupAdvancedFormattingIntoDrawers()');

        const iconsOnlyIdx = initSource.indexOf('document.documentElement.dataset.sbTopbarIconsOnly = String(isTopbarIconsOnlyActive())');
        const buildTopBarIdx = initSource.indexOf('buildTopBar()');
        expect(iconsOnlyIdx).toBeGreaterThan(-1);
        expect(buildTopBarIdx).toBeGreaterThan(iconsOnlyIdx);
        expect(initSource).not.toContain('applyTopbarIconsOnlyPreference()');
    });

    test('defers PromptEditor, ConnectionsPanel, In-Chat Agents, and BackgroundGallery at boot', () => {
        const editorSource = extractFunctionSource(tabsSource, 'buildEditorPanel');
        expect(editorSource).toContain('ensureReady: ensureEditorReady');
        expect(editorSource).not.toContain('initializePromptEditor');
        const backendPanelsSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'sillybunny-tabs', 'backend-panels.js'), 'utf8').replace(/\r\n/g, '\n');
        expect(backendPanelsSource).toContain('initializePromptEditor(root');

        const agentsSource = extractFunctionSource(tabsSource, 'buildInChatAgentsPanel');
        expect(agentsSource).toContain('let mountedController = null;');
        expect(agentsSource).toContain('ensureReady: async () =>');
        expect(agentsSource).toContain('const controller = mountAgentsPanel(column);');

        const appearanceSource = extractFunctionSource(tabsSource, 'presentAppearancePage');
        expect(appearanceSource).not.toContain('initBackgroundGallery');
        expect(tabsSource).toContain('deferMount: true');
    });
});

describe('PR 7 chat-list fetch dedupe and invalidation', () => {
    test('dedupes concurrent getChatFilesForContext calls, marks stale on MESSAGE_SENT/MESSAGE_RECEIVED, and invalidates on CHAT_CREATED and sb:chat-list-mutated', async () => {
        const listeners = new Map();
        const eventSource = {
            on(name, fn) {
                if (!listeners.has(name)) listeners.set(name, []);
                listeners.get(name).push(fn);
            },
            emit(name) {
                for (const fn of listeners.get(name) ?? []) fn();
            },
        };
        const eventTypes = {
            APP_READY: 'app_ready',
            CHAT_CHANGED: 'chat_changed',
            CHAT_LOADED: 'chat_loaded',
            CHAT_CREATED: 'chat_created',
            CHAT_RENAMED: 'chat_renamed',
            GROUP_CHAT_CREATED: 'group_chat_created',
            CHAT_DELETED: 'chat_deleted',
            GROUP_CHAT_DELETED: 'group_chat_deleted',
            MESSAGE_SENT: 'message_sent',
            MESSAGE_RECEIVED: 'message_received',
            MESSAGE_UPDATED: 'message_updated',
            MESSAGE_EDITED: 'message_edited',
            MESSAGE_DELETED: 'message_deleted',
            MESSAGE_SWIPED: 'message_swiped',
            MESSAGE_SWIPE_DELETED: 'message_swipe_deleted',
        };

        const windowListeners = new Map();
        const fakeWindow = {
            addEventListener(type, fn) {
                if (!windowListeners.has(type)) windowListeners.set(type, []);
                windowListeners.get(type).push(fn);
            },
            dispatchEvent(event) {
                for (const fn of windowListeners.get(event.type) ?? []) fn(event);
            },
        };
        const previousWindow = global.window;
        global.window = fakeWindow;

        let fetchCount = 0;
        let nextPayload = [];
        const mockFetch = jest.fn(async () => {
            fetchCount += 1;
            await new Promise(resolve => setTimeout(resolve, 5));
            return { ok: true, json: async () => nextPayload };
        });

        const chatContext = {
            context: {},
            chatId: '',
            group: null,
            character: { avatar: 'alice.png', name: 'Alice' },
            hasChat: false,
            canBrowseChats: true,
        };

        const cacheMatch = tabsSource.match(/const SB_CHAT_FILES_FOCUS_STALE_MS[\s\S]*?const sbChatFilesCache = \{[\s\S]*?\};/);
        expect(cacheMatch).not.toBeNull();

        try {
            const harness = new Function(
                'fetch',
                'getAuthorizedRequestHeadersOrNull',
                'normalizeChatInfo',
                'sortChatFiles',
                [
                    cacheMatch[0],
                    extractFunctionSource(tabsSource, 'fetchCharacterChatFiles'),
                    'async function fetchGroupChatFiles() { return []; }',
                    extractFunctionSource(tabsSource, 'getChatFilesCacheKey'),
                    extractFunctionSource(tabsSource, 'invalidateChatFilesCache'),
                    extractFunctionSource(tabsSource, 'markChatFilesCacheStale'),
                    extractFunctionSource(tabsSource, 'invalidateChatFilesCacheIfOlderThan'),
                    extractFunctionSource(tabsSource, 'loadChatFilesForContext'),
                    extractFunctionSource(tabsSource, 'getChatFilesForContext'),
                    extractFunctionSource(tabsSource, 'bindChatFilesCacheInvalidation'),
                    'return { getChatFilesForContext, loadChatFilesForContext, bindChatFilesCacheInvalidation };',
                ].join('\n'),
            )(
                mockFetch,
                async () => ({ 'Content-Type': 'application/json' }),
                item => ({ fileName: item.file_name, sortTimestamp: 1, tokenEstimate: 0 }),
                list => list,
            );

            harness.bindChatFilesCacheInvalidation(eventSource, eventTypes);

            // Concurrent calls from sidebar and bottom chat bar share one in-flight POST.
            const [firstList, secondResult] = await Promise.all([
                harness.getChatFilesForContext(chatContext),
                harness.loadChatFilesForContext(chatContext),
            ]);
            expect(firstList).toEqual([]);
            expect(secondResult).toEqual({ ok: true, files: [] });
            expect(fetchCount).toBe(1);

            // MESSAGE_SENT and MESSAGE_RECEIVED mark stale without invalidating or refetching
            eventSource.emit(eventTypes.MESSAGE_SENT);
            await harness.getChatFilesForContext(chatContext);
            expect(fetchCount).toBe(1);

            // Explicit refreshStale (opening dropdown/sidebar) refetches once
            nextPayload = [{ file_name: 'chat-1' }];
            const refreshed = await harness.getChatFilesForContext(chatContext, { refreshStale: true });
            expect(fetchCount).toBe(2);
            expect(refreshed.map(c => c.fileName)).toEqual(['chat-1']);

            // CHAT_CREATED invalidates cache so next call refetches
            nextPayload = [{ file_name: 'chat-1' }, { file_name: 'chat-2' }];
            eventSource.emit(eventTypes.CHAT_CREATED);
            const afterCreate = await harness.getChatFilesForContext(chatContext);
            expect(fetchCount).toBe(3);
            expect(afterCreate.map(c => c.fileName)).toEqual(['chat-1', 'chat-2']);

            // sb:chat-list-mutated (import / checkpoint / branch) immediately invalidates cache
            nextPayload = [{ file_name: 'chat-1' }, { file_name: 'chat-2' }, { file_name: 'imported-chat' }];
            fakeWindow.dispatchEvent({ type: 'sb:chat-list-mutated', detail: { reason: 'import' } });
            const afterImport = await harness.getChatFilesForContext(chatContext);
            expect(fetchCount).toBe(4);
            expect(afterImport.map(c => c.fileName)).toEqual(['chat-1', 'chat-2', 'imported-chat']);

            // Verify upstream callers dispatch sb:chat-list-mutated on import & checkpoint/branch writes
            const scriptSource = readFileSync(path.join(repoRoot, 'public', 'script.js'), 'utf8');
            const bookmarksSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'bookmarks.js'), 'utf8');
            expect(scriptSource).toContain('sb:chat-list-mutated');
            expect(bookmarksSource).toContain('sb:chat-list-mutated');
        } finally {
            global.window = previousWindow;
        }
    });
});

describe('open Recent Chats sidebar and the chat-list cache', () => {
    const messageEventNames = ['message_received', 'message_updated', 'message_edited', 'message_deleted', 'message_swiped', 'message_swipe_deleted'];

    function createHarness() {
        const listeners = new Map();
        const eventSource = {
            on(name, fn) {
                if (!listeners.has(name)) listeners.set(name, []);
                listeners.get(name).push(fn);
            },
            emit(name) {
                for (const fn of listeners.get(name) ?? []) fn();
            },
        };
        const eventTypes = {
            APP_READY: 'app_ready',
            CHAT_CHANGED: 'chat_changed',
            CHAT_LOADED: 'chat_loaded',
            CHAT_CREATED: 'chat_created',
            CHAT_RENAMED: 'chat_renamed',
            GROUP_CHAT_CREATED: 'group_chat_created',
            CHAT_DELETED: 'chat_deleted',
            GROUP_CHAT_DELETED: 'group_chat_deleted',
            MESSAGE_SENT: 'message_sent',
            MESSAGE_RECEIVED: 'message_received',
            MESSAGE_UPDATED: 'message_updated',
            MESSAGE_EDITED: 'message_edited',
            MESSAGE_DELETED: 'message_deleted',
            MESSAGE_SWIPED: 'message_swiped',
            MESSAGE_SWIPE_DELETED: 'message_swipe_deleted',
        };

        const windowListeners = new Map();
        const fakeWindow = {
            addEventListener(name, fn) {
                if (!windowListeners.has(name)) windowListeners.set(name, []);
                windowListeners.get(name).push(fn);
            },
            dispatch(name) {
                for (const fn of windowListeners.get(name) ?? []) fn();
            },
            clearTimeout() {},
        };
        const fakeDocument = {
            hidden: false,
            addEventListener() {},
        };
        const chatbarState = { sidebarOpen: false, boundEventSource: null, bindingRetryTimer: 0, windowBindingsAttached: false, refreshToken: 0, sidebar: null };
        let chatContext = {
            context: {},
            chatId: 'chat-1',
            group: null,
            character: { avatar: 'alice.png', name: 'Alice' },
            hasChat: true,
            canBrowseChats: true,
        };
        let serverFiles = [{ file_name: 'chat-1', mes: 'first' }];
        let fetchImpl = async () => ({ ok: true, json: async () => serverFiles });
        const mockFetch = jest.fn((...args) => fetchImpl(...args));
        const scheduleChatbarRefresh = jest.fn();
        const renderChatFiles = jest.fn();
        const listRoot = new (class FakeElement {})();
        chatbarState.sidebar = { list: listRoot };

        const harness = new Function(
            'window',
            'document',
            'HTMLElement',
            'fetch',
            'getChatbarState',
            'getChatSidebarRefs',
            'getSillyTavernContext',
            'getChatUiContext',
            'getAuthorizedRequestHeadersOrNull',
            'normalizeChatInfo',
            'sortChatFiles',
            'handleChatListWindowReturn',
            'initChatSearchObserver',
            'scheduleChatbarRefresh',
            'scheduleChatbarBindingRetry',
            'setChatSidebarOpenState',
            'clearChatSearchHighlights',
            'getSearchTerms',
            'scheduleChatSearchHighlight',
            'openChatById',
            'chatActionsSearchController',
            [
                tabsSource.match(/const SB_CHAT_FILES_FOCUS_STALE_MS[\s\S]*?const sbChatFilesCache = \{[\s\S]*?\};/)[0],
                extractFunctionSource(tabsSource, 'fetchCharacterChatFiles'),
                extractFunctionSource(tabsSource, 'getChatFilesCacheKey'),
                extractFunctionSource(tabsSource, 'invalidateChatFilesCache'),
                extractFunctionSource(tabsSource, 'markChatFilesCacheStale'),
                extractFunctionSource(tabsSource, 'loadChatFilesForContext'),
                extractFunctionSource(tabsSource, 'getChatFilesForContext'),
                extractFunctionSource(tabsSource, 'bindChatFilesCacheInvalidation'),
                extractFunctionSource(tabsSource, 'isChatSidebarOpen'),
                extractFunctionSource(tabsSource, 'bindChatbarWindowEvents'),
                extractFunctionSource(tabsSource, 'bindChatbarEvents'),
                extractFunctionSource(tabsSource, 'refreshChatbarState'),
                'return { getChatFilesForContext, bindChatbarEvents, markChatFilesCacheStale, refreshChatbarState };',
            ].join('\n'),
        )(
            fakeWindow,
            fakeDocument,
            listRoot.constructor,
            mockFetch,
            () => chatbarState,
            () => chatbarState.sidebar,
            () => ({ eventSource, eventTypes }),
            () => chatContext,
            async () => ({ 'Content-Type': 'application/json' }),
            item => ({ fileName: item.file_name, preview: item.mes }),
            list => list,
            () => {},
            () => {},
            scheduleChatbarRefresh,
            () => {},
            open => { chatbarState.sidebarOpen = open; },
            () => {},
            () => [],
            () => {},
            () => {},
            { renderChatFiles },
        );

        return {
            harness,
            eventSource,
            fakeWindow,
            chatbarState,
            chatContext,
            mockFetch,
            scheduleChatbarRefresh,
            renderChatFiles,
            setChatContext: next => { chatContext = next; },
            setServerFiles: files => { serverFiles = files; },
            setFetchImpl: fn => { fetchImpl = fn; },
        };
    }

    test('sb:chat-saved refreshes an open sidebar after persistence while pre-save message events only mark stale', async () => {
        const { harness, eventSource, fakeWindow, chatbarState, chatContext, mockFetch, scheduleChatbarRefresh, setServerFiles } = createHarness();
        harness.bindChatbarEvents();
        scheduleChatbarRefresh.mockClear();

        for (const name of messageEventNames) eventSource.emit(name);
        fakeWindow.dispatch('sb:chat-saved');
        expect(scheduleChatbarRefresh).not.toHaveBeenCalled();

        chatbarState.sidebarOpen = true;
        expect((await harness.getChatFilesForContext(chatContext))[0].preview).toBe('first');
        expect(mockFetch).toHaveBeenCalledTimes(1);

        for (const name of messageEventNames) eventSource.emit(name);
        expect(scheduleChatbarRefresh).not.toHaveBeenCalled();

        setServerFiles([{ file_name: 'chat-1', mes: 'saved reply' }]);
        fakeWindow.dispatch('sb:chat-saved');
        expect(scheduleChatbarRefresh).toHaveBeenCalledTimes(1);
        const [delay, options] = scheduleChatbarRefresh.mock.calls[0];
        expect(delay).toBe(0);
        expect(options).toEqual({ refreshStale: true });

        expect((await harness.getChatFilesForContext(chatContext))[0].preview).toBe('first');
        expect((await harness.getChatFilesForContext(chatContext, options))[0].preview).toBe('saved reply');
        expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    test('markChatFilesCacheStale during an in-flight cold fetch keeps stale=true after resolve', async () => {
        const { harness, chatContext, mockFetch, setFetchImpl } = createHarness();
        let resolveFirstFetch;
        setFetchImpl(() => new Promise(resolve => {
            resolveFirstFetch = () => resolve({ ok: true, json: async () => [{ file_name: 'chat-1', mes: 'pre-save' }] });
        }));

        const firstRequest = harness.getChatFilesForContext(chatContext);
        await Promise.resolve();
        expect(mockFetch).toHaveBeenCalledTimes(1);

        harness.markChatFilesCacheStale();
        resolveFirstFetch();
        expect((await firstRequest)[0].preview).toBe('pre-save');

        setFetchImpl(async () => ({ ok: true, json: async () => [{ file_name: 'chat-1', mes: 'post-save' }] }));
        expect((await harness.getChatFilesForContext(chatContext, { refreshStale: true }))[0].preview).toBe('post-save');
        expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    test('refreshChatbarState ignores stale character fetches that resolve after switching characters', async () => {
        const { harness, eventSource, chatbarState, renderChatFiles, setChatContext, setFetchImpl } = createHarness();
        harness.bindChatbarEvents();
        chatbarState.sidebarOpen = true;

        let resolveAliceFetch;
        setFetchImpl(() => new Promise(resolve => {
            resolveAliceFetch = () => resolve({ ok: true, json: async () => [{ file_name: 'alice-1', mes: 'Alice chat' }] });
        }));

        const pendingAliceRefresh = harness.refreshChatbarState({ refreshStale: true });
        await Promise.resolve();

        setChatContext({
            context: {},
            chatId: 'bob-1',
            group: null,
            character: { avatar: 'bob.png', name: 'Bob' },
            hasChat: true,
            canBrowseChats: true,
        });
        eventSource.emit('chat_changed');

        resolveAliceFetch();
        await pendingAliceRefresh;
        expect(renderChatFiles).not.toHaveBeenCalled();

        setFetchImpl(async () => ({ ok: true, json: async () => [{ file_name: 'bob-1', mes: 'Bob chat' }] }));
        await harness.refreshChatbarState({ refreshStale: true });
        expect(renderChatFiles).toHaveBeenCalledTimes(1);
        expect(renderChatFiles).toHaveBeenCalledWith(
            chatbarState.sidebar.list,
            [{ fileName: 'bob-1', preview: 'Bob chat' }],
            'bob-1',
            expect.objectContaining({ contextKey: 'character:bob.png' }),
        );
    });

    test('a read fetches a list again once it is older than the window that the focus handler uses', async () => {
        const { harness, chatContext, mockFetch, setServerFiles } = createHarness();
        const windowMs = Number(tabsSource.match(/const SB_CHAT_FILES_FOCUS_STALE_MS = ([\d_]+);/)[1].replaceAll('_', ''));
        const clock = jest.spyOn(Date, 'now');
        try {
            clock.mockReturnValue(1_000_000);
            expect((await harness.getChatFilesForContext(chatContext))[0].preview).toBe('first');
            expect(mockFetch).toHaveBeenCalledTimes(1);

            // Another tab or device changed the chats: no event reached this page, so only the age can tell.
            setServerFiles([{ file_name: 'chat-1', mes: 'changed elsewhere' }]);
            clock.mockReturnValue(1_000_000 + windowMs);
            expect((await harness.getChatFilesForContext(chatContext))[0].preview).toBe('first');
            expect(mockFetch).toHaveBeenCalledTimes(1);

            clock.mockReturnValue(1_000_000 + windowMs + 1);
            expect((await harness.getChatFilesForContext(chatContext))[0].preview).toBe('changed elsewhere');
            expect(mockFetch).toHaveBeenCalledTimes(2);

            // The new fetch starts a new window.
            setServerFiles([{ file_name: 'chat-1', mes: 'changed again' }]);
            clock.mockReturnValue(1_000_000 + windowMs + 1 + windowMs);
            expect((await harness.getChatFilesForContext(chatContext))[0].preview).toBe('changed elsewhere');
            expect(mockFetch).toHaveBeenCalledTimes(2);
        } finally {
            clock.mockRestore();
        }
    });
});

describe('PR 7 drawer persistence guard, narrowed shell search & settings scroll preservation', () => {
    test('bindInlineDrawerPersistence skips localStorage reads when already bound', () => {
        class FakeElement {}
        const boundDrawer = Object.assign(new FakeElement(), { dataset: { sbDrawerPersistenceBound: 'true' } });
        const freshDrawer = Object.assign(new FakeElement(), { dataset: {}, addEventListener: jest.fn() });
        const getStored = jest.fn(() => true);
        const setExpanded = jest.fn();

        const runBind = new Function(
            'document',
            'HTMLElement',
            'getInlineDrawers',
            'shouldPersistInlineDrawer',
            'getStoredInlineDrawerExpanded',
            'setInlineDrawerExpanded',
            'getInlineDrawerStorageKey',
            'setPersistentStorageItem',
            `${extractFunctionSource(tabsSource, 'bindInlineDrawerPersistence')}\nreturn bindInlineDrawerPersistence;`,
        )(
            {},
            FakeElement,
            () => [boundDrawer, freshDrawer],
            () => true,
            getStored,
            setExpanded,
            () => 'key',
            jest.fn(),
        );

        runBind();
        expect(getStored).toHaveBeenCalledTimes(1);
        expect(getStored).toHaveBeenCalledWith(freshDrawer);
        expect(setExpanded).toHaveBeenCalledTimes(1);
        expect(freshDrawer.dataset.sbDrawerPersistenceBound).toBe('true');

        // Second pass over already-bound drawers does 0 storage reads and 0 DOM mutations
        runBind();
        expect(getStored).toHaveBeenCalledTimes(1);
        expect(setExpanded).toHaveBeenCalledTimes(1);
    });

    test('prepareShellSearch hydrates only requested shells and skips hydration for characters', async () => {
        const leftReady = jest.fn(async () => {});
        const rightReady = jest.fn(async () => {});
        const sbState = {
            shells: {
                left: { tabs: new Map([['sampling', { ensureReady: leftReady }]]) },
                right: { tabs: new Map([['appearance', { ensureReady: rightReady }]]) },
            },
        };

        const loadControllerOrReport = async load => load();
        const loadUniversalSearchController = async () => ({});
        const prepare = new Function(
            'sbState',
            'loadControllerOrReport',
            'loadUniversalSearchController',
            `${extractFunctionSource(tabsSource, 'prepareShellSearch')}\nreturn prepareShellSearch;`,
        )(sbState, loadControllerOrReport, loadUniversalSearchController);

        await prepare(['characters']);
        expect(leftReady).not.toHaveBeenCalled();
        expect(rightReady).not.toHaveBeenCalled();

        await prepare(['left']);
        expect(leftReady).toHaveBeenCalledTimes(1);
        expect(rightReady).not.toHaveBeenCalled();

        await prepare();
        expect(leftReady).toHaveBeenCalledTimes(2);
        expect(rightReady).toHaveBeenCalledTimes(1);
    });
});

describe('PR 7 ConnectionsPanel deferMount & body state classes', () => {
    test('sillybunny-connections-panel supports deferMount and avoids double mount()', () => {
        const panelSource = readFileSync(
            path.join(repoRoot, 'public', 'scripts', 'sillybunny-connections-panel.js'),
            'utf8',
        ).replace(/\r\n/g, '\n');

        expect(panelSource).toContain('deferMount = false');
        expect(panelSource).toContain('if (!deferMount) {\n        syncFromApi();\n    }');
        const syncSource = extractFunctionSource(panelSource, 'syncFromApi');
        expect(syncSource).toContain('mount({ syncSlots: false });');
        // No top-level eager mount() followed by syncFromApi() double-mounting
        expect(panelSource).not.toMatch(/\n\s*mount\(\);\s*\n\s*observeUpstreamMarkup\(\);\s*\n\s*bindEvents\(\);\s*\n\s*syncFromApi\(\);/);
    });

    test('syncBodyStateClasses toggles sb-drawer-maximized, sb-drawer-open, and sb-slide-toggle-shown', () => {
        class FakeBody {}
        const activeClasses = new Set();
        const body = Object.assign(new FakeBody(), {
            classList: {
                toggle: (cls, force) => {
                    if (force) activeClasses.add(cls);
                    else activeClasses.delete(cls);
                },
            },
        });
        let floatingOpen = false;
        let maximized = false;
        let drawerOpen = false;
        let slideShown = false;

        const topHolder = {
            querySelector: sel => (sel.includes('openDrawer') && floatingOpen ? {} : null),
        };
        const sync = new Function(
            'document',
            'HTMLElement',
            `${extractFunctionSource(tabsSource, 'syncBodyStateClasses')}\nreturn syncBodyStateClasses;`,
        )(
            {
                body,
                getElementById: id => (id === 'top-settings-holder' ? topHolder : null),
                querySelector: sel => {
                    if (sel === '.drawer-content.maximized') return maximized ? {} : null;
                    if (sel === '.drawer-content.open') return drawerOpen ? {} : null;
                    if (sel === '[data-slide-toggle="shown"]') return slideShown ? {} : null;
                    return null;
                },
            },
            FakeBody,
        );

        sync();
        expect([...activeClasses]).toEqual([]);

        maximized = true;
        sync();
        // Without an open non-fill drawer in #top-settings-holder, sb-drawer-maximized stays off
        expect(activeClasses.has('sb-drawer-maximized')).toBe(false);

        floatingOpen = true;
        drawerOpen = true;
        slideShown = true;
        sync();
        expect([...activeClasses].sort()).toEqual(['sb-drawer-maximized', 'sb-drawer-open', 'sb-slide-toggle-shown']);
    });

    test('bindBodyStateClassObservers observes descendant data-slide-toggle mutations without childList subtree thrash', () => {
        class FakeElement {}
        const activeClasses = new Set();
        const body = Object.assign(new FakeElement(), {
            classList: {
                toggle: (cls, force) => {
                    if (force) activeClasses.add(cls);
                    else activeClasses.delete(cls);
                },
            },
        });
        const topHolder = Object.assign(new FakeElement(), { querySelector: () => null });
        const formSheld = new FakeElement();
        let slideShown = false;

        const observed = [];
        class MockMutationObserver {
            constructor(cb) {
                this.cb = cb;
            }
            observe(target, options) {
                observed.push({ target, options, cb: this.cb });
            }
        }

        const sbState = { bodyStateClassObserversBound: false };
        const bind = new Function(
            'window',
            'document',
            'HTMLElement',
            'MutationObserver',
            'sbState',
            [
                extractFunctionSource(tabsSource, 'syncBodyStateClasses'),
                extractFunctionSource(tabsSource, 'bindBodyStateClassObservers'),
                'return bindBodyStateClassObservers;',
            ].join('\n'),
        )(
            { requestAnimationFrame: cb => { cb(); return 0; } },
            {
                body,
                getElementById: id => (id === 'top-settings-holder' ? topHolder : id === 'form_sheld' ? formSheld : null),
                querySelector: sel => (sel === '[data-slide-toggle="shown"]' && slideShown ? {} : null),
            },
            FakeElement,
            MockMutationObserver,
            sbState,
        );

        bind();
        const bodySlideObserver = observed.find(entry => entry.target === body);
        expect(bodySlideObserver).toBeDefined();
        expect(bodySlideObserver.options).toEqual({
            attributes: true,
            attributeFilter: ['data-slide-toggle'],
            subtree: true,
        });
        expect(activeClasses.has('sb-slide-toggle-shown')).toBe(false);

        // Descendant sets data-slide-toggle="shown" -> observer callback toggles body.sb-slide-toggle-shown on
        slideShown = true;
        bodySlideObserver.cb([{ type: 'attributes', attributeName: 'data-slide-toggle', target: new FakeElement() }]);
        expect(activeClasses.has('sb-slide-toggle-shown')).toBe(true);

        // Descendant hides data-slide-toggle="hidden" -> toggles class off
        slideShown = false;
        bodySlideObserver.cb([{ type: 'attributes', attributeName: 'data-slide-toggle', target: new FakeElement() }]);
        expect(activeClasses.has('sb-slide-toggle-shown')).toBe(false);
    });
});
