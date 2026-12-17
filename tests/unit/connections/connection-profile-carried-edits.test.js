/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const TABLES = {
    ccCommands: ['api', 'preset', 'api-url', 'model', 'service-tier', 'proxy', 'stop-strings', 'start-reply-with', 'reasoning-effort'],
    tcCommands: ['api', 'preset', 'api-url', 'model', 'service-tier', 'context', 'stop-strings', 'start-reply-with'],
    allowEmpty: ['stop-strings', 'start-reply-with'],
    resolveServiceTier: () => undefined,
};

const MAIN_APIS = { openai: 'openai', claude: 'openai', ooba: 'textgenerationwebui', kobold: 'kobold', novel: 'novel' };
const EVENTS = { UPDATED: 'updated', LOADED: 'loaded', DELETED: 'deleted' };

let controller;
let settings;
let source;
let handlers;
let applying;
let sequence;
let ask;
let liveApi;
// What the full read (Update's) and the read in the profile's own mode give, per call.
let fullRead;
let ownModeRead;

const clean = profile => ({ ...profile });
// The edits A has on its own Backend Type: a live-API setting and two that read a settings object directly.
const carriedOnOwnBackend = profile => ({ ...profile, model: 'gpt-5', 'reasoning-effort': 'high', 'start-reply-with': 'Sure' });

function listenerCount() {
    return [...handlers.values()].reduce((sum, list) => sum + list.length, 0);
}

function emit(name, ...args) {
    for (const handler of handlers.get(name) ?? []) handler(...args);
}

beforeEach(async () => {
    jest.resetModules();
    settings = {
        connectionManager: {
            selectedProfile: 'p1',
            profiles: [
                { id: 'p1', name: 'One', mode: 'cc', api: 'openai', model: 'gpt-4o', 'reasoning-effort': 'low', 'start-reply-with': '', fav: false },
                { id: 'p2', name: 'Two', mode: 'tc', api: 'ooba', model: 'm' },
            ],
        },
    };
    handlers = new Map();
    applying = false;
    sequence = 0;
    fullRead = clean;
    ownModeRead = clean;
    ask = jest.fn(async () => 'cancel');
    liveApi = 'openai';
    source = {
        readNext: jest.fn(async profile => fullRead({ ...profile })),
        readNextInMode: jest.fn(async (profile, _mode) => ownModeRead({ ...profile })),
        isApplying: jest.fn(() => applying),
        getApplySequence: jest.fn(() => sequence),
        getMainApi: jest.fn(() => liveApi),
        resolveMainApi: jest.fn(api => MAIN_APIS[api]),
        saveSelected: jest.fn(async () => {}),
        tables: TABLES,
    };

    await jest.unstable_mockModule(pub('scripts/events.js'), () => ({
        eventSource: {
            on: jest.fn((name, handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler])),
            removeListener: jest.fn((name, handler) => handlers.set(name, (handlers.get(name) ?? []).filter(known => known !== handler))),
        },
        event_types: {
            CONNECTION_PROFILE_UPDATED: EVENTS.UPDATED,
            CONNECTION_PROFILE_LOADED: EVENTS.LOADED,
            CONNECTION_PROFILE_DELETED: EVENTS.DELETED,
        },
    }));
    await jest.unstable_mockModule(pub('scripts/extensions.js'), () => ({ extension_settings: settings }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/leave-dialog.js'), () => ({ askLeaveEditor: ask }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (strings, ...values) => strings.reduce((out, part, index) => out + part + (index < values.length ? values[index] : ''), ''),
    }));
    controller = await import('../../../public/scripts/extensions/connection-manager/profile-dirty-state.js');
    controller.registerProfileDirtySource(source);
});

afterEach(() => {
    jest.restoreAllMocks();
});

/** Edits on A's own Backend Type, then the hand change to Text Completions, as the panel does it. */
async function carryEditsToText() {
    fullRead = carriedOnOwnBackend;
    await controller.captureProfileEdits('text');
    fullRead = clean;
    liveApi = 'textgenerationwebui';
}

describe('the edits A had on its own Backend Type (carried edits)', () => {
    test('are read fresh just before the hand change, with the live settings of A\'s own Backend Type', async () => {
        await controller.captureProfileEdits('text');
        expect(source.readNext).toHaveBeenCalledTimes(1);
        expect(source.readNext.mock.calls[0][0].id).toBe('p1');
        expect(source.readNextInMode).not.toHaveBeenCalled();
    });

    test('make a pick of another profile ask, with the form that has no Save', async () => {
        await carryEditsToText();
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask).toHaveBeenCalledWith({ save: false, detail: 'Switch Backend Type back to Chat Completions to save them' });
    });

    test('are read once: the pick asks without a second read of the live settings', async () => {
        await carryEditsToText();
        await controller.confirmProfileSwitch('p2');
        expect(source.readNext).toHaveBeenCalledTimes(1);
        expect(source.readNextInMode).not.toHaveBeenCalled();
    });

    test('a clean profile carries nothing, and the pick asks nothing', async () => {
        await controller.captureProfileEdits('text');
        liveApi = 'textgenerationwebui';
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test('a clean read replaces edits carried earlier', async () => {
        await carryEditsToText();
        liveApi = 'openai';
        await controller.captureProfileEdits('text');
        liveApi = 'textgenerationwebui';
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test('are kept across a second hand change made while A is already on another Backend Type', async () => {
        await carryEditsToText();
        fullRead = clean;
        await controller.captureProfileEdits('other');
        liveApi = 'kobold';
        expect(source.readNext).toHaveBeenCalledTimes(1);
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
    });

    test('are dropped when the hand change returns to the Backend Type of A', async () => {
        await carryEditsToText();
        await controller.captureProfileEdits('chat');
        liveApi = 'textgenerationwebui';
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test('are dropped when a pick finds the live Backend Type A\'s again, whatever moved it there', async () => {
        await carryEditsToText();
        liveApi = 'openai';
        await controller.confirmProfileSwitch('p2');
        liveApi = 'textgenerationwebui';
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test.each([
        ['A is updated', () => emit(EVENTS.UPDATED, { id: 'p1', model: 'a' }, { id: 'p1', model: 'b' })],
        ['Undo restores A', () => emit(EVENTS.UPDATED, { id: 'p1', mode: 'tc' }, { id: 'p1', mode: 'cc' })],
        ['A is reloaded or another profile is applied', () => { sequence += 1; emit(EVENTS.LOADED, 'One'); }],
        ['A is deleted', () => emit(EVENTS.DELETED, { id: 'p1' })],
        ['an apply starts', () => { sequence += 1; }],
    ])('are dropped when %s', async (_what, change) => {
        await carryEditsToText();
        change();
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test.each([
        ['a favorite toggle of A', () => emit(EVENTS.UPDATED, { id: 'p1', fav: false }, { id: 'p1', fav: true })],
        ['an update of another profile', () => emit(EVENTS.UPDATED, { id: 'p2', model: 'a' }, { id: 'p2', model: 'b' })],
        ['a rename of A, which applies nothing', () => emit(EVENTS.UPDATED, { id: 'p1', name: 'One', model: 'a' }, { id: 'p1', name: 'Uno', model: 'a' })],
    ])('are kept through %s', async (_what, change) => {
        await carryEditsToText();
        change();
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
    });

    test('listen for the events that end them only while some are kept', async () => {
        expect(listenerCount()).toBe(0);
        await carryEditsToText();
        expect(listenerCount()).toBe(3);
        sequence += 1;
        emit(EVENTS.LOADED, 'One');
        expect(listenerCount()).toBe(0);

        liveApi = 'openai';
        await carryEditsToText();
        expect(listenerCount()).toBe(3);
        await controller.captureProfileEdits('chat');
        expect(listenerCount()).toBe(0);
    });

    test('are kept through a LOADED of the apply sequence they belong to, which a restore inside a switch ends with', async () => {
        await carryEditsToText();
        emit(EVENTS.LOADED, 'One');
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
    });

    test('can be carried again for the selected profile in the current sequence, after its values were applied again', async () => {
        await carryEditsToText();
        const edits = controller.getCarriedProfileEdits('p1');
        sequence += 1;
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        controller.carryProfileEditsAgain('p1', edits);
        expect(controller.getCarriedProfileEdits('p1')).toEqual(edits);
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
    });

    test('are not carried again for a profile that is not selected', async () => {
        await carryEditsToText();
        const edits = controller.getCarriedProfileEdits('p1');
        controller.captureProfileEdits('chat');
        controller.carryProfileEditsAgain('p2', edits);
        expect(controller.getCarriedProfileEdits('p2')).toBeNull();
    });

    test('belong to A: they do not apply to another selected profile', async () => {
        await carryEditsToText();
        settings.connectionManager.selectedProfile = 'p2';
        settings.connectionManager.profiles.push({ id: 'p3', name: 'Three', mode: 'tc', api: 'ooba' });
        await expect(controller.confirmProfileSwitch('p3')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test('are not kept when the selection changes during the read', async () => {
        source.readNext.mockImplementation(async profile => {
            settings.connectionManager.selectedProfile = 'p2';
            return carriedOnOwnBackend(profile);
        });
        await controller.captureProfileEdits('text');
        settings.connectionManager.selectedProfile = 'p1';
        liveApi = 'textgenerationwebui';
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test.each([
        ['an apply runs', () => { applying = true; }],
        ['no profile is selected', () => { settings.connectionManager.selectedProfile = ''; }],
    ])('are not read while %s', async (_what, change) => {
        change();
        await controller.captureProfileEdits('text');
        expect(source.readNext).not.toHaveBeenCalled();
    });

    test('a failed read carries nothing and warns in the console', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        source.readNext.mockRejectedValue(new Error('read'));
        await expect(controller.captureProfileEdits('text')).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(1);
        liveApi = 'textgenerationwebui';
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
    });

    test('with no source registered, the capture does nothing', async () => {
        controller.registerProfileDirtySource(null);
        await expect(controller.captureProfileEdits('text')).resolves.toBeUndefined();
    });
});

describe('edits made now in settings that do not depend on the live API', () => {
    beforeEach(() => {
        liveApi = 'textgenerationwebui';
    });

    test('are read in A\'s own mode, on a clone, and never with the full read', async () => {
        await controller.confirmProfileSwitch('p2');
        expect(source.readNextInMode).toHaveBeenCalledTimes(1);
        expect(source.readNextInMode.mock.calls[0][0].id).toBe('p1');
        expect(source.readNextInMode.mock.calls[0][1]).toBe('cc');
        expect(source.readNext).not.toHaveBeenCalled();
    });

    test.each([
        ['cc', 'cc'],
        ['tc', 'tc'],
        [undefined, 'tc'],
    ])('a profile with mode %s is read in %s mode', async (mode, expected) => {
        const [profile] = settings.connectionManager.profiles;
        profile.api = mode === 'cc' ? 'openai' : 'ooba';
        if (mode === undefined) delete profile.mode;
        else profile.mode = mode;
        liveApi = mode === 'cc' ? 'textgenerationwebui' : 'openai';
        await controller.confirmProfileSwitch('p2');
        expect(source.readNextInMode.mock.calls[0][1]).toBe(expected);
    });

    test('make a pick ask with the form that has no Save, and Cancel keeps the profile', async () => {
        ownModeRead = profile => ({ ...profile, 'start-reply-with': 'Sure' });
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledWith({ save: false, detail: 'Switch Backend Type back to Chat Completions to save them' });
        expect(source.saveSelected).not.toHaveBeenCalled();
    });

    test('Discard lets the switch go on and saves nothing', async () => {
        ownModeRead = profile => ({ ...profile, 'reasoning-effort': 'high' });
        ask.mockResolvedValue('discard');
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(source.saveSelected).not.toHaveBeenCalled();
    });

    test('Escape and Cancel both answer cancel, and neither saves', async () => {
        ownModeRead = profile => ({ ...profile, 'start-reply-with': 'Sure' });
        ask.mockResolvedValue('cancel');
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(source.saveSelected).not.toHaveBeenCalled();
    });

    test.each([
        ['model', { model: 'gpt-5' }],
        ['api', { api: 'claude' }],
        ['preset', { preset: 'Other' }],
        ['api-url', { 'api-url': 'http://other' }],
        ['service-tier', { 'service-tier': 'flex' }],
        ['mode', { mode: 'tc' }],
    ])('ignore a difference of %s, which would only show the live backend', async (_id, change) => {
        const [profile] = settings.connectionManager.profiles;
        Object.assign(profile, { preset: 'Default', 'api-url': 'http://x', 'service-tier': 'default' });
        ownModeRead = saved => ({ ...saved, ...change });
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test('a lost live-API key is no edit either', async () => {
        const [profile] = settings.connectionManager.profiles;
        Object.assign(profile, { preset: 'Default', 'api-url': 'http://x' });
        ownModeRead = saved => {
            const next = { ...saved };
            for (const id of ['model', 'preset', 'api-url']) delete next[id];
            return next;
        };
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test('a clean read asks nothing', async () => {
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test('the same profile, <None> and a running apply read nothing', async () => {
        await controller.confirmProfileSwitch('p1');
        await controller.confirmProfileSwitch('');
        applying = true;
        await controller.confirmProfileSwitch('p2');
        expect(source.readNextInMode).not.toHaveBeenCalled();
        expect(ask).not.toHaveBeenCalled();
    });

    test('a read that another switch overtakes lets the switch go on without a question', async () => {
        source.readNextInMode.mockImplementation(async profile => {
            settings.connectionManager.selectedProfile = 'p2';
            return { ...profile, 'start-reply-with': 'Sure' };
        });
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    test('a failed read asks with the Cancel/Discard form, because the profile may have edits to lose, and warns in the console', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        source.readNextInMode.mockRejectedValue(new Error('read'));
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask).toHaveBeenCalledWith({ save: false, detail: 'Switch Backend Type back to Chat Completions to save them' });
        expect(warn).toHaveBeenCalledTimes(1);
    });

    test('a read that another apply made stale asks too', async () => {
        source.readNextInMode.mockImplementation(async profile => {
            sequence += 1;
            return { ...profile };
        });
        ask.mockResolvedValue('discard');
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
    });

    test('is not held back by a connect button that is disabled', async () => {
        document.body.innerHTML = '<button class="api_button disabled"></button>';
        ownModeRead = profile => ({ ...profile, 'start-reply-with': 'Sure' });
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
        document.body.replaceChildren();
    });
});

describe('the Cancel/Discard form, once it is open', () => {
    beforeEach(() => {
        liveApi = 'textgenerationwebui';
        ownModeRead = profile => ({ ...profile, 'start-reply-with': 'Sure' });
    });

    describe.each([
        ['Discard', 'discard'],
        ['Cancel', 'cancel'],
    ])('%s, when the situation changes while the dialog is open', (_label, answer) => {
        test.each([
            ['another profile is selected', () => { settings.connectionManager.selectedProfile = 'p2'; }],
            ['an apply has started and finished', () => { sequence += 1; }],
            ['an apply is running', () => { applying = true; }],
        ])('%s: the answer is false', async (_what, change) => {
            ask.mockImplementation(async () => {
                change();
                return answer;
            });
            await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
            expect(source.saveSelected).not.toHaveBeenCalled();
        });
    });

    test('nothing changed: Discard holds, Cancel does not', async () => {
        ask.mockResolvedValue('discard');
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(true);
        ask.mockResolvedValue('cancel');
        await expect(controller.confirmProfileSwitch('p2')).resolves.toBe(false);
    });

    test.each([
        ['chat', 'openai', 'textgenerationwebui', 'Chat Completions'],
        ['text', 'ooba', 'openai', 'Text Completions'],
        ['other', 'kobold', 'openai', 'Other'],
    ])('the second line names the Backend Type of the profile: %s', async (_type, api, live, name) => {
        const [profile] = settings.connectionManager.profiles;
        profile.api = api;
        profile.mode = api === 'openai' ? 'cc' : 'tc';
        liveApi = live;
        await controller.confirmProfileSwitch('p2');
        expect(ask).toHaveBeenCalledWith({ save: false, detail: `Switch Backend Type back to ${name} to save them` });
    });
});

describe('while the live Backend Type is the profile\'s own', () => {
    test('the full dialog with Save is asked, as before, and the carried edits and the own-mode read play no part', async () => {
        fullRead = carriedOnOwnBackend;
        await controller.confirmProfileSwitch('p2');
        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask).toHaveBeenCalledWith();
        expect(source.readNextInMode).not.toHaveBeenCalled();
    });

    test('a stale captureProfileEdits resolving after returning to ownBackend does not restore carried edits', async () => {
        let releaseRead;
        source.readNext.mockImplementationOnce(() => new Promise(resolve => {
            releaseRead = () => resolve(carriedOnOwnBackend(settings.connectionManager.profiles[0]));
        }));
        const pending = controller.captureProfileEdits('text');
        await controller.captureProfileEdits('chat');
        releaseRead();
        await pending;
        expect(controller.getCarriedProfileEdits('p1')).toBeNull();
    });
});
