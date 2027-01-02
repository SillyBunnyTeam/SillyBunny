/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const stored = new Map();
const accountStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
const { followNotificationStore, raiseNotice, withdrawNotice, withdrawNotices } = await import('../../../public/scripts/sillybunny-request-errors.js');
const reloadSafely = jest.fn(async () => false);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-safe-reload.js', () => ({ reloadSafely }));
const { raiseReloadNotice, reportFailedExtensions } = await import('../../../public/scripts/extension-load-errors.js');

let toastr;

beforeEach(() => {
    stored.clear();
    toastr = globalThis.toastr = createToastrRecorder();
    withdrawNotices(() => true);
    followNotificationStore(toastr.store);
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('extensions that are switched on and did not load', () => {
    test('are named once, with a button that opens their list, and not again at the next start', () => {
        const showDetails = jest.fn();
        reportFailedExtensions([], showDetails, accountStorage);
        expect(toastr.live).toEqual([]);

        expect(stored.size).toBe(0);

        reportFailedExtensions(['Objective', 'Dice'], showDetails, accountStorage);
        reportFailedExtensions(['Objective', 'Dice'], showDetails, accountStorage);
        expect(toastr.lines()).toEqual(['warning | 2 extensions could not be loaded | Objective, Dice']);
        toastr.press(toastr.live[0]);
        expect(showDetails).toHaveBeenCalledTimes(1);

        reportFailedExtensions(['Objective', 'Dice'], showDetails, accountStorage);
        expect(toastr.live).toEqual([]);
    });

    test('are brought up to date when some of them load later in the same start, and go when all do', () => {
        reportFailedExtensions(['Objective', 'Dice'], () => {}, accountStorage);
        reportFailedExtensions(['Dice'], () => {}, accountStorage);
        expect(toastr.lines()).toEqual(['warning | 1 extension could not be loaded | Dice']);
        reportFailedExtensions([], () => {}, accountStorage);
        expect(toastr.live).toEqual([]);
    });

    test.each(['{broken', '"Dice"', 'null'])('are named also when the stored list cannot be read (%s)', (value) => {
        stored.set('sillybunny_failed_extensions_reported', value);
        reportFailedExtensions(['Dice'], () => {}, accountStorage);
        expect(toastr.live).toHaveLength(1);
    });

    test('have a singular', () => {
        reportFailedExtensions(['Dice'], () => {}, accountStorage);
        expect(toastr.lines()).toEqual(['warning | 1 extension could not be loaded | Dice']);
    });

    test('are named again when another one fails', () => {
        reportFailedExtensions(['Dice', 'Objective'], () => {}, accountStorage);
        reportFailedExtensions(['Dice', 'Objective', 'Live2D'], () => {}, accountStorage);
        expect(toastr.lines()).toEqual(['warning | 3 extensions could not be loaded | Dice, Objective, Live2D']);
    });
});

describe('an update of extensions', () => {
    const showExtensionsDetails = jest.fn();
    let fetch;

    function load(names, globals = {}) {
        const context = vm.createContext({
            AbortSignal, console, fetch: (...args) => fetch(...args), raiseNotice, raiseReloadNotice, t: createI18nMock().t, toastr, withdrawNotice,
            callExtensionHook: async () => {},
            getExtensionType: () => 'local',
            getRequestHeaders: () => ({}),
            showExtensionsDetails,
            ...globals,
        });
        loadDeclarations(context, 'scripts/extensions.js', names);
        return context;
    }

    const answer = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 500, statusText: 'failure', json: async () => body, text: async () => body });

    test('that worked offers a reload, one entry for each extension', async () => {
        const { updateExtension } = load(['updateExtension']);
        fetch = answer({ isUpToDate: true });
        await updateExtension('/Dice', true);
        expect(toastr.live).toEqual([]);

        fetch = answer({ isUpToDate: false, shortCommitHash: 'abc1234' });
        await updateExtension('/Dice', true);
        await updateExtension('/Dice', true);
        await updateExtension('/Objective', true);
        expect(toastr.lines()).toEqual([
            'success | Extension Dice updated to abc1234 | Reload the page to apply pending extension updates',
            'success | Extension Objective updated to abc1234 | Reload the page to apply pending extension updates',
        ]);
        toastr.press(toastr.live[0]);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(reloadSafely).toHaveBeenCalledTimes(1);
        expect(toastr.live).toHaveLength(2); // The user stayed, so the offer stays too.
    });

    test('that got no answer says so once when the user started it, and not at an automatic one', async () => {
        const { updateExtension } = load(['updateExtension']);
        fetch = async () => { throw new TypeError('Failed to fetch'); };
        await updateExtension('/Dice', true);
        expect(toastr.live).toEqual([]);

        await updateExtension('/Dice', false);
        await updateExtension('/Dice', false);
        expect(toastr.lines()).toEqual(['error | Extension update failed | Check the server connection, then update “Dice” again']);

        fetch = answer({ isUpToDate: true });
        await updateExtension('/Dice', false);
        expect(toastr.lines()).toEqual(['success |  | Extension is already up to date']);
    });

    test('that is available names the extensions, and a click opens their list', async () => {
        const { checkForExtensionUpdates } = load(['checkForExtensionUpdates'], {
            accountStorage,
            enqueueVersionCheck: check => check(),
            extension_settings: { notifyUpdates: true },
            getExtensionVersion: async name => ({ isUpToDate: name !== '/Dice' }),
            isAdmin: () => true,
            isExtensionDisabled: () => false,
            isExternalExtension: () => true,
            manifests: { 'third-party/Dice': { display_name: 'Dice', auto_update: true }, 'third-party/Objective': { display_name: 'Objective', auto_update: true } },
        });
        await checkForExtensionUpdates(true);
        await checkForExtensionUpdates(true);
        expect(toastr.lines()).toEqual(['info | Extension updates are currently available | • Dice']);
        toastr.live[0].options.onclick();
        expect(showExtensionsDetails).toHaveBeenCalled();
    });
});

test('an extension that switched to another branch offers a reload', async () => {
    const context = vm.createContext({
        console, raiseNotice, raiseReloadNotice, t: createI18nMock().t, toastr, withdrawNotice,
        fetch: async () => ({ ok: true }), getRequestHeaders: () => ({}), loadExtensionSettings: async () => {}, showExtensionsDetails: () => {},
    });
    loadDeclarations(context, 'scripts/extensions.js', ['switchExtensionBranch']);
    await context.switchExtensionBranch('/Dice', false, 'beta');
    expect(toastr.lines()).toEqual(['success | Extension Dice switched to beta | Reload the page to apply pending extension updates']);
});
