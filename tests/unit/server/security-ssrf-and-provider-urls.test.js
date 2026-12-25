import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import multer from 'multer';

import { CHAT_COMPLETION_SOURCES } from '../../../src/constants.js';
import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { Response: FetchResponse } = await import('node-fetch');
const fetchMock = jest.fn();

await jest.unstable_mockModule('node-fetch', () => ({
    default: fetchMock,
}));

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-ssrf-provider-urls-'));
const configPath = path.join(tempRoot, 'config.yaml');
fs.writeFileSync(configPath, fs.readFileSync(path.join(repoRoot, 'default', 'config.yaml'), 'utf8'));
setConfigFilePath(configPath);
const previousDataRoot = global.DATA_ROOT;
global.DATA_ROOT = tempRoot;

const {
    encodeSafePathSegment,
    fetchUntrustedUrl,
    InvalidProviderParameterError,
    isHostMatchingDomain,
    isSafePathSegment,
    isSafeSubdomainLabel,
    isSafeVertexRegion,
    normalizeSafeMultiSegmentPath,
} = await import('../../../src/provider-url-validation.js');
const { requestWithNodeHttp } = await import('../../../src/external-media-import.js');
const { getUntrustedRequestAgent } = await import('../../../src/private-request-filter.js');
const { SecretManager, SECRET_KEYS } = await import('../../../src/endpoints/secrets.js');
const { router: azureRouter } = await import('../../../src/endpoints/azure.js');
const { getGoogleApiConfig, router: googleRouter } = await import('../../../src/endpoints/google.js');
const { getMakerSuiteBatchVector, getVertexBatchVector } = await import('../../../src/vectors/google-vectors.js');
const { getOpenAIBatchVector } = await import('../../../src/vectors/openai-vectors.js');
const { router: chatCompletionsRouter } = await import('../../../src/endpoints/backends/chat-completions.js');
const { router: openaiRouter } = await import('../../../src/endpoints/openai.js');
const { router: minimaxRouter } = await import('../../../src/endpoints/minimax.js');
const { router: sdRouter } = await import('../../../src/endpoints/stable-diffusion.js');
const { router: speechRouter } = await import('../../../src/endpoints/speech.js');
const { router: hordeRouter } = await import('../../../src/endpoints/horde.js');
const { router: contentRouter } = await import('../../../src/endpoints/content-manager.js');
const { router: searchRouter } = await import('../../../src/endpoints/search.js');
const { router: assetsRouter } = await import('../../../src/endpoints/assets.js');
const { default: corsProxyMiddleware } = await import('../../../src/middleware/corsProxy.js');

const userRoot = path.join(tempRoot, 'user');
const directories = {
    root: userRoot,
    backups: path.join(userRoot, 'backups'),
    assets: path.join(userRoot, 'assets'),
    characters: path.join(userRoot, 'characters'),
    comfyWorkflows: path.join(userRoot, 'comfy'),
    uploads: path.join(userRoot, 'uploads'),
};
for (const dir of Object.values(directories)) {
    fs.mkdirSync(dir, { recursive: true });
}

const secrets = new SecretManager(directories);
const ALL_SECRETS = {
    [SECRET_KEYS.AZURE_TTS]: 'azure-tts-secret',
    [SECRET_KEYS.AZURE_OPENAI]: 'azure-openai-secret',
    [SECRET_KEYS.MAKERSUITE]: 'makersuite-secret',
    [SECRET_KEYS.VERTEXAI]: 'vertex-secret',
    [SECRET_KEYS.OPENROUTER]: 'openrouter-secret-token',
    [SECRET_KEYS.OPENAI]: 'openai-secret',
    [SECRET_KEYS.CHUTES]: 'chutes-secret',
    [SECRET_KEYS.MINIMAX]: 'minimax-secret',
    [SECRET_KEYS.HUGGINGFACE]: 'hf-secret',
    [SECRET_KEYS.BFL]: 'bfl-secret',
    [SECRET_KEYS.FALAI]: 'fal-secret',
    [SECRET_KEYS.WORKERS_AI]: 'workers-ai-secret',
    [SECRET_KEYS.ELEVENLABS]: 'elevenlabs-secret',
    [SECRET_KEYS.COMFY_RUNPOD]: 'runpod-secret',
};
for (const [key, value] of Object.entries(ALL_SECRETS)) {
    secrets.writeSecret(key, value);
}

/** @type {import('node:http').Server} */
let server;
let baseUrl;
let serverPort;

function makeMockResponse(status, body = Buffer.alloc(0), headers = {}) {
    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const stream = Readable.from([buffer]);
    const destroySpy = jest.spyOn(stream, 'destroy');
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText: status === 200 ? 'OK' : 'Status',
        headers: {
            get: name => headers[String(name).toLowerCase()] ?? null,
        },
        body: stream,
        destroySpy,
    };
}

async function postJson(route, body) {
    const response = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    return {
        status: response.status,
        contentType: response.headers.get('content-type') || '',
        text,
        json: (() => {
            try {
                return JSON.parse(text);
            } catch {
                return null;
            }
        })(),
    };
}

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const upload = multer({ dest: directories.uploads });
    app.use((req, _res, next) => {
        req.user = { directories, profile: { handle: 'security-user', name: 'Security' } };
        next();
    });
    app.use('/api/azure', azureRouter);
    app.use('/api/google', googleRouter);
    app.use('/api/backends/chat-completions', chatCompletionsRouter);
    app.post('/api/openai/chutes/transcribe-audio', upload.single('avatar'));
    app.use('/api/openai', openaiRouter);
    app.use('/api/minimax', minimaxRouter);
    app.use('/api/sd', sdRouter);
    app.use('/api/speech', speechRouter);
    app.use('/api/horde', hordeRouter);
    app.use('/api/content', contentRouter);
    app.use('/api/search', searchRouter);
    app.use('/api/assets', assetsRouter);
    app.all('/proxy/:url', corsProxyMiddleware);

    server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    serverPort = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    baseUrl = `http://127.0.0.1:${serverPort}`;
});

beforeEach(() => {
    for (const method of ['debug', 'info', 'warn', 'error', 'log']) {
        jest.spyOn(console, method).mockImplementation(() => {});
    }
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new FetchResponse(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    }));
});

afterEach(() => {
    jest.restoreAllMocks();
});

afterAll(async () => {
    if (server) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
    global.DATA_ROOT = previousDataRoot;
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5 });
});

describe('provider-url-validation helpers', () => {
    test('isSafeSubdomainLabel validates single DNS labels', () => {
        expect(isSafeSubdomainLabel('eastus')).toBe(true);
        expect(isSafeSubdomainLabel('eastus2')).toBe(true);
        expect(isSafeSubdomainLabel('us-central1')).toBe(true);
        expect(isSafeSubdomainLabel('chutes-whisper-large-v3')).toBe(true);
        expect(isSafeSubdomainLabel('a')).toBe(true);
        expect(isSafeSubdomainLabel('a'.repeat(63))).toBe(true);

        for (const bad of ['', '-lead', 'trail-', 'evil.com', 'evil.com#', 'evil@host', 'a/b', 'a?b', 'a'.repeat(64), null, undefined, 123, {}]) {
            expect(isSafeSubdomainLabel(bad)).toBe(false);
        }
    });

    test('isSafeVertexRegion accepts global and DNS labels only', () => {
        expect(isSafeVertexRegion('global')).toBe(true);
        expect(isSafeVertexRegion('us-central1')).toBe(true);
        expect(isSafeVertexRegion('europe-west4')).toBe(true);
        expect(isSafeVertexRegion('evil.com/')).toBe(false);
        expect(isSafeVertexRegion('us-central1@evil.com')).toBe(false);
        expect(isSafeVertexRegion('')).toBe(false);
    });

    test('isSafePathSegment and encodeSafePathSegment reject traversal and delimiters', () => {
        expect(isSafePathSegment('flux-pro-1.1')).toBe(true);
        expect(isSafePathSegment('abc_123')).toBe(true);
        expect(encodeSafePathSegment('gpt-4o_1.0')).toBe('gpt-4o_1.0');
        expect(encodeSafePathSegment('my model')).toBe('my%20model');

        for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a?b', 'a#b', 'a@evil.com', '%2e%2e', 'a\r\nb', 'a\0b', null, 42, {}]) {
            expect(isSafePathSegment(bad)).toBe(false);
            expect(encodeSafePathSegment(bad)).toBeNull();
        }
    });

    test('normalizeSafeMultiSegmentPath enforces segment count, character rules, and optional @ prefix', () => {
        expect(normalizeSafeMultiSegmentPath('stabilityai/sdxl', { minSegments: 1, maxSegments: 2 })).toBe('stabilityai/sdxl');
        expect(normalizeSafeMultiSegmentPath('flux-pro/v1.1', { minSegments: 1, maxSegments: 4 })).toBe('flux-pro/v1.1');
        expect(normalizeSafeMultiSegmentPath('@cf/stabilityai/stable-diffusion-xl-base-1.0', { minSegments: 1, maxSegments: 4, allowAtPrefix: true }))
            .toBe('@cf/stabilityai/stable-diffusion-xl-base-1.0');
        expect(normalizeSafeMultiSegmentPath('@cf/org/model', { minSegments: 1, maxSegments: 4 })).toBeNull();

        for (const bad of ['', '../secret', 'org/../secret', 'org/.', 'org//model', '/org/model', 'org/model/', 'org/model?x=1', 'org/model#frag', 'org\\model', 'a/b/c/d/e', 'org/%2e%2e', null, 9]) {
            expect(normalizeSafeMultiSegmentPath(bad, { minSegments: 1, maxSegments: 4 })).toBeNull();
        }
        for (const badAt of ['@', '@.', '@..', 'org/@cf', '@cf/../evil', '@cf/org/model?x=1']) {
            expect(normalizeSafeMultiSegmentPath(badAt, { minSegments: 1, maxSegments: 4, allowAtPrefix: true })).toBeNull();
        }
    });

    test('isHostMatchingDomain matches exact domains and subdomains without substring confusion', () => {
        expect(isHostMatchingDomain('chub.ai', 'chub.ai')).toBe(true);
        expect(isHostMatchingDomain('www.chub.ai', 'chub.ai')).toBe(true);
        expect(isHostMatchingDomain('API.CHUB.AI.', 'chub.ai')).toBe(true);

        expect(isHostMatchingDomain('evil-chub.ai', 'chub.ai')).toBe(false);
        expect(isHostMatchingDomain('chub.ai.evil.com', 'chub.ai')).toBe(false);
        expect(isHostMatchingDomain('', 'chub.ai')).toBe(false);
        expect(isHostMatchingDomain(null, 'chub.ai')).toBe(false);
    });

    test('fetchUntrustedUrl checks redirects, discards redirect bodies, normalizes response helpers, and blocks private IPs', async () => {
        const hop1 = makeMockResponse(302, 'redirect-body', { location: '/step-2' });
        const hop2 = makeMockResponse(307, 'redirect-body-2', { location: 'https://cdn.example.net/final.txt' });
        const finalResp = makeMockResponse(200, 'hello-world', { 'content-type': 'text/plain' });
        const requestImpl = jest.fn()
            .mockResolvedValueOnce(hop1)
            .mockResolvedValueOnce(hop2)
            .mockResolvedValueOnce(finalResp);

        const result = await fetchUntrustedUrl('https://origin.example.com/start', { requestImpl });

        expect(result.ok).toBe(true);
        expect(result.url).toBe('https://cdn.example.net/final.txt');
        expect(await result.text()).toBe('hello-world');
        expect(Buffer.from(await result.arrayBuffer()).toString('utf8')).toBe('hello-world');
        expect(hop1.destroySpy).toHaveBeenCalled();
        expect(hop2.destroySpy).toHaveBeenCalled();
        for (const [, options] of requestImpl.mock.calls) {
            expect(options.agent).toBe(getUntrustedRequestAgent());
            expect(options.redirect).toBe('manual');
        }

        await expect(fetchUntrustedUrl('file:///etc/passwd', { requestImpl })).rejects.toThrow(/Unsupported protocol/);
        await expect(fetchUntrustedUrl('https://user:pass@example.com/', { requestImpl })).rejects.toThrow(/embedded credentials/);

        const badRedirect = jest.fn().mockResolvedValueOnce(makeMockResponse(302, '', { location: 'https://user:pass@evil.example/' }));
        await expect(fetchUntrustedUrl('https://origin.example.com/', { requestImpl: badRedirect })).rejects.toThrow(/embedded credentials/);
        expect(badRedirect).toHaveBeenCalledTimes(1);

        const disallowedHop = jest.fn().mockResolvedValueOnce(makeMockResponse(302, '', { location: 'https://blocked.example/' }));
        await expect(fetchUntrustedUrl('https://allowed.example/', {
            requestImpl: disallowedHop,
            validateUrl: urlObj => urlObj.hostname === 'allowed.example',
        })).rejects.toThrow(/failed validation/);
        expect(disallowedHop).toHaveBeenCalledTimes(1);

        const loopImpl = jest.fn(async () => makeMockResponse(302, '', { location: 'https://origin.example.com/again' }));
        await expect(fetchUntrustedUrl('https://origin.example.com/start', { requestImpl: loopImpl, maxRedirects: 2 })).rejects.toThrow(/Too many redirects/);
        expect(loopImpl).toHaveBeenCalledTimes(3);

        const hangImpl = jest.fn((_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
        }));
        await expect(fetchUntrustedUrl('https://origin.example.com/slow', { requestImpl: hangImpl, timeoutMs: 25 })).rejects.toThrow(/timed out/);

        // Exercise requestWithNodeHttp directly because Jest runs under Node.js while Bun selects this transport at runtime.
        await expect(fetchUntrustedUrl(`http://127.0.0.1:${serverPort}/`, { requestImpl: requestWithNodeHttp, timeoutMs: 3000 }))
            .rejects.toThrow(/Blocked request to private IP address|private IP address/);
    });
});

describe('Tier 1: provider hostname and secret exfiltration guards', () => {
    test('Azure TTS rejects invalid region labels on /list and /generate without fetching', async () => {
        for (const badRegion of ['evil.com#', 'evil.com@', 'eastus/../../x', '-eastus', '']) {
            expect((await postJson('/api/azure/list', { region: badRegion })).status).toBe(400);
            expect((await postJson('/api/azure/generate', { region: badRegion, voice: 'en-US-AriaNeural', text: 'hi' })).status).toBe(400);
        }
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('Google and Vertex helpers and routes reject invalid region, projectId, and model values', async () => {
        const makeReq = body => /** @type {any} */ ({ user: { directories }, body });

        await expect(getGoogleApiConfig(makeReq({ api: 'vertexai', vertexai_region: 'evil.com#' }), 'gemini-2.5-flash'))
            .rejects.toBeInstanceOf(InvalidProviderParameterError);
        await expect(getGoogleApiConfig(makeReq({ api: 'vertexai', vertexai_region: 'us-central1', vertexai_express_project_id: '../evil' }), 'gemini-2.5-flash'))
            .rejects.toBeInstanceOf(InvalidProviderParameterError);
        await expect(getGoogleApiConfig(makeReq({ api: 'makersuite' }), '../evil?x=1'))
            .rejects.toBeInstanceOf(InvalidProviderParameterError);

        // Catalog discovery calls getGoogleApiConfig with an empty model string to read baseUrl and headers.
        const catalogConfig = await getGoogleApiConfig(makeReq({ api: 'makersuite' }), '', 'predict');
        expect(catalogConfig.baseUrl).toContain('generativelanguage.googleapis.com');

        expect((await postJson('/api/google/generate-image', { api: 'vertexai', vertexai_region: 'evil.com#', prompt: 'cat' })).status).toBe(400);
        expect((await postJson('/api/google/generate-image', { api: 'vertexai', vertexai_region: 'us-central1', vertexai_express_project_id: '../other', prompt: 'cat' })).status).toBe(400);
        expect((await postJson('/api/google/generate-native-tts', { text: 'hi', voice: 'Zephyr', model: '../evil' })).status).toBe(400);
        expect((await postJson('/api/google/caption-image', { image: 'data:image/png;base64,AA==', prompt: 'hi', model: '../evil' })).status).toBe(400);

        await expect(getMakerSuiteBatchVector(['hello'], '../evil', makeReq({ api: 'makersuite' }))).rejects.toThrow(/Invalid Google/);
        await expect(getVertexBatchVector(['hello'], '', makeReq({ api: 'vertexai' }))).rejects.toThrow(/Invalid Vertex/);
        await expect(getVertexBatchVector(['hello'], 'text-embedding-005', makeReq({ api: 'vertexai', vertexai_region: 'evil.com#' }))).rejects.toThrow(/Invalid Vertex/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('Google native TTS resolves an empty configured model to the Gemini default', async () => {
        const audio = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: 'AA==' } }] } }] };
        fetchMock.mockResolvedValueOnce(new FetchResponse(JSON.stringify(audio), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));

        const reply = await postJson('/api/google/generate-native-tts', {
            api: 'makersuite',
            text: 'hi',
            voice: 'Zephyr',
            model: '',
        });

        expect(reply.status).toBe(200);
        expect(fetchMock.mock.calls[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent');
    });

    test('Chat Completions rejects invalid Vertex region/projectId/model and Azure deployment names, and returns JSON for /bias', async () => {
        expect((await postJson('/api/backends/chat-completions/generate', {
            chat_completion_source: CHAT_COMPLETION_SOURCES.VERTEXAI,
            vertexai_auth_mode: 'express',
            vertexai_region: 'evil.com#',
            model: 'gemini-2.5-flash',
            messages: [{ role: 'user', content: 'hi' }],
        })).status).toBe(400);

        expect((await postJson('/api/backends/chat-completions/generate', {
            chat_completion_source: CHAT_COMPLETION_SOURCES.VERTEXAI,
            vertexai_auth_mode: 'express',
            vertexai_region: 'us-central1',
            vertexai_express_project_id: '../evil',
            model: 'gemini-2.5-flash',
            messages: [{ role: 'user', content: 'hi' }],
        })).status).toBe(400);

        expect((await postJson('/api/backends/chat-completions/generate', {
            chat_completion_source: CHAT_COMPLETION_SOURCES.MAKERSUITE,
            model: '../evil?key=1',
            messages: [{ role: 'user', content: 'hi' }],
        })).status).toBe(400);

        expect((await postJson('/api/backends/chat-completions/status', {
            chat_completion_source: CHAT_COMPLETION_SOURCES.VERTEXAI,
            vertexai_auth_mode: 'express',
            vertexai_region: 'evil.com#',
        })).status).toBe(400);

        expect((await postJson('/api/backends/chat-completions/status', {
            chat_completion_source: CHAT_COMPLETION_SOURCES.VERTEXAI,
            vertexai_auth_mode: 'express',
            vertexai_region: 'us-central1',
            vertexai_express_project_id: '../evil',
        })).status).toBe(400);

        for (const badDep of ['..', '../other', 'dep?api=1', 'dep#frag', 'dep@evil.com']) {
            expect((await postJson('/api/backends/chat-completions/generate', {
                chat_completion_source: CHAT_COMPLETION_SOURCES.AZURE_OPENAI,
                azure_base_url: 'https://my-resource.openai.azure.com',
                azure_deployment_name: badDep,
                azure_api_version: '2025-04-01-preview',
                messages: [{ role: 'user', content: 'hi' }],
            })).status).toBe(400);

            expect((await postJson('/api/backends/chat-completions/status', {
                chat_completion_source: CHAT_COMPLETION_SOURCES.AZURE_OPENAI,
                azure_base_url: 'https://my-resource.openai.azure.com',
                azure_deployment_name: badDep,
                azure_api_version: '2025-04-01-preview',
            })).status).toBe(400);
        }
        expect(fetchMock).not.toHaveBeenCalled();

        const biasRes = await postJson('/api/backends/chat-completions/bias?model=claude', []);
        expect(biasRes.status).toBe(200);
        expect(biasRes.contentType).toContain('application/json');
        expect(biasRes.json).toEqual({});
    });

    test('Google /caption-image answers { error: true } when the upstream error body is not JSON', async () => {
        fetchMock.mockResolvedValueOnce(new FetchResponse('<html><body>Bad Gateway</body></html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' },
        }));

        const res = await postJson('/api/google/caption-image', {
            image: 'data:image/png;base64,AA==',
            prompt: 'describe',
            model: 'gemini-2.5-flash',
        });

        expect(res.status).toBe(500);
        expect(res.json).toEqual({ error: true });
    });

    test('OpenAI /caption-image does not leak OpenRouter secret to reverse_proxy, and Chutes endpoints validate subdomain labels', async () => {
        fetchMock.mockResolvedValueOnce(new FetchResponse(JSON.stringify({
            choices: [{ message: { content: 'a caption' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

        const proxyRes = await postJson('/api/openai/caption-image', {
            api: 'openrouter',
            reverse_proxy: 'https://attacker.example',
            model: 'openai/gpt-4o',
            prompt: 'describe',
            image: 'data:image/png;base64,AA==',
        });
        expect(proxyRes.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('https://attacker.example/chat/completions');
        expect(fetchMock.mock.calls[0][1].headers.Authorization).not.toContain('openrouter-secret-token');
        expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer ');

        fetchMock.mockReset();
        const form = new FormData();
        form.append('model', 'evil.com#');
        form.append('avatar', new Blob([Buffer.from('RIFF')], { type: 'audio/wav' }), 'clip.wav');
        const transcribeRes = await fetch(`${baseUrl}/api/openai/chutes/transcribe-audio`, { method: 'POST', body: form });
        await transcribeRes.text();
        expect(transcribeRes.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();

        await expect(getOpenAIBatchVector(['hi'], 'chutes', directories, 'evil.com#')).rejects.toThrow(/Invalid model name/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('MiniMax TTS strictly allowlists official MiniMax apiHost origins', async () => {
        for (const badHost of ['https://attacker.example', 'http://api.minimax.io', 'https://api.minimax.io.evil.com', 'https://api.minimax.io@evil.com']) {
            const res = await postJson('/api/minimax/generate-voice', {
                text: 'hello',
                voiceId: 'voice-1',
                apiHost: badHost,
            });
            expect(res.status).toBe(400);
        }
        expect(fetchMock).not.toHaveBeenCalled();

        for (const okHost of ['https://api.minimax.io', 'https://api.minimaxi.chat', 'https://api.minimax.chat', 'https://api.minimax.io///']) {
            fetchMock.mockResolvedValueOnce(new FetchResponse(JSON.stringify({
                base_resp: { status_code: 0 },
                data: { audio: '0102' },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

            const res = await postJson('/api/minimax/generate-voice', {
                text: 'hello',
                voiceId: 'voice-1',
                apiHost: okHost,
            });
            expect(res.status).toBe(200);
        }
        expect(fetchMock.mock.calls.map(c => c[0])).toEqual([
            'https://api.minimax.io/v1/t2a_v2',
            'https://api.minimaxi.chat/v1/t2a_v2',
            'https://api.minimax.chat/v1/t2a_v2',
            'https://api.minimax.io/v1/t2a_v2',
        ]);
    });
});

describe('Tier 2: provider path traversal, linear parsing, and safe response types', () => {
    test('Stable Diffusion validates HF, ElectronHub, BFL, FAL, and Workers AI paths and sets explicit response content types', async () => {
        expect((await postJson('/api/sd/huggingface/generate', { model: '../evil', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/sd/huggingface/generate', { model: 'a/b/c', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/sd/electronhub/sizes', { model: '../evil' })).status).toBe(400);
        expect((await postJson('/api/sd/bfl/generate', { model: '../evil', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/sd/bfl/generate', { model: 'a/b', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/sd/falai/generate', { model: '../evil', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/sd/falai/generate', { model: 'a/b/c/d/e', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/sd/workersai/models', { account_id: '..' })).status).toBe(400);
        expect((await postJson('/api/sd/workersai/generate', { account_id: '..', model: '@cf/org/model', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/sd/workersai/generate', { account_id: 'acct-1', model: '@cf/../evil', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/sd/workersai/generate', { account_id: 'acct-1', model: 'org/@cf', prompt: 'p' })).status).toBe(400);
        expect((await postJson('/api/backends/chat-completions/status', {
            chat_completion_source: 'workers_ai',
            workers_ai_account_id: '..',
        })).status).toBe(400);
        expect((await postJson('/api/backends/chat-completions/generate', {
            chat_completion_source: 'workers_ai',
            workers_ai_account_id: '..',
            messages: [{ role: 'user', content: 'hi' }],
        })).status).toBe(400);
        expect((await postJson('/api/backends/chat-completions/multimodal-models/workers_ai', {
            workers_ai_account_id: '..',
        })).status).toBe(400);
        expect((await postJson('/api/openai/caption-image', {
            api: 'workers_ai',
            workers_ai_account_id: '..',
            image: 'data:image/png;base64,AA==',
            prompt: 'describe',
        })).status).toBe(400);
        expect((await postJson('/api/openai/workers-ai/models/embedding', {
            workers_ai_account_id: '..',
        })).status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(new FetchResponse(JSON.stringify({ result: { image: 'AA==' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        const cfRes = await postJson('/api/sd/workersai/generate', {
            account_id: 'acct-1',
            model: '@cf/stabilityai/stable-diffusion-xl-base-1.0',
            prompt: 'forest',
        });
        expect(cfRes.status).toBe(200);
        expect(fetchMock.mock.calls[0][0]).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/ai/run/@cf/stabilityai/stable-diffusion-xl-base-1.0');

        const workflowsRes = await postJson('/api/sd/comfy/workflows', {});
        expect(workflowsRes.status).toBe(200);
        expect(workflowsRes.contentType).toContain('application/json');

        const saveWorkflowRes = await postJson('/api/sd/comfy/save-workflow', { file_name: 'demo.json', workflow: '{}' });
        expect(saveWorkflowRes.status).toBe(200);
        expect(saveWorkflowRes.contentType).toContain('application/json');

        fetchMock.mockRejectedValueOnce(new Error('<script>alert(1)</script>'));
        const comfyErr = await postJson('/api/sd/comfy/generate', { url: 'http://127.0.0.1:8188', prompt: '{}' });
        expect(comfyErr.status).toBe(500);
        expect(comfyErr.contentType).toContain('text/plain');

        fetchMock.mockRejectedValueOnce(new Error('<b>runpod-err</b>'));
        const runpodErr = await postJson('/api/sd/comfyrunpod/generate', { url: 'https://api.runpod.example', prompt: '{"prompt":{}}' });
        expect(runpodErr.status).toBe(500);
        expect(runpodErr.contentType).toContain('text/plain');

        fetchMock.mockRejectedValueOnce(new Error('<em>fal-err</em>'));
        const falErr = await postJson('/api/sd/falai/generate', { model: 'flux/dev', prompt: 'sky' });
        expect(falErr.status).toBe(500);
        expect(falErr.contentType).toContain('text/plain');
    });

    test('ElevenLabs validates voiceId and historyItemId and parses /voices/add data URIs in linear time', async () => {
        expect((await postJson('/api/speech/elevenlabs/synthesize', { voiceId: '../voices', request: { text: 'hi' } })).status).toBe(400);
        expect((await postJson('/api/speech/elevenlabs/history-audio', { historyItemId: '../voices' })).status).toBe(400);
        expect((await postJson('/api/speech/elevenlabs/voices/add', { name: 'v', files: 'not-an-array' })).status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(new FetchResponse(JSON.stringify({ voice_id: 'v-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        const start = performance.now();
        const addRes = await postJson('/api/speech/elevenlabs/voices/add', {
            name: 'OpusVoice',
            files: [
                'data:audio/webm;codecs=opus;base64,AAAA',
                `data:${'a'.repeat(100_000)}`,
            ],
        });
        const elapsedMs = performance.now() - start;
        expect(addRes.status).toBe(200);
        expect(elapsedMs).toBeLessThan(1000);
        const bodyText = String(fetchMock.mock.calls[0][1].body.getBuffer().toString('utf8'));
        expect(bodyText).toContain('Content-Type: audio/webm;codecs=opus');
    });

    test('Horde validates taskId on /cancel-task and /task-status', async () => {
        for (const badTaskId of ['../other', 'task/sub', 'task?x=1', 'task%s', '']) {
            expect((await postJson('/api/horde/cancel-task', { taskId: badTaskId })).status).toBe(400);
            expect((await postJson('/api/horde/task-status', { taskId: badTaskId })).status).toBe(400);
        }
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(new FetchResponse(JSON.stringify({ done: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        const okRes = await postJson('/api/horde/task-status', { taskId: 'abc-123-XYZ' });
        expect(okRes.status).toBe(200);
        expect(fetchMock.mock.calls[0][0]).toBe('https://aihorde.net/api/v2/generate/text/status/abc-123-XYZ');
    });

    test('Content Manager rejects lookalike domains, path-traversal IDs, unsafe redirects, and internal error leaks', async () => {
        for (const evilUrl of [
            'https://evil-chub.ai/characters/creator/card',
            'https://chub.ai.evil.com/characters/creator/card',
            'https://evil-pygmalion.chat/character/12345678-1234-1234-1234-1234567890ab',
            'https://evil-janitorai.com/characters/12345678-1234-1234-1234-1234567890ab',
            'https://evil-aicharactercards.com/card/author/name',
            'https://evil-realm.risuai.net/character/12345678-1234-1234-1234-1234567890ab',
            `https://not-perchance.org/ai-character-chat?data=Bot~${'a'.repeat(32)}.gz`,
        ]) {
            expect((await postJson('/api/content/importURL', { url: evilUrl })).status).toBe(404);
        }
        expect(fetchMock).not.toHaveBeenCalled();

        for (const badId of [
            '../../../../../../../../etc/passwd12', // 36 chars, not a UUID
            '../evil',
            'creator/../evil',
            'lorebooks/../evil',
            'other/creator/lorebook',
            'AICC/../evil',
            'AICC/author/card/extra',
        ]) {
            expect((await postJson('/api/content/importUUID', { url: badId })).status).toBe(400);
        }
        expect(fetchMock).not.toHaveBeenCalled();

        expect((await postJson('/api/content/importURL', { url: 'https://perchance.org/ai-character-chat?data=Bot~../secret.gz' })).status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(makeMockResponse(302, '', { location: 'https://unlisted.evil.example/card.png' }));
        const redirectErr = await postJson('/api/content/importURL', { url: 'https://files.catbox.moe/card.png' });
        expect(redirectErr.status).toBe(500);
        expect(redirectErr.text).toBe('Failed to import content.');
        expect(redirectErr.text).not.toContain('unlisted.evil.example');
        expect(fetchMock).toHaveBeenCalledTimes(1);

        fetchMock.mockReset();
        fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED 10.0.0.42:9999 internal-secret-path'));
        const leakCheck = await postJson('/api/content/importURL', { url: 'https://pygmalion.chat/character/12345678-1234-1234-1234-1234567890ab' });
        expect(leakCheck.status).toBe(500);
        expect(leakCheck.text).toBe('Failed to import content.');
        expect(leakCheck.text).not.toContain('10.0.0.42');

        fetchMock.mockReset();
        const pngHeader = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00]);
        for (const chubCharUrl of [
            'https://chub.ai/characters/creator/my-card/',
            'https://chub.ai/characters/creator/my-card///',
            'https://chub.ai/characters/creator/my-card/?utm_source=share',
            'https://CHUB.AI/characters/creator/my-card?utm_source=share#details',
        ]) {
            fetchMock.mockReset();
            fetchMock.mockResolvedValueOnce(new FetchResponse(pngHeader, { status: 200, headers: { 'Content-Type': 'image/png' } }));
            const chubCharRes = await postJson('/api/content/importURL', { url: chubCharUrl });
            expect(chubCharRes.status).toBe(200);
            expect(fetchMock.mock.calls[0][0]).toBe('https://avatars.charhub.io/avatars/creator/my-card/chara_card_v2.png');
        }

        for (const chubBookUrl of [
            'https://chub.ai/lorebooks/creator/my-book/',
            'https://CHUB.AI/Lorebooks/creator/my-book/?ref=1#top',
        ]) {
            fetchMock.mockReset();
            fetchMock.mockResolvedValueOnce(new FetchResponse(JSON.stringify({ node: { id: '42' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            fetchMock.mockResolvedValueOnce(new FetchResponse('{"entries":{}}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
            const chubBookRes = await postJson('/api/content/importURL', { url: chubBookUrl });
            expect(chubBookRes.status).toBe(200);
            expect(fetchMock.mock.calls[0][0]).toBe('https://api.chub.ai/api/lorebooks/creator/my-book');
        }
    });

    test('Content Manager requests the avatar that a Pygmalion card names with the strict agent on every redirect hop', async () => {
        fetchMock.mockReset();
        const card = { character: { data: { name: 'Bot', avatar: 'https://avatars.example.com/bot.png' } } };
        fetchMock.mockResolvedValueOnce(new FetchResponse(JSON.stringify(card), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        fetchMock.mockResolvedValueOnce(makeMockResponse(302, '', { location: 'http://127.0.0.1:9/internal.png' }));
        fetchMock.mockResolvedValueOnce(makeMockResponse(404));
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            await postJson('/api/content/importURL', { url: 'https://pygmalion.chat/character/12345678-1234-1234-1234-1234567890ab' });
        } finally {
            consoleError.mockRestore();
        }

        const avatarRequests = fetchMock.mock.calls.slice(1);
        expect(avatarRequests.map(([url]) => String(url))).toEqual(['https://avatars.example.com/bot.png', 'http://127.0.0.1:9/internal.png']);
        for (const [, options] of avatarRequests) {
            expect(options.agent).toBe(getUntrustedRequestAgent());
            expect(options.redirect).toBe('manual');
        }
    });
});

describe('Tier 3: /visit redirect parity, assets SSRF and JSON responses, and corsProxy origin normalization', () => {
    test('/api/search/visit blocks redirects to private IPs, localhost, custom ports, and non-HTTP schemes', async () => {
        for (const badLocation of [
            'http://127.0.0.1/secret',
            'http://localhost/secret',
            'http://example.com:8080/secret',
            'file:///etc/passwd',
            'https://user:pass@example.com/',
        ]) {
            fetchMock.mockReset();
            fetchMock.mockResolvedValueOnce(makeMockResponse(302, '', { location: badLocation }));
            const res = await postJson('/api/search/visit', { url: 'https://example.com/start' });
            expect(res.status).toBe(500);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(fetchMock.mock.calls[0][1].redirect).toBe('manual');
            expect(fetchMock.mock.calls[0][1].agent).toBe(getUntrustedRequestAgent());
        }
    });

    test('/api/assets/download validates every hop against the whitelist without the private-address agent and /get + /character return application/json', async () => {
        fetchMock.mockResolvedValueOnce(makeMockResponse(302, '', { location: 'https://evil.example/payload.mp3' }));
        const dlRes = await postJson('/api/assets/download', {
            url: 'https://files.catbox.moe/song.mp3',
            category: 'bgm',
            filename: 'song.mp3',
        });
        expect(dlRes.status).toBe(500);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1].agent).toBeUndefined();
        expect(fetchMock.mock.calls[0][1].redirect).toBe('manual');

        const getRes = await postJson('/api/assets/get', {});
        expect(getRes.status).toBe(200);
        expect(getRes.contentType).toContain('application/json');

        const charRes = await postJson('/api/assets/character?name=Alice&category=bgm', {});
        expect(charRes.status).toBe(200);
        expect(charRes.contentType).toContain('application/json');
    });

    test('corsProxyMiddleware rejects invalid protocols and normalized circular origins while allowing other local ports', async () => {
        for (const badTarget of [
            'not-a-url',
            'file:///etc/passwd',
            'ftp://example.com/file',
            `http://127.0.0.1:${serverPort}/api/secrets`,
            `HTTP://127.0.0.1:${serverPort}/api/secrets`,
            `http://localhost:${serverPort}/api/secrets`,
            `http://[::1]:${serverPort}/api/secrets`,
            `http://[::ffff:127.0.0.1]:${serverPort}/api/secrets`,
            `http://[::ffff:0.0.0.0]:${serverPort}/api/secrets`,
            `http://user@127.0.0.1:${serverPort}/api/secrets`,
        ]) {
            const response = await fetch(`${baseUrl}/proxy/${encodeURIComponent(badTarget)}`);
            await response.text();
            expect(response.status).toBe(400);
        }
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValueOnce(new FetchResponse('lan-ok', { status: 200 }));
        const otherPort = serverPort === 5001 ? 5002 : 5001;
        const lanRes = await fetch(`${baseUrl}/proxy/${encodeURIComponent(`http://127.0.0.1:${otherPort}/v1/models`)}`);
        expect(lanRes.status).toBe(200);
        expect(await lanRes.text()).toBe('lan-ok');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(`http://127.0.0.1:${otherPort}/v1/models`);
    });
});
