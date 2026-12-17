import { afterEach, describe, expect, jest, test } from '@jest/globals';
import * as childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Response as NodeFetchResponse } from 'node-fetch';

import { CHAT_COMPLETION_SOURCES } from '../../../src/constants.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

function readRepoFile(relativePath) {
    return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('streaming connection polling and decoding', () => {
    test('pollStreamingRequestConnection skips netstat polling on Node for win32/darwin', async () => {
        jest.resetModules();
        const execFileMock = jest.fn();
        await jest.unstable_mockModule('node:os', () => ({
            ...os,
            platform: () => 'win32',
            default: { ...os, platform: () => 'win32' },
        }));
        await jest.unstable_mockModule('node:child_process', () => ({
            ...childProcess,
            execFile: execFileMock,
            default: { ...childProcess, execFile: execFileMock },
        }));

        const checker = await import('../../../src/connection-state-checker.js');
        const { pollStreamingRequestConnection } = await import('../../../src/util.js');

        expect(checker.usesNetstatPolling('win32')).toBe(true);
        expect(checker.usesNetstatPolling('darwin')).toBe(true);
        expect(checker.usesNetstatPolling('linux')).toBe(false);

        const stop = pollStreamingRequestConnection(
            { socket: { destroyed: false, localAddress: '127.0.0.1', localPort: 8080, remoteAddress: '127.0.0.2', remotePort: 5555 } },
            { writableEnded: false, destroyed: false },
            jest.fn(),
        );
        await new Promise(resolve => setImmediate(resolve));
        stop();

        // Under Node (!isBunRuntime()), netstat must never be spawned.
        expect(execFileMock).not.toHaveBeenCalled();
    });

    test('gemini-long-decode fast-paths ordinary chunks without JSON.parse', async () => {
        const { continueGenerateContentStream } = await import('../../../src/gemini-long-decode.js');

        const parseSpy = jest.spyOn(JSON, 'parse');
        const plain1 = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hello ' }] } }] })}\r\n\r\n`;
        const plain2 = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'world' }] } }] })}\r\n\r\n`;
        const body = Readable.from([plain1, plain2], { objectMode: true });

        const response = continueGenerateContentStream(
            { ok: true, status: 200, statusText: 'OK', body },
            jest.fn(),
            new AbortController().signal,
        );

        const chunks = [];
        for await (const part of response.body) {
            chunks.push(Buffer.from(part));
        }
        expect(Buffer.concat(chunks).toString('utf8')).toBe(plain1 + plain2);
        expect(parseSpy).not.toHaveBeenCalled();
    });

    test('Responses and Interactions SSE streaming preserve split multi-byte UTF-8 via StringDecoder', async () => {
        jest.resetModules();
        const { default: actualNodeFetch } = await import('node-fetch');
        const nodeFetchMock = jest.fn((url, options) => actualNodeFetch(url, options));
        await jest.unstable_mockModule('node-fetch', () => ({ default: nodeFetchMock }));

        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-utf8-stream-'));
        const configPath = path.join(tempRoot, 'config.yaml');
        fs.writeFileSync(configPath, readRepoFile('default/config.yaml'));

        let server;
        try {
            const { setConfigFilePath } = await import('../../../src/util.js');
            setConfigFilePath(configPath);
            const { router: chatCompletionsRouter } = await import('../../../src/endpoints/backends/chat-completions.js');
            const { SecretManager, SECRET_KEYS } = await import('../../../src/endpoints/secrets.js');
            const secretManager = new SecretManager({ root: tempRoot, backups: tempRoot });
            secretManager.writeSecret(SECRET_KEYS.OPENAI, 'test-openai-key');
            secretManager.writeSecret(SECRET_KEYS.MAKERSUITE, 'test-google-key');

            const app = express();
            app.use(express.json());
            app.use((req, _res, next) => {
                req.user = { directories: { root: tempRoot, backups: tempRoot } };
                next();
            });
            app.use('/api/backends/chat-completions', chatCompletionsRouter);
            await new Promise(resolve => {
                server = app.listen(0, '127.0.0.1', resolve);
            });
            const baseUrl = `http://127.0.0.1:${server.address().port}`;

            const multiByteText = '日本語テスト🚀';
            const responsesPayload = Buffer.from(
                `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: multiByteText })}\n\n`
                + 'data: [DONE]\n\n',
                'utf8',
            );
            const splitAt = responsesPayload.indexOf(Buffer.from('🚀', 'utf8')) + 2;

            nodeFetchMock.mockImplementationOnce(async () => new NodeFetchResponse(
                Readable.from([responsesPayload.subarray(0, splitAt), responsesPayload.subarray(splitAt)], { objectMode: false }),
                { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
            ));

            const res = await fetch(`${baseUrl}/api/backends/chat-completions/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI_RESPONSES,
                    model: 'gpt-4.1',
                    stream: true,
                    max_tokens: 64,
                    messages: [{ role: 'user', content: 'Hi' }],
                }),
            });

            const bodyText = await res.text();
            expect(bodyText).toContain(multiByteText);
            expect(bodyText).not.toContain('\uFFFD');

            // Interactions API streaming path also preserves split multi-byte UTF-8 via StringDecoder.
            const interactionPayload = Buffer.from(
                `data: ${JSON.stringify({ event_type: 'content.delta', delta: { type: 'text', text: multiByteText } })}\n\n`
                + `data: ${JSON.stringify({ event_type: 'interaction.complete', interaction: { status: 'completed' } })}\n\n`,
                'utf8',
            );
            const interactionSplitAt = interactionPayload.indexOf(Buffer.from('🚀', 'utf8')) + 2;

            nodeFetchMock.mockImplementationOnce(async () => new NodeFetchResponse(
                Readable.from([interactionPayload.subarray(0, interactionSplitAt), interactionPayload.subarray(interactionSplitAt)], { objectMode: false }),
                { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
            ));

            const interRes = await fetch(`${baseUrl}/api/backends/chat-completions/generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_completion_source: CHAT_COMPLETION_SOURCES.MAKERSUITE,
                    model: 'gemini-3-flash-preview',
                    use_interactions_api: true,
                    stream: true,
                    max_tokens: 64,
                    messages: [{ role: 'user', content: 'Hi' }],
                }),
            });

            const interBodyText = await interRes.text();
            expect(interBodyText).toContain(multiByteText);
            expect(interBodyText).not.toContain('\uFFFD');
        } finally {
            if (server) {
                await new Promise(resolve => server.close(resolve));
            }
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });
});
