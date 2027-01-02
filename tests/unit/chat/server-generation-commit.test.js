import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { setConfigFilePath } from '../../../src/util.js';
import { encodeCommitPlan, getMessageIdentity, hashCommitText, normalizeCommitPlan } from '../../../public/scripts/generation-commit-plan.js';
import { parseGenerationReply } from '../../../src/generation-reply-parser.js';
import * as journal from '../../../src/generation-journal.js';
import { dismissNotifications, openNotifications, resetNotificationsForTests } from '../../../src/sillybunny-notifications.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

/** @type {import('../src/generation-commit.js')} */
let commit;
/** @type {import('../src/resumable-generations.js')} */
let registry;

beforeAll(async () => {
    commit = await import('../../../src/generation-commit.js');
    registry = await import('../../../src/resumable-generations.js');
});

const STARTED = '2026-10-03T10:00:00.000Z';
const FINISHED = new Date('2026-10-03T10:00:30.000Z');
const HEADER = { user_name: 'User', character_name: 'Seraphina', chat_metadata: { integrity: 'slug-1' } };

function message(name, isUser, mes, sendDate, extra = {}) {
    return { name, is_user: isUser, send_date: sendDate, mes, extra };
}

function chatRecords() {
    return [
        structuredClone(HEADER),
        message('Seraphina', false, 'Greetings.', '2026-10-03T09:00:00.000Z'),
        message('User', true, 'Hello there.', '2026-10-03T09:59:00.000Z'),
    ];
}

function plan(overrides = {}) {
    const records = chatRecords();
    return {
        v: 1,
        chat: { avatar: 'Seraphina.png' },
        file: 'Seraphina - chat',
        kind: 'append',
        index: 2,
        anchor: getMessageIdentity(records[2]),
        replaces: null,
        target: null,
        swipes: 0,
        prefix: null,
        prefix_length: 0,
        started: STARTED,
        page: 'page-a',
        message: { name: 'Seraphina', force_avatar: null, original_avatar: null, extra: { api: 'openai', model: 'gpt-test', reasoning_effort: null, gen_id: 7 } },
        ...overrides,
    };
}

const REPLY = { text: 'The forest stirs.', reasoning: 'Think first.', error: false, swipes: [] };
const CONTEXT = { id: 'gen-1', finishedAt: FINISHED };

describe('parseGenerationReply', () => {
    test('joins streamed content and reasoning deltas', () => {
        const body = [
            'data: {"choices":[{"delta":{"reasoning_content":"Think "}}]}',
            'data: {"choices":[{"delta":{"reasoning_content":"first."}}]}',
            'data: {"choices":[{"delta":{"content":"The forest "}}]}',
            'data: {"choices":[{"delta":{"content":"stirs."}}]}',
            'data: [DONE]',
            '',
        ].join('\n\n');
        expect(parseGenerationReply(Buffer.from(body), 'text/event-stream')).toEqual(REPLY);
    });

    test('reads a complete chat completion', () => {
        const body = JSON.stringify({ choices: [{ message: { content: 'The forest stirs.', reasoning_content: 'Think first.' } }] });
        expect(parseGenerationReply(Buffer.from(body), 'application/json')).toEqual(REPLY);
    });

    test('reads a complete text completion', () => {
        const body = JSON.stringify({ choices: [{ text: 'The forest stirs.' }] });
        expect(parseGenerationReply(Buffer.from(body), 'application/json')).toMatchObject({ text: 'The forest stirs.', error: false });
    });

    test('flags an error reply instead of returning its message as text', () => {
        const body = JSON.stringify({ error: { message: 'Rate limited' } });
        expect(parseGenerationReply(Buffer.from(body), 'application/json')).toMatchObject({ text: '', error: true });
    });

    test('keeps the extra choices of a streamed multi-swipe reply as swipes, in choice order', () => {
        const body = [
            'data: {"choices":[{"index":0,"delta":{"content":"The forest "}}]}',
            'data: {"choices":[{"index":2,"delta":{"content":"The river "}}]}',
            'data: {"choices":[{"index":1,"delta":{"content":"The wind "}}]}',
            'data: {"choices":[{"index":0,"delta":{"content":"stirs."}}]}',
            'data: {"choices":[{"index":1,"delta":{"content":"howls."}}]}',
            'data: {"choices":[{"index":2,"delta":{"content":"runs."}}]}',
            'data: [DONE]',
            '',
        ].join('\n\n');
        expect(parseGenerationReply(Buffer.from(body), 'text/event-stream')).toMatchObject({ text: 'The forest stirs.', swipes: ['The wind howls.', 'The river runs.'] });
    });

    test('keeps the extra completions of a complete multi-swipe reply as swipes', () => {
        const chatCompletion = JSON.stringify({ choices: [{ message: { content: 'One.' } }, { message: { content: 'Two.' } }] });
        expect(parseGenerationReply(Buffer.from(chatCompletion), 'application/json')).toMatchObject({ text: 'One.', swipes: ['Two.'] });
        const llamaCpp = JSON.stringify([{ content: 'One.' }, { content: 'Two.' }, { content: 'Three.' }]);
        expect(parseGenerationReply(Buffer.from(llamaCpp), 'application/json')).toMatchObject({ text: 'One.', swipes: ['Two.', 'Three.'] });
    });
});

describe('applyGenerationReply', () => {
    test('appends a new reply after the anchor and marks it pending', () => {
        const result = commit.applyGenerationReply(chatRecords(), plan(), REPLY, CONTEXT);
        expect('records' in result).toBe(true);
        const added = result.records[3];
        expect(added).toMatchObject({
            name: 'Seraphina',
            is_user: false,
            mes: 'The forest stirs.',
            gen_started: STARTED,
            gen_finished: FINISHED.toISOString(),
            swipe_id: 0,
            swipes: ['The forest stirs.'],
        });
        expect(added.extra).toMatchObject({ reasoning: 'Think first.', model: 'gpt-test', gen_id: 7, server_generation: { id: 'gen-1', kind: 'append', pending: true } });
        expect(result.records).toHaveLength(4);
    });

    test('replaces a streaming placeholder of the same generation that a save put on disk', () => {
        const records = [...chatRecords(), { ...message('Seraphina', false, 'The for', '', { server_generation_placeholder: STARTED }), gen_started: STARTED }];
        const result = commit.applyGenerationReply(records, plan(), REPLY, CONTEXT);
        expect(result.records).toHaveLength(4);
        expect(result.records[3].mes).toBe('The forest stirs.');
        expect(result.records[3].extra).not.toHaveProperty('server_generation_placeholder');
        expect(result.records[3].swipe_info[0].extra).not.toHaveProperty('server_generation_placeholder');
    });

    test('leaves a finished reply that started at the same time alone', () => {
        // The page saved its own copy, which drops the placeholder mark; the server must not overwrite it.
        const finished = { ...message('Seraphina', false, 'The forest stirs, edited by the user.', '2026-10-03T10:00:31.000Z'), gen_started: STARTED };
        const records = [...chatRecords(), finished];
        expect(commit.applyGenerationReply(records, plan(), REPLY, CONTEXT)).toEqual({ reason: 'chat-changed' });

        const swipePlan = plan({ kind: 'swipe', index: 2, anchor: null, target: 'identity-before-the-swipe-started', swipes: 1 });
        const swiped = { ...finished, swipe_id: 1, swipes: ['First take.', finished.mes], swipe_info: [{}, {}] };
        expect(commit.applyGenerationReply([...chatRecords(), swiped], swipePlan, REPLY, CONTEXT)).toEqual({ reason: 'target-changed' });
    });

    test('replaces the regenerated message it was asked to replace', () => {
        const old = message('Seraphina', false, 'Old reply.', '2026-10-03T09:59:30.000Z');
        const records = [...chatRecords(), old];
        const result = commit.applyGenerationReply(records, plan({ replaces: getMessageIdentity(old) }), REPLY, CONTEXT);
        expect(result.records).toHaveLength(4);
        expect(result.records[3].mes).toBe('The forest stirs.');
    });

    test('refuses when the chat moved on while the reply was generated', () => {
        const records = [...chatRecords(), message('User', true, 'Never mind.', '2026-10-03T10:00:10.000Z')];
        expect(commit.applyGenerationReply(records, plan(), REPLY, CONTEXT)).toEqual({ reason: 'chat-changed' });
    });

    test('refuses when the message before the reply is not the anchor', () => {
        const records = chatRecords();
        records[2].mes = 'Edited into something else.';
        records[2].send_date = '2026-10-03T09:59:59.000Z';
        expect(commit.applyGenerationReply(records, plan(), REPLY, CONTEXT)).toEqual({ reason: 'anchor-changed' });
    });

    test('adds a swipe to the target message', () => {
        const target = { ...message('Seraphina', false, 'First take.', '2026-10-03T09:59:30.000Z'), swipe_id: 0, swipes: ['First take.'], swipe_info: [{}] };
        const records = [...chatRecords(), target];
        const swipePlan = plan({ kind: 'swipe', index: 2, anchor: null, target: getMessageIdentity(target), swipes: 1 });
        const result = commit.applyGenerationReply(records, swipePlan, REPLY, CONTEXT);
        expect(result.records[3]).toMatchObject({ swipe_id: 1, swipes: ['First take.', 'The forest stirs.'], mes: 'The forest stirs.' });
    });

    test('drops what belonged to the swipe shown before, as the browser does before a swipe', () => {
        const extra = {
            display_text: 'Erste Aufnahme.',
            media: [{ url: 'user/images/first.png' }],
            inline_image: true,
            title: 'First',
            memory: 'summary',
            inChatAgentTransformHistory: [{ agent: 'tone' }],
            inChatAgentPreGenerationInterceptHistory: [{ agent: 'guard' }],
            bias: 'kept',
        };
        const target = { ...message('Seraphina', false, 'First take.', '2026-10-03T09:59:30.000Z', extra), swipe_id: 0, swipes: ['First take.'], swipe_info: [{ extra: structuredClone(extra) }] };
        const swipePlan = plan({ kind: 'swipe', index: 2, anchor: null, target: getMessageIdentity(target), swipes: 1 });
        const result = commit.applyGenerationReply([...chatRecords(), target], swipePlan, REPLY, CONTEXT);
        const swiped = result.records[3];
        for (const key of ['display_text', 'media', 'inline_image', 'title', 'memory', 'inChatAgentTransformHistory', 'inChatAgentPreGenerationInterceptHistory']) {
            expect(swiped.extra).not.toHaveProperty(key);
            expect(swiped.swipe_info[1].extra).not.toHaveProperty(key);
        }
        expect(swiped.extra.bias).toBe('kept');
        // The swipe shown before keeps its own data.
        expect(swiped.swipe_info[0].extra.display_text).toBe('Erste Aufnahme.');
    });

    test('replaces the swipe slot its own streaming placeholder already added', () => {
        const target = {
            ...message('Seraphina', false, 'The for', '', { server_generation_placeholder: STARTED }),
            gen_started: STARTED,
            swipe_id: 1,
            swipes: ['First take.', 'The for'],
            swipe_info: [{}, {}],
        };
        const records = [...chatRecords(), target];
        const swipePlan = plan({ kind: 'swipe', index: 2, anchor: null, target: 'identity-before-the-swipe-started', swipes: 1 });
        const result = commit.applyGenerationReply(records, swipePlan, REPLY, CONTEXT);
        expect(result.records[3].swipes).toEqual(['First take.', 'The forest stirs.']);
    });

    test('continues the target message from the exact prefix', () => {
        const target = message('Seraphina', false, 'The forest', '2026-10-03T09:59:30.000Z');
        const records = [...chatRecords(), target];
        const continuePlan = plan({ kind: 'continue', index: 2, anchor: null, target: getMessageIdentity(target), prefix: hashCommitText('The forest'), prefix_length: 10 });
        const result = commit.applyGenerationReply(records, continuePlan, { ...REPLY, text: ' stirs.' }, CONTEXT);
        expect(result.records[3].mes).toBe('The forest stirs.');
        expect(result.records[3].extra.server_generation.prefix_length).toBe(10);
    });

    test('a continue keeps the reasoning it continues, as saveReply(\'appendFinal\') does', () => {
        const extra = { reasoning: 'Think first.', reasoning_duration: 4200, reasoning_tokens: 12, reasoning_signature: 'sig-1', token_count: 3 };
        const target = message('Seraphina', false, 'The forest', '2026-10-03T09:59:30.000Z', extra);
        const continuePlan = plan({ kind: 'continue', index: 2, anchor: null, target: getMessageIdentity(target), prefix: hashCommitText('The forest'), prefix_length: 10 });

        const plain = commit.applyGenerationReply([...chatRecords(), target], continuePlan, { ...REPLY, text: ' stirs.', reasoning: '' }, CONTEXT).records[3];
        expect(plain.extra).toMatchObject({ reasoning: 'Think first.', reasoning_duration: 4200, reasoning_tokens: 12, reasoning_signature: 'sig-1' });
        // The text grew, so the browser counts it again when it finishes the reply.
        expect(plain.extra).not.toHaveProperty('token_count');

        const reasoned = commit.applyGenerationReply([...chatRecords(), target], continuePlan, { ...REPLY, text: ' stirs.', reasoning: ' Then act.' }, CONTEXT).records[3];
        expect(reasoned.extra).toMatchObject({ reasoning: 'Think first. Then act.', reasoning_duration: 4200, reasoning_signature: null });
    });

    test('refuses to continue a message whose text was edited', () => {
        const target = message('Seraphina', false, 'The forest', '2026-10-03T09:59:30.000Z');
        const records = [...chatRecords(), { ...target, mes: 'The meadow' }];
        const continuePlan = plan({ kind: 'continue', index: 2, anchor: null, target: getMessageIdentity(target), prefix: hashCommitText('The forest'), prefix_length: 10 });
        expect(commit.applyGenerationReply(records, continuePlan, REPLY, CONTEXT)).toEqual({ reason: 'text-changed' });
    });

    test('adds the extra completions of a multi-swipe reply after its own swipe', () => {
        const result = commit.applyGenerationReply(chatRecords(), plan(), { ...REPLY, swipes: ['Second take.', 'Third take.'] }, CONTEXT);
        const added = result.records[3];
        expect(added).toMatchObject({ swipe_id: 0, mes: 'The forest stirs.', swipes: ['The forest stirs.', 'Second take.', 'Third take.'] });
        expect(added.swipe_info).toHaveLength(3);
        expect(added.swipe_info[1].extra).not.toHaveProperty('server_generation');
        expect(added.swipe_info[1].extra).not.toHaveProperty('reasoning');
        expect(added.extra.server_generation.extra_swipes).toBe(2);
    });

    test('a continue never adds swipes, as in the browser', () => {
        const target = message('Seraphina', false, 'The forest', '2026-10-03T09:59:30.000Z');
        const records = [...chatRecords(), target];
        const continuePlan = plan({ kind: 'continue', index: 2, anchor: null, target: getMessageIdentity(target), prefix: hashCommitText('The forest'), prefix_length: 10 });
        const result = commit.applyGenerationReply(records, continuePlan, { ...REPLY, text: ' stirs.', swipes: ['Ignored.'] }, CONTEXT);
        expect(result.records[3].swipes).toEqual(['The forest stirs.']);
        expect(result.records[3].extra.server_generation.extra_swipes).toBe(0);
    });

    test('records the members still to speak in the group round on the written reply', () => {
        const result = commit.applyGenerationReply(chatRecords(), plan({ round: ['Lyra.png', 'Kael.png'] }), REPLY, CONTEXT);
        expect(result.records[3].extra.server_generation.round).toEqual(['Lyra.png', 'Kael.png']);
    });
});

describe('whenClientGone', () => {
    function stream() {
        const socket = new EventEmitter();
        return { request: { socket }, response: new EventEmitter(), socket };
    }

    test('cleans up when only the socket says the client left, as under Bun', () => {
        const { request, response, socket } = stream();
        const onGone = jest.fn();
        registry.testExports.whenClientGone(request, response, onGone);
        socket.emit('close');
        response.emit('close');
        expect(onGone).toHaveBeenCalledTimes(1);
        expect(socket.listenerCount('close')).toBe(0);
        expect(response.listenerCount('finish')).toBe(0);
    });

    test('cleans up once when the response closes from inside the socket close, as under Node', () => {
        const { request, response, socket } = stream();
        socket.on('close', () => response.emit('close'));
        const onGone = jest.fn();
        registry.testExports.whenClientGone(request, response, onGone);
        socket.emit('close');
        expect(onGone).toHaveBeenCalledTimes(1);
    });

    test('lets go of a kept-alive socket once the response finished', () => {
        const { request, response, socket } = stream();
        const onGone = jest.fn();
        registry.testExports.whenClientGone(request, response, onGone);
        response.emit('finish');
        expect(onGone).toHaveBeenCalledTimes(1);
        expect(socket.listenerCount('close')).toBe(0);
    });
});

describe('normalizeCommitPlan', () => {
    test('keeps the remaining group round and rejects a malformed one', () => {
        expect(normalizeCommitPlan(plan({ round: ['Lyra.png'] }))?.round).toEqual(['Lyra.png']);
        expect(normalizeCommitPlan(plan())?.round).toEqual([]);
        expect(normalizeCommitPlan(plan({ round: [42] }))).toBeNull();
        expect(normalizeCommitPlan(plan({ round: 'Lyra.png' }))).toBeNull();
    });
});

describe('server-owned generation lifecycle', () => {
    let root;
    let user;
    let chatFile;

    function readChat() {
        return fs.readFileSync(chatFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    }

    function startGeneration(id, overrides = {}) {
        const headers = {
            'x-generation-id': id,
            'x-generation-commit': encodeCommitPlan(plan(overrides)),
        };
        const request = {
            method: 'POST',
            path: '/api/backends/chat-completions/generate',
            headers,
            socket: new EventEmitter(),
            user,
            get(name) {
                return headers[String(name).toLowerCase()];
            },
        };
        const response = new PassThrough();
        response.statusCode = 200;
        response.statusMessage = '';
        response.socket = {};
        response.getHeader = name => (String(name).toLowerCase() === 'content-type' ? 'text/event-stream' : undefined);
        registry.resumableGenerationMiddleware(request, response, jest.fn());
        const generation = request.resumableGeneration;
        response.resume();
        return {
            generation,
            response,
            finish(text = 'The forest stirs.') {
                response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
                response.end('data: [DONE]\n\n');
            },
        };
    }

    async function settled(generation) {
        await new Promise(resolve => setImmediate(resolve));
        await generation.commit.work;
    }

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-server-commit-'));
        user = {
            profile: { handle: 'tester' },
            directories: {
                root,
                chats: path.join(root, 'chats'),
                groupChats: path.join(root, 'group chats'),
                backups: path.join(root, 'backups'),
            },
        };
        for (const directory of Object.values(user.directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }
        fs.mkdirSync(path.join(user.directories.chats, 'Seraphina'));
        chatFile = path.join(user.directories.chats, 'Seraphina', 'Seraphina - chat.jsonl');
        fs.writeFileSync(chatFile, chatRecords().map(record => JSON.stringify(record)).join('\n'));
    });

    afterEach(() => {
        jest.useRealTimers();
        resetNotificationsForTests();
        registry.testExports.generations.clear();
        registry.testExports.setTotalBufferedBytes(0);
        journal.testExports.forgetLoadedJournals();
        removeTempDir(root);
    });

    /** What a server restart leaves behind: an empty registry, and journals read fresh from disk. */
    function restartServer() {
        registry.testExports.generations.clear();
        journal.testExports.forgetLoadedJournals();
    }

    /**
     * Follows the chat's generation events as a page load would.
     * @param {string} [page] Page load id
     * @param {string} [account] The account that the page was loaded for
     * @returns {Promise<{ next: () => Promise<any[]>, close: () => Promise<void> }>}
     */
    async function followChatEvents(page = 'page-b', account = user.profile.handle) {
        const app = express();
        app.use((request, _response, next) => {
            request.user = user;
            next();
        });
        app.use('/api/resumable-generations', registry.router);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        const controller = new AbortController();
        const query = new URLSearchParams({ avatar: 'Seraphina.png', file: 'Seraphina - chat', page, account });
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/resumable-generations/events?${query}`, { signal: controller.signal });
        expect(response.headers.get('content-type')).toContain('text/event-stream');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        return {
            async next() {
                while (!buffer.includes('\n\n')) {
                    const { value, done } = await reader.read();
                    if (done) {
                        throw new Error('Event stream ended');
                    }
                    buffer += decoder.decode(value, { stream: true });
                }
                const end = buffer.indexOf('\n\n');
                const event = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                const data = event.split('\n').find(line => line.startsWith('data: '));
                return data ? JSON.parse(data.slice(6)).pending : this.next();
            },
            async close() {
                controller.abort();
                server.closeAllConnections?.();
                await new Promise(resolve => server.close(resolve));
            },
        };
    }

    test('a page following the chat hears about a reply from its start to its commit', async () => {
        const id = '2'.repeat(32);
        const { generation, finish } = startGeneration(id);
        const events = await followChatEvents();
        try {
            expect(await events.next()).toEqual([expect.objectContaining({ id, state: 'running', page: 'page-a' })]);
            generation.detach();
            finish();
            let pending;
            do {
                pending = await events.next();
            } while (pending[0]?.state !== 'committed');
            expect(pending).toEqual([expect.objectContaining({ id, state: 'committed' })]);
            expect(readChat()).toHaveLength(4);
        } finally {
            await events.close();
        }
    });

    test('a second tab leaves a finished reply to its page while that page still follows the chat', async () => {
        const id = '4'.repeat(32);
        const { finish } = startGeneration(id);
        const owner = await followChatEvents('page-a');
        const other = await followChatEvents('page-b');
        try {
            await other.next();
            finish();
            let pending;
            do {
                pending = await other.next();
            } while (pending[0]?.state !== 'waiting');
            expect(readChat()).toHaveLength(3);
            await owner.close();
            do {
                pending = await other.next();
            } while (pending[0]?.state !== 'committed');
            expect(readChat()).toHaveLength(4);
        } finally {
            await owner.close().catch(() => undefined);
            await other.close();
        }
    });

    test('a reply cut off by a server restart is reported lost until acknowledged', async () => {
        const id = '3'.repeat(32);
        startGeneration(id);
        restartServer();

        const events = await followChatEvents();
        try {
            expect(await events.next()).toEqual([expect.objectContaining({
                id,
                state: 'lost',
                kind: 'append',
                index: 2,
                anchor: plan().anchor,
                started: STARTED,
            })]);
        } finally {
            await events.close();
        }
        // Nothing was written: the reply is regenerated whole, not kept half-written.
        expect(readChat()).toHaveLength(3);

        // Still lost after another restart, until a page has shown it.
        restartServer();
        expect(journal.acknowledgeLostGenerations(user, [id])).toBe(true);
        restartServer();
        expect(journal.getLostGenerations(user, 'character:Seraphina.png:Seraphina - chat')).toEqual([]);
    });

    test.each([
        ['claimed by its page', async ({ generation, finish }) => {
            finish();
            await generation.claim();
        }],
        ['committed by the server', async ({ generation, finish }) => {
            generation.detach();
            finish();
            await settled(generation);
        }],
        ['cancelled', async ({ generation, response }) => {
            generation.cancel();
            response.end();
        }],
    ])('a reply that was %s is not reported lost after a restart', async (_name, settle) => {
        await settle(startGeneration('4'.repeat(32)));
        restartServer();
        expect(journal.getLostGenerations(user, 'character:Seraphina.png:Seraphina - chat')).toEqual([]);
    });

    test('a detached generation writes its reply into the chat when it finishes', async () => {
        const { generation, finish } = startGeneration('a'.repeat(32));
        generation.detach();
        finish();
        await settled(generation);

        expect(generation.commit.state).toBe('committed');
        const records = readChat();
        expect(records).toHaveLength(4);
        expect(records[3]).toMatchObject({ mes: 'The forest stirs.', extra: { server_generation: { pending: true } } });
        expect(records[0].chat_metadata.integrity).not.toBe('slug-1');
    });

    describe('the notification of a reply that nobody saw', () => {
        const entries = () => openNotifications(user.profile).map(({ kind, values }) => ({ kind, ...values }));

        async function writeAlone(id, { overrides, text } = {}) {
            const started = startGeneration(id, overrides);
            started.generation.detach();
            started.finish(text);
            await settled(started.generation);
            return started.generation;
        }

        test('has the start of the reply, without its markup and its reasoning, and names the chat', async () => {
            const { commit } = await writeAlone('a'.repeat(32), { text: `<think>Plan a <b>storm</b>.</think>\n<i>The forest</i>  stirs. ${'x'.repeat(5000)}` });

            expect(commit.state).toBe('committed');
            const [entry, ...others] = entries();
            expect(others).toEqual([]);
            expect(entry).toMatchObject({ kind: 'reply-ready', chat: 'Seraphina - chat', avatar: 'Seraphina.png', group: '' });
            expect(entry.preview).toMatch(/^The forest stirs\. x+$/);
            expect(entry.preview.length).toBeLessThanOrEqual(130);
        });

        test('is one for each chat', async () => {
            await writeAlone('a'.repeat(32));
            const next = chatRecords().length;
            await writeAlone('b'.repeat(32), { overrides: { index: next, anchor: getMessageIdentity(readChat()[next]) }, text: 'It rains.' });

            expect(readChat()).toHaveLength(5);
            expect(entries().map(({ preview }) => preview)).toEqual(['It rains.']);
        });

        test('is not sent while a page has the chat open, and goes when a page opens the chat', async () => {
            const events = await followChatEvents();
            try {
                await writeAlone('a'.repeat(32));
                expect(entries()).toEqual([]);
            } finally {
                await events.close();
            }
            fs.writeFileSync(chatFile, chatRecords().map(record => JSON.stringify(record)).join('\n'));
            await writeAlone('b'.repeat(32));
            expect(entries()).toHaveLength(1);
            const reader = await followChatEvents();
            await reader.close();
            expect(entries()).toEqual([]);
        });

        test('is sent when only an old tab of another account has the same chat open, which hears nothing', async () => {
            const oldTab = await followChatEvents('page-b', 'other');
            try {
                await expect(oldTab.next()).rejects.toThrow('Event stream ended');
                await writeAlone('a'.repeat(32));
                await (await followChatEvents('page-c', 'other')).close();
                expect(entries()).toHaveLength(1);
            } finally {
                await oldTab.close();
            }
        });

        test('is not sent for a reply that failed, that its page claimed, or that the user stopped', async () => {
            await writeAlone('a'.repeat(32), { text: ' ' });
            const claimed = startGeneration('b'.repeat(32));
            claimed.finish();
            await claimed.generation.claim();
            const stopped = startGeneration('c'.repeat(32));
            stopped.response.write('data: {"choices":[{"delta":{"content":"The forest"}}]}\n\n');
            stopped.generation.stopAndCommit();
            stopped.response.end();
            await settled(stopped.generation);

            expect(stopped.generation.commit.state).toBe('committed');
            expect(entries()).toEqual([]);
        });

        test('goes when the page comes back and saves the reply itself', async () => {
            const generation = await writeAlone('a'.repeat(32));
            await expect(generation.claim()).resolves.toBe('claimed');
            expect(entries()).toEqual([]);
        });

        test.each([
            ['dismissed', generation => dismissNotifications(user.profile, [generation.commit.notificationId])],
            ['read in its chat', async () => (await followChatEvents()).close()],
        ])('does not come back through its reply once it was %s', async (_name, end) => {
            const generation = await writeAlone('a'.repeat(32));
            expect(generation.getNewNotification()).toMatchObject({ kind: 'reply-ready' });
            await end(generation);
            expect(generation.getNewNotification()).toBeNull();
        });

        test('POST /outcome tells the next page of the tab, and holds the reply back for nobody', async () => {
            const app = express();
            app.use(express.json());
            app.use((request, _response, next) => {
                request.user = request.headers['x-user'] === 'other' ? { ...user, profile: { handle: 'other' } } : user;
                next();
            });
            app.use('/', registry.router);
            const server = await new Promise(resolve => {
                const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
            });
            const id = 'a'.repeat(32);
            const ask = async (headers = {}, asked = id) => {
                const response = await fetch(`http://127.0.0.1:${server.address().port}/outcome`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ id: asked }) });
                return response.ok ? await response.json() : response.status;
            };
            try {
                const { generation, finish } = startGeneration(id);
                generation.detach();
                expect(await ask()).toEqual({ isRunning: true, notification: null });
                finish();
                await settled(generation);
                expect(await ask()).toEqual({ isRunning: false, notification: expect.objectContaining({ kind: 'reply-ready' }) });
                expect(await ask({ 'x-user': 'other' })).toBe(404);
                for (const odd of [{ toString: 1 }, [id], 12345678, null]) expect(await ask({}, odd)).toBe(404);

                // The list decides, so another tab in which the user saw, dismissed or read the reply ends it here, too.
                openNotifications(user.profile);
                expect(await ask()).toEqual({ isRunning: false, notification: null });
            } finally {
                server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
        });
    });

    test('a page that claims the finished reply keeps the chat to itself', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        const { generation, finish } = startGeneration('b'.repeat(32));
        finish();
        expect(generation.commit.state).toBe('waiting');
        await expect(generation.claim()).resolves.toBe('claimed');

        jest.advanceTimersByTime(registry.testExports.COMMIT_GRACE_MS + 1);
        await settled(generation);
        expect(readChat()).toHaveLength(3);
    });

    test('an unclaimed reply is committed after the grace period', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        const { generation, finish } = startGeneration('c'.repeat(32));
        finish();
        jest.advanceTimersByTime(registry.testExports.COMMIT_GRACE_MS + 1);
        await settled(generation);
        expect(readChat()).toHaveLength(4);
    });

    test('a late claim takes the commit back so the page can save its own copy', async () => {
        const original = fs.readFileSync(chatFile, 'utf8');
        const { generation, finish } = startGeneration('d'.repeat(32));
        generation.detach();
        finish();
        await settled(generation);
        expect(readChat()).toHaveLength(4);

        await expect(generation.claim()).resolves.toBe('claimed');
        const records = readChat();
        expect(records).toHaveLength(3);
        expect(records[0].chat_metadata.integrity).toBe('slug-1');
        expect(records).toEqual(original.trim().split('\n').map(line => JSON.parse(line)));
    });

    test('a late claim leaves the commit alone once something else saved over it', async () => {
        const { generation, finish } = startGeneration('e'.repeat(32));
        generation.detach();
        finish();
        await settled(generation);
        const records = readChat();
        records[0].chat_metadata.integrity = 'someone-else';
        fs.writeFileSync(chatFile, records.map(record => JSON.stringify(record)).join('\n'));

        await expect(generation.claim()).resolves.toBe('committed');
        expect(readChat()).toHaveLength(4);
    });

    test('a written reply a page has shown stays, and its copy of the chat is dropped', async () => {
        const id = 'a1'.repeat(16);
        const { generation, finish } = startGeneration(id);
        generation.detach();
        finish();
        await settled(generation);
        expect(generation.commit.undo).not.toBeNull();

        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = user;
            next();
        });
        app.use('/api/resumable-generations', registry.router);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        try {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/resumable-generations/acknowledge`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: [id] }),
            });
            expect(response.status).toBe(204);
        } finally {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }

        expect(generation.commit.undo).toBeNull();
        await expect(generation.claim()).resolves.toBe('committed');
        expect(readChat()).toHaveLength(4);
    });

    test('a detached generation does not overwrite a chat that moved on', async () => {
        const { generation, finish } = startGeneration('f'.repeat(32));
        generation.detach();
        const records = [...chatRecords(), message('User', true, 'Never mind.', '2026-10-03T10:00:10.000Z')];
        fs.writeFileSync(chatFile, records.map(record => JSON.stringify(record)).join('\n'));
        finish();
        await settled(generation);

        expect(generation.commit).toMatchObject({ state: 'failed', reason: 'chat-changed' });
        expect(readChat()).toEqual(records);
    });

    test('a stop from the page keeps a reply out of the chat even when the upstream already finished it', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        const { generation, finish } = startGeneration('5'.repeat(32));
        finish();
        expect(generation.commit.state).toBe('waiting');
        await expect(generation.stop()).resolves.toBe('cancelled');

        // Neither the page going away nor the grace period writes it any more.
        generation.detach();
        jest.advanceTimersByTime(registry.testExports.COMMIT_GRACE_MS + 1);
        await settled(generation);
        expect(readChat()).toHaveLength(3);
    });

    test('a stop takes back a reply the server wrote while its page was away', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        const original = readChat();
        const { generation, finish } = startGeneration('6'.repeat(32));
        finish();
        jest.advanceTimersByTime(registry.testExports.COMMIT_GRACE_MS + 1);
        await settled(generation);
        expect(readChat()).toHaveLength(4);

        await expect(generation.stop()).resolves.toBe('cancelled');
        expect(readChat()).toEqual(original);
    });

    test('a stop while the reply runs stops the upstream request', async () => {
        const { generation, response } = startGeneration('7'.repeat(32));
        // The provider handler ends the response once its upstream request is aborted.
        const abortUpstream = jest.fn(() => response.end());
        generation.onCancel(abortUpstream);
        response.write('data: {"choices":[{"delta":{"content":"The forest"}}]}\n\n');

        await expect(generation.stop()).resolves.toBe('cancelled');
        expect(abortUpstream).toHaveBeenCalledTimes(1);
        generation.detach();
        await settled(generation);
        expect(readChat()).toHaveLength(3);
    });

    test('POST /cancel stops a finished reply, and pages following the chat drop it', async () => {
        const id = '8'.repeat(32);
        const { generation, finish } = startGeneration(id);
        const owner = await followChatEvents('page-a');
        const other = await followChatEvents('page-b');
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = user;
            next();
        });
        app.use('/api/resumable-generations', registry.router);
        const server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        try {
            await other.next();
            finish();
            let pending;
            do {
                pending = await other.next();
            } while (pending[0]?.state !== 'waiting');

            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/resumable-generations/cancel`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id }),
            });
            expect(response.status).toBe(204);
            expect(generation.commit.state).toBe('cancelled');
            expect(await other.next()).toEqual([]);

            // The page that stopped it leaving the chat does not get it written either.
            await owner.close();
            await settled(generation);
            expect(readChat()).toHaveLength(3);
        } finally {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
            await owner.close().catch(() => undefined);
            await other.close();
        }
    });

    test('a reply replaced in the registry by a newer request with its id gives its bytes back once committed', async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
        const id = '9'.repeat(32);
        const { generation: superseded, finish } = startGeneration(id);
        finish();
        expect(superseded.commit.state).toBe('waiting');
        expect(registry.testExports.totalBufferedBytes).toBeGreaterThan(0);

        const { generation: replacement } = startGeneration(id);
        expect(registry.testExports.generations.get(replacement.key)).toBe(replacement);
        await superseded.runCommit();

        expect(superseded.commit.state).toBe('committed');
        expect(registry.testExports.totalBufferedBytes).toBe(replacement.size);
    });

    test('stop-and-keep commits what was generated before the stop', async () => {
        const { generation, response } = startGeneration('0'.repeat(31) + '1');
        response.write('data: {"choices":[{"delta":{"content":"The forest"}}]}\n\n');
        generation.stopAndCommit();
        // The provider handler ends the response once its upstream request is aborted.
        response.end();
        await settled(generation);

        expect(generation.commit.state).toBe('committed');
        expect(readChat()[3].mes).toBe('The forest');
    });
});
