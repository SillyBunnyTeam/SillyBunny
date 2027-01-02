/** @jest-environment jsdom */
/* global globalThis */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const wiModel = await import('../../../public/scripts/sillybunny-world-info-model.js');
const wiSetEnabled = jest.fn(wiModel.setEnabled);
const wiReorder = jest.fn(wiModel.reorder);
const wiMove = jest.fn(wiModel.move);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-world-info-model.js', () => ({
    ...wiModel,
    setEnabled: wiSetEnabled,
    reorder: wiReorder,
    move: wiMove,
}));

let wiAdapter = null;
let wiLiveState = { name: null, data: null };
let wiQuery = '';
let wiPageSize = '1000';
const wiCharacters = [];
const wiWorldInfo = { charLore: [] };
const powerUser = { charListGrid: false, show_tag_filters: true, bogus_folders: false, personas: {}, persona_descriptions: {} };

const saveWorldInfo = jest.fn(async name => name);
const setOriginal = jest.fn();
const deleteOriginal = jest.fn();
const refreshWorldInfoEditor = jest.fn(async (navigation, flashOnNav) => wiAdapter?.render({ ...wiLiveState, navigation, flashOnNav }));
const setWorldInfoEditorAdapter = jest.fn(next => {
    wiAdapter = next;
    return next?.render(wiLiveState);
});
const getWorldInfoDisplayEntries = jest.fn(data => {
    const list = Object.values(data?.entries ?? {}).filter(entry => entry && typeof entry === 'object');
    if (!wiQuery) return list;
    const needle = wiQuery.toLowerCase();
    return list.filter(entry => String(entry.comment ?? '').toLowerCase().includes(needle));
});

await jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({
    createWorldInfoEntry: jest.fn(),
    deleteWIOriginalDataValue: deleteOriginal,
    deleteWorldInfoEntry: jest.fn(),
    duplicateWorldInfoEntry: jest.fn(),
    getWorldInfoDisplayEntries,
    getWorldInfoEditorState: () => wiLiveState,
    moveWorldInfoEntry: jest.fn().mockResolvedValue(true),
    refreshWorldInfoEditor,
    saveWorldInfo,
    setWIOriginalDataValue: setOriginal,
    setWorldInfoEditorAdapter,
    SORT_ORDER_KEY: 'world_info_sort_order',
    worldInfoFilter: {
        setFilterData: jest.fn((_type, value, silent = false) => {
            wiQuery = value;
            if (!silent) return wiAdapter?.render(wiLiveState);
        }),
    },
    world_names: ['Perf Lorebook'],
    world_info: wiWorldInfo,
}));

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user: powerUser }));
await jest.unstable_mockModule('../../../public/scripts/filters.js', () => ({ FILTER_TYPES: { WORLD_INFO_SEARCH: 'world_info_search' } }));
await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    navigation_option: { none: -2000, previous: -1000 },
    flashHighlight: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({
    accountStorage: {
        getItem: jest.fn(key => key === 'WI_PerPage' ? wiPageSize : '0'),
        setItem: jest.fn((key, val) => {
            if (key === 'WI_PerPage') wiPageSize = String(val);
        }),
    },
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    Popup: Object.assign(jest.fn(), { show: { confirm: jest.fn().mockResolvedValue(true) } }),
    POPUP_TYPE: { CONFIRM: 1 },
    POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CUSTOM1: 3, CUSTOM2: 4 },
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    play: jest.fn((_node, _frames, options) => { options?.onEnd?.(); return { cancel() {} }; }),
    stopMotion: jest.fn(),
    prefersReducedMotion: () => true,
    animateHeightFrom: jest.fn(),
    animateOut: jest.fn((_node, _frames, hide) => hide()),
    animateListChange: jest.fn((_rows, update) => update()),
    SPRING_NAVIGATION: {},
    MOTION_FAST: 0,
    MOTION_SLOW: 0,
    MOTION_EASE_OUT_CUBIC: 'cubic-bezier(0.33, 1, 0.68, 1)',
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu: jest.fn(),
    closeActionMenu: jest.fn(),
    isActionMenuOpen: jest.fn(() => false),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({
    confirmVerb: label => ({ okButton: label, defaultResult: 0 }),
    confirmDestructiveAction: jest.fn(async () => true),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({
    openPicker: jest.fn(() => ({ close: jest.fn() })),
    closePicker: jest.fn(),
    isPickerOpen: jest.fn(() => false),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/tag-filter-menu.js', () => ({
    attachTagFilterMenu: jest.fn(() => ({ refresh: jest.fn(), destroy: jest.fn() })),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/navigation.js', () => ({
    registerEditorNavigation: jest.fn(() => () => {}),
    characterTabGuardSelector: name => `guard-${name}`,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/object-navigation.js', () => ({
    objectNavigation: { navigate: jest.fn(), back: jest.fn(), register: jest.fn(), setNotify: jest.fn(), bindTopLevelClear: jest.fn() },
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-world-info-entry.js', () => ({
    mountWorldInfoEntry: jest.fn(({ host }) => {
        const input = document.createElement('input');
        host.append(input);
        return {
            isDirty: () => false,
            save: async () => true,
            discard: () => {},
            sync: jest.fn(),
            rebaseKey: jest.fn(),
            destroy: jest.fn(),
            focusTarget: () => input,
        };
    }),
    worldInfoDraftKey: (name, uid = '') => `draft-${name}-${uid}`,
}), { virtual: true });
await jest.unstable_mockModule('../../../public/scripts/sillybunny-world-info-settings.js', () => ({
    mountWorldInfoSettings: jest.fn(() => ({ destroy: jest.fn(), focusTarget: () => null })),
}), { virtual: true });

let charRenderer = null;
let charStateRenderer = null;
let charModel = null;
const charPages = { characters: 1, groups: 1 };
const charSizes = { characters: 50, groups: 50 };
const charSorts = { characters: { field: 'name', order: 'asc' }, groups: { field: 'name', order: 'asc' } };
const charLibrary = [];
const groupLibrary = [];
let activeSelectedGroup = null;
const getGroupRowDataSpy = jest.fn(group => ({
    id: group.id,
    name: group.name,
    memberCountText: '0 characters',
    memberNamesText: '',
}));

const getCharacterRowDataSpy = jest.fn((item, id) => ({
    ...item,
    id,
    chid: id,
    avatarUrl: item.avatarUrl ?? `/thumb/${item.avatar}`,
    creatorNotes: item.creatorNotes ?? item.data?.creator_notes ?? '',
    characterVersion: item.characterVersion ?? item.data?.character_version ?? '',
}));

await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: charLibrary,
    setCharacterListRenderer: value => { charRenderer = value; },
    printCharacters: jest.fn(async () => charRenderer?.render(charModel)),
    getCharacterRowData: getCharacterRowDataSpy,
    getGroupRowData: getGroupRowDataSpy,
    entitiesFilter: { setFilterData: jest.fn(), clearFuzzySearchCaches: jest.fn() },
    getHiddenBlock: async count => {
        const div = document.createElement('div');
        div.innerHTML = `<p>${count} hidden</p>`;
        return div;
    },
    getEmptyBlock: async () => {
        const div = document.createElement('div');
        div.innerHTML = '<div><h1>No characters found</h1></div>';
        return div;
    },
    toggleCharacterFavoriteById: jest.fn(),
    duplicateCharacter: jest.fn(),
    deleteCharacterById: jest.fn(),
    characterGroupOverlay: {
        setLegacyRowSelectionEnabled: jest.fn(),
        notifySharedSelectionState: jest.fn(async () => {}),
        runBulkAction: jest.fn(async () => {}),
    },
    selectCharacterById: jest.fn(async () => true),
    setActiveCharacter: jest.fn(),
    setActiveGroup: jest.fn(),
    saveSettingsDebounced: jest.fn(),
    this_chid: 0,
}));

await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    groups: groupLibrary,
    get selected_group() { return activeSelectedGroup; },
    openGroupById: jest.fn(async () => true),
    toggleGroupFavoriteById: jest.fn(),
    deleteGroupById: jest.fn(),
    getGroupAvatarElement: group => {
        const wrapper = document.createElement('div');
        const img = document.createElement('img');
        img.src = `/group/${group.id}.png`;
        wrapper.append(img);
        return wrapper;
    },
}));

await jest.unstable_mockModule('../../../public/scripts/tags.js', () => ({
    getTagsList: () => [],
}));

const realCharacterListState = await import('../../../public/scripts/sillybunny-character-list-state.js');
await jest.unstable_mockModule('../../../public/scripts/sillybunny-character-list-state.js', () => ({
    buildGroupMemberIndex: realCharacterListState.buildGroupMemberIndex,
    resolveGroupRowData: realCharacterListState.resolveGroupRowData,
    getCharacterListView: () => charModel?.view ?? 'characters',
    registerCharacterListStateRenderer: fn => { charStateRenderer = fn; },
    getListPage: view => charPages[view],
    setListPage: jest.fn((view, page) => {
        charPages[view] = page;
        return charStateRenderer?.();
    }),
    getListPageSize: view => charSizes[view],
    setListPageSize: jest.fn((view, size) => {
        charSizes[view] = size;
        return charStateRenderer?.();
    }),
    getListSort: view => charSorts[view],
    setListSort: jest.fn(),
    getListSortOptions: () => [{ field: 'name', order: 'asc', label: 'Name (A-Z)' }],
}));

let bgImages = [];
let bgImageMap = new Map();
let bgFolderIndex = { folders: [], imageFolderMap: {} };
let bgGalleryHost = null;
const createThumbnailMock = jest.fn(imageData => {
    const cell = document.createElement('div');
    cell.className = 'bg_example flex-container';
    cell.setAttribute('bgfile', imageData.filename);
    cell.setAttribute('title', imageData.filename);
    cell.setAttribute('custom', 'false');
    cell.setAttribute('animated', String(Boolean(imageData.isAnimated)));
    cell.setAttribute('data-media-type', imageData.mediaType ?? 'image');
    cell.setAttribute('data-url', `url("backgrounds/${encodeURIComponent(imageData.filename)}")`);
    return cell;
});

await jest.unstable_mockModule('../../../public/scripts/backgrounds.js', () => ({
    attachBackgroundGallery: jest.fn(host => {
        bgGalleryHost = host;
        return {
            getImages: () => bgImages,
            getImageMap: () => bgImageMap,
            getFolderIndex: () => bgFolderIndex,
            sortFiles: files => [...files].sort(),
            createThumbnail: createThumbnailMock,
            activateLazyLoader: jest.fn(),
            refreshHighlights: jest.fn(),
            isVideo: file => file.endsWith('.mp4'),
            getThumbnailUrl: file => `/thumbnail/bg/${file}`,
            getActiveTab: () => 0,
            getTabs: () => ({ GLOBAL: 0, CHAT: 1 }),
            selectBackground: jest.fn(),
            isLocked: () => false,
            lockBackground: jest.fn(),
            unlockBackground: jest.fn(),
            renameBackground: jest.fn(),
            deleteBackgroundWithConfirmation: jest.fn(),
            deleteBackgrounds: jest.fn(async () => ({ deleted: [], failed: [] })),
            reload: jest.fn(),
            getRequestHeaders: () => ({}),
        };
    }),
}));

const {
    mountWorldInfoEditor,
    worldInfoRowSignature,
} = await import('../../../public/scripts/sillybunny-world-info-editor.js');
const {
    mountCharacterList,
    CHARACTER_LIST_MAX_MOUNTED_ROWS,
    compactTextKey,
    buildGroupMemberIndex,
    resolveGroupRowData,
    entityPresentationSignature,
} = await import('../../../public/scripts/sillybunny-character-list.js');
const {
    createEntityRow,
    limitTagChips,
    releaseTagChips,
    getObservedTagStripCount,
} = await import('../../../public/scripts/sillybunny-editor/entity-row.js');
const {
    createSelectionMode,
} = await import('../../../public/scripts/sillybunny-editor/selection-mode.js');
const {
    initBackgroundGallery,
    createBackgroundFolderAdapter,
    buildBackgroundImageMap,
    reconcileBackgroundGrid,
} = await import('../../../public/scripts/sillybunny-background-gallery.js');
const folderStore = await import('../../../public/scripts/sillybunny-folders.js');
const { characterGroupOverlay } = await import('../../../public/script.js');
const { openActionMenu } = await import('../../../public/scripts/sillybunny-action-menu.js');

const settle = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
};

function makeLargeBook(count = 1000, contentBytes = 4096) {
    const paragraph = 'Lore entry payload: "Ancient citadel dialogue" & multiline notes.\n';
    const loreBody = paragraph.repeat(Math.ceil(contentBytes / paragraph.length));
    const entries = {};
    for (let index = 0; index < count; index++) {
        entries[index] = {
            uid: index,
            comment: `Lore Entry ${index}`,
            key: [`keyword_${index}`, `alias_${index}`],
            keysecondary: ['secondary'],
            content: `${loreBody}#${index}`,
            disable: false,
            displayIndex: index,
            position: 0,
            depth: 4,
            role: 0,
            order: 100 + (index % 50),
            selective: true,
            selectiveLogic: 0,
            probability: 100,
            useProbability: true,
            constant: index % 10 === 0,
            vectorized: false,
            excludeRecursion: false,
            preventRecursion: false,
            delayUntilRecursion: false,
            group: '',
            groupOverride: false,
            groupWeight: 100,
            triggers: [],
            characterFilter: { isExclude: false, names: [], tags: [] },
        };
    }
    return { entries };
}

describe('Large-Lists Virtualization & Performance Benchmarks', () => {
    let wiMounted = null;
    let charMounted = null;

    beforeEach(() => {
        jest.clearAllMocks();
        wiAdapter = null;
        wiLiveState = { name: null, data: null };
        wiQuery = '';
        wiPageSize = '1000';
        wiCharacters.length = 0;
        charLibrary.length = 0;
        groupLibrary.length = 0;
        activeSelectedGroup = null;
        charPages.characters = 1;
        charPages.groups = 1;
        charSizes.characters = 50;
        charSizes.groups = 50;
        powerUser.charListGrid = false;
        document.body.className = '';
        document.body.style.fontSize = '';
        delete document.documentElement.dataset.sbCompactMode;
        let folderSeq = 0;
        powerUser.sb_folders = folderStore.normalizeFoldersData(null, () => `f-${++folderSeq}`);
        folderStore.configureFolderStore({
            powerUser,
            saveSettingsDebounced: jest.fn(),
            idFactory: () => `f-${++folderSeq}`,
        });
        globalThis.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() }));
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };
        globalThis.SillyBunnyAssets = { loadStylesheetAsync: jest.fn().mockResolvedValue() };
        globalThis.$ = jest.fn(() => ({
            on: jest.fn(),
            val: jest.fn(() => ({ trigger: jest.fn() })),
        }));
        jest.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 1; });
        jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
        document.body.replaceChildren();
    });

    afterEach(() => {
        wiMounted?.destroy();
        wiMounted = null;
        charMounted?.destroy();
        charMounted = null;
        jest.restoreAllMocks();
        delete globalThis.SillyBunnyAssets;
        delete globalThis.$;
        document.body.replaceChildren();
    });

    describe('World Info Editor (1,000 entries)', () => {
        function setupWorldInfoDom() {
            document.body.innerHTML = `<div id="sb_character_world_info_panel"><div id="WorldInfo"><div id="wi-holder">
                <div id="wiTopBlock"></div><div id="world_popup">
                <select id="world_editor_select"><option value="0">Perf Lorebook</option></select>
                <input id="world_info_search">
                <select id="world_info_sort_order"><option value="0" data-rule="priority">Priority</option><option value="13" data-rule="custom">Custom</option></select>
                <button class="world_info_view_filter is-active" data-filter="all">All</button>
                <button id="world_popup_new"></button><button id="world_create_button"></button><button id="world_import_button"></button>
                <button id="world_refresh"></button><button id="world_apply_current_sorting"></button>
                </div></div></div></div>`;
            return document.getElementById('WorldInfo');
        }

        test('primitive signature excludes entry.content and entry.disable and never reads the body that JSON.stringify serializes, across 1,000 4KB entries', () => {
            const data = makeLargeBook(1000, 4096);
            const list = Object.values(data.entries);
            const first = list[0];

            const baseSig = worldInfoRowSignature(first, false);
            first.content = 'Updated multi-megabyte content '.repeat(500);
            first.disable = true;
            expect(worldInfoRowSignature(first, false)).toBe(baseSig);

            first.comment = 'Renamed Title';
            expect(worldInfoRowSignature(first, false)).not.toBe(baseSig);

            for (const entry of list) {
                JSON.stringify([entry, false, false]);
                worldInfoRowSignature(entry, false);
            }

            // The signature is cheap because it never touches the 4 KB body, which a JSON.stringify of the entry does for every entry.
            let bodyReads = 0;
            for (const entry of list) {
                const body = entry.content;
                Object.defineProperty(entry, 'content', { configurable: true, enumerable: true, get() { bodyReads++; return body; } });
            }
            for (const entry of list) JSON.stringify([entry, false, false]);
            expect(bodyReads).toBe(list.length);

            bodyReads = 0;
            for (const entry of list) worldInfoRowSignature(entry, false);

            expect(bodyReads).toBe(0);
        });

        test('virtualizes 1,000-entry pages, updates toggle state in place, and preserves ARIA setsize/posinset + keyboard focus', async () => {
            const container = setupWorldInfoDom();
            const data = makeLargeBook(1000, 4096);
            wiLiveState = { name: 'Perf Lorebook', data };
            wiMounted = mountWorldInfoEditor(container);
            await settle();

            const listBody = container.querySelector('.sb-wi-list-body');
            Object.defineProperty(listBody, 'clientHeight', { configurable: true, value: 560 });

            await wiAdapter.render({ ...wiLiveState, navigation: -1000 });
            await settle();

            const mountedRows = () => [...container.querySelectorAll('.sb-wi-row')];
            expect(mountedRows().length).toBeLessThanOrEqual(60);
            expect(mountedRows()[0].getAttribute('aria-setsize')).toBe('1000');
            expect(mountedRows()[0].getAttribute('aria-posinset')).toBe('1');

            const rowZeroBefore = container.querySelector('.sb-wi-row[data-uid="0"]');
            const switchInput = rowZeroBefore.querySelector('.sb-wi-row-enable input');

            // Warm once so JIT tiering does not skew the measured single-toggle latency.
            switchInput.checked = false;
            switchInput.dispatchEvent(new Event('change', { bubbles: true }));
            await settle();

            // An update in place leaves the mounted rows where they are; a render of the list would replace them.
            const rowChanges = new MutationObserver(() => {});
            rowChanges.observe(listBody, { childList: true, subtree: true });
            for (let round = 0; round < 5; round++) {
                switchInput.checked = round % 2 === 0;
                switchInput.dispatchEvent(new Event('change', { bubbles: true }));
                await settle();
            }
            const changedRows = rowChanges.takeRecords()
                .flatMap(record => [...record.addedNodes, ...record.removedNodes])
                .filter(node => node instanceof Element && node.matches('.sb-wi-row'));
            rowChanges.disconnect();

            expect(changedRows).toHaveLength(0);
            expect(container.querySelector('.sb-wi-row[data-uid="0"]')).toBe(rowZeroBefore);
            expect(rowZeroBefore.classList.contains('is-disabled')).toBe(false);

            rowZeroBefore.focus();
            rowZeroBefore.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
            expect(mountedRows().length).toBeLessThanOrEqual(60);
            const lastRow = container.querySelector('.sb-wi-row[data-uid="999"]');
            expect(lastRow).not.toBeNull();
            expect(document.activeElement).toBe(lastRow);
            expect(lastRow.getAttribute('aria-setsize')).toBe('1000');
            expect(lastRow.getAttribute('aria-posinset')).toBe('1000');

            lastRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
            const firstRowAgain = container.querySelector('.sb-wi-row[data-uid="0"]');
            expect(document.activeElement).toBe(firstRowAgain);
            expect(firstRowAgain.getAttribute('aria-posinset')).toBe('1');
        });

        describe('drag reorder across a virtualized page', () => {
            const hadStructuredClone = 'structuredClone' in globalThis;
            beforeEach(() => {
                // The model snapshots an entry before it changes it; jsdom has no structuredClone.
                if (!hadStructuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
            });
            afterEach(() => {
                if (!hadStructuredClone) delete globalThis.structuredClone;
            });

            /**
             * jQuery UI is not loaded in jsdom. This stand-in keeps what matters here: like jQuery UI it collects the rows
             * that exist when the press is captured, and it can only drop the row among rows that are still in the document.
             */
            function installFakeSortable() {
                const fake = { options: null, captured: [] };
                globalThis.$ = Object.assign(jest.fn(node => ({
                    on: jest.fn(),
                    val: jest.fn(() => ({ trigger: jest.fn() })),
                    sortable(options) {
                        if (typeof options !== 'object') return node;
                        fake.options = options;
                        node.addEventListener('mousedown', event => {
                            if (event.target.closest(options.handle)) fake.captured = [...node.querySelectorAll(':scope > .sb-wi-row')];
                        });
                        return node;
                    },
                })), { fn: { sortable() {} } });
                return fake;
            }

            const press = (row, type) => row.querySelector('.sb-wi-grip')
                .dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));

            async function mountCustomSortedBook(count, pageSize = count) {
                wiPageSize = String(pageSize);
                const container = (() => {
                    document.body.innerHTML = `<div id="sb_character_world_info_panel"><div id="WorldInfo"><div id="wi-holder">
                        <div id="wiTopBlock"></div><div id="world_popup">
                        <select id="world_editor_select"><option value="0">Perf Lorebook</option></select>
                        <input id="world_info_search">
                        <select id="world_info_sort_order"><option value="0" data-rule="priority">Priority</option><option value="13" data-rule="custom" selected>Custom</option></select>
                        <button class="world_info_view_filter is-active" data-filter="all">All</button>
                        <button id="world_popup_new"></button><button id="world_create_button"></button><button id="world_import_button"></button>
                        <button id="world_refresh"></button><button id="world_apply_current_sorting"></button>
                        </div></div></div></div>`;
                    return document.getElementById('WorldInfo');
                })();
                wiLiveState = { name: 'Perf Lorebook', data: makeLargeBook(count, 64) };
                wiMounted = mountWorldInfoEditor(container);
                await settle();
                const listBody = container.querySelector('.sb-wi-list-body');
                Object.defineProperty(listBody, 'clientHeight', { configurable: true, value: 560 });
                await wiAdapter.render({ ...wiLiveState, navigation: -1000 });
                await settle();
                return { container, listBody, entryBox: container.querySelector('.sb-wi-list-box') };
            }

            const mountedUids = container => [...container.querySelectorAll('.sb-wi-row')].map(row => Number(row.dataset.uid));

            test('a press on a row grip mounts the whole page, so the drag can reach every row, and the window returns after the drop', async () => {
                const fake = installFakeSortable();
                const { container, listBody, entryBox } = await mountCustomSortedBook(500);
                listBody.scrollTop = 14000;
                listBody.dispatchEvent(new Event('scroll'));
                const windowed = mountedUids(container);
                expect(windowed.length).toBeLessThanOrEqual(60);
                expect(windowed).not.toContain(5);
                const dragged = windowed[windowed.length >> 1];

                const row = container.querySelector(`.sb-wi-row[data-uid="${dragged}"]`);
                press(row, 'pointerdown');
                press(row, 'mousedown');
                fake.options.start();

                // Every row of the page exists when the sortable collects its items, so it can place the row anywhere.
                const capturedUids = fake.captured.map(item => Number(item.dataset.uid));
                expect(capturedUids.length).toBe(500);
                expect([capturedUids[0], capturedUids[250], capturedUids[499]]).toEqual([0, 250, 499]);
                const target = fake.captured.find(item => item.dataset.uid === '5');
                expect(target.isConnected).toBe(true);
                expect(row.isConnected).toBe(true);

                // Drop the row in front of uid 5, as the sortable moves the node. The widget calls stop right after update, in one task.
                entryBox.insertBefore(row, target);
                fake.options.update();
                fake.options.stop();
                await settle();
                press(row, 'pointerup');
                // The page is rendered again from the saved book once the save has returned.
                await wiReorder.mock.results.at(-1).value;
                await settle();

                const submitted = wiReorder.mock.calls.at(-1)[3].map(Number);
                expect(submitted.length).toBe(500);
                expect(submitted.slice(0, 7)).toEqual([0, 1, 2, 3, 4, dragged, 5]);
                expect(new Set(submitted).size).toBe(500);

                expect(mountedUids(container).length).toBeLessThanOrEqual(60);
            });

            test('a press that does not become a drag mounts the window again', async () => {
                const fake = installFakeSortable();
                const { container, listBody } = await mountCustomSortedBook(500);
                listBody.scrollTop = 14000;
                listBody.dispatchEvent(new Event('scroll'));
                const row = container.querySelector('.sb-wi-row');

                press(row, 'pointerdown');
                press(row, 'mousedown');
                expect(fake.captured.length).toBe(500);
                press(row, 'pointerup');
                await settle();

                expect(mountedUids(container).length).toBeLessThanOrEqual(60);
                expect(wiReorder).not.toHaveBeenCalled();
            });

            test('a drag in a page of 100 rows or fewer needs no extra mounting', async () => {
                const fake = installFakeSortable();
                const { container } = await mountCustomSortedBook(80, 100);
                const row = container.querySelector('.sb-wi-row');
                const before = mountedUids(container);

                press(row, 'pointerdown');
                press(row, 'mousedown');
                expect(fake.captured.length).toBe(80);
                expect(mountedUids(container)).toEqual(before);
            });
        });

        test('mounts every row that a very tall viewport shows, not only the capped window', async () => {
            const container = setupWorldInfoDom();
            wiPageSize = '500';
            wiLiveState = { name: 'Perf Lorebook', data: makeLargeBook(500, 64) };
            wiMounted = mountWorldInfoEditor(container);
            await settle();
            const listBody = container.querySelector('.sb-wi-list-body');
            // 8000px of 56px rows: 143 rows are on screen, more than the cap of the usual window.
            Object.defineProperty(listBody, 'clientHeight', { configurable: true, value: 8000 });
            await wiAdapter.render({ ...wiLiveState, navigation: -1000 });
            await settle();

            const mounted = [...container.querySelectorAll('.sb-wi-row')].map(row => Number(row.dataset.uid));
            expect(mounted.length).toBeGreaterThanOrEqual(Math.ceil(8000 / 56));
            expect(mounted.length).toBeLessThan(500);
            expect(mounted[0]).toBe(0);
        });

        test('keeps identical full-page rendering without virtual padding on small lists (<= 100 entries)', async () => {
            wiPageSize = '100';
            const container = setupWorldInfoDom();
            const data = makeLargeBook(80, 256);
            wiLiveState = { name: 'Perf Lorebook', data };
            wiMounted = mountWorldInfoEditor(container);
            await settle();

            const entryBox = container.querySelector('.sb-wi-list-box');
            expect(container.querySelectorAll('.sb-wi-row')).toHaveLength(80);
            expect(entryBox.style.paddingTop).toBe('');
            expect(entryBox.style.paddingBottom).toBe('');
        });

        test('tracks per-item measured heights without retroactive paddingTop jumps on heterogeneous World Info rows', async () => {
            const container = setupWorldInfoDom();
            const data = makeLargeBook(220, 256);
            wiLiveState = { name: 'Perf Lorebook', data };
            wiMounted = mountWorldInfoEditor(container);
            await settle();

            const listPane = container.querySelector('.sb-wi-list-body');
            const entryBox = container.querySelector('.sb-wi-list-box');
            Object.defineProperty(listPane, 'clientHeight', { configurable: true, value: 480 });

            // Assign heterogeneous heights: even entries are 44px, odd entries are 96px.
            const heightForUid = uid => (Number(uid) % 2 === 0 ? 44 : 96);
            const offsetHeightSpy = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
                if (this.classList?.contains('sb-wi-row')) {
                    return heightForUid(this.dataset.uid);
                }
                return 0;
            });

            // Scroll near the top to measure initial window (0..N) with mixed heights.
            listPane.scrollTop = 10;
            listPane.dispatchEvent(new Event('scroll'));

            // Now scroll further down so start > 0 and firstElementChild flips between 44px and 96px rows.
            listPane.scrollTop = 1400;
            listPane.dispatchEvent(new Event('scroll'));
            const firstMounted = entryBox.querySelector('.sb-wi-row');
            const firstIndex = Number(firstMounted.dataset.uid);
            expect(firstIndex).toBeGreaterThan(0);

            // Exact sum of measured preceding rows must match paddingTop (never firstIndex * firstMounted.offsetHeight).
            let expectedPaddingTop = 0;
            for (let i = 0; i < firstIndex; i++) expectedPaddingTop += heightForUid(i);
            expect(entryBox.style.paddingTop).toBe(`${expectedPaddingTop}px`);

            // Advance by one row so firstElementChild switches height (44 <-> 96); paddingTop grows by only that one row.
            const prevPaddingTop = expectedPaddingTop;
            const prevFirstHeight = heightForUid(firstIndex);
            listPane.scrollTop = 1400 + prevFirstHeight + 10;
            listPane.dispatchEvent(new Event('scroll'));
            const nextFirst = entryBox.querySelector('.sb-wi-row');
            const nextIndex = Number(nextFirst.dataset.uid);
            expect(nextIndex).toBeGreaterThan(firstIndex);
            let nextExpectedPaddingTop = prevPaddingTop;
            for (let i = firstIndex; i < nextIndex; i++) nextExpectedPaddingTop += heightForUid(i);
            expect(entryBox.style.paddingTop).toBe(`${nextExpectedPaddingTop}px`);

            offsetHeightSpy.mockRestore();
        });
    });

    describe('Character List Virtualization, Primitive Signatures & Group Membership Map', () => {
        function setupCharacterListDom() {
            document.body.innerHTML = `<div id="rm_characters_block"><div id="charListFixedTop"><div id="rm_button_bar"><div id="rm_buttons_container"></div></div>
                <form id="form_character_search_form"><input id="character_search_bar"></form>
                <div class="rm_tag_controls"><div class="rm_tag_filter"><button class="filterByFavorites"></button><button class="filterByFolder"></button><button class="clearAllFilters"></button><button class="manageTags"></button><button class="showTagList"></button></div><div class="rm_tag_bogus_drilldown"></div></div></div>
                <div id="rm_print_characters_pagination"><button id="charListGridToggle"></button><button id="bulkEditButton"></button><span id="bulkSelectedCount"></span><button id="bulkSelectAllButton"></button><button id="bulkDeleteButton"></button></div>
                <div id="rm_print_characters_block"></div></div><button id="rm_button_create"></button><button id="rm_button_group_chats"></button>`;
        }

        function seedCharacters(count = 1000) {
            const longNotes = 'Creator notes paragraph with rich backstory. '.repeat(200);
            charLibrary.length = 0;
            const entities = [];
            for (let id = 0; id < count; id++) {
                const item = {
                    name: `Character ${id}`,
                    avatar: `char_${id}.png`,
                    creatorNotes: `${longNotes}#${id}`,
                    characterVersion: id % 3 === 0 ? `v${id}` : '',
                    tags: ['Fantasy', 'Adventure', 'SciFi', 'Mystery'],
                    active: false,
                };
                charLibrary.push(item);
                entities.push({ type: 'character', id, item });
            }
            return entities;
        }

        test('caps mounted DOM rows at <= 60 even when revealing active row #950 of 1,000, preserving aria-setsize/posinset and roving focus', async () => {
            setupCharacterListDom();
            const entities = seedCharacters(1000);
            entities[950].item.active = true;
            charModel = {
                view: 'characters',
                entities,
                sourceCount: 1000,
                hasAnyFilter: false,
                folderOpen: false,
                fullRefresh: false,
                pageLoaded: jest.fn(),
            };

            charMounted = await mountCharacterList(undefined, { render: false });
            jest.spyOn(charMounted.section, 'getClientRects').mockReturnValue([{}]);
            const box = charMounted.section.querySelector('.sb-character-list__box');
            Object.defineProperty(box, 'clientHeight', { configurable: true, value: 560 });

            getCharacterRowDataSpy.mockClear();
            await charMounted.revealActiveEntity();

            const mountedRows = () => [...document.querySelectorAll('#rm_print_characters_block > .ds-entity-row')];
            expect(mountedRows().length).toBeLessThanOrEqual(CHARACTER_LIST_MAX_MOUNTED_ROWS);
            expect(CHARACTER_LIST_MAX_MOUNTED_ROWS).toBeLessThanOrEqual(60);
            // Row data is built once for each row that gets mounted, so a reveal that built the whole list would make 1,000 calls.
            expect(getCharacterRowDataSpy.mock.calls.length).toBeLessThanOrEqual(2 * CHARACTER_LIST_MAX_MOUNTED_ROWS);

            const activeRow = document.getElementById('CharID950');
            expect(activeRow).not.toBeNull();
            expect(activeRow.getAttribute('aria-current')).toBe('true');
            expect(activeRow.getAttribute('aria-setsize')).toBe('1000');
            expect(activeRow.getAttribute('aria-posinset')).toBe('951');

            expect(await charMounted.revealByKey('character:char_120.png')).toBe(true);
            expect(mountedRows().length).toBeLessThanOrEqual(60);
            const row120 = document.getElementById('CharID120');
            expect(document.activeElement).toBe(row120);
            expect(row120.getAttribute('aria-posinset')).toBe('121');

            row120.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
            const row0 = document.getElementById('CharID0');
            expect(document.activeElement).toBe(row0);
            expect(row0.tabIndex).toBe(0);
            expect(row0.getAttribute('aria-posinset')).toBe('1');
            expect(mountedRows().length).toBeLessThanOrEqual(60);

            for (let step = 0; step < 65; step++) {
                document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
            }
            const row65 = document.getElementById('CharID65');
            expect(document.activeElement).toBe(row65);
            expect(row65.tabIndex).toBe(0);
            expect(row65.getAttribute('aria-posinset')).toBe('66');
            expect(mountedRows().length).toBeLessThanOrEqual(60);

            row65.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
            const row999 = document.getElementById('CharID999');
            expect(document.activeElement).toBe(row999);
            expect(row999.tabIndex).toBe(0);
            expect(row999.getAttribute('aria-posinset')).toBe('1000');
            expect(mountedRows().length).toBeLessThanOrEqual(60);

            row999.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
            const row998 = document.getElementById('CharID998');
            expect(document.activeElement).toBe(row998);
            expect(row998.tabIndex).toBe(0);
            expect(row998.getAttribute('aria-posinset')).toBe('999');
        });

        test('a folder row is a button and carries no position in a set, while the entity rows keep theirs', async () => {
            setupCharacterListDom();
            const entities = seedCharacters(3);
            const folder = folderStore.createFolder('characters', 'Folder', { expanded: true });
            folderStore.setFolder('characters', ['char_0.png'], folder.id);
            charModel = {
                view: 'characters',
                entities,
                sourceCount: 3,
                hasAnyFilter: false,
                folderOpen: false,
                fullRefresh: false,
                pageLoaded: jest.fn(),
            };
            charMounted = await mountCharacterList(undefined, { render: false });
            jest.spyOn(charMounted.section, 'getClientRects').mockReturnValue([{}]);
            await charRenderer.render(charModel);

            const folderRow = document.querySelector('#rm_print_characters_block > .sb-folder-row');
            expect(folderRow.getAttribute('role')).toBe('button');
            expect(folderRow.hasAttribute('aria-posinset')).toBe(false);
            expect(folderRow.hasAttribute('aria-setsize')).toBe(false);
            const entityRows = [...document.querySelectorAll('#rm_print_characters_block > .character_select')];
            expect(entityRows).toHaveLength(3);
            expect(entityRows.every(row => row.hasAttribute('aria-posinset') && row.getAttribute('aria-setsize') === '4')).toBe(true);
        });

        test('mounts every row that a very tall viewport shows, not only the capped window', async () => {
            setupCharacterListDom();
            const entities = seedCharacters(1000);
            charModel = {
                view: 'characters',
                entities,
                sourceCount: 1000,
                hasAnyFilter: false,
                folderOpen: false,
                fullRefresh: false,
                pageLoaded: jest.fn(),
            };
            charSizes.characters = 1000;
            jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
                return this.hasAttribute?.('data-sb-list-key') ? 56 : 0;
            });
            charMounted = await mountCharacterList(undefined, { render: false });
            jest.spyOn(charMounted.section, 'getClientRects').mockReturnValue([{}]);
            const box = charMounted.section.querySelector('.sb-character-list__box');
            // 8000px of 56px rows: 143 rows are on screen, more than the cap of the usual window.
            Object.defineProperty(box, 'clientHeight', { configurable: true, value: 8000 });
            await charRenderer.render(charModel);

            const mounted = document.querySelectorAll('#rm_print_characters_block > .ds-entity-row').length;
            expect(mounted).toBeGreaterThanOrEqual(Math.ceil(8000 / 56));
            expect(mounted).toBeLessThan(1000);
        });

        test('compact primitive presentation keys avoid JSON.stringify(creatorNotes) and omit empty group subtitles', () => {
            const largeNotes = 'Detailed character lore '.repeat(800);
            const keyA = compactTextKey(largeNotes);
            const keyB = compactTextKey(`${largeNotes}!`);
            expect(keyA.length).toBeLessThan(120);
            expect(keyA).not.toBe(keyB);

            const entry = {
                kind: 'character',
                entity: { id: 1 },
                item: { name: 'Hero', avatar: 'hero.png' },
                data: { chid: 1, name: 'Hero', avatarTitle: 'Avatar', nameTitle: 'Hero' },
                label: 'Hero',
                auxText: 'v1',
                notesText: largeNotes,
                avatarFileText: 'hero.png',
                showAvatar: false,
                favorite: true,
                assistant: false,
                avatarSrc: '/thumb/hero.png',
            };
            const sig1 = entityPresentationSignature(entry, [{ id: 't1', name: 'Action', filter_state: 'SELECTED' }], ['Edit', 'Actions']);
            const sig2 = entityPresentationSignature(entry, [{ id: 't1', name: 'Action', filter_state: 'EXCLUDED' }], ['Edit', 'Actions']);
            expect(sig1).toBe(sig2);

            const emptyGroupRow = createEntityRow({
                key: 'group:empty',
                label: 'Empty Group',
                subtitle: null,
            });
            expect(emptyGroupRow.slots.subtitle).toBeNull();

            // Mutating a character inside the visible 320-char notes preview (same total length) must invalidate the signature.
            const notesA = `${'A'.repeat(150)}X${'B'.repeat(4000)}`;
            const notesB = `${'A'.repeat(150)}Y${'B'.repeat(4000)}`;
            const sigNotesA = entityPresentationSignature({ ...entry, notesText: notesA }, [], ['Edit']);
            const sigNotesB = entityPresentationSignature({ ...entry, notesText: notesB }, [], ['Edit']);
            expect(sigNotesA).not.toBe(sigNotesB);
        });

        test('bypasses 1D row virtualization when Grid View (power_user.charListGrid) is active and restores cleanly on toggle', async () => {
            setupCharacterListDom();
            const entities = seedCharacters(120);
            charSizes.characters = 120;
            charModel = {
                view: 'characters',
                entities,
                sourceCount: 120,
                hasAnyFilter: false,
                folderOpen: false,
                fullRefresh: false,
                pageLoaded: jest.fn(),
            };

            powerUser.charListGrid = true;
            document.body.classList.add('charListGrid');
            charMounted = await mountCharacterList(undefined, { render: false });
            jest.spyOn(charMounted.section, 'getClientRects').mockReturnValue([{}]);
            await charRenderer.render(charModel);

            const block = document.getElementById('rm_print_characters_block');
            expect(block.querySelectorAll(':scope > .ds-entity-row')).toHaveLength(120);
            expect(block.style.paddingTop).toBe('');
            expect(block.style.paddingBottom).toBe('');

            // Switch to List View: virtualization activates and caps mounted rows.
            powerUser.charListGrid = false;
            document.body.classList.remove('charListGrid');
            await settle();
            expect(block.querySelectorAll(':scope > .ds-entity-row').length).toBeLessThanOrEqual(CHARACTER_LIST_MAX_MOUNTED_ROWS);

            // Switch back to Grid View: clears virtual padding and mounts the full grid page.
            powerUser.charListGrid = true;
            document.body.classList.add('charListGrid');
            await settle();
            expect(block.querySelectorAll(':scope > .ds-entity-row')).toHaveLength(120);
            expect(block.style.paddingTop).toBe('');
            expect(block.style.paddingBottom).toBe('');
        });

        test('tracks per-item measured heights without retroactive scroll jumps on heterogeneous Character List rows', async () => {
            setupCharacterListDom();
            const entities = seedCharacters(220);
            charSizes.characters = 220;
            charModel = {
                view: 'characters',
                entities,
                sourceCount: 220,
                hasAnyFilter: false,
                folderOpen: false,
                fullRefresh: false,
                pageLoaded: jest.fn(),
            };

            // Simulate mixed 40px compact rows and 84px tagged character rows.
            const heightForChid = chid => (chid % 2 === 0 ? 40 : 84);
            const offsetHeightSpy = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
                const chidAttr = this.getAttribute?.('chid');
                if (chidAttr !== null && chidAttr !== undefined && chidAttr !== '') {
                    return heightForChid(Number(chidAttr));
                }
                return 0;
            });

            charMounted = await mountCharacterList(undefined, { render: false });
            jest.spyOn(charMounted.section, 'getClientRects').mockReturnValue([{}]);
            const box = charMounted.section.querySelector('.sb-character-list__box');
            const block = document.getElementById('rm_print_characters_block');
            Object.defineProperty(box, 'clientHeight', { configurable: true, value: 480 });
            await charRenderer.render(charModel);

            // Scroll into the measured range so start > 0 with alternating 40px and 84px preceding rows.
            box.scrollTop = 1200;
            box.dispatchEvent(new Event('scroll'));

            const firstRow = block.querySelector(':scope > .ds-entity-row');
            const firstId = Number(firstRow.getAttribute('chid'));
            expect(firstId).toBeGreaterThan(0);
            let expectedPaddingTop = 0;
            for (let i = 0; i < firstId; i++) expectedPaddingTop += heightForChid(i);
            expect(block.style.paddingTop).toBe(`${expectedPaddingTop}px`);

            offsetHeightSpy.mockRestore();
        });

        test('prunes measuredHeights for removed rows while retaining filtered live rows', async () => {
            setupCharacterListDom();
            const entities = seedCharacters(120);
            charSizes.characters = 120;
            charModel = {
                view: 'characters',
                entities,
                sourceCount: 120,
                hasAnyFilter: false,
                folderOpen: false,
                fullRefresh: false,
                pageLoaded: jest.fn(),
            };

            const MEASURED_ROW_HEIGHT = 84;
            const DEFAULT_ROW_HEIGHT = 56;
            const offsetHeightSpy = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
                const chidAttr = this.getAttribute?.('chid');
                if (chidAttr !== null && chidAttr !== undefined && chidAttr !== '') {
                    return MEASURED_ROW_HEIGHT;
                }
                return 0;
            });

            charMounted = await mountCharacterList(undefined, { render: false });
            jest.spyOn(charMounted.section, 'getClientRects').mockReturnValue([{}]);
            const box = charMounted.section.querySelector('.sb-character-list__box');
            const block = document.getElementById('rm_print_characters_block');
            Object.defineProperty(box, 'clientHeight', { configurable: true, value: 480 });
            await charRenderer.render(charModel);

            await charRenderer.render({
                ...charModel,
                entities: entities.slice(1),
                hasAnyFilter: true,
            });
            await charRenderer.render(charModel);
            box.scrollTop = 1800;
            box.dispatchEvent(new Event('scroll'));
            const firstIdAfterFilter = Number(block.querySelector(':scope > .ds-entity-row').getAttribute('chid'));
            expect(firstIdAfterFilter).toBeGreaterThan(0);
            expect(block.style.paddingTop).toBe(`${firstIdAfterFilter * MEASURED_ROW_HEIGHT}px`);

            const removed = charLibrary.shift();
            await charRenderer.render({
                ...charModel,
                entities: entities.slice(1),
                sourceCount: 119,
            });
            charLibrary.unshift(removed);
            await charRenderer.render(charModel);
            box.scrollTop = 1800;
            box.dispatchEvent(new Event('scroll'));
            const firstIdAfterDelete = Number(block.querySelector(':scope > .ds-entity-row').getAttribute('chid'));
            expect(firstIdAfterDelete).toBeGreaterThan(0);
            expect(block.style.paddingTop).toBe(`${DEFAULT_ROW_HEIGHT + (firstIdAfterDelete - 1) * MEASURED_ROW_HEIGHT}px`);

            offsetHeightSpy.mockRestore();
        });

        test('Shift-click range selection spans virtualized boundaries using getRangeKeys when anchor row is unmounted', () => {
            const root = document.createElement('div');
            const header = document.createElement('header');
            const list = document.createElement('div');
            const actionBar = document.createElement('div');
            root.append(header, list, actionBar);
            document.body.append(root);
            const allOrderedKeys = ['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6'];

            const makeRow = key => {
                const row = document.createElement('div');
                row.className = 'ds-entity-row';
                row.dataset.sbListKey = key;
                return row;
            };

            // Mount only window [k0, k1, k2] initially.
            const row0 = makeRow('k0');
            const row1 = makeRow('k1');
            const row2 = makeRow('k2');
            list.append(row0, row1, row2);

            const mode = createSelectionMode({
                root,
                list,
                header,
                actionBar,
                rowSelector: '.ds-entity-row',
                getKey: row => row.dataset.sbListKey,
                getRangeKeys: () => allOrderedKeys,
                onChange: jest.fn(),
            });
            mode.enter();

            // Click k1 to set anchor.
            row1.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            expect([...mode.selectedKeys]).toEqual(['k1']);

            // Virtualize forward: unmount [k0..k2] and mount [k4..k6].
            const row4 = makeRow('k4');
            const row5 = makeRow('k5');
            const row6 = makeRow('k6');
            list.replaceChildren(row4, row5, row6);

            // Shift-click k5 even though anchor k1 is no longer in the DOM.
            row5.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
            expect([...mode.selectedKeys].sort()).toEqual(['k1', 'k2', 'k3', 'k4', 'k5']);
            mode.destroy();
        });

        describe('Shift-click range selection follows the rows on screen', () => {
            const placeInFolder = (name, expanded, ids) => {
                const folder = folderStore.createFolder('characters', name, { expanded });
                folderStore.setFolder('characters', ids.map(id => `char_${id}.png`), folder.id);
                return folder;
            };

            async function mountModel(entities, { hasAnyFilter = false } = {}) {
                charModel = {
                    view: 'characters',
                    entities,
                    sourceCount: entities.length,
                    hasAnyFilter,
                    folderOpen: false,
                    fullRefresh: false,
                    pageLoaded: jest.fn(),
                };
                charMounted = await mountCharacterList(undefined, { render: false });
                jest.spyOn(charMounted.section, 'getClientRects').mockReturnValue([{}]);
                await charRenderer.render(charModel);
            }

            const rowOf = id => document.getElementById(`CharID${id}`);
            const displayedIds = () => [...document.querySelectorAll('#rm_print_characters_block > .character_select')]
                .map(row => Number(row.getAttribute('chid')));

            /** Starts selection at a row the way a pointer does: the secondary click opens the row's menu, and its Select item starts it. */
            const startSelectionAt = row => {
                openActionMenu.mockClear();
                row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
                openActionMenu.mock.calls.at(-1)[0].sections.flatMap(section => section.items).find(item => item.label === 'Select').onSelect();
            };

            /** Starts selecting at one row, Shift-clicks another and runs a bulk action; returns the ids the action received. */
            async function shiftSelect(anchorId, targetId = anchorId) {
                startSelectionAt(rowOf(anchorId));
                rowOf(targetId).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
                document.querySelector('[data-action-id="favorite"]').click();
                await settle();
                expect(characterGroupOverlay.runBulkAction).toHaveBeenCalledTimes(1);
                const [action, ids] = characterGroupOverlay.runBulkAction.mock.calls[0];
                expect(action).toBe('favorite');
                return [...ids].sort((a, b) => a - b);
            }

            test.each([
                ['a row above the folder section', 0, 6, [0, 2, 4, 6]],
                ['an open folder row down to an unfiled row, past the collapsed folder', 5, 2, [0, 2, 5, 9]],
                ['the same range, from the other end', 2, 5, [0, 2, 5, 9]],
            ])('selects only the displayed rows between the two clicks: %s', async (_name, anchorId, targetId, expected) => {
                setupCharacterListDom();
                const entities = seedCharacters(12);
                placeInFolder('Open', true, [1, 5, 9]);
                placeInFolder('Collapsed', false, [3, 7]);
                await mountModel(entities);

                // Folders come first, then the unfiled rows; the members of the collapsed folder are not on screen.
                expect(displayedIds()).toEqual([1, 5, 9, 0, 2, 4, 6, 8, 10, 11]);
                expect(await shiftSelect(anchorId, targetId)).toEqual(expected);
            });

            test('with a filter active, a folder the filter opens is part of the range in its displayed order', async () => {
                setupCharacterListDom();
                const entities = seedCharacters(12);
                placeInFolder('Open', true, [1, 5, 9]);
                placeInFolder('Collapsed', false, [3, 7]);
                const matches = entities.filter(entity => [0, 1, 3, 4, 5, 7, 8].includes(entity.id));
                await mountModel(matches, { hasAnyFilter: true });

                expect(displayedIds()).toEqual([1, 5, 3, 7, 0, 4, 8]);
                expect(await shiftSelect(5, 4)).toEqual([0, 3, 4, 5, 7]);
            });

            test('across a virtualized list the range spans the rows that are not mounted and skips the collapsed folder', async () => {
                setupCharacterListDom();
                const entities = seedCharacters(120);
                charSizes.characters = 200;
                placeInFolder('Open', true, Array.from({ length: 10 }, (_, index) => 90 + index));
                placeInFolder('Collapsed', false, Array.from({ length: 10 }, (_, index) => 40 + index));
                jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
                    return this.hasAttribute?.('data-sb-list-key') ? 56 : 0;
                });
                await mountModel(entities);
                const box = charMounted.section.querySelector('.sb-character-list__box');
                Object.defineProperty(box, 'clientHeight', { configurable: true, value: 480 });
                await charRenderer.render(charModel);
                expect(rowOf(90)).not.toBeNull();

                startSelectionAt(rowOf(90));
                box.scrollTop = 1e6;
                box.dispatchEvent(new Event('scroll'));
                expect(rowOf(90)).toBeNull();
                expect(rowOf(119)).not.toBeNull();

                rowOf(119).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
                document.querySelector('[data-action-id="favorite"]').click();
                await settle();
                const ids = [...characterGroupOverlay.runBulkAction.mock.calls[0][1]].sort((a, b) => a - b);

                const expected = [
                    ...Array.from({ length: 40 }, (_, index) => index),
                    ...Array.from({ length: 70 }, (_, index) => 50 + index),
                ];
                expect(ids).toEqual(expected);
            });
        });

        test('pre-indexed group membership Map resolves 200 groups x 10 members across 1,000 characters in O(G*M + C) without calling O(G*M*C) getGroupRowData', async () => {
            setupCharacterListDom();
            seedCharacters(1000);
            // Add an intentional name/avatar collision case to verify Array.prototype.find precedence parity.
            charLibrary[5].name = 'char_900.png';

            const index = buildGroupMemberIndex(charLibrary);
            expect(index.findMember('char_900.png')).toBe(charLibrary[5]);
            expect(index.findByAvatar('char_900.png')).toBe(charLibrary[900]);

            // A lookup that scanned the library would read the name and the avatar of every character for each member.
            let characterFieldReads = 0;
            for (const character of charLibrary) {
                for (const key of ['name', 'avatar']) {
                    let value = character[key];
                    Object.defineProperty(character, key, {
                        configurable: true,
                        enumerable: true,
                        get() {
                            characterFieldReads++;
                            return value;
                        },
                        set(next) {
                            value = next;
                        },
                    });
                }
            }

            groupLibrary.length = 0;
            const groupEntities = [];
            for (let g = 0; g < 200; g++) {
                const members = Array.from({ length: 10 }, (_, m) => `char_${(g * 7 + m * 97) % 1000}.png`);
                const group = {
                    id: `group-${g}`,
                    name: `Group ${g}`,
                    members,
                    fav: g % 2 === 0,
                    avatar_url: '',
                };
                groupLibrary.push(group);
                groupEntities.push({ type: 'group', id: group.id, item: group });
            }
            activeSelectedGroup = 'group-180';
            charSizes.groups = 200;
            charModel = {
                view: 'groups',
                entities: groupEntities,
                sourceCount: 200,
                hasAnyFilter: false,
                folderOpen: false,
                fullRefresh: false,
                pageLoaded: jest.fn(),
            };

            getGroupRowDataSpy.mockClear();
            const idx = buildGroupMemberIndex(charLibrary);
            characterFieldReads = 0;
            const resolvedAll = groupLibrary.map(group => resolveGroupRowData(group, idx, activeSelectedGroup));

            // 200 groups x 10 members, with room for the few fields that a row reads per member: far below the 2 x 1,000 x 2,000 of a scan.
            expect(characterFieldReads).toBeLessThan(200 * 10 * 20);
            expect(resolvedAll[0].memberCount).toBe(10);
            expect(resolvedAll[0].avatarInfo.memberAvatars).toHaveLength(4);
            expect(resolvedAll[180].active).toBe(true);
            expect(resolvedAll[0].active).toBe(false);

            groupLibrary[180].active = true;
            charMounted = await mountCharacterList(undefined, { render: false });
            jest.spyOn(charMounted.section, 'getClientRects').mockReturnValue([{}]);
            await charMounted.revealActiveEntity();

            expect(getGroupRowDataSpy).not.toHaveBeenCalled();
            const mountedGroupRows = document.querySelectorAll('#rm_print_characters_block > .ds-entity-row');
            expect(mountedGroupRows.length).toBeLessThanOrEqual(60);
            const activeGroupRow = document.querySelector('[data-grid="group-180"]');
            expect(activeGroupRow).not.toBeNull();
            expect(activeGroupRow.getAttribute('aria-current')).toBe('true');
        });
    });

    describe('Entity Row limitTagChips Leak Elimination & Cached Width Fitting', () => {
        test('releases disconnected tag strips with zero retained strip count and performs zero probe allocations or layout reads on repeat resizes', () => {
            let resizeCallback = null;
            const observed = new Set();
            const observe = jest.fn(el => observed.add(el));
            const unobserve = jest.fn(el => observed.delete(el));
            globalThis.ResizeObserver = jest.fn(function (cb) {
                resizeCallback = cb;
                this.observe = observe;
                this.unobserve = unobserve;
                this.disconnect = () => observed.clear();
            });

            const chipRectSpy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
                const width = this.classList.contains('sb-tag-overflow--measure') ? 28 : 42;
                return { width, height: 24, top: 0, left: 0, right: width, bottom: 24 };
            });

            const rowsCreated = [];
            for (let i = 0; i < 100; i++) {
                const { row, slots } = createEntityRow({ key: `character:${i}.png`, label: `Char ${i}`, tags: true });
                slots.tags.style.columnGap = '6px';
                for (const tagName of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']) {
                    const chip = document.createElement('span');
                    chip.className = 'tag';
                    chip.textContent = tagName;
                    slots.tags.append(chip);
                }
                document.body.append(row);
                limitTagChips(slots.tags);
                rowsCreated.push({ row, tags: slots.tags });
            }

            expect(getObservedTagStripCount()).toBe(100);

            resizeCallback(rowsCreated.map(({ tags }) => ({ target: tags, contentRect: { width: 140 } })));
            const initialReads = chipRectSpy.mock.calls.length;
            expect(initialReads).toBeLessThanOrEqual(302);

            chipRectSpy.mockClear();
            const createElementSpy = jest.spyOn(document, 'createElement');
            resizeCallback(rowsCreated.map(({ tags }) => ({ target: tags, contentRect: { width: 95 } })));
            expect(chipRectSpy).not.toHaveBeenCalled();
            expect(createElementSpy).not.toHaveBeenCalled();
            expect(rowsCreated[0].tags.querySelector('.sb-tag-overflow').textContent).toBe('+4');
            createElementSpy.mockRestore();

            for (let i = 0; i < 60; i++) {
                releaseTagChips(rowsCreated[i].row);
                rowsCreated[i].row.remove();
            }
            for (let i = 60; i < 100; i++) {
                rowsCreated[i].row.remove();
            }
            expect(getObservedTagStripCount()).toBe(0);
            expect(observed.size).toBe(0);
        });

        test('keys overflowWidthCache and chip measurements by typography and compact mode so theme/density changes never use stale widths', () => {
            let resizeCallback = null;
            globalThis.ResizeObserver = jest.fn(function (cb) {
                resizeCallback = cb;
                this.observe = jest.fn();
                this.unobserve = jest.fn();
                this.disconnect = jest.fn();
            });

            const chipRectSpy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
                const isCompact = document.body.classList.contains('sb-compact-mode');
                const width = this.classList.contains('sb-tag-overflow--measure')
                    ? (isCompact ? 18 : 34)
                    : (isCompact ? 30 : 48);
                return { width, height: 24, top: 0, left: 0, right: width, bottom: 24 };
            });

            const { row, slots } = createEntityRow({ key: 'character:density.png', label: 'Density', tags: true });
            slots.tags.style.columnGap = '6px';
            for (const tagName of ['One', 'Two', 'Three', 'Four', 'Five']) {
                const chip = document.createElement('span');
                chip.className = 'tag';
                chip.textContent = tagName;
                slots.tags.append(chip);
            }
            document.body.append(row);
            limitTagChips(slots.tags);

            // Standard density (chip 48 + gap 6 + overflow 34 = 88px -> 1 chip fits at width 110px).
            resizeCallback([{ target: slots.tags, contentRect: { width: 110 } }]);
            expect(slots.tags.querySelector('.sb-tag-overflow').textContent).toBe('+4');

            // Toggle compact density (2 chips * 30 + 2 * 6 + overflow 18 = 90px <= 110px -> 2 chips fit!).
            chipRectSpy.mockClear();
            document.body.classList.add('sb-compact-mode');
            resizeCallback([{ target: slots.tags, contentRect: { width: 110 } }]);
            expect(chipRectSpy).toHaveBeenCalled();
            expect(slots.tags.querySelector('.sb-tag-overflow').textContent).toBe('+3');

            releaseTagChips(row);
            row.remove();
        });
    });

    describe('Background Gallery O(1) Map Lookup, Keyed Reconciliation & Lazy Folder Thumbnails', () => {
        function setupBackgroundGalleryDom() {
            document.body.innerHTML = `<div id="Backgrounds">
                <div id="bg-header-fixed"><div class="bg-header-row-2"><input id="bg-filter"><select id="bg-sort"><option value="az">A-Z</option><option value="za">Z-A</option></select></div></div>
                <button id="auto_background"></button>
                <div id="bg_tabs">
                    <div class="heading-controls"><button id="add_background_button_top"><span>Add</span></button><input id="add_bg_button"><button id="bg-scroll-top"></button></div>
                    <div class="bg_tab_panel" id="bg_global_tab"><div id="bg_menu_content"></div></div>
                </div>
            </div>`;
        }

        test('indexes 1,000 backgrounds in a Map without Array.find, batches via DocumentFragment, preserves DOM nodes across re-renders, and sets lazy/async on Folder Manager avatars', async () => {
            setupBackgroundGalleryDom();
            const rawImages = Array.from({ length: 1000 }, (_, i) => ({
                filename: `bg_${String(i).padStart(4, '0')}.jpg`,
                isAnimated: i % 20 === 0,
                mediaType: 'image',
            }));
            // Trap any accidental O(N^2) Array.prototype.find on the images list.
            bgImages = new Proxy(rawImages, {
                get(target, prop, receiver) {
                    if (prop === 'find') {
                        throw new Error('Unexpected linear Array.prototype.find() on background images');
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });
            bgImageMap = buildBackgroundImageMap(rawImages);
            const mapGetSpy = jest.spyOn(bgImageMap, 'get');
            bgFolderIndex = { folders: [], imageFolderMap: {} };
            createThumbnailMock.mockClear();

            const fragmentSpy = jest.spyOn(document, 'createDocumentFragment');
            await initBackgroundGallery();

            // getActiveImageMap must reuse hook maps built by buildBackgroundImageMap (size 2*N) without rebuilding.
            expect(mapGetSpy).toHaveBeenCalled();
            const container = document.getElementById('bg_menu_content');
            expect(container.querySelectorAll('.bg_example')).toHaveLength(1000);
            expect(createThumbnailMock).toHaveBeenCalledTimes(1000);
            expect(fragmentSpy).toHaveBeenCalled();
            // Each image costs a constant number of Map lookups, so the cost of the first render stays linear in the image count.
            expect(mapGetSpy.mock.calls.length).toBeLessThanOrEqual(3 * rawImages.length);

            const sampleCellBefore = container.querySelector('.bg_example[bgfile="bg_0500.jpg"]');
            expect(sampleCellBefore).not.toBeNull();

            createThumbnailMock.mockClear();
            bgGalleryHost.setQuery('bg_050');
            await settle();
            expect(container.querySelectorAll('.bg_example')).toHaveLength(10);
            expect(container.querySelector('.bg_example[bgfile="bg_0500.jpg"]')).toBe(sampleCellBefore);
            expect(createThumbnailMock).not.toHaveBeenCalled();

            const grid = document.createElement('div');
            const cache = new Map();
            const subset = ['bg_0001.jpg', 'bg_0002.jpg', 'bg_0003.jpg'];
            reconcileBackgroundGrid(grid, subset, {
                cache,
                imageMap: bgImageMap,
                createCell: file => createThumbnailMock({ filename: file }),
            });
            const [firstNode, secondNode, thirdNode] = [...grid.children];
            createThumbnailMock.mockClear();
            reconcileBackgroundGrid(grid, [...subset].reverse(), {
                cache,
                imageMap: bgImageMap,
                createCell: file => createThumbnailMock({ filename: file }),
            });
            expect([...grid.children]).toEqual([thirdNode, secondNode, firstNode]);
            expect(createThumbnailMock).not.toHaveBeenCalled();

            const adapter = createBackgroundFolderAdapter();
            const avatar = adapter.getAvatar('bg_0001.jpg');
            expect(avatar.tagName).toBe('IMG');
            expect(avatar.getAttribute('loading')).toBe('lazy');
            expect(avatar.getAttribute('decoding')).toBe('async');
        });

        test('a grid that another renderer filled first shows each background once', () => {
            const makeCell = file => {
                const cell = document.createElement('div');
                cell.className = 'bg_example';
                cell.setAttribute('bgfile', file);
                return cell;
            };
            const grid = document.createElement('div');
            // backgrounds.js draws the flat list into the same container before the gallery loads, with a cache of its own.
            grid.append(makeCell('a.png'), makeCell('b.png'), makeCell('c.png'));
            const earlier = [...grid.children];

            reconcileBackgroundGrid(grid, ['a.png', 'b.png'], { cache: new Map(), createCell: makeCell });

            expect([...grid.children].map(cell => cell.getAttribute('bgfile'))).toEqual(['a.png', 'b.png']);
            expect([...grid.children].some(cell => earlier.includes(cell))).toBe(false);
        });

        test('recomputes --sb-bg-grid-inset after the deferred gallery stylesheet finishes loading', async () => {
            setupBackgroundGalleryDom();
            let stylesLoaded = false;
            const resolvers = [];
            globalThis.SillyBunnyAssets = {
                loadStylesheetAsync: jest.fn(() => new Promise(resolve => {
                    resolvers.push(resolve);
                })),
            };
            const panel = document.getElementById('bg_global_tab');
            const grid = document.getElementById('bg_menu_content');
            const tabs = document.getElementById('bg_tabs');
            panel.getClientRects = () => [{ width: 1000, height: 600 }];
            panel.getBoundingClientRect = () => ({ left: 0, right: 1322.81, top: 0, bottom: 600, width: 1322.81, height: 600 });
            grid.getBoundingClientRect = () => ({
                left: 0,
                right: stylesLoaded ? 1321.81 : 1322.81,
                top: 0,
                bottom: 600,
                width: stylesLoaded ? 1321.81 : 1322.81,
                height: 600,
            });
            bgImages = [];
            bgImageMap = buildBackgroundImageMap(bgImages);
            bgFolderIndex = { folders: [], imageFolderMap: {} };

            const initPromise = initBackgroundGallery();
            expect(tabs.style.getPropertyValue('--sb-bg-grid-inset')).toBe('0px');

            stylesLoaded = true;
            for (const resolve of resolvers) resolve();
            await initPromise;
            expect(tabs.style.getPropertyValue('--sb-bg-grid-inset')).toBe('1px');
        });
    });
});
