/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** @type {string[]} What ran, in order: a command, `cancel` for a canceled check, and `check:<api>` for a check that starts. */
let order;
/** @type {() => boolean} Asks to start a check, as the Connect button does. True while the checks are held. */
let isHeld;

beforeEach(() => {
    order = [];
    isHeld = () => false;
    document.body.innerHTML = '<div id="rm_api_block"></div><button id="api_button_openai"></button><button id="api_button_textgenerationwebui"></button>';
    for (const id of ['api_button_openai', 'api_button_textgenerationwebui']) {
        document.getElementById(id).addEventListener('click', () => {
            if (!isHeld()) order.push(`check:${id.replace('api_button_', '')}`);
        });
    }
});

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
    delete window.toastr;
    delete globalThis.toastr;
});

const COMMANDS = [
    'api', 'preset', 'secret-id', 'custom-endpoint-profile', 'api-url', 'model', 'custom-include-body', 'custom-exclude-body',
    'custom-include-headers', 'tokenizer', 'reasoning-effort',
];

/**
 * Loads the connection manager with one profile and commands that note when they run.
 * @param {object} profile Fields of the profile
 * @param {object} [options] Harness options; `commands` replaces single commands
 */
async function load(profile, { commands = {}, ...options } = {}) {
    const harness = await importConnectionManagerModule({
        extension_settings: { connectionManager: { selectedProfile: '', profiles: [{ id: 'p1', name: 'Server B', exclude: [], ...profile }], folders: [], favorites: [] } },
        commands: {
            ...Object.fromEntries(COMMANDS.map(name => [name, async (_args, value) => {
                if (value) order.push(name);
                return value || (name === 'api' ? profile.api : '');
            }])),
            ...commands,
        },
        script: { cancelStatusCheck: jest.fn(() => order.push('cancel')) },
        ...options,
    });
    isHeld = (await import('../../../public/scripts/sillybunny-connection-state.js')).deferStatusCheck;
    const choose = async id => {
        const select = document.getElementById('connection_profiles');
        select.value = id;
        select.dispatchEvent(new Event('change'));
        await settle();
    };
    return { ...harness, choose };
}

describe('the status check of a connection profile switch', () => {
    test('a Chat Completion profile starts it after the key, the URL and the headers, and before the model', async () => {
        const { choose, mocks } = await load({
            mode: 'cc', api: 'koboldcpp-chat', preset: 'P', 'secret-id': 'kb', 'api-url': 'http://host-b', model: 'm',
            'custom-include-body': 'a: 1', 'custom-exclude-body': 'b', 'custom-include-headers': 'X: 1', 'reasoning-effort': 'low',
        });

        await choose('p1');

        expect(order).toEqual([
            'api', 'preset', 'api', 'cancel', 'secret-id', 'cancel', 'api-url', 'custom-include-body', 'custom-exclude-body', 'custom-include-headers',
            'cancel', 'check:openai', 'model', 'reasoning-effort',
        ]);
        // Connect starts no check for a source without a key, so the loading state of the canceled check ends here.
        expect(mocks.script.resultCheckStatus).toHaveBeenCalledTimes(1);
        expect(isHeld()).toBe(false);
    });

    test('a Text Completion profile starts it after the URL and the key, and before the model', async () => {
        const { choose } = await load(
            { mode: 'tc', api: 'ooba', preset: 'P', 'api-url': 'http://host-b', 'secret-id': 'kb', model: 'm', tokenizer: 'best' },
            { main_api: 'textgenerationwebui' },
        );

        await choose('p1');

        expect(order).toEqual(['api', 'preset', 'cancel', 'api-url', 'cancel', 'secret-id', 'cancel', 'check:textgenerationwebui', 'model', 'tokenizer']);
        expect(isHeld()).toBe(false);
    });

    test('a profile without a model is checked too', async () => {
        const { choose } = await load({ mode: 'cc', api: 'openai', 'secret-id': 'kb' });

        await choose('p1');

        expect(order).toEqual(['api', 'api', 'cancel', 'secret-id', 'cancel', 'check:openai']);
    });

    test('a profile that sets no server and no key starts none, and leaves a check that runs alone', async () => {
        const { choose } = await load({ mode: 'cc', api: 'openai', 'reasoning-effort': 'low' });

        await choose('p1');

        expect(order).toEqual(['api', 'api', 'reasoning-effort']);
    });

    test('a check that the preset asks for cancels the one that runs, and waits until the connection is set', async () => {
        const { choose } = await load({ mode: 'cc', api: 'openai', preset: 'P', model: 'm' }, {
            commands: {
                preset: async (_args, value) => {
                    document.getElementById('api_button_openai').click();
                    order.push('preset');
                    return value;
                },
            },
        });

        await choose('p1');

        expect(order).toEqual(['api', 'cancel', 'preset', 'api', 'cancel', 'check:openai', 'model']);
    });

    describe('of a profile without a key', () => {
        /** Credentials whose key goes empty in a later turn, or fails to. */
        const withoutKey = ({ fails = false } = {}) => ({
            followProfileCredentials: () => ({
                noteResult: jest.fn(),
                replaceParameter: (_profile, command) => command === 'custom-include-headers' ? '' : undefined,
                replaceResolvedParameters: jest.fn(),
                dropKey: async () => {
                    await settle();
                    if (fails) throw new Error('No empty key');
                    order.push('no key');
                },
                notify: () => order.push('notice'),
            }),
        });

        test('starts once the key is empty, and the notice comes after the last command', async () => {
            const { choose, commandLog } = await load({ mode: 'cc', api: 'koboldcpp-chat', 'api-url': 'http://host-b', model: 'm', 'reasoning-effort': 'low' }, { credentials: withoutKey() });

            await choose('p1');
            await settle();

            expect(order).toEqual(['api', 'api', 'cancel', 'api-url', 'no key', 'cancel', 'check:openai', 'model', 'reasoning-effort', 'notice']);
            expect(commandLog).toContainEqual(expect.objectContaining({ command: 'custom-include-headers', argument: '' }));
        });

        test('does not start when the key could not go empty, and the rollback gets that key command to wait for', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            const noteKeyCommand = jest.fn();
            const rollback = { captureProfileConnection: () => ({ noteKeyCommand, restoreKeys: async () => { order.push('keys'); return true; }, restoreEndpoint: jest.fn(), clearUnpinnedUrls: jest.fn() }) };
            const { choose } = await load({ mode: 'tc', api: 'ooba', 'api-url': 'http://host-b', model: 'm' }, { main_api: 'textgenerationwebui', credentials: withoutKey({ fails: true }), rollback });

            await choose('p1');
            await settle();

            expect(noteKeyCommand).toHaveBeenCalledWith('secret-id', expect.any(Promise));
            expect(order.filter(entry => ['keys', 'check:textgenerationwebui', 'model', 'notice'].includes(entry))).toEqual(['keys', 'check:textgenerationwebui']);
            expect(isHeld()).toBe(false);
        });
    });

    test.each(['novel', 'kobold', 'koboldhorde'])('a %s connection keeps its own check', async (mainApi) => {
        const { choose } = await load({ mode: 'tc', api: { novel: 'novel', kobold: 'kobold', koboldhorde: 'horde' }[mainApi], 'secret-id': 'kb' }, { main_api: mainApi });

        await choose('p1');

        expect(order).toEqual(['api', 'secret-id']);
        expect(isHeld()).toBe(false);
    });
});

describe('the status check of a rolled-back connection profile', () => {
    const failing = { tokenizer: async () => { throw new Error('No tokenizer'); } };
    /** Notes when the transition starts, because no check can be canceled during it. */
    const openai = {
        beginCustomConnectionTransition: () => {
            order.push('transition');
            return () => {};
        },
    };

    beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    /** A rollback whose key comes back, or stays changed. A Connect during it must wait. */
    function rollback(restored) {
        return {
            captureProfileConnection: jest.fn(() => ({
                noteKeyCommand: jest.fn(),
                restoreKeys: jest.fn(async () => {
                    document.getElementById('api_button_textgenerationwebui').click();
                    order.push('keys');
                    return restored;
                }),
                restoreEndpoint: jest.fn(),
                clearUnpinnedUrls: jest.fn(),
            })),
        };
    }

    test('a Text Completion rollback cancels the check of the profile first, and checks the restored server once, after its key', async () => {
        const { choose } = await load(
            { mode: 'tc', api: 'ooba', 'api-url': 'http://host-b', 'secret-id': 'kb', tokenizer: 'best' },
            { main_api: 'textgenerationwebui', commands: failing, openai, rollback: rollback(true) },
        );

        await choose('p1');

        expect(order).toEqual([
            'api', 'cancel', 'api-url', 'cancel', 'secret-id', 'cancel', 'check:textgenerationwebui',
            'cancel', 'transition', 'cancel', 'keys', 'api', 'cancel', 'check:textgenerationwebui',
        ]);
        expect(isHeld()).toBe(false);
    });

    test('an apply that fails between the URL and the key starts no check before the rollback', async () => {
        const { choose } = await load(
            { mode: 'tc', api: 'ooba', 'api-url': 'http://host-b', 'secret-id': 'kb', model: 'm' },
            { main_api: 'textgenerationwebui', commands: { 'secret-id': async () => { throw new Error('No key'); } }, openai, rollback: rollback(true) },
        );

        await choose('p1');

        expect(order).toEqual(['api', 'cancel', 'api-url', 'cancel', 'cancel', 'transition', 'cancel', 'keys', 'api', 'cancel', 'check:textgenerationwebui']);
        expect(isHeld()).toBe(false);
    });

    test('a key that stays changed ends the hold without a check', async () => {
        const { choose } = await load(
            { mode: 'tc', api: 'ooba', 'api-url': 'http://host-b', 'secret-id': 'kb', tokenizer: 'best' },
            { main_api: 'textgenerationwebui', commands: failing, rollback: rollback(false) },
        );

        await choose('p1');

        expect(order.slice(order.indexOf('keys'))).toEqual(['keys', 'api', 'cancel']);
        expect(isHeld()).toBe(false);
    });

    test.each(['before', 'after'])('a rollback that fails %s its transition leaves no hold and no loading state behind', async (when) => {
        let reads = 0;
        const { choose, mocks } = await load(
            { mode: 'tc', api: 'ooba', 'api-url': 'http://host-b', 'secret-id': 'kb' },
            {
                main_api: 'textgenerationwebui',
                openai,
                rollback: rollback(true),
                commands: {
                    'secret-id': async () => { throw new Error('No key'); },
                    api: async (_args, value) => {
                        if (when === 'before' ? !value && ++reads === 2 : value && order.includes('keys')) throw new Error('No API');
                        return value || 'ooba';
                    },
                },
            },
        );

        await choose('p1');

        expect(order.includes('transition')).toBe(when === 'after');
        expect(order.at(-1)).not.toMatch(/^check:/);
        expect(isHeld()).toBe(false);
        // Nothing replaces the check that the switch canceled, so its loading state ends here.
        expect(mocks.script.resultCheckStatus).toHaveBeenCalledTimes(1);
    });
});

describe('the Custom parameters of an old profile', () => {
    const parameters = { 'custom-include-body': 'top_k: 40', 'custom-exclude-body': '', 'custom-include-headers': 'Authorization: Bearer other' };
    const applied = () => order.filter(name => name.startsWith('custom-'));

    test.each([['openrouter', []], ['custom', ['custom-include-body', 'custom-include-headers']], ['koboldcpp-chat', ['custom-include-body', 'custom-include-headers']]])('a switch to %s applies %j', async (api, expected) => {
        const { choose } = await load({ mode: 'cc', api, ...parameters });

        await choose('p1');

        expect(applied()).toEqual(expected);
    });
});
