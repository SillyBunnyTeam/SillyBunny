import { afterEach, describe, expect, jest, test } from '@jest/globals';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as walk from 'acorn-walk';
import { readClientModule } from '../../support/util/load-declarations.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

function readRepoFile(relativePath) {
    return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('provider token and catalog caches (Vertex OAuth2, OpenRouter SWR, KV cache alignment)', () => {
    test('Vertex AI OAuth2 cache reuses access token + projectId within its expiry margin, evicts on invalidate, and bounds at 16 entries', async () => {
        const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
        const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-vertex-oauth-'));
        try {
            const configPath = path.join(tempDir, 'config.yaml');
            fs.writeFileSync(configPath, readRepoFile('default/config.yaml'));
            const { setConfigFilePath } = await import('../../../src/util.js');
            setConfigFilePath(configPath);
            const { SecretManager, SECRET_KEYS } = await import('../../../src/endpoints/secrets.js');
            const {
                getVertexAIAuth,
                invalidateVertexAIAuthCache,
                clearVertexAIAuthCache,
                getVertexAIAuthCacheSize,
            } = await import('../../../src/endpoints/google.js');

            clearVertexAIAuthCache();
            const secretManager = new SecretManager({ root: tempDir, backups: tempDir });
            const saJson = JSON.stringify({
                client_email: 'svc@proj-1.iam.gserviceaccount.com',
                private_key: pem,
                project_id: 'proj-alpha',
            });
            secretManager.writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, saJson);

            let nowMs = 1_000_000;
            let tokenCounter = 0;
            const fetchImpl = jest.fn(async () => new Response(JSON.stringify({
                access_token: `tok-${++tokenCounter}`,
                expires_in: 3600,
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

            const req = {
                body: { vertexai_auth_mode: 'full' },
                user: { directories: { root: tempDir, backups: tempDir } },
            };

            const auth1 = await getVertexAIAuth(req, { fetchImpl, now: () => nowMs });
            const auth2 = await getVertexAIAuth(req, { fetchImpl, now: () => nowMs + 10_000 });
            expect(auth1.authHeader).toBe('Bearer tok-1');
            expect(auth2.authHeader).toBe('Bearer tok-1');
            expect(auth1.projectId).toBe('proj-alpha');
            expect(fetchImpl).toHaveBeenCalledTimes(1);

            // Inside the safety margin before the 3600s expiry (at 3541s), the token refreshes.
            nowMs += 3541 * 1000;
            const auth3 = await getVertexAIAuth(req, { fetchImpl, now: () => nowMs });
            expect(auth3.authHeader).toBe('Bearer tok-2');
            expect(fetchImpl).toHaveBeenCalledTimes(2);

            // Explicit eviction (e.g. after 401) forces immediate re-mint.
            invalidateVertexAIAuthCache(auth3.serviceAccountCacheKey);
            const auth4 = await getVertexAIAuth(req, { fetchImpl, now: () => nowMs });
            expect(auth4.authHeader).toBe('Bearer tok-3');
            expect(fetchImpl).toHaveBeenCalledTimes(3);

            // Bounded 16-entry LRU.
            for (let i = 0; i < 18; i++) {
                secretManager.writeSecret(SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT, JSON.stringify({
                    client_email: `svc-${i}@proj.iam.gserviceaccount.com`,
                    private_key: pem,
                    project_id: `proj-${i}`,
                }));
                await getVertexAIAuth(req, { fetchImpl, now: () => nowMs });
            }
            expect(getVertexAIAuthCacheSize()).toBe(16);
            clearVertexAIAuthCache();
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test('OpenRouter /models catalog uses stale-while-revalidate without stalling /generate on TTL expiry', async () => {
        const promptCaching = await import('../../../src/prompt-caching.js');
        promptCaching.resetOpenRouterCacheableModelsCache();

        let nowMs = 10_000_000;
        const slowRefresh = deferred();
        const fetchImpl = jest.fn()
            .mockResolvedValueOnce(new Response(JSON.stringify({
                data: [{ id: 'qwen/qwen3-max', pricing: { input_cache_write: '0.0000015' } }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
            .mockImplementationOnce(() => slowRefresh.promise);

        // Cold call awaits initial catalog.
        expect(await promptCaching.isOpenRouterModelCacheable('qwen/qwen3-max', { fetchImpl, now: () => nowMs })).toBe(true);
        expect(fetchImpl).toHaveBeenCalledTimes(1);

        // After TTL expires, stale value returns immediately while slowRefresh is still pending!
        nowMs += promptCaching.OPENROUTER_MODELS_CACHE_TTL_MS + 1;
        const swrResult = await promptCaching.isOpenRouterModelCacheable('qwen/qwen3-max', { fetchImpl, now: () => nowMs });
        expect(swrResult).toBe(true);
        expect(fetchImpl).toHaveBeenCalledTimes(2);

        // Once the background refresh completes with updated catalog data, subsequent calls read the fresh catalog.
        slowRefresh.resolve(new Response(JSON.stringify({
            data: [{ id: 'qwen/qwen3-max', pricing: { input_cache_write: '0' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));

        expect(await promptCaching.isOpenRouterModelCacheable('qwen/qwen3-max', { fetchImpl, now: () => nowMs })).toBe(false);
        promptCaching.resetOpenRouterCacheableModelsCache();
    });

    test('prompt-caching breakpoint placement and openai payload remain unchanged outside OpenRouter catalog SWR', async () => {
        const promptCaching = await import('../../../src/prompt-caching.js');
        const promptConverters = await import('../../../src/prompt-converters.js');
        const { ast: openaiAst } = readClientModule('scripts/openai.js');
        const forbiddenLegacySymbols = new Set([
            'static_system_prefix_end',
            'chatStaticSystemPrefixEndMap',
            'DYNAMIC_SYSTEM_PROMPT_IDENTIFIERS',
        ]);
        const foundLegacySymbols = [];
        walk.simple(openaiAst, {
            Identifier(node) {
                if (forbiddenLegacySymbols.has(node.name)) foundLegacySymbols.push(node.name);
            },
            Literal(node) {
                if (typeof node.value === 'string' && forbiddenLegacySymbols.has(node.value)) {
                    foundLegacySymbols.push(node.value);
                }
            },
        });
        expect(foundLegacySymbols).toEqual([]);

        // 1) Native Claude still marks the final system prompt block as upstream/staging does.
        const converted = promptConverters.convertClaudeMessages([
            { role: 'system', content: 'Main static instructions' },
            { role: 'system', content: 'World info block' },
            { role: 'user', content: 'Turn 1' },
            { role: 'assistant', content: 'Reply 1' },
            { role: 'user', content: 'Turn 2' },
        ], '', true, false, {
            charName: 'Char',
            userName: 'User',
            startsWithGroupName: () => false,
        });

        const total = promptCaching.applyClaudeRequestCaching({
            systemPrompt: converted.systemPrompt,
            tools: [{ name: 'lookup', description: 'Lookup', input_schema: { type: 'object' } }],
            messages: converted.messages,
            useSystemPrompt: true,
            betaHeaders: [],
            config: {
                claude: { enableSystemPromptCache: true, cachingAtDepth: 0, extendedTTL: true, cacheTTL: '1h' },
                gemini: { enableSystemPromptCache: false },
            },
        });
        expect(total).toBe(4);
        expect(converted.systemPrompt[0].cache_control).toBeUndefined();
        expect(converted.systemPrompt[1].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });

        // 2) OpenRouter Gemini still marks the last message of the leading system run.
        const geminiMessages = [
            { role: 'system', content: 'Main static prompt' },
            { role: 'system', content: 'World info block' },
            { role: 'user', content: 'Hi' },
        ];
        await promptCaching.applyOpenRouterRequestCaching({
            requestBody: {
                model: 'google/gemini-3.5-flash',
                messages: geminiMessages,
            },
            bodyParams: {},
            isModelCacheable: async () => true,
            config: {
                claude: { enableSystemPromptCache: false, cachingAtDepth: -1, extendedTTL: false, cacheTTL: '5m' },
                gemini: { enableSystemPromptCache: true },
            },
        });
        expect(geminiMessages[0].content).toBe('Main static prompt');
        expect(geminiMessages[1].content).toEqual([
            { type: 'text', text: 'World info block', cache_control: { type: 'ephemeral' } },
        ]);
    });
});
