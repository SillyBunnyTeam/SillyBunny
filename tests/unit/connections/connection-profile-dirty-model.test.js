import { describe, expect, test } from '@jest/globals';

import {
    PROFILE_SNAPSHOT_NAMES,
    getBackendTypeOfMainApi,
    getProfileBackendType,
    getProfileDirtyCommands,
    getProfileEditsOutsideLiveApi,
    LIVE_API_COMMANDS,
} from '../../../public/scripts/extensions/connection-manager/profile-change-model.js';

// Trimmed copies of the command tables in connection-manager/index.js: every id a rule below touches, in apply order.
const ccCommands = [
    'api', 'preset', 'api', 'secret-id', 'custom-endpoint-profile', 'api-url', 'model', 'service-tier', 'proxy',
    'stop-strings', 'start-reply-with', 'reasoning-effort', 'regex-preset',
];
const tcCommands = [
    'api', 'preset', 'api-url', 'model', 'service-tier', 'sysprompt', 'sysprompt-state', 'instruct', 'context',
    'instruct-state', 'tokenizer', 'stop-strings', 'start-reply-with', 'regex-preset',
];
const allowEmpty = ['stop-strings', 'start-reply-with'];

/** A resolver that, like getProfileServiceTier(), applies no tier unless the profile's source supports one. */
const resolveOpenRouterTier = profile => (profile.api === 'openrouter' ? (profile['service-tier'] ?? 'default') === 'default' ? '' : profile['service-tier'] : undefined);

function dirty(saved, next, resolveServiceTier = () => undefined) {
    return getProfileDirtyCommands(saved, next, { ccCommands, tcCommands, allowEmpty, resolveServiceTier });
}

function cc(overrides = {}) {
    return { id: 'p1', name: 'P', mode: 'cc', api: 'openai', preset: 'Default', model: 'gpt-4o', proxy: 'None', 'stop-strings': '', ...overrides };
}

function tc(overrides = {}) {
    return { id: 'p2', name: 'T', mode: 'tc', api: 'ooba', preset: 'Default', 'api-url': 'http://x', model: 'm', ...overrides };
}

describe('getProfileDirtyCommands', () => {
    test('a record equal to its read is clean', () => {
        expect(dirty(cc(), cc())).toEqual([]);
    });

    test('a changed applied value is dirty, and only that id is returned', () => {
        expect(dirty(cc(), cc({ model: 'gpt-5' }))).toEqual(['model']);
    });

    describe('mode', () => {
        test('a different mode is dirty', () => {
            expect(dirty(cc(), { ...cc(), mode: 'tc' })).toContain('mode');
        });

        test('a profile without a mode is a Text Completion profile, so a read of tc is clean', () => {
            const saved = tc();
            delete saved.mode;
            expect(dirty(saved, tc())).toEqual([]);
        });

        test('a profile without a mode is dirty against a read of cc', () => {
            const saved = tc();
            delete saved.mode;
            expect(dirty(saved, cc())).toContain('mode');
        });
    });

    describe('stop strings', () => {
        test.each([
            ['empty text and an empty list', '', '[]'],
            ['an empty list and empty text', '[]', ''],
            ['spaced JSON and compact JSON', '[ "a", "b" ]', '["a","b"]'],
        ])('%s compare as lists, not as text', (_name, saved, read) => {
            expect(dirty(cc({ 'stop-strings': saved }), cc({ 'stop-strings': read }))).toEqual([]);
        });

        test('different lists are dirty', () => {
            expect(dirty(cc({ 'stop-strings': '["a"]' }), cc({ 'stop-strings': '["a","b"]' }))).toEqual(['stop-strings']);
        });

        test('a legacy comma text stays dirty against the empty list the read gives', () => {
            expect(dirty(cc({ 'stop-strings': 'a,b' }), cc({ 'stop-strings': '[]' }))).toEqual(['stop-strings']);
        });

        test('a lost list is dirty', () => {
            const next = cc();
            delete next['stop-strings'];
            expect(dirty(cc({ 'stop-strings': '["a"]' }), next)).toEqual(['stop-strings']);
        });
    });

    describe('proxy', () => {
        test('a profile without a proxy applies None, so a read of None is clean', () => {
            const saved = cc();
            delete saved.proxy;
            expect(dirty(saved, cc({ proxy: 'None' }))).toEqual([]);
        });

        test('a profile without a proxy is dirty against a read of a proxy preset', () => {
            const saved = cc();
            delete saved.proxy;
            expect(dirty(saved, cc({ proxy: 'Local' }))).toEqual(['proxy']);
        });

        test('an empty proxy applies None as well', () => {
            expect(dirty(cc({ proxy: '' }), cc({ proxy: 'None' }))).toEqual([]);
        });

        test('an excluded proxy that the profile lacks is not applied, so it is not counted', () => {
            const saved = cc({ exclude: ['proxy'] });
            delete saved.proxy;
            const next = cc({ exclude: ['proxy'], proxy: 'Local' });
            expect(dirty(saved, next)).toEqual([]);
        });

        test('a read that gives no proxy for a profile without one is clean', () => {
            const saved = cc();
            delete saved.proxy;
            const next = cc();
            delete next.proxy;
            expect(dirty(saved, next)).toEqual([]);
        });
    });

    describe('service tier', () => {
        const openRouter = overrides => cc({ api: 'openrouter', ...overrides });

        test('a profile without a tier applies the default, so a read of default is clean', () => {
            expect(dirty(openRouter(), openRouter({ 'service-tier': 'default' }), resolveOpenRouterTier)).toEqual([]);
        });

        test('a profile without a tier is dirty against a read of another tier', () => {
            expect(dirty(openRouter(), openRouter({ 'service-tier': 'priority' }), resolveOpenRouterTier)).toEqual(['service-tier']);
        });

        test('the tier comes from the resolver, so one a preset carries is the saved value', () => {
            const resolver = () => 'priority';
            expect(dirty(openRouter(), openRouter({ 'service-tier': 'priority' }), resolver)).toEqual([]);
            expect(dirty(openRouter(), openRouter({ 'service-tier': 'default' }), resolver)).toEqual(['service-tier']);
        });

        test('a recorded tier compares as it is', () => {
            expect(dirty(openRouter({ 'service-tier': 'flex' }), openRouter({ 'service-tier': 'flex' }), resolveOpenRouterTier)).toEqual([]);
            expect(dirty(openRouter({ 'service-tier': 'flex' }), openRouter({ 'service-tier': 'default' }), resolveOpenRouterTier)).toEqual(['service-tier']);
        });

        test('a source without tiers never counts the key', () => {
            expect(dirty(cc(), cc({ 'service-tier': 'priority' }))).toEqual([]);
        });
    });

    describe('lost keys', () => {
        test('a lost api-url is dirty', () => {
            const saved = tc({ 'api-url': 'http://x' });
            const next = tc();
            delete next['api-url'];
            expect(dirty(saved, next)).toEqual(['api-url']);
        });

        test.each(['secret-id', 'custom-endpoint-profile'])('a lost %s is dirty', id => {
            const next = cc();
            expect(dirty(cc({ [id]: 'x' }), next)).toEqual([id]);
        });

        test.each([['sysprompt'], ['instruct']])('a lost %s is clean while the paired state is false in the saved record', id => {
            const saved = tc({ [id]: 'Neutral', [`${id}-state`]: 'false' });
            expect(dirty(saved, tc({ [`${id}-state`]: 'false' }))).toEqual([]);
        });

        test.each([['sysprompt'], ['instruct']])('a lost %s is counted when only the read says the state is false, beside the state itself', id => {
            const saved = tc({ [id]: 'Neutral', [`${id}-state`]: 'true' });
            const next = tc({ [`${id}-state`]: 'false' });
            expect(dirty(saved, next)).toEqual([id, `${id}-state`]);
        });

        test.each([['sysprompt'], ['instruct']])('a lost %s is counted when the record has no state and the read says the state is false', id => {
            // A switch with this record turns the setting on, so the live setting being off is a real difference.
            const saved = tc({ [id]: 'Neutral' });
            const next = tc({ [`${id}-state`]: 'false' });
            expect(dirty(saved, next)).toEqual([id]);
        });

        test('a lost sysprompt with the state still true is dirty', () => {
            const saved = tc({ sysprompt: 'Neutral', 'sysprompt-state': 'true' });
            expect(dirty(saved, tc({ 'sysprompt-state': 'true' }))).toEqual(['sysprompt']);
        });

        test('a lost instruct is dirty when no state says it is off', () => {
            expect(dirty(tc({ instruct: 'Alpaca' }), tc())).toEqual(['instruct']);
        });
    });

    describe('keys the read adds, and fields that never count', () => {
        test('a key only the read has is ignored', () => {
            expect(dirty(cc(), cc({ verbosity: 'low', 'request-reasoning': 'false' }))).toEqual([]);
        });

        test('a key with an empty value that the profile does not apply is ignored', () => {
            expect(dirty(cc({ 'reasoning-effort': '' }), cc({ 'reasoning-effort': 'high' }))).toEqual([]);
        });

        test('the enrichment fields never count', () => {
            const next = cc();
            for (const field of Object.keys(PROFILE_SNAPSHOT_NAMES)) {
                next[field] = 'changed';
            }
            const saved = cc();
            for (const field of Object.keys(PROFILE_SNAPSHOT_NAMES)) {
                saved[field] = 'before';
            }
            expect(dirty(saved, next)).toEqual([]);
        });

        test('an excluded id is not read, so the clone keeps it and it is clean', () => {
            const saved = cc({ exclude: ['model'], model: 'zzz' });
            expect(dirty(saved, cc({ exclude: ['model'], model: 'zzz' }))).toEqual([]);
        });
    });

    test('several differences come back in apply order, with mode first', () => {
        const saved = cc({ model: 'a', 'start-reply-with': 'x' });
        const next = { ...cc({ model: 'b', 'start-reply-with': 'y' }), mode: 'tc' };
        expect(dirty(saved, next)).toEqual(['mode', 'model', 'start-reply-with']);
    });
});

describe('the Backend Type of a live backend and of a profile', () => {
    // What CONNECT_API_MAP[api].selected gives for the names a profile can hold.
    const mainApiOf = api => ({
        openai: 'openai', claude: 'openai', 'koboldcpp-chat': 'openai',
        ooba: 'textgenerationwebui', koboldcpp: 'textgenerationwebui',
        kobold: 'kobold', horde: 'koboldhorde', novel: 'novel',
    })[api];

    test.each([
        ['openai', 'chat'],
        ['textgenerationwebui', 'text'],
        ['kobold', 'other'],
        ['koboldhorde', 'other'],
        ['novel', 'other'],
    ])('the live backend %s is %s', (mainApi, type) => {
        expect(getBackendTypeOfMainApi(mainApi)).toBe(type);
    });

    test.each([
        ['a Chat Completion source', { mode: 'cc', api: 'claude' }, 'chat'],
        ['KoboldCpp as a Chat Completion source', { mode: 'cc', api: 'koboldcpp-chat' }, 'chat'],
        ['a Text Completion type', { mode: 'tc', api: 'ooba' }, 'text'],
        ['KoboldCpp as a Text Completion type', { mode: 'tc', api: 'koboldcpp' }, 'text'],
        ['Kobold Classic, which is saved as a Text Completion profile', { mode: 'tc', api: 'kobold' }, 'other'],
        ['AI Horde', { mode: 'tc', api: 'horde' }, 'other'],
        ['NovelAI', { mode: 'tc', api: 'novel' }, 'other'],
        ['an api that the map does not know, in Chat Completion mode', { mode: 'cc', api: 'gone' }, 'chat'],
        ['an api that the map does not know, in Text Completion mode', { mode: 'tc', api: 'gone' }, 'text'],
        ['no api, in Chat Completion mode', { mode: 'cc' }, 'chat'],
        ['no api, in Text Completion mode', { mode: 'tc' }, 'text'],
        ['neither api nor mode', {}, 'text'],
    ])('a profile with %s is %s', (_label, fields, type) => {
        expect(getProfileBackendType({ id: 'p', ...fields }, mainApiOf)).toBe(type);
    });
});

describe('the edits outside the live API', () => {
    function outside(saved, next, resolveServiceTier = () => undefined) {
        return getProfileEditsOutsideLiveApi(saved, next, { ccCommands, tcCommands, allowEmpty, resolveServiceTier });
    }

    test('the commands that depend on the live API are exactly these ten', () => {
        expect([...LIVE_API_COMMANDS].sort()).toEqual(['additional-parameters', 'api', 'api-url', 'custom-connection', 'custom-endpoint-profile', 'model', 'openrouter-providers', 'preset', 'secret-id', 'service-tier']);
    });

    test('a record equal to its read has no edit', () => {
        expect(outside(cc(), cc())).toEqual([]);
    });

    test.each([
        ['mode', { mode: 'tc' }],
        ['api', { api: 'claude' }],
        ['preset', { preset: 'Other' }],
        ['model', { model: 'gpt-5' }],
        ['api-url', { 'api-url': 'http://other' }],
        ['secret-id', { 'secret-id': 'abc' }],
        ['custom-endpoint-profile', { 'custom-endpoint-profile': 'Gone' }],
    ])('a change of %s alone is not an edit, because a read under another backend shows that backend', (_id, change) => {
        const saved = cc({ 'api-url': 'http://x', 'secret-id': 'a', 'custom-endpoint-profile': 'E' });
        expect(outside(saved, { ...saved, ...change })).toEqual([]);
    });

    test('a lost api-url, secret-id or custom-endpoint-profile is not an edit', () => {
        const saved = cc({ 'api-url': 'http://x', 'secret-id': 'a', 'custom-endpoint-profile': 'E' });
        const next = { ...saved };
        for (const id of ['api-url', 'secret-id', 'custom-endpoint-profile', 'model']) delete next[id];
        expect(outside(saved, next)).toEqual([]);
    });

    test('the service tier is not an edit, whatever the resolver gives', () => {
        const saved = cc({ api: 'openrouter', 'service-tier': 'flex' });
        expect(outside(saved, { ...saved, 'service-tier': 'default' }, resolveOpenRouterTier)).toEqual([]);
    });

    test('a setting that reads a settings object directly is an edit, in apply order and with the live ones dropped', () => {
        const saved = cc({ 'start-reply-with': 'a', 'reasoning-effort': 'low' });
        const next = { ...saved, model: 'gpt-5', 'reasoning-effort': 'high', 'start-reply-with': 'b' };
        expect(outside(saved, next)).toEqual(['start-reply-with', 'reasoning-effort']);
    });

    test('Text Completion settings that read power_user directly are edits', () => {
        const saved = tc({ 'stop-strings': '["a"]', context: 'Alpaca', tokenizer: 'llama3' });
        const next = { ...saved, 'stop-strings': '["b"]', context: 'ChatML', model: 'other', 'api-url': 'http://y' };
        expect(outside(saved, next)).toEqual(['context', 'stop-strings']);
    });

    test('the rules of the mark still hold: stop strings forms and a lost guarded key are no edit', () => {
        const saved = tc({ 'stop-strings': '', 'sysprompt-state': 'false', sysprompt: 'Neutral' });
        const next = { ...saved, 'stop-strings': '[]' };
        delete next.sysprompt;
        expect(outside(saved, next)).toEqual([]);
    });
});
