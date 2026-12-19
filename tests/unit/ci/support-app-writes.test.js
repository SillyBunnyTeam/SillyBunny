import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { bootApp } from '../../support/app/boot.js';
import { stubWrites } from '../../support/app/writes.js';
import { createFakeContext, createFakePage } from '../../support/util/fake-page.js';

/*
 * The guard of `writes: 'stubbed'`: a write of the stub list that the server answers is reported with its method and path.
 * The fake page tells the context's `response` listeners that a request reached the server when no route answered it or the
 * last one ended in `continue()`. Outside a Playwright test the report goes to `console.error`, which these tests read. That
 * the report fails the running test is proved in tests/e2e/ci/support-modules.e2e.js.
 */

const URL_OF = path => `http://app.test${path}`;

/** The listeners of a response are asynchronous (the server address is a promise). */
const flush = () => new Promise(resolve => setImmediate(resolve));

/** A page route of a spec that sends every request to the server, which skips the stubs. */
const continueEverything = page => page.route('**/*', route => route.continue());

let reports;

beforeEach(() => {
    reports = [];
    jest.spyOn(console, 'error').mockImplementation((...args) => { reports.push(args.join(' ')); });
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('a write that reaches the server although the page asked for stubbed writes', () => {
    test('is reported with its method and path, and the message says what to do', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });
        await continueEverything(page);

        await page.send(URL_OF('/api/settings/save'), { body: { _version: 1 } });
        await flush();

        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain('POST /api/settings/save reached the server');
        expect(reports[0]).toContain('asked for stubbed writes');
        expect(reports[0]).toContain('route.continue()');
        expect(reports[0]).toContain('route.fallback()');
    });

    test.each([
        ['a chat save', '/api/chats/save', {}],
        ['a character edit', '/api/characters/edit-attribute', {}],
        ['a preset save', '/api/presets/save', { name: 'Mine' }],
        ['a secret write', '/api/secrets/write', {}],
        ['an agent group delete', '/api/in-chat-agents/groups/delete', {}],
        ['a chat read that may create the chat', '/api/chats/get', { file_name: 'a', allow_create: true }],
        ['a preset restore that clears a tombstone', '/api/presets/restore', { clearTombstone: true }],
    ])('is reported for %s', async (_label, path, body) => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });
        await continueEverything(page);

        await page.send(URL_OF(path), { body });
        await flush();

        expect(reports).toHaveLength(1);
        expect(reports[0]).toContain(`POST ${path} reached the server`);
    });

    test('is reported once when the page repeats it', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });
        await continueEverything(page);

        for (let save = 0; save < 3; save++) await page.send(URL_OF('/api/settings/save'), { body: { _version: save } });
        await flush();

        expect(reports).toHaveLength(1);
    });

    test('is reported once when the other page of the context repeats it', async () => {
        const context = createFakeContext();
        const first = createFakePage({ context });
        const second = createFakePage({ context });
        await bootApp(first, { writes: 'stubbed' });
        await bootApp(second, { writes: 'stubbed' });
        await continueEverything(first);
        await continueEverything(second);

        await first.send(URL_OF('/api/chats/save'), { body: {} });
        await second.send(URL_OF('/api/chats/save'), { body: {} });
        await flush();

        expect(reports).toHaveLength(1);
    });

    test('is reported when the other page of the context makes it', async () => {
        const context = createFakeContext();
        const booted = createFakePage({ context });
        const popup = createFakePage({ context });
        await bootApp(booted, { writes: 'stubbed' });
        await continueEverything(popup);

        await popup.send(URL_OF('/api/chats/save'), { body: {} });
        await flush();

        expect(reports).toHaveLength(1);
    });
});

describe('a request that does not reach the server', () => {
    test('is not reported when a stub answers it', async () => {
        const page = createFakePage({ server: () => { throw new Error('the request reached the server'); } });
        await bootApp(page, { writes: 'stubbed' });

        for (const path of ['/api/settings/save', '/api/chats/save', '/api/presets/save', '/api/secrets/write']) {
            await page.send(URL_OF(path), { body: { _version: 1 } });
        }
        await flush();

        expect(reports).toEqual([]);
    });

    test('is not reported when a page route of the spec hands on to the stub with fallback()', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });
        await page.route('**/*', route => route.fallback());

        const sent = await page.send(URL_OF('/api/settings/save'), { body: { _version: 1 } });
        await flush();

        expect(sent.type).toBe('fulfill');
        expect(reports).toEqual([]);
    });

    test('is not reported when a page route of the spec answers it itself', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });
        await continueEverything(page);
        await page.route('**/api/chats/save', route => route.fulfill({ json: { own: true } }));

        await page.send(URL_OF('/api/chats/save'), { body: {} });
        await flush();

        expect(reports).toEqual([]);
    });

    test('is not reported when it is aborted', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });

        expect((await page.send(URL_OF('/api/characters/create'), { body: {} })).type).toBe('abort');
        await flush();

        expect(reports).toEqual([]);
    });
});

describe('a read that reaches the server', () => {
    test.each([
        ['a GET of a stubbed path', '/api/chats/save', 'GET', undefined],
        ['an OPTIONS of a stubbed path', '/api/settings/save', 'OPTIONS', undefined],
        ['the characters list', '/api/characters/all', 'POST', {}],
        ['a chat read that does not create', '/api/chats/get', 'POST', { file_name: 'a', allow_create: false }],
        ['a preset restore that leaves the tombstone', '/api/presets/restore', 'POST', { clearTombstone: false }],
        ['a read of a secret', '/api/secrets/read', 'POST', {}],
        ['a write that has no stub', '/api/worldinfo/edit', 'POST', {}],
    ])('is not reported: %s', async (_label, path, method, body) => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });
        await continueEverything(page);

        await page.send(URL_OF(path), { method, body });
        await flush();

        expect(reports).toEqual([]);
    });
});

describe('a page with writes: \'real\'', () => {
    test('is not guarded', async () => {
        const context = createFakeContext();
        const page = createFakePage({ context });
        await bootApp(page, { writes: 'real' });

        await page.send(URL_OF('/api/settings/save'), { body: { _version: 1 } });
        await flush();

        expect(reports).toEqual([]);
    });
});

describe('a context that closes after bootApp()', () => {
    test('goes offline before it closes, so that a save that falls due after the test finds no network', async () => {
        const context = createFakeContext();
        const page = createFakePage({ context });
        await bootApp(page, { writes: 'stubbed' });

        const closed = await context.close({ reason: 'Test ended.' });

        expect(closed).toBe('closed');
        expect(context.calls).toEqual([['setOffline', true], ['close', { reason: 'Test ended.' }]]);
    });

    test('stays online until it closes, so that the stubs answer the saves of the test itself', async () => {
        const context = createFakeContext();
        const page = createFakePage({ context });
        await bootApp(page, { writes: 'stubbed' });

        const sent = await page.send(URL_OF('/api/settings/save'), { body: { _version: 1 } });

        expect(sent.type).toBe('fulfill');
        expect(context.calls).toEqual([]);
    });

    test('goes offline once when several pages and several boots share it', async () => {
        const context = createFakeContext();
        const first = createFakePage({ context });
        const popup = createFakePage({ context });
        await bootApp(first, { writes: 'stubbed' });
        await bootApp(first, { writes: 'stubbed' });
        await bootApp(popup, { writes: 'stubbed' });

        await context.close();

        expect(context.calls.filter(([name]) => name === 'setOffline')).toHaveLength(1);
        expect(context.calls.filter(([name]) => name === 'close')).toHaveLength(1);
    });

    test('goes offline for a page that only called stubWrites(), as the held-start specs do', async () => {
        const context = createFakeContext();
        const page = createFakePage({ context });
        await stubWrites(page);

        await context.close();

        expect(context.calls.map(([name]) => name)).toEqual(['setOffline', 'close']);
    });

    test('still closes when the context was closed already, and a second close does not fail', async () => {
        const context = createFakeContext();
        const page = createFakePage({ context });
        await bootApp(page, { writes: 'stubbed' });

        await context.close();
        await expect(context.close()).resolves.toBe('closed');

        expect(context.calls.filter(([name]) => name === 'close')).toHaveLength(2);
    });

    test('goes offline with writes: \'real\' too, because the spec may answer its saves with a route of its own', async () => {
        const context = createFakeContext();
        const page = createFakePage({ context });
        await bootApp(page, { writes: 'real' });

        await context.close();

        expect(context.calls).toEqual([['setOffline', true], ['close', undefined]]);
    });
});
