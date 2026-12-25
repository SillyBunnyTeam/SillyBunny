/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom unit regressions. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalIntersectionObserver = globalThis.IntersectionObserver;
const OriginalMutationObserver = globalThis.MutationObserver;
const OriginalMatchMedia = window.matchMedia;
const OriginalRAF = window.requestAnimationFrame;
const OriginalCancelRAF = window.cancelAnimationFrame;

let translateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);

await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
    t: (strings, ...values) => translateTag(strings, ...values),
    translate: value => value,
}));

function installMutationObserverTracker() {
    const records = [];
    globalThis.MutationObserver = class TrackingMutationObserver extends OriginalMutationObserver {
        constructor(callback) {
            super(callback);
            this._record = { targets: [], disconnected: false };
            records.push(this._record);
        }

        observe(target, options) {
            this._record.targets.push(target);
            this._record.disconnected = false;
            return super.observe(target, options);
        }

        disconnect() {
            this._record.disconnected = true;
            return super.disconnect();
        }
    };
    return records;
}

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    translateTag = (strings, ...values) => String.raw({ raw: strings }, ...values);
    document.body.replaceChildren();
    document.head.replaceChildren();
    document.body.className = '';
    globalThis.ResizeObserver = OriginalResizeObserver;
    globalThis.IntersectionObserver = OriginalIntersectionObserver;
    globalThis.MutationObserver = OriginalMutationObserver;
    window.matchMedia = OriginalMatchMedia;
    window.requestAnimationFrame = OriginalRAF;
    window.cancelAnimationFrame = OriginalCancelRAF;
    delete window.toastr;
    delete globalThis.toastr;
});

describe('connection-manager: sillybunny-dialogs and profile-dirty-state fixes', () => {
    test('sillybunny-dialogs disposes folderRow observer on close while keeping select in root, and reads relocated folder delete tooltip', async () => {
        const observerRecords = installMutationObserverTracker();
        const { adaptProfileFolders, profileDialogOptions } = await import('../../../public/scripts/extensions/connection-manager/sillybunny-dialogs.js');

        const editRoot = document.createElement('div');
        editRoot.innerHTML = '<h3>Folder:</h3><select id="profile_folder_select"><option value="f1" selected>Work</option></select><h3 data-i18n="Included settings:">Included settings:</h3><label class="checkbox_label"><input type="checkbox" value="api" checked><span>API</span></label><h3 data-i18n="Profile name:">Profile name:</h3>';
        document.body.append(editRoot);
        const select = editRoot.querySelector('#profile_folder_select');
        const options = profileDialogOptions(editRoot, { edit: true });

        const selectObservers = observerRecords.filter(rec => rec.targets.includes(select));
        expect(selectObservers).toHaveLength(1);
        expect(selectObservers[0].disconnected).toBe(false);

        options.onClose();
        expect(selectObservers[0].disconnected).toBe(true);
        expect(editRoot.contains(select)).toBe(true);
        expect(select.value).toBe('f1');

        const folderRoot = document.createElement('div');
        folderRoot.innerHTML = `
            <div class="folder-item" data-folder-id="f1">
                <input class="folder-name-input" value="Work">
                <span class="folder-profile-count">(1)</span>
                <i class="folder-delete-btn" data-sttt--title="Delete Folder"></i>
            </div>
            <input id="new_profile_folder_name">
            <button id="add_new_folder">Add</button>
            <small>Note</small>`;
        document.body.append(folderRoot);
        adaptProfileFolders(folderRoot);
        expect(folderRoot.querySelector('.folder-delete-btn').getAttribute('aria-label')).toBe('Delete Folder');
    });

    test('profile-dirty-state preserves carriedEdits when an unrelated profile is deleted', async () => {
        jest.resetModules();
        const handlers = new Map();
        const settings = {
            connectionManager: {
                selectedProfile: 'p1',
                profiles: [
                    { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o' },
                    { id: 'p2', name: 'Two', mode: 'tc', api: 'ooba', model: 'm' },
                ],
            },
        };
        let liveApi = 'openai';
        await jest.unstable_mockModule(pub('scripts/events.js'), () => ({
            eventSource: {
                on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
                removeListener: (name, fn) => handlers.set(name, (handlers.get(name) ?? []).filter(x => x !== fn)),
            },
            event_types: {
                CONNECTION_PROFILE_UPDATED: 'updated',
                CONNECTION_PROFILE_LOADED: 'loaded',
                CONNECTION_PROFILE_DELETED: 'deleted',
            },
        }));
        await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/leave-dialog.js'), () => ({ askLeaveEditor: jest.fn() }));

        const dirty = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-state.js');
        dirty.registerProfileDirtySource({
            readNext: async profile => ({ ...profile, model: 'gpt-5' }),
            readNextInMode: async profile => ({ ...profile }),
            isApplying: () => false,
            getApplySequence: () => 1,
            getMainApi: () => liveApi,
            resolveMainApi: api => (api === 'openai' ? 'openai' : 'textgenerationwebui'),
            saveSelected: async () => true,
            tables: { ccCommands: ['api', 'model'], tcCommands: ['api', 'model'], allowEmpty: [], resolveServiceTier: () => undefined },
        });

        await dirty.captureProfileEdits('text');
        liveApi = 'textgenerationwebui';
        expect(dirty.getCarriedProfileEdits('p1')).not.toBeNull();

        for (const fn of handlers.get('deleted') ?? []) fn({ id: 'p2' });
        expect(dirty.getCarriedProfileEdits('p1')).not.toBeNull();

        for (const fn of handlers.get('deleted') ?? []) fn({ id: 'p1' });
        expect(dirty.getCarriedProfileEdits('p1')).toBeNull();
    });
});
