import { Buffer } from 'node:buffer';
import fetch from 'node-fetch';
import express from 'express';
import crypto from 'node:crypto';
import util from 'node:util';
import urlJoin from 'url-join';
import lodash from 'lodash';

import { readSecret, SECRET_KEYS } from './secrets.js';
import { GEMINI_SAFETY, VERTEX_SAFETY } from '../constants.js';
import { abortOnRequestClose, delay, getConfigValue, getRelayedStatus, trimTrailingSlash, tryParse } from '../util.js';
import { isGoogleImageGenerationModel } from '../../public/scripts/image-model-catalogs.js';
// SillyBunny: validate Vertex regions, project IDs, and model names before building Google API URLs.
import { encodeSafePathSegment, InvalidProviderParameterError, isSafeVertexRegion } from '../provider-url-validation.js';
import { isGeminiDeveloperTts, resolveGoogleTtsModel } from '../../public/scripts/extensions/tts/google-native-models.js';

const API_MAKERSUITE = 'https://generativelanguage.googleapis.com';
const API_VERTEX_AI = 'https://us-central1-aiplatform.googleapis.com';
const GOOGLE_API_VERSION_PATTERN = /^v\d+(?:alpha|beta)?$/i;

/**
 * Gets a Google API base URL, preserving bases that already end in an API version.
 * @param {string} apiUrl Root or versioned API/proxy base URL
 * @param {string} apiVersion API version to append when the base is not versioned
 * @returns {string} Google API base URL
 */
export function getGoogleApiBaseUrl(apiUrl, apiVersion) {
    const baseUrl = String(apiUrl ?? '');

    try {
        const url = new URL(baseUrl);
        const pathSegments = url.pathname.split('/').filter(Boolean);
        const finalPathSegment = pathSegments[pathSegments.length - 1] || '';

        if (GOOGLE_API_VERSION_PATTERN.test(finalPathSegment)) {
            // SillyBunny: some reverse proxies already expose a versioned Google base.
            url.pathname = url.pathname.replace(/\/$/, '');
            return url.toString();
        }

        // SillyBunny: preserve custom proxy paths like /gemini before appending the requested version.
        url.pathname = `${url.pathname.replace(/\/$/, '')}/${apiVersion}`;
        return url.toString();
    } catch {
        const trimmedBaseUrl = trimTrailingSlash(baseUrl);
        const pathPart = trimmedBaseUrl.split(/[?#]/, 1)[0];
        const pathSegments = pathPart.split('/').filter(Boolean);
        const finalPathSegment = pathSegments[pathSegments.length - 1] || '';

        if (GOOGLE_API_VERSION_PATTERN.test(finalPathSegment)) {
            return trimmedBaseUrl;
        }

        return `${trimmedBaseUrl}/${apiVersion}`;
    }
}

function createWavHeader(dataSize, sampleRate, numChannels = 1, bitsPerSample = 16) {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataSize, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * numChannels * bitsPerSample / 8, 28);
    header.writeUInt16LE(numChannels * bitsPerSample / 8, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataSize, 40);
    return header;
}

function createCompleteWavFile(pcmData, sampleRate) {
    const header = createWavHeader(pcmData.length, sampleRate);
    return Buffer.concat([header, pcmData]);
}

// SillyBunny: cache Vertex AI Service Account OAuth2 access tokens and projectId by sha256(saJson)
// with an expiry safety margin and a bounded LRU so generations skip signing and OAuth2 round trips.
const VERTEX_OAUTH_CACHE_MAX = 16;
// The token that a request reads at its start also signs every later hop of a Gemini long decode reply.
// The Gemini long decode documentation sets 20 minutes as the limit of a streaming request, so a cached token needs more life than one full hop.
const VERTEX_OAUTH_EXPIRY_MARGIN_MS = 21 * 60 * 1000;
const VERTEX_OAUTH_DEFAULT_EXPIRES_IN_SEC = 3600;
/** @type {Map<string, { accessToken: string, expiresAtMs: number, projectId: string | null }>} */
const vertexOAuthCache = new Map();
/** @type {Map<string, Promise<{ accessToken: string, expiresAtMs: number, projectId: string | null }>>} */
const vertexOAuthInFlight = new Map();

function hashServiceAccountJson(serviceAccountJson) {
    return crypto.createHash('sha256').update(String(serviceAccountJson)).digest('hex');
}

function getCachedVertexOAuth(cacheKey, nowMs) {
    const entry = vertexOAuthCache.get(cacheKey);
    if (!entry) {
        return null;
    }
    if (nowMs >= entry.expiresAtMs) {
        vertexOAuthCache.delete(cacheKey);
        return null;
    }
    vertexOAuthCache.delete(cacheKey);
    vertexOAuthCache.set(cacheKey, entry);
    return entry;
}

function setCachedVertexOAuth(cacheKey, entry) {
    if (vertexOAuthCache.has(cacheKey)) {
        vertexOAuthCache.delete(cacheKey);
    } else if (vertexOAuthCache.size >= VERTEX_OAUTH_CACHE_MAX) {
        const oldestKey = vertexOAuthCache.keys().next().value;
        vertexOAuthCache.delete(oldestKey);
    }
    vertexOAuthCache.set(cacheKey, entry);
}

/**
 * SillyBunny: evicts a cached Vertex AI OAuth2 token entry (for example after an upstream 401/error).
 * @param {string | null | undefined} cacheKey
 */
export function invalidateVertexAIAuthCache(cacheKey) {
    if (typeof cacheKey === 'string' && cacheKey) {
        vertexOAuthCache.delete(cacheKey);
    }
}

/**
 * SillyBunny: clears all cached Vertex AI OAuth2 tokens.
 */
export function clearVertexAIAuthCache() {
    vertexOAuthCache.clear();
    vertexOAuthInFlight.clear();
}

/**
 * SillyBunny: returns the number of entries currently cached in the Vertex AI OAuth2 LRU.
 * @returns {number}
 */
export function getVertexAIAuthCacheSize() {
    return vertexOAuthCache.size;
}

// Vertex AI authentication helper functions
export async function getVertexAIAuth(request, { fetchImpl = fetch, now = Date.now } = {}) {
    const authMode = request.body.vertexai_auth_mode || 'express';

    if (request.body.reverse_proxy) {
        return {
            authHeader: `Bearer ${request.body.proxy_password}`,
            authType: 'proxy',
        };
    }

    if (authMode === 'express') {
        const apiKey = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI);
        if (apiKey) {
            return {
                authHeader: `Bearer ${apiKey}`,
                authType: 'express',
            };
        }
        throw new Error('API key is required for Vertex AI Express mode');
    } else if (authMode === 'full') {
        // Get service account JSON from backend storage
        const serviceAccountJson = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT);

        if (serviceAccountJson) {
            const cacheKey = hashServiceAccountJson(serviceAccountJson);
            const currentTime = now();
            const cached = getCachedVertexOAuth(cacheKey, currentTime);
            if (cached) {
                return {
                    authHeader: `Bearer ${cached.accessToken}`,
                    authType: 'full',
                    projectId: cached.projectId,
                    serviceAccountCacheKey: cacheKey,
                };
            }

            try {
                let pending = vertexOAuthInFlight.get(cacheKey);
                if (!pending) {
                    pending = (async () => {
                        const serviceAccount = JSON.parse(serviceAccountJson);
                        const projectId = typeof serviceAccount?.project_id === 'string' && serviceAccount.project_id
                            ? serviceAccount.project_id
                            : null;
                        const jwtToken = await generateJWTToken(serviceAccount);
                        const { accessToken, expiresInSec } = await getAccessTokenWithExpiry(jwtToken, fetchImpl);
                        const ttlMs = Math.max(0, (expiresInSec * 1000) - VERTEX_OAUTH_EXPIRY_MARGIN_MS);
                        const entry = {
                            accessToken,
                            expiresAtMs: now() + ttlMs,
                            projectId,
                        };
                        if (ttlMs > 0) {
                            setCachedVertexOAuth(cacheKey, entry);
                        }
                        return entry;
                    })();
                    vertexOAuthInFlight.set(cacheKey, pending);
                    void pending.finally(() => {
                        if (vertexOAuthInFlight.get(cacheKey) === pending) {
                            vertexOAuthInFlight.delete(cacheKey);
                        }
                    }).catch(() => {});
                }

                const resolved = await pending;
                return {
                    authHeader: `Bearer ${resolved.accessToken}`,
                    authType: 'full',
                    projectId: resolved.projectId,
                    serviceAccountCacheKey: cacheKey,
                };
            } catch (error) {
                invalidateVertexAIAuthCache(cacheKey);
                console.error('Failed to authenticate with service account:', error);
                throw new Error(`Service account authentication failed: ${error.message}`);
            }
        }
        throw new Error('Service Account JSON is required for Vertex AI Full mode');
    }

    throw new Error(`Unsupported Vertex AI authentication mode: ${authMode}`);
}

/**
 * Generates a JWT token for Google Cloud authentication using service account credentials.
 * @param {object} serviceAccount Service account JSON object
 * @returns {Promise<string>} JWT token
 */
export async function generateJWTToken(serviceAccount) {
    const now = Math.floor(Date.now() / 1000);
    const expiry = now + 3600; // 1 hour

    const header = {
        alg: 'RS256',
        typ: 'JWT',
    };

    const payload = {
        iss: serviceAccount.client_email,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: expiry,
    };

    const headerBase64 = Buffer.from(JSON.stringify(header)).toString('base64url');
    const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signatureInput = `${headerBase64}.${payloadBase64}`;

    // Create signature using private key
    const sign = crypto.createSign('RSA-SHA256');
    sign.update(signatureInput);
    const signature = sign.sign(serviceAccount.private_key, 'base64url');

    return `${signatureInput}.${signature}`;
}

async function getAccessTokenWithExpiry(jwtToken, fetchImpl = fetch) {
    const response = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: jwtToken,
        }),
    });

    if (!response.ok) {
        const error = await response.text();
        throw new Error(`Failed to get access token: ${error}`);
    }

    /** @type {any} */
    const data = await response.json();
    const parsedExpiresIn = Number(data?.expires_in);
    const expiresInSec = Number.isFinite(parsedExpiresIn) && parsedExpiresIn > 0
        ? parsedExpiresIn
        : VERTEX_OAUTH_DEFAULT_EXPIRES_IN_SEC;
    return { accessToken: data.access_token, expiresInSec };
}

export async function getAccessToken(jwtToken) {
    const { accessToken } = await getAccessTokenWithExpiry(jwtToken);
    return accessToken;
}

/**
 * Extracts the project ID from a Service Account JSON object.
 * @param {object} serviceAccount Service account JSON object
 * @returns {string} Project ID
 * @throws {Error} If project ID is not found in the service account
 */
export function getProjectIdFromServiceAccount(serviceAccount) {
    if (!serviceAccount || typeof serviceAccount !== 'object') {
        throw new Error('Invalid service account object');
    }

    const projectId = serviceAccount.project_id;
    if (!projectId || typeof projectId !== 'string') {
        throw new Error('Project ID not found in service account JSON');
    }

    return projectId;
}

/**
 * Generates Google API URL and headers based on request configuration
 * @param {express.Request} request Express request object
 * @param {string} model Model name to use
 * @param {string} endpoint API endpoint (default: 'generateContent')
 * @returns {Promise<{url: string, headers: object, apiName: string, baseUrl: string, safetySettings: object[]}>} URL, headers, and API name
 */
export async function getGoogleApiConfig(request, model, endpoint = 'generateContent') {
    const useVertexAi = request.body.api === 'vertexai';
    const region = request.body.vertexai_region || 'us-central1';
    const apiName = useVertexAi ? 'Google Vertex AI' : 'Google AI Studio';
    const safetySettings = [...GEMINI_SAFETY, ...(useVertexAi ? VERTEX_SAFETY : [])];

    // SillyBunny: validate model and endpoint segments so crafted values cannot alter the Google API route; an empty model stays valid for catalog discovery callers that only read baseUrl.
    const encodedModel = model === '' ? '' : encodeSafePathSegment(model);
    if (encodedModel === null) {
        throw new InvalidProviderParameterError('Invalid Google model name.');
    }
    const encodedEndpoint = encodeSafePathSegment(endpoint);
    if (!encodedEndpoint) {
        throw new InvalidProviderParameterError('Invalid Google API endpoint.');
    }
    if (useVertexAi && !isSafeVertexRegion(region)) {
        throw new InvalidProviderParameterError('Invalid Vertex AI region.');
    }

    let url;
    let baseUrl;
    let headers = {
        'Content-Type': 'application/json',
    };

    if (useVertexAi) {
        // Get authentication for Vertex AI
        const { authHeader, authType, projectId: cachedProjectId } = await getVertexAIAuth(request);

        if (authType === 'express') {
            // Express mode: use API key parameter
            const keyParam = authHeader.replace('Bearer ', '');
            const projectId = request.body.vertexai_express_project_id;
            const hasProjectId = projectId !== undefined && projectId !== null && projectId !== '';
            const encodedProjectId = hasProjectId ? encodeSafePathSegment(projectId) : null;
            if (hasProjectId && !encodedProjectId) {
                throw new InvalidProviderParameterError('Invalid Vertex AI project ID.');
            }
            baseUrl = region === 'global'
                ? 'https://aiplatform.googleapis.com/v1'
                : `https://${region}-aiplatform.googleapis.com/v1`;
            url = encodedProjectId
                ? `${baseUrl}/projects/${encodedProjectId}/locations/${region}/publishers/google/models/${encodedModel}:${encodedEndpoint}`
                : `${baseUrl}/publishers/google/models/${encodedModel}:${encodedEndpoint}`;
            headers['x-goog-api-key'] = keyParam;
        } else if (authType === 'full') {
            // Full mode: use project-specific URL with Authorization header
            // SillyBunny: reuse cached projectId from getVertexAIAuth instead of re-reading and re-parsing the secret.
            let projectId = cachedProjectId;
            if (!projectId) {
                const serviceAccountJson = readSecret(request.user.directories, SECRET_KEYS.VERTEXAI_SERVICE_ACCOUNT);
                if (!serviceAccountJson) {
                    throw new Error('Vertex AI Service Account JSON is missing.');
                }

                try {
                    const serviceAccount = JSON.parse(serviceAccountJson);
                    projectId = getProjectIdFromServiceAccount(serviceAccount);
                } catch (error) {
                    throw new Error('Failed to extract project ID from Service Account JSON.');
                }
            }
            const encodedProjectId = encodeSafePathSegment(projectId);
            if (!encodedProjectId) {
                throw new InvalidProviderParameterError('Invalid Vertex AI project ID.');
            }
            // Handle global region differently - no region prefix in hostname
            baseUrl = region === 'global'
                ? 'https://aiplatform.googleapis.com/v1'
                : `https://${region}-aiplatform.googleapis.com/v1`;
            url = `${baseUrl}/projects/${encodedProjectId}/locations/${region}/publishers/google/models/${encodedModel}:${encodedEndpoint}`;
            headers['Authorization'] = authHeader;
        } else {
            // Proxy mode: use Authorization header
            const apiUrl = trimTrailingSlash(request.body.reverse_proxy || API_VERTEX_AI);
            baseUrl = getGoogleApiBaseUrl(apiUrl, 'v1');
            url = `${baseUrl}/publishers/google/models/${encodedModel}:${encodedEndpoint}`;
            headers['Authorization'] = authHeader;
        }
    } else {
        // Google AI Studio
        const apiKey = request.body.reverse_proxy ? request.body.proxy_password : readSecret(request.user.directories, SECRET_KEYS.MAKERSUITE);
        // SillyBunny: only a reverse proxy may run without a key, as in chat completions; otherwise Google would answer an unauthenticated request.
        if (!apiKey && !request.body.reverse_proxy) {
            throw new Error('Google AI Studio API key is missing.');
        }
        const apiUrl = trimTrailingSlash(request.body.reverse_proxy || API_MAKERSUITE);
        const apiVersion = getConfigValue('gemini.apiVersion', 'v1beta');
        baseUrl = getGoogleApiBaseUrl(apiUrl, apiVersion);
        url = `${baseUrl}/models/${encodedModel}:${encodedEndpoint}`;
        if (apiKey) {
            headers['x-goog-api-key'] = apiKey;
        }
    }

    return { url, headers, apiName, baseUrl, safetySettings };
}

export const router = express.Router();

router.post('/caption-image', async (request, response) => {
    try {
        const mimeType = request.body.image.split(';')[0].split(':')[1];
        const base64Data = request.body.image.split(',')[1];
        // SillyBunny: use a current Gemini captioning default after Gemini 2.0 retirement.
        const model = request.body.model || 'gemini-2.5-flash';
        const { url, headers, apiName, safetySettings } = await getGoogleApiConfig(request, model);

        const body = {
            contents: [{
                role: 'user',
                parts: [
                    { text: request.body.prompt },
                    {
                        inlineData: {
                            mimeType: mimeType,
                            data: base64Data,
                        },
                    }],
            }],
            safetySettings: safetySettings,
        };

        console.debug(`${apiName} captioning request`, model, body);

        const result = await fetch(url, {
            body: JSON.stringify(body),
            method: 'POST',
            headers: headers,
        });

        if (!result.ok) {
            // SillyBunny: an error body is not always JSON (a gateway sends HTML), so read it as text.
            const error = await result.text();
            console.error(`${apiName} API returned error: ${result.status} ${result.statusText}`, error);
            return response.status(500).send({ error: true });
        }

        /** @type {any} */
        const data = await result.json();
        console.info(`${apiName} captioning response`, data);

        const candidates = data?.candidates;
        if (!candidates) {
            return response.status(500).send('No candidates found, image was most likely filtered.');
        }

        const caption = candidates[0].content.parts[0].text;
        if (!caption) {
            return response.status(500).send('No caption found');
        }

        return response.json({ caption });
    } catch (error) {
        if (error instanceof InvalidProviderParameterError) {
            return response.status(400).type('text/plain').send(error.message);
        }
        console.error(error);
        response.status(500).send('Internal server error');
    }
});

// SillyBunny: google-translate-api-x is imported only by the Google Translate TTS routes, not at server boot.
router.post('/list-voices', async (_, response) => {
    try {
        const { languages } = await import('google-translate-api-x');
        return response.json(languages);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/generate-voice', async (request, response) => {
    try {
        const text = request.body.text;
        const voice = request.body.voice ?? 'en';

        const { speak } = await import('google-translate-api-x');
        const result = await speak(text, { to: voice, forceBatch: false });
        const buffer = Array.isArray(result)
            ? Buffer.concat(result.map(x => new Uint8Array(Buffer.from(x.toString(), 'base64'))))
            : Buffer.from(result.toString(), 'base64');

        response.setHeader('Content-Type', 'audio/mpeg');
        return response.send(buffer);
    } catch (error) {
        console.error('Google Translate TTS generation failed', error);
        response.status(500).send('Internal server error');
    }
});

router.post('/list-native-voices', async (_, response) => {
    try {
        // Hardcoded Gemini native TTS voices from official documentation
        // Source: https://ai.google.dev/gemini-api/docs/speech-generation#voices
        const voices = [
            { name: 'Zephyr', voice_id: 'Zephyr', lang: 'en-US', description: 'Bright' },
            { name: 'Puck', voice_id: 'Puck', lang: 'en-US', description: 'Upbeat' },
            { name: 'Charon', voice_id: 'Charon', lang: 'en-US', description: 'Informative' },
            { name: 'Kore', voice_id: 'Kore', lang: 'en-US', description: 'Firm' },
            { name: 'Fenrir', voice_id: 'Fenrir', lang: 'en-US', description: 'Excitable' },
            { name: 'Leda', voice_id: 'Leda', lang: 'en-US', description: 'Youthful' },
            { name: 'Orus', voice_id: 'Orus', lang: 'en-US', description: 'Firm' },
            { name: 'Aoede', voice_id: 'Aoede', lang: 'en-US', description: 'Breezy' },
            { name: 'Callirhoe', voice_id: 'Callirhoe', lang: 'en-US', description: 'Easy-going' },
            { name: 'Autonoe', voice_id: 'Autonoe', lang: 'en-US', description: 'Bright' },
            { name: 'Enceladus', voice_id: 'Enceladus', lang: 'en-US', description: 'Breathy' },
            { name: 'Iapetus', voice_id: 'Iapetus', lang: 'en-US', description: 'Clear' },
            { name: 'Umbriel', voice_id: 'Umbriel', lang: 'en-US', description: 'Easy-going' },
            { name: 'Algieba', voice_id: 'Algieba', lang: 'en-US', description: 'Smooth' },
            { name: 'Despina', voice_id: 'Despina', lang: 'en-US', description: 'Smooth' },
            { name: 'Erinome', voice_id: 'Erinome', lang: 'en-US', description: 'Clear' },
            { name: 'Algenib', voice_id: 'Algenib', lang: 'en-US', description: 'Gravelly' },
            { name: 'Rasalgethi', voice_id: 'Rasalgethi', lang: 'en-US', description: 'Informative' },
            { name: 'Laomedeia', voice_id: 'Laomedeia', lang: 'en-US', description: 'Upbeat' },
            { name: 'Achernar', voice_id: 'Achernar', lang: 'en-US', description: 'Soft' },
            { name: 'Alnilam', voice_id: 'Alnilam', lang: 'en-US', description: 'Firm' },
            { name: 'Schedar', voice_id: 'Schedar', lang: 'en-US', description: 'Even' },
            { name: 'Gacrux', voice_id: 'Gacrux', lang: 'en-US', description: 'Mature' },
            { name: 'Pulcherrima', voice_id: 'Pulcherrima', lang: 'en-US', description: 'Forward' },
            { name: 'Achird', voice_id: 'Achird', lang: 'en-US', description: 'Friendly' },
            { name: 'Zubenelgenubi', voice_id: 'Zubenelgenubi', lang: 'en-US', description: 'Casual' },
            { name: 'Vindemiatrix', voice_id: 'Vindemiatrix', lang: 'en-US', description: 'Gentle' },
            { name: 'Sadachbia', voice_id: 'Sadachbia', lang: 'en-US', description: 'Lively' },
            { name: 'Sadaltager', voice_id: 'Sadaltager', lang: 'en-US', description: 'Knowledgeable' },
            { name: 'Sulafat', voice_id: 'Sulafat', lang: 'en-US', description: 'Warm' },
        ];
        return response.json({ voices });
    } catch (error) {
        console.error('Failed to return Google TTS voices:', error);
        response.sendStatus(500);
    }
});

router.post('/generate-native-tts', async (request, response) => {
    try {
        const { text, voice, model: configuredModel, api, reverse_proxy: reverseProxy } = request.body;
        const model = resolveGoogleTtsModel(configuredModel, api, reverseProxy);
        // SillyBunny: require a non-empty valid model segment on TTS generation requests.
        if (!encodeSafePathSegment(model)) {
            return response.status(400).json({ error: 'Invalid Google model name.' });
        }
        const { url, headers, apiName, safetySettings } = await getGoogleApiConfig(request, model);

        console.debug(`${apiName} TTS request`, { model, text, voice });

        const requestBody = {
            contents: [{
                role: 'user',
                parts: [{ text: text }],
            }],
            generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                    voiceConfig: {
                        prebuiltVoiceConfig: {
                            voiceName: voice,
                        },
                    },
                },
            },
            // Use Google's defaults for direct speech requests; leave custom routes unchanged.
            ...(!isGeminiDeveloperTts(api, reverseProxy) ? { safetySettings } : {}),
        };

        const result = await fetch(url, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(requestBody),
        });

        if (!result.ok) {
            const errorText = await result.text();
            console.error(`${apiName} TTS API error: ${result.status} ${result.statusText}`, errorText);
            // SillyBunny: a gateway can answer with HTML, so a body that is not JSON keeps the upstream status instead of throwing.
            const errorMessage = tryParse(errorText)?.error?.message || 'TTS generation failed.';
            // SillyBunny: a provider 401 reaches the browser as 400, see getRelayedStatus().
            return response.status(getRelayedStatus(response, result.status)).json({ error: errorMessage });
        }

        /** @type {any} */
        const data = await result.json();
        const audioPart = data?.candidates?.[0]?.content?.parts?.[0];
        const audioData = audioPart?.inlineData?.data;
        const mimeType = audioPart?.inlineData?.mimeType;

        if (!audioData) {
            return response.status(500).json({ error: 'No audio data found in response' });
        }

        const audioBuffer = Buffer.from(audioData, 'base64');

        //If the audio is raw PCM, wrap it in a WAV header and send it.
        if (mimeType && mimeType.toLowerCase().includes('audio/l16')) {
            const rateMatch = mimeType.match(/rate=(\d+)/);
            const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
            const pcmData = audioBuffer;

            // Create a complete, playable WAV file buffer.
            const wavBuffer = createCompleteWavFile(pcmData, sampleRate);

            // Send the WAV file directly to the browser. This is much faster.
            response.setHeader('Content-Type', 'audio/wav');
            return response.send(wavBuffer);
        }

        // Fallback for any other audio format Google might send in the future.
        response.setHeader('Content-Type', mimeType || 'application/octet-stream');
        response.send(audioBuffer);
    } catch (error) {
        if (error instanceof InvalidProviderParameterError) {
            return response.status(400).json({ error: error.message });
        }
        console.error('Google TTS generation failed:', error);
        if (!response.headersSent) {
            return response.status(500).json({ error: 'Internal server error during TTS generation' });
        }
        return response.end();
    }
});

router.post('/generate-image', async (request, response) => {
    try {
        const model = request.body.model || 'gemini-2.5-flash-image';
        const isGemini = isGoogleImageGenerationModel(model);
        const { url, headers, apiName, safetySettings } = await getGoogleApiConfig(request, model, isGemini ? 'generateContent' : 'predict');

        // AI Studio is stricter than Vertex AI.
        const isVertex = request.body.api === 'vertexai';
        // Is it even worth it?
        const isDeprecated = model.startsWith('imagegeneration');
        // Get person generation setting from config
        const personGeneration = getConfigValue('gemini.image.personGeneration', 'allow_adult');

        // SillyBunny: native Gemini image models use generateContent, not Imagen's predict schema.
        const requestBody = isGemini ? {
            contents: [{ role: 'user', parts: [{ text: request.body.prompt || '' }] }],
            generationConfig: {
                responseModalities: ['TEXT', 'IMAGE'],
                imageConfig: { aspectRatio: String(request.body.aspect_ratio || '1:1') },
            },
            safetySettings,
        } : {
            instances: [{
                prompt: request.body.prompt || '',
            }],
            parameters: {
                sampleCount: 1,
                seed: isVertex ? Number(request.body.seed ?? Math.floor(Math.random() * 1000000)) : undefined,
                enhancePrompt: isVertex ? Boolean(request.body.enhance ?? false) : undefined,
                negativePrompt: isVertex ? (request.body.negative_prompt || undefined) : undefined,
                aspectRatio: String(request.body.aspect_ratio || '1:1'),
                personGeneration: !isDeprecated && personGeneration ? personGeneration : undefined,
                language: isVertex ? 'auto' : undefined,
                safetySetting: !isDeprecated ? (isVertex ? 'block_only_high' : 'block_low_and_above') : undefined,
                addWatermark: isVertex ? false : undefined,
                outputOptions: {
                    mimeType: 'image/jpeg',
                    compressionQuality: 100,
                },
            },
        };

        console.debug(`${apiName} image generation request:`, model, requestBody);

        const result = await fetch(url, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(requestBody),
        });

        if (!result.ok) {
            const errorText = await result.text();
            console.warn(`${apiName} image generation error: ${result.status} ${result.statusText}`, errorText);
            return response.status(500).send('Image generation request failed');
        }

        /** @type {any} */
        const data = await result.json();
        if (isGemini) {
            const candidate = data?.candidates?.find(candidate => !candidate.finishReason || candidate.finishReason === 'STOP');
            const image = candidate?.content?.parts?.find(part => !part.thought && /^image\/(png|jpeg|webp)$/.test(part.inlineData?.mimeType) && part.inlineData?.data)?.inlineData;
            if (!image) {
                return response.status(502).send('No image data found in response');
            }
            const format = image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType.split('/')[1];
            return response.send({ image: image.data, format });
        }
        const imagePart = data?.predictions?.[0]?.bytesBase64Encoded;

        if (!imagePart) {
            console.warn(`${apiName} image generation error: No image data found in response`);
            return response.status(500).send('No image data found in response');
        }

        return response.send({ image: imagePart });
    } catch (error) {
        if (error instanceof InvalidProviderParameterError) {
            return response.status(400).type('text/plain').send(error.message);
        }
        console.error('Google Image generation failed:', error);
        if (!response.headersSent) {
            return response.sendStatus(500);
        }
        return response.end();
    }
});

router.post('/generate-video', async (request, response) => {
    try {
        const controller = new AbortController();
        abortOnRequestClose(request, controller, response);

        const model = request.body.model || 'veo-3.1-generate-preview';
        const { url, headers, apiName, baseUrl } = await getGoogleApiConfig(request, model, 'predictLongRunning');
        const useVertexAi = request.body.api === 'vertexai';

        const isVeo3 = /veo-3/.test(model);
        const lowerBound = isVeo3 ? 4 : 5;
        const upperBound = isVeo3 ? 8 : 8;

        const requestBody = {
            instances: [{
                prompt: String(request.body.prompt || ''),
            }],
            parameters: {
                negativePrompt: String(request.body.negative_prompt || ''),
                durationSeconds: lodash.clamp(Number(request.body.seconds || 6), lowerBound, upperBound),
                aspectRatio: String(request.body.aspect_ratio || '16:9'),
                personGeneration: 'allow_all',
                seed: isVeo3 ? Number(request.body.seed ?? Math.floor(Math.random() * 1000000)) : undefined,
            },
        };

        console.debug(`${apiName} video generation request:`, model, requestBody);
        const videoJobResponse = await fetch(url, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(requestBody),
        });

        if (!videoJobResponse.ok) {
            const errorText = await videoJobResponse.text();
            console.warn(`${apiName} video generation error: ${videoJobResponse.status} ${videoJobResponse.statusText}`, errorText);
            return response.status(500).send('Video generation request failed');
        }

        /** @type {any} */
        const videoJobData = await videoJobResponse.json();
        const videoJobName = videoJobData?.name;

        if (!videoJobName) {
            console.warn(`${apiName} video generation error: No job name found in response`);
            return response.status(500).send('No video job name found in response');
        }

        console.debug(`${apiName} video job name:`, videoJobName);

        for (let attempt = 0; attempt < 30; attempt++) {
            if (controller.signal.aborted) {
                console.info(`${apiName} video generation aborted by client`);
                return response.status(500).send('Video generation aborted by client');
            }

            await delay(5000 + attempt * 1000);

            if (useVertexAi) {
                const { url: pollUrl, headers: pollHeaders } = await getGoogleApiConfig(request, model, 'fetchPredictOperation');

                const pollResponse = await fetch(pollUrl, {
                    method: 'POST',
                    headers: pollHeaders,
                    body: JSON.stringify({ operationName: videoJobName }),
                });

                if (!pollResponse.ok) {
                    const errorText = await pollResponse.text();
                    console.warn(`${apiName} video job status error: ${pollResponse.status} ${pollResponse.statusText}`, errorText);
                    return response.status(500).send('Video job status request failed');
                }

                /** @type {any} */
                const pollData = await pollResponse.json();
                const jobDone = pollData?.done;
                console.debug(`${apiName} video job status attempt ${attempt + 1}: ${jobDone ? 'done' : 'running'}`);

                if (jobDone) {
                    const videoData = pollData?.response?.videos?.[0]?.bytesBase64Encoded;
                    if (!videoData) {
                        const pollDataLog = util.inspect(pollData, { depth: 5, colors: true, maxStringLength: 500 });
                        console.warn(`${apiName} video generation error: No video data found in response`, pollDataLog);
                        return response.status(500).send('No video data found in response');
                    }

                    return response.send({ video: videoData });
                }
            } else {
                const pollUrl = urlJoin(baseUrl, videoJobName);
                const pollResponse = await fetch(pollUrl, {
                    method: 'GET',
                    headers: headers,
                });

                if (!pollResponse.ok) {
                    const errorText = await pollResponse.text();
                    console.warn(`${apiName} video job status error: ${pollResponse.status} ${pollResponse.statusText}`, errorText);
                    return response.status(500).send('Video job status request failed');
                }

                /** @type {any} */
                const pollData = await pollResponse.json();
                const jobDone = pollData?.done;
                console.debug(`${apiName} video job status attempt ${attempt + 1}: ${jobDone ? 'done' : 'running'}`);

                if (jobDone) {
                    const videoUri = pollData?.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
                    console.debug(`${apiName} video URI:`, videoUri);

                    if (!videoUri) {
                        const pollDataLog = util.inspect(pollData, { depth: 5, colors: true, maxStringLength: 500 });
                        console.warn(`${apiName} video generation error: No video URI found in response`, pollDataLog);
                        return response.status(500).send('No video URI found in response');
                    }

                    const videoResponse = await fetch(videoUri, {
                        method: 'GET',
                        headers: headers,
                    });

                    if (!videoResponse.ok) {
                        console.warn(`${apiName} video fetch error: ${videoResponse.status} ${videoResponse.statusText}`);
                        return response.status(500).send('Video fetch request failed');
                    }

                    const videoData = await videoResponse.arrayBuffer();
                    const videoBase64 = Buffer.from(videoData).toString('base64');

                    return response.send({ video: videoBase64 });
                }
            }
        }

        console.warn(`${apiName} video generation error: Job timed out after multiple attempts`);
        return response.status(500).send('Video generation timed out');
    } catch (error) {
        if (error instanceof InvalidProviderParameterError) {
            return response.status(400).type('text/plain').send(error.message);
        }
        console.error('Google Video generation failed:', error);
        return response.sendStatus(500);
    }
});
