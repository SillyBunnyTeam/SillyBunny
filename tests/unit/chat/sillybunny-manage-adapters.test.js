/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest/jsdom assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { readFileSync } from 'node:fs';

const { loadManageAdapter } = await import('../../../public/scripts/sillybunny-manage/adapters/index.js');

beforeEach(() => {
    globalThis.toastr = { error: jest.fn() };
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the Manage adapter registry', () => {
    test('maps an id to a loader that imports the adapter on first use', async () => {
        const createAdapter = jest.fn(id => ({ id, title: () => id }));
        const loader = jest.fn(async () => ({ createAdapter }));
        const adapter = await loadManageAdapter('presets:kobold', { 'presets:kobold': loader });
        expect(loader).toHaveBeenCalledTimes(1);
        expect(createAdapter).toHaveBeenCalledWith('presets:kobold');
        expect(adapter.id).toBe('presets:kobold');
    });

    test('gives nothing for an id that is not registered, and imports nothing', async () => {
        expect(await loadManageAdapter('nobody', {})).toBeUndefined();
        expect(globalThis.toastr.error).not.toHaveBeenCalled();
    });

    test('reports a module that does not load once, and gives nothing', async () => {
        const failure = new Error('offline');
        const adapter = await loadManageAdapter('broken', { broken: async () => { throw failure; } });
        expect(adapter).toBeUndefined();
        expect(globalThis.toastr.error).toHaveBeenCalledTimes(1);
    });

    test('registers the lorebooks adapter, which loads from its own module', async () => {
        const source = readFileSync(new URL('../../../public/scripts/sillybunny-manage/adapters/index.js', import.meta.url), 'utf8');
        expect(source).toMatch(/lorebooks:\s*\(\)\s*=>\s*import\('\.\/lorebooks\.js'\)/);
    });

    test.each([['connection-profiles', 'connection-profiles'], ['quick-reply-sets', 'quick-reply-sets']])(
        'registers %s, which has a module of its own',
        async (id, file) => {
            const source = readFileSync(new URL('../../../public/scripts/sillybunny-manage/adapters/index.js', import.meta.url), 'utf8');
            expect(source).toMatch(new RegExp(`'${id}':\\s*\\(\\)\\s*=>\\s*import\\('\\./${file}\\.js'\\)`));
        },
    );

    test.each(['openai', 'textgenerationwebui', 'kobold', 'novel', 'sysprompt', 'instruct', 'context', 'reasoning'])(
        'registers the preset kind %s, which one module serves',
        async id => {
            const source = readFileSync(new URL('../../../public/scripts/sillybunny-manage/adapters/index.js', import.meta.url), 'utf8');
            expect(source).toMatch(new RegExp(`${id}:\\s*\\(\\)\\s*=>\\s*import\\('\\./presets\\.js'\\)`));
        },
    );
});
