import { cancelTtsPlay, eventSource, event_types, getCurrentChatId, isStreamingEnabled, name2, saveSettingsDebounced, substituteParams } from '../../../script.js';
import { ModuleWorkerWrapper, extension_settings, getContext, renderExtensionTemplateAsync } from '../../extensions.js';
import { delay, escapeHtml, escapeRegex, getBase64Async, getStringHash, onlyUnique, regexFromString } from '../../utils.js';
import { accountStorage } from '../../util/AccountStorage.js';
import { power_user } from '../../power-user.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../slash-commands/SlashCommandArgument.js';
import { SlashCommandEnumValue, enumTypes } from '../../slash-commands/SlashCommandEnumValue.js';
import { enumIcons } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { applyLocale, t } from '/scripts/i18n.js';
import { reportFailure } from '../../sillybunny-request-errors.js';
import { registerExtensionCapability } from '../../sillybunny-conversation/extension-capabilities.js';
import { adoptTtsProviderSettings } from '../../sillybunny-editor/adapters/utility-dialogs.js'; // SillyBunny: providers that build their settings in code get the page's groups and rows.

// SillyBunny: lazy dynamic-import registry so startup only loads the active TTS provider instead of all 28 modules.
const builtinTtsProviderLoaders = Object.freeze({
    AllTalk: () => import('./alltalk.js').then(m => m.AllTalkTtsProvider),
    Azure: () => import('./azure.js').then(m => m.AzureTtsProvider),
    Chatterbox: () => import('./chatterbox.js').then(m => m.ChatterboxTtsProvider),
    Chutes: () => import('./chutes.js').then(m => m.ChutesTtsProvider),
    Coqui: () => import('./coqui.js').then(m => m.CoquiTtsProvider),
    'CosyVoice (Unofficial)': () => import('./cosyvoice.js').then(m => m.CosyVoiceProvider),
    Edge: () => import('./edge.js').then(m => m.EdgeTtsProvider),
    ElevenLabs: () => import('./elevenlabs.js').then(m => m.ElevenLabsTtsProvider),
    'Electron Hub': () => import('./electronhub.js').then(m => m.ElectronHubTtsProvider),
    'Fish Audio': () => import('./fish-audio.js').then(m => m.FishAudioTtsProvider),
    'Google Translate': () => import('./google-translate.js').then(m => m.GoogleTranslateTtsProvider),
    'Google Gemini TTS': () => import('./google-native.js').then(m => m.GoogleNativeTtsProvider),
    GSVI: () => import('./gsvi.js').then(m => m.GSVITtsProvider),
    'GPT-SoVITS-Adapter': () => import('./gpt-sovits-adapter.js').then(m => m.GptSoVITSAdapterProvider),
    'GPT-SoVITS-V2 (Unofficial)': () => import('./gpt-sovits-v2.js').then(m => m.GptSovitsV2Provider),
    Kokoro: () => import('./kokoro.js').then(m => m.KokoroTtsProvider),
    MiniMax: () => import('./minimax.js').then(m => m.MiniMaxTtsProvider),
    Novel: () => import('./novel.js').then(m => m.NovelTtsProvider),
    OpenAI: () => import('./openai.js').then(m => m.OpenAITtsProvider),
    'OpenAI Compatible': () => import('./openai-compatible.js').then(m => m.OpenAICompatibleTtsProvider),
    Pollinations: () => import('./pollinations.js').then(m => m.PollinationsTtsProvider),
    SBVits2: () => import('./sbvits2.js').then(m => m.SBVits2TtsProvider),
    Silero: () => import('./silerotts.js').then(m => m.SileroTtsProvider),
    SpeechT5: () => import('./speecht5.js').then(m => m.SpeechT5TtsProvider),
    System: () => import('./system.js').then(m => m.SystemTtsProvider),
    'TTS WebUI': () => import('./tts-webui.js').then(m => m.TtsWebuiProvider),
    VITS: () => import('./vits.js').then(m => m.VITSTtsProvider),
    VoxSherpa: () => import('./voxsherpa.js').then(m => m.VoxSherpaTtsProvider),
    XTTSv2: () => import('./xtts.js').then(m => m.XTTSTtsProvider),
    Volcengine: () => import('./volcengine.js').then(m => m.VolcengineTtsProvider),
});

const UPDATE_INTERVAL = 1000;
const wrapper = new ModuleWorkerWrapper(moduleWorker);

/**
 * Safely clones an object, with fallback for environments without structuredClone.
 * @param {any} obj - The object to clone
 * @returns {any} The cloned object
 */
function safeClone(obj) {
    try {
        return typeof structuredClone === 'function'
            ? structuredClone(obj)
            : JSON.parse(JSON.stringify(obj));
    } catch (error) {
        console.warn('TTS: Failed to clone object, using shallow copy', error);
        return { ...obj };
    }
}

/**
 * Sequential provider-load queue. Requests run in submission order, so the most
 * recent request always determines the final provider (A -> B -> A ends on A).
 * Only a request identical to the most recently queued one is deduplicated;
 * older same-provider promises are never reused across an interleaved request.
 */
function createTtsProviderLoadQueue(loadProvider) {
    let tail = Promise.resolve();
    let lastQueued = null;
    return function enqueueProviderLoad(provider) {
        if (lastQueued?.provider === provider) return lastQueued.promise;
        const promise = tail.catch(() => {}).then(() => loadProvider(provider));
        tail = promise;
        const entry = { provider, promise };
        lastQueued = entry;
        const clear = () => {
            if (lastQueued === entry) lastQueued = null;
        };
        promise.then(clear, clear);
        return promise;
    };
}

function createTtsVoiceMapInitializer(initialize) {
    let currentPromise = null;
    let unrestrictedRequested = false;
    let requestedSpeakers = new Set();
    function requestVoiceMapInitialization(unrestricted = false, speakers = []) {
        unrestrictedRequested ||= Boolean(unrestricted);
        for (const speaker of Array.isArray(speakers) ? speakers : []) {
            const name = String(speaker || '').trim();
            if (name) requestedSpeakers.add(name);
        }
        if (!currentPromise) {
            currentPromise = (async () => {
                do {
                    const nextUnrestricted = unrestrictedRequested;
                    const nextSpeakers = [...requestedSpeakers];
                    unrestrictedRequested = false;
                    requestedSpeakers = new Set();
                    await initialize(nextUnrestricted, nextSpeakers);
                } while (unrestrictedRequested || requestedSpeakers.size > 0);
            })().finally(() => {
                currentPromise = null;
            });
        }
        return currentPromise;
    }
    // SillyBunny: processTtsQueue() holds a job while this promise is in flight.
    requestVoiceMapInitialization.pending = () => currentPromise;
    return requestVoiceMapInitialization;
}

let voiceMapEntries = [];
let voiceMap = {}; // {charName:voiceid, charName2:voiceid2}
let lastChatId = null;
let lastMessage = null;
let lastMessageHash = null;
let periodicMessageGenerationTimer = null;
let ttsWorkerInterval = null;
let lastPositionOfParagraphEnd = -1;
let activeNarrateButton = null;
let ttsShellInitializationPromise = null;
let ttsProviderReadinessPromise = null;
let audioQueuePumpPromise = null;
let ttsPlaybackEpoch = 0;
let ttsGenerationAbortController = null;
let unregisterTtsCapability = null;

const DEFAULT_VOICE_MARKER = '[Default Voice]';
const DISABLED_VOICE_MARKER = 'disabled';

export function getPreviewString(lang) {
    const previewStrings = {
        'en-US': 'The quick brown fox jumps over the lazy dog',
        'en-GB': 'Sphinx of black quartz, judge my vow',
        'fr-FR': 'Portez ce vieux whisky au juge blond qui fume',
        'de-DE': 'Victor jagt zwölf Boxkämpfer quer über den großen Sylter Deich',
        'it-IT': 'Pranzo d\'acqua fa volti sghembi',
        'es-ES': 'Quiere la boca exhausta vid, kiwi, piña y fugaz jamón',
        'es-MX': 'Fabio me exige, sin tapujos, que añada cerveza al whisky',
        'ru-RU': 'В чащах юга жил бы цитрус? Да, но фальшивый экземпляр!',
        'pt-BR': 'Vejo xá gritando que fez show sem playback.',
        'pt-PR': 'Todo pajé vulgar faz boquinha sexy com kiwi.',
        'uk-UA': 'Фабрикуймо гідність, лящім їжею, ґав хапаймо, з\'єднавці чаш!',
        'pl-PL': 'Pchnąć w tę łódź jeża lub ośm skrzyń fig',
        'cs-CZ': 'Příliš žluťoučký kůň úpěl ďábelské ódy',
        'sk-SK': 'Vyhŕňme si rukávy a vyprážajme čínske ryžové cestoviny',
        'hu-HU': 'Árvíztűrő tükörfúrógép',
        'tr-TR': 'Pijamalı hasta yağız şoföre çabucak güvendi',
        'nl-NL': 'De waard heeft een kalfje en een pinkje opgegeten',
        'sv-SE': 'Yxskaftbud, ge vårbygd, zinkqvarn',
        'da-DK': 'Quizdeltagerne spiste jordbær med fløde, mens cirkusklovnen Walther spillede på xylofon',
        'ja-JP': 'いろはにほへと　ちりぬるを　わかよたれそ　つねならむ　うゐのおくやま　けふこえて　あさきゆめみし　ゑひもせす',
        'ko-KR': '가나다라마바사아자차카타파하',
        'zh-CN': '我能吞下玻璃而不伤身体',
        'ro-RO': 'Muzicologă în bej vând whisky și tequila, preț fix',
        'bg-BG': 'Щъркелите се разпръснаха по цялото небе',
        'el-GR': 'Ταχίστη αλώπηξ βαφής ψημένη γη, δρασκελίζει υπέρ νωθρού κυνός',
        'fi-FI': 'Voi veljet, miksi juuri teille myin nämä vehkeet?',
        'he-IL': 'הקצינים צעקו: "כל הכבוד לצבא הצבאות!"',
        'id-ID': 'Jangkrik itu memang enak, apalagi kalau digoreng',
        'ms-MY': 'Muzik penyanyi wanita itu menggambarkan kehidupan yang penuh dengan duka nestapa',
        'th-TH': 'เป็นไงบ้างครับ ผมชอบกินข้าวผัดกระเพราหมูกรอบ',
        'vi-VN': 'Cô bé quàng khăn đỏ đang ngồi trên bãi cỏ xanh',
        'ar-SA': 'أَبْجَدِيَّة عَرَبِيَّة',
        'hi-IN': 'श्वेता ने श्वेता के श्वेते हाथों में श्वेता का श्वेता चावल पकड़ा',
    };
    const fallbackPreview = 'Neque porro quisquam est qui dolorem ipsum quia dolor sit amet';

    return previewStrings[lang] ?? fallbackPreview;
}

/**
 * Registers a TTS provider.
 * @param {string} name Name of the TTS provider to register.
 * @param {function} provider Provider class.
 */
export function registerTtsProvider(name, provider) {
    if (!name || typeof name !== 'string') {
        throw new Error(`TTS provider name ${name} is not a valid string.`);
    }
    if (!provider || typeof provider !== 'function') {
        throw new Error(`TTS provider ${name} is not a valid provider class.`);
    }
    if (ttsProviders[name]) {
        throw new Error(`TTS provider ${name} is already registered.`);
    }
    ttsProviders[name] = provider;
    console.info(`Registered TTS provider: ${name}`);
    $('#tts_provider').append($('<option />').val(name).text(name));
    if (extension_settings.tts.currentProvider === name) {
        $('#tts_provider').val(name);
    }

    // Load if it was previously selected
    if (extension_settings.tts.currentProvider === name) {
        // SillyBunny: Provider registration must not wait on the lazy load queue.
        void loadTtsProvider(name).catch(error => console.error(error));
    }
}

const resolvedTtsProviders = Object.create(null);

function getTtsProviderNames() {
    return Array.from(new Set([
        ...Object.keys(builtinTtsProviderLoaders),
        ...Object.keys(resolvedTtsProviders),
    ]));
}

async function resolveTtsProviderClass(name) {
    if (typeof resolvedTtsProviders[name] === 'function') {
        return resolvedTtsProviders[name];
    }
    if (Object.hasOwn(builtinTtsProviderLoaders, name)) {
        const ProviderClass = await builtinTtsProviderLoaders[name]();
        resolvedTtsProviders[name] = ProviderClass;
        return ProviderClass;
    }
    return undefined;
}

// Proxy so existing code using ttsProviders[key] and for..in / Object.keys(ttsProviders) works without eager imports
const ttsProviders = new Proxy({}, {
    get(_, prop) {
        if (typeof prop !== 'string') return undefined;
        return resolvedTtsProviders[prop] ?? builtinTtsProviderLoaders[prop];
    },
    set(_, prop, val) {
        if (typeof prop === 'string') {
            resolvedTtsProviders[prop] = val;
        }
        return true;
    },
    has(_, prop) {
        return typeof prop === 'string' && (prop in resolvedTtsProviders || Object.hasOwn(builtinTtsProviderLoaders, prop));
    },
    ownKeys() {
        return getTtsProviderNames();
    },
    getOwnPropertyDescriptor(_, prop) {
        if (typeof prop === 'string' && (prop in resolvedTtsProviders || Object.hasOwn(builtinTtsProviderLoaders, prop))) {
            return {
                configurable: true,
                enumerable: true,
                writable: true,
                value: resolvedTtsProviders[prop] ?? builtinTtsProviderLoaders[prop],
            };
        }
        return undefined;
    },
});

/**
 * Removes a TTS provider that was added with registerTtsProvider, e.g. when its extension is disabled.
 * @param {string} name Name of the TTS provider to remove.
 */
export function unregisterTtsProvider(name) {
    if (!Object.hasOwn(resolvedTtsProviders, name) || Object.hasOwn(builtinTtsProviderLoaders, name)) {
        return;
    }
    delete resolvedTtsProviders[name];
    $('#tts_provider option').filter((_, option) => $(option).val() === name).remove();
    console.info(`Unregistered TTS provider: ${name}`);

    // Stop using the provider, but keep it selected in the settings: it is loaded again if it comes back.
    if (ttsProviderName === name) {
        if (typeof ttsProvider?.dispose === 'function') {
            ttsProvider.dispose();
        }
        showProviderUnavailable(name);
    }
}

/**
 * Leaves the TTS extension without an active provider and says so in the status line.
 * @param {string} name Name of the provider that is not available
 */
function showProviderUnavailable(name) {
    ttsProvider = undefined;
    ttsProviderName = undefined;
    $('#tts_provider_settings').html('');
    setTtsStatus(t`TTS provider "${name}" is not available. It is added by an extension that is not loaded.`, false);
}

let ttsProvider;
let ttsProviderName;


async function onNarrateOneMessage() {
    // SillyBunny: A second press cancels both queued and playing narration.
    if (isTtsProcessing()) {
        resetTtsPlayback();
        resetNarrateButtonIcon();
        return;
    }

    audioElement.src = '/sounds/silence.mp3';
    const context = getContext();
    const id = $(this).closest('.mes').attr('mesid');
    const message = context.chat[id];

    if (!message) {
        return;
    }

    const started = await narrateTtsMessage(message, { messageId: Number(id), manual: true, force: true });
    if (!started || !isTtsProcessing()) return; // SillyBunny: a message with nothing to read is over by now.

    activeNarrateButton = $(this);
    activeNarrateButton.removeClass('fa-bullhorn').addClass('fa-stop');
}

async function onNarrateText(args, text) {
    if (!text) {
        return '';
    }

    audioElement.src = '/sounds/silence.mp3';

    // To load all characters in the voice map, set unrestricted to true
    await initVoiceMap(true);

    const baseName = args?.voice || name2;
    const name = (baseName === 'SillyTavern System' ? DEFAULT_VOICE_MARKER : baseName) || DEFAULT_VOICE_MARKER;

    const voiceMapEntry = resolveSpeakerVoiceMapEntry(name);

    if (voiceMapEntry === DISABLED_VOICE_MARKER) {
        toastr.info(`TTS voice for ${name} is disabled.`);
        await initVoiceMap(false);
        return;
    }

    if (!voiceMapEntry) {
        toastr.info(`Specified voice for ${name} was not found. Check the TTS extension settings.`);
        await initVoiceMap(false);
        return;
    }

    resetTtsPlayback();
    processAndQueueTtsMessage({ mes: text, name: name }, null, { manual: true });
    await moduleWorker();

    // Return back to the chat voices
    await initVoiceMap(false);
    return '';
}

async function ensureTtsInitialized() {
    if (!ttsShellInitializationPromise && !window._ttsExtensionInitialized) {
        init();
    }
    if (ttsShellInitializationPromise) {
        await ttsShellInitializationPromise;
    }
    // Provider readiness stays retryable: a failed load never poisons the shell.
    await ensureTtsProviderLoaded();
}

function resolveSpeakerVoiceMapEntry(key) {
    const direct = voiceMap[key] === DEFAULT_VOICE_MARKER ? voiceMap[DEFAULT_VOICE_MARKER] : voiceMap[key];
    if (direct !== undefined || !extension_settings.tts.multi_voice_enabled || key === DEFAULT_VOICE_MARKER) {
        return direct;
    }
    // Multi-voice maps only store expanded keys; plain-name callers (e.g. /speak)
    // resolve through the speaker's "(Other text)" entry.
    const expandedKey = `${key} (Other text)`;
    return voiceMap[expandedKey] === DEFAULT_VOICE_MARKER ? voiceMap[DEFAULT_VOICE_MARKER] : voiceMap[expandedKey];
}

function hasVoiceMapForSpeaker(name) {
    const keys = extension_settings.tts.multi_voice_enabled && name !== DEFAULT_VOICE_MARKER
        ? [`${name} ("Quotes")`, `${name} (*Text inside asterisks*)`, `${name} (Other text)`]
        : [name];
    return keys.every(key => {
        const mapped = resolveSpeakerVoiceMapEntry(key);
        return mapped === DISABLED_VOICE_MARKER || Boolean(mapped);
    });
}

export async function narrateTtsMessage(message, { messageId = null, manual = false, force = false, isStillVisible = null, propagateErrors = false, unrestrictedVoiceMap = false } = {}) {
    if (!message || typeof message !== 'object') {
        return false;
    }

    const isManual = Boolean(manual || force);
    try {
        if (!ttsShellInitializationPromise && !window._ttsExtensionInitialized) {
            init();
        }
        if (ttsShellInitializationPromise) {
            await ttsShellInitializationPromise;
        }
    } catch (error) {
        console.warn('TTS initialization failed', error);
        if (propagateErrors) throw error;
        return false;
    }

    if (!extension_settings.tts.enabled) {
        if (isManual) toastr.warning('TTS is disabled. Please enable it in the extension settings.');
        return false;
    }
    if (!isManual && !extension_settings.tts.auto_generation) {
        return false;
    }
    if (!isManual && message.is_user && !extension_settings.tts.narrate_user) {
        return false;
    }
    if (!String(message.mes || '').trim() && !message.extra?.display_text) {
        if (isManual) toastr.info('No text to narrate'); // SillyBunny: no trailing period, by DESIGN.md
        return false;
    }

    const speaker = String(message.name || DEFAULT_VOICE_MARKER).trim() || DEFAULT_VOICE_MARKER;
    try {
        // Provider readiness is retried per request; earlier failures never
        // permanently reject narration.
        await ensureTtsProviderLoaded();
        await initVoiceMap(Boolean(unrestrictedVoiceMap), [speaker]);
        if (!hasVoiceMapForSpeaker(speaker)) {
            if (isManual) toastr.info(`Specified voice for ${speaker} was not found. Check the TTS extension settings.`);
            return false;
        }
    } catch (error) {
        console.warn('TTS voice map initialization failed', error);
        if (isManual) toastr.warning('Could not load TTS voices. Check the TTS extension settings.');
        if (propagateErrors) throw error;
        return false;
    }

    // Readiness may have awaited network work; automatic narration must
    // revalidate that its exact source thread is still the visible one.
    if (!isManual && typeof isStillVisible === 'function' && !isStillVisible()) {
        return false;
    }

    if (isManual) resetTtsPlayback();
    processAndQueueTtsMessage({ ...message, name: speaker }, messageId, { manual: isManual });
    await wrapper.update();
    return true;
}

function stopTtsWorkerTimer() {
    if (ttsWorkerInterval) {
        clearInterval(ttsWorkerInterval);
        ttsWorkerInterval = null;
    }
}

function hasPendingTtsWork() {
    return Boolean(
        extension_settings.tts?.enabled
        && (
            ttsJobQueue.length > 0
            || audioJobQueue.length > 0
            || currentTtsJob != null
            || currentAudioJob != null
            || !audioElement.paused
        ),
    );
}

// SillyBunny: run the 1000 ms TTS worker pump only while TTS is enabled and has queued/active playback work.
function syncTtsWorkerTimer() {
    if (hasPendingTtsWork()) {
        if (!ttsWorkerInterval) {
            ttsWorkerInterval = setInterval(() => {
                void wrapper.update();
                if (!hasPendingTtsWork()) {
                    stopTtsWorkerTimer();
                }
            }, UPDATE_INTERVAL);
        }
    } else {
        stopTtsWorkerTimer();
    }
}

async function moduleWorker() {
    if (!extension_settings.tts.enabled) {
        stopTtsWorkerTimer();
        updateUiAudioPlayState(); // SillyBunny: the sound that TTS was switched off in can have ended.
        return;
    }

    await processTtsQueue();
    await processAudioJobQueue();
    updateUiAudioPlayState();
    syncTtsWorkerTimer();
}

function resetTtsPlayback() {
    // Every started chunk/job belongs to an epoch; bumping it makes any
    // in-flight async work from the previous playback state a no-op.
    ttsPlaybackEpoch += 1;

    // Abort in-flight provider generation where signals are supported.
    ttsGenerationAbortController?.abort();
    ttsGenerationAbortController = null;

    // Stop system TTS utterance
    cancelTtsPlay();

    // Clear currently processing jobs
    currentTtsJob = null;
    currentAudioJob = null;

    // Reset audio element
    audioElement.currentTime = 0;
    audioElement.src = '';

    // Clear any queue items
    ttsJobQueue.splice(0, ttsJobQueue.length);
    audioJobQueue.splice(0, audioJobQueue.length);

    // Set audio ready to process again
    audioQueueProcessorReady = true;
    audioPaused = false; // SillyBunny: the next narration does not start paused.
    stopTtsWorkerTimer();
    resetNarrateButtonIcon();
    syncNarrationWork(); // SillyBunny: the caller does not always update the state of the player.
}

function resetNarrateButtonIcon() {
    if (activeNarrateButton) {
        activeNarrateButton.removeClass('fa-stop').addClass('fa-bullhorn');
        activeNarrateButton = null;
    }
}

function isTtsProcessing() {
    let processing = false;

    // Check job queues
    if (ttsJobQueue.length > 0 || audioJobQueue.length > 0) {
        processing = true;
    }
    // Check current jobs
    if (currentTtsJob != null || currentAudioJob != null) {
        processing = true;
    }
    return processing;
}

/**
 * @typedef {ChatMessage & { id?: number, manual?: boolean, paragraphText?: string, segmentText?: string, segmentType?: string }} TtsMessage
 */

/**
 * Apply filters that can match across paragraph boundaries.
 * @param {TtsMessage} message Message to narrate.
 * @param {boolean} [byParagraph] Preserve paragraph breaks for separate jobs.
 * @returns {string} Filtered text.
 */
function prepareTtsText(message, byParagraph = false) {
    let text = extension_settings.tts.narrate_translated_only ? (message?.extra?.display_text || message.mes) : message.mes;

    // Substitute macros
    text = substituteParams(text);

    if (extension_settings.tts.skip_codeblocks) {
        text = text.replace(/```.*?```/gs, '').trim();
        text = text.replace(/~~~.*?~~~/gs, '').trim();
    }

    if (extension_settings.tts.skip_tags) {
        // SillyBunny: with only quotes, a formatting tag keeps its content, so that the dialogue in it is narrated.
        text = extension_settings.tts.narrate_quoted_only
            ? stripTtsTaggedBlocks(text).trim()
            : text.replace(/<.*?>[\s\S]*?<\/.*?>/g, '').trim();
    }

    if (!extension_settings.tts.pass_asterisks) {
        text = extension_settings.tts.narrate_dialogues_only
            ? text.replace(/\*[^*]*?(\*|$)/g, '').trim() // remove asterisks content
            : text.replaceAll('*', '').trim(); // remove just the asterisks
    }

    if (extension_settings.tts.apply_regex && extension_settings.tts.regex_pattern) {
        const regex = regexFromString(extension_settings.tts.regex_pattern);
        if (regex) {
            text = text.replace(regex, '').replace(byParagraph ? /[^\S\n]+/g : /\s+/g, ' ').trim();
        } else {
            console.warn('Invalid regex pattern:', extension_settings.tts.regex_pattern);
        }
    }

    return text;
}

/**
 * Clones a message, attaches the given message ID, then splits by paragraphs
 * (if enabled) and adds each part to the TTS job queue.
 * @param {ChatMessage} message - The message object to be processed.
 * @param {number|null} [messageId=null] - The chat message index to associate with TTS events.
 * @param {object} [options={}] - Additional options for processing.
 * @param {boolean} [options.manual=false] - Whether this TTS job was manually triggered (e.g., from the UI) rather than automatically from a new chat message.
 * @returns {void}
 */
function processAndQueueTtsMessage(message, messageId = null, { manual = false } = {}) {
    /** @type {TtsMessage} */
    const clone = safeClone(message);
    clone.id = messageId ?? null;
    clone.manual = manual ?? false;

    if (!extension_settings.tts.narrate_by_paragraphs) {
        ttsJobQueue.push(clone);
        syncTtsWorkerTimer();
        scheduleTtsQueueWakeup();
        return;
    }

    const lines = prepareTtsText(clone, true).split('\n');

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (line.length === 0) {
            continue;
        }

        ttsJobQueue.push(
            Object.assign({}, clone, {
                paragraphText: line,
            }),
        );
    }
    syncTtsWorkerTimer();
    scheduleTtsQueueWakeup();
}

function debugTtsPlayback() {
    console.log(JSON.stringify(
        {
            'ttsProviderName': ttsProviderName,
            'voiceMap': voiceMap,
            'audioPaused': audioPaused,
            'audioJobQueue': audioJobQueue,
            'currentAudioJob': currentAudioJob,
            'audioQueueProcessorReady': audioQueueProcessorReady,
            'ttsJobQueue': ttsJobQueue,
            'currentTtsJob': currentTtsJob,
            'ttsConfig': extension_settings.tts,
        },
    ));
}
globalThis.debugTtsPlayback = debugTtsPlayback;

//##################//
//   Audio Control  //
//##################//

let audioElement = new Audio();
audioElement.id = 'tts_audio';
audioElement.autoplay = true;

/**
 * @type AudioJob[] Audio job queue
 * @typedef {{audioBlob: Blob | string, char: string}} AudioJob Audio job object
 */
const audioJobQueue = [];
/**
 * @type AudioJob Current audio job
 */
let currentAudioJob;
let audioPaused = false;
let narrationWork = null; // SillyBunny: see syncNarrationWork().
let audioQueueProcessorReady = true;

/**
 * Play audio data from audio job object.
 * @param {AudioJob} audioJob Audio job object
 * @returns {Promise<void>} Promise that resolves when audio playback is started
 */
async function playAudioData(audioJob) {
    const { audioBlob, char } = audioJob;
    if (currentAudioJob !== audioJob) {
        console.log('Cancelled TTS playback because currentAudioJob was null');
        return;
    }
    // SillyBunny: a sound that the browser cannot play has no end, and what waits behind it would never play.
    audioElement.onerror = () => {
        if (currentAudioJob !== audioJob) return;
        console.warn('TTS could not play a sound:', audioElement.error);
        completeCurrentAudioJob(audioJob);
    };
    if (audioBlob instanceof Blob) {
        const srcUrl = await getBase64Async(audioBlob);
        if (currentAudioJob !== audioJob) return;

        // VRM lip sync
        if (extension_settings.vrm?.enabled && typeof globalThis.vrmLipSync === 'function') {
            await globalThis.vrmLipSync(audioBlob, char);
            if (currentAudioJob !== audioJob) return;
        }

        audioElement.autoplay = !audioPaused; // SillyBunny: see toggleNarration().
        audioElement.src = srcUrl;
    } else if (typeof audioBlob === 'string') {
        audioElement.src = audioBlob;
    } else {
        throw `TTS received invalid audio data type ${typeof audioBlob}`;
    }
    audioElement.addEventListener('ended', () => completeCurrentAudioJob(audioJob), { once: true });
    audioElement.addEventListener('canplay', () => {
        if (currentAudioJob !== audioJob) return;
        console.debug('Starting TTS playback');
        audioElement.playbackRate = extension_settings.tts.playback_rate;
        if (audioPaused) return; // SillyBunny: Pause was pressed while the sound was loading.
        startSound(audioJob); // SillyBunny: a refused start ends the sound.
    }, { once: true });
}

// SillyBunny: a sound that the browser refuses to start has no end, as one that it cannot play. A pause or another sound also ends the
// wait for the start, with an AbortError, and the sound goes on later.
function startSound(audioJob) {
    audioElement.play()?.catch((error) => {
        console.warn('TTS could not start a sound:', error);
        if (error?.name !== 'AbortError') completeCurrentAudioJob(audioJob);
    });
}

globalThis.tts_preview = function (id) {
    const audio = document.getElementById(id);

    if (audio instanceof HTMLAudioElement && !$(audio).data('disabled')) {
        audio.play();
    } else {
        ttsProvider.previewTtsVoice(id);
    }
};

// SillyBunny: a press while the voices load would fetch them again and open a second window over the first.
let ttsVoicesLoading = false;

async function onTtsVoicesClick() {
    if (ttsVoicesLoading) return;
    ttsVoicesLoading = true;
    try {
        let voiceIds = [];
        let error = null;

        try {
            voiceIds = await ttsProvider.fetchTtsVoiceObjects();
        } catch {
            error = t`Could not load voices list. Check your API key.`;
        }

        // SillyBunny: a searchable voice window that builds its rows in batches, so a provider with thousands of voices opens at
        // once. It loads on first use, and it replaces upstream's popup.js import.
        const { openTtsVoicesDialog } = await import('../../sillybunny-editor/adapters/tts-voices-dialog.js');
        openTtsVoicesDialog({ voices: voiceIds ?? [], error, onPreview: id => globalThis.tts_preview?.(id) });
    } finally {
        ttsVoicesLoading = false;
    }
}

function updateUiAudioPlayState() {
    if (extension_settings.tts.enabled == true) {
        $('#ttsExtensionMenuItem').show();
        let img;
        // Give user feedback that TTS is active by setting the stop icon if processing or playing
        if (!audioElement.paused || isTtsProcessing()) {
            img = 'fa-solid fa-stop-circle extensionsMenuExtensionButton';
        } else {
            img = 'fa-solid fa-circle-play extensionsMenuExtensionButton';
        }
        $('#tts_media_control').attr('class', img);
    } else {
        $('#ttsExtensionMenuItem').hide();
    }
    syncNarrationWork(); // SillyBunny: every change of the playback comes here.
}

// SillyBunny: a narration is running work in the notification centre, with the controls of the player. The voices of the system do not go
// through the player, so they can only be stopped.
function syncNarrationWork() {
    // A pause also holds what waits, and only this card can end it. Between two voices what waits keeps the card, unless TTS was switched off.
    const waiting = audioPaused || (narrationWork && extension_settings.tts.enabled) ? audioJobQueue[0] ?? ttsJobQueue[0] : null;
    const name = currentAudioJob?.char ?? currentTtsJob?.name ?? waiting?.char ?? waiting?.name;
    if (!name) resetNarrateButtonIcon();
    if (!name && !narrationWork) return;
    narrationWork = name ? {
        title: name,
        text: [currentAudioJob, currentTtsJob, waiting].map(job => job?.text ?? job?.paragraphText ?? job?.mes).find(Boolean) ?? '',
        controls: [
            ...(currentAudioJob || audioPaused ? [{ id: 'pause', name: audioPaused ? t`Play` : t`Pause`, icon: audioPaused ? 'fa-play' : 'fa-pause', run: toggleNarration }] : []),
            { id: 'stop', name: t`Stop`, run: () => { resetTtsPlayback(); updateUiAudioPlayState(); } },
        ],
    } : null;
    void import('../../sillybunny-running-work.js').then(({ syncNarration }) => syncNarration(narrationWork)).catch(error => console.warn('Running work did not load:', error));
}

// SillyBunny: see syncNarrationWork().
function toggleNarration() {
    audioPaused = !audioPaused;
    if (audioPaused) audioElement.pause();
    else if (currentAudioJob) startSound(currentAudioJob);
    updateUiAudioPlayState();
    void wrapper.update(); // What the pause held.
}

function onAudioControlClicked() {
    audioElement.src = '/sounds/silence.mp3';
    let context = getContext();
    // Not pausing, doing a full stop to anything TTS is doing. Better UX as pause is not as useful
    if (!audioElement.paused || isTtsProcessing()) {
        resetTtsPlayback();
    } else if (context?.chat?.length > 0) {
        // Default play behavior if not processing or playing is to play the last message.
        const id = context.chat.length - 1;
        processAndQueueTtsMessage(context.chat[id], id, { manual: true });
    }
    updateUiAudioPlayState();
}

function addAudioControl() {
    // SillyBunny: the control starts with the play icon, so the wand menu row never shows an empty icon slot before the first state update.
    $('#tts_wand_container').append(applyLocale(`
        <div id="ttsExtensionMenuItem" class="list-group-item flex-container flexGap5">
            <div id="tts_media_control" class="fa-solid fa-circle-play extensionsMenuExtensionButton"></div>
            <span data-i18n="TTS Playback">TTS Playback</span>
        </div>`));
    $('#tts_wand_container').append(applyLocale(`
        <div id="ttsExtensionNarrateAll" class="list-group-item flex-container flexGap5">
            <div class="extensionsMenuExtensionButton fa-solid fa-radio"></div>
            <span data-i18n="Narrate All Chat">Narrate All Chat</span>
        </div>`));
    $('#ttsExtensionMenuItem').attr('title', t`TTS play/pause`).attr('data-i18n', '[title]TTS play/pause').on('click', onAudioControlClicked);
    $('#ttsExtensionNarrateAll').attr('title', t`Narrate all messages in the current chat. Includes user messages, excludes hidden comments.`).attr('data-i18n', '[title]Narrate all messages in the current chat. Includes user messages, excludes hidden comments.').on('click', playFullConversation);
    updateUiAudioPlayState();
}

function completeCurrentAudioJob(audioJob = currentAudioJob) {
    if (currentAudioJob !== audioJob) return;
    audioQueueProcessorReady = true;
    currentAudioJob = null;
    if (!isTtsProcessing()) {
        resetNarrateButtonIcon();
        audioPaused = false; // SillyBunny: a pause ends with the narration that it held.
    }
    updateUiAudioPlayState(); // SillyBunny: the worker can be busy with the next voice.
    // updateUiPlayState();
    void processAudioJobQueue();
    void wrapper.update();
}

/**
 * Accepts an HTTP response containing audio/mpeg data, and puts the data as a Blob() on the queue for playback
 * @param {Response} response
 * @param {string} char
 * @returns {Promise<{audioBlob: Blob|string, mimeType: string}>}
 */
async function addAudioJob(response, char, epoch = ttsPlaybackEpoch) {
    let audioBlob, mimeType;
    if (typeof response === 'string') {
        audioBlob = response;
        mimeType = '';
    } else {
        audioBlob = await response.blob();
        if (!audioBlob.type.startsWith('audio/')) {
            throw `TTS received HTTP response with invalid data format. Expecting audio/*, got ${audioBlob.type}`;
        }
        mimeType = audioBlob.type;
    }
    // Late chunks from a cancelled/reset job must never resume playback.
    if (!isTtsEpochCurrent(epoch)) {
        return null;
    }
    audioJobQueue.push({ audioBlob, char, epoch, text: currentTtsJob?.paragraphText ?? currentTtsJob?.mes }); // SillyBunny: `text` for syncNarrationWork()
    syncTtsWorkerTimer();
    console.debug('Pushed audio job to queue.');
    await processAudioJobQueue();
    return { audioBlob, mimeType };
}

async function processAudioJobQueue() {
    // Nothing to do, audio not completed, or audio paused - stop processing.
    if (audioJobQueue.length == 0 || !audioQueueProcessorReady || audioPaused) {
        return audioQueuePumpPromise;
    }
    if (audioQueuePumpPromise) return audioQueuePumpPromise;

    const audioJob = audioJobQueue.shift();
    if (audioJob?.epoch != null && !isTtsEpochCurrent(audioJob.epoch)) {
        return processAudioJobQueue();
    }
    audioQueueProcessorReady = false;
    currentAudioJob = audioJob;
    audioQueuePumpPromise = playAudioData(audioJob)
        .catch(error => {
            toastr.error(error.toString());
            console.error(error);
            if (currentAudioJob === audioJob) {
                currentAudioJob = null;
                audioQueueProcessorReady = true;
            }
        })
        .finally(() => {
            audioQueuePumpPromise = null;
            if (audioQueueProcessorReady && audioJobQueue.length > 0) {
                void processAudioJobQueue();
            }
        });
    return audioQueuePumpPromise;
}

//################//
//  TTS Control   //
//################//

/** @type {TtsMessage[]} */
const ttsJobQueue = [];
/** @type {TtsMessage|null} */
let currentTtsJob = null; // Null if nothing is currently being processed

// SillyBunny: Many worker ticks can see the same pending voice map.
const voiceMapWakeupAttachedPromises = new WeakSet();
// SillyBunny: set when the voice map initialization that held the queue failed, so the held jobs are dropped
// instead of being spoken with the previous chat's voices (upstream lets their voice lookup throw).
let heldJobsVoiceMapFailed = false;

function scheduleTtsQueueWakeup() {
    // SimpleMutex releases isBusy inside a `finally`; a microtask can run before
    // that release and get swallowed. A macrotask is guaranteed to observe it.
    setTimeout(() => void wrapper.update(), 0);
}

function completeTtsJob() {
    console.info(`Current TTS job for ${currentTtsJob?.name} completed.`);
    currentTtsJob = null;
    if (ttsJobQueue.length > 0) {
        scheduleTtsQueueWakeup();
    }
}

function isTtsEpochCurrent(epoch) {
    return epoch === ttsPlaybackEpoch;
}

async function pumpAsyncTtsResponses(response, processResponse, isCurrent = () => true) {
    if (typeof response?.[Symbol.asyncIterator] === 'function') {
        try {
            for await (const chunk of response) {
                if (!isCurrent()) return false;
                await processResponse(chunk);
            }
        } finally {
            if (!isCurrent()) await response.return?.().catch(() => {});
        }
        return isCurrent();
    }
    if (!isCurrent()) return false;
    await processResponse(response);
    return isCurrent();
}

async function tts(text, voiceId, char, voiceMapKey = null) {
    const messageId = currentTtsJob?.id ?? null;
    const jobEpoch = ttsPlaybackEpoch;
    const isCurrent = () => isTtsEpochCurrent(jobEpoch);
    const controller = new AbortController();
    ttsGenerationAbortController = controller;
    let terminalStatus = 'error';

    await eventSource.emit(event_types.TTS_JOB_STARTED, { messageId, characterName: char, text, voiceId });

    async function processResponse(response) {
        // RVC injection
        if (typeof globalThis.rvcVoiceConversion === 'function' && extension_settings.rvc.enabled)
            response = await globalThis.rvcVoiceConversion(response, char, text);

        if (!isCurrent()) return;
        const audioResult = await addAudioJob(response, char, jobEpoch);
        if (!audioResult) return;
        const eventData = { messageId, characterName: char, text, audio: audioResult.audioBlob, mimeType: audioResult.mimeType };
        await eventSource.emit(event_types.TTS_AUDIO_READY, eventData);
    }

    try {
        // voiceMapKey can also include segment qualifiers, e.g. '{char} ("Quotes")'.
        // The abort signal is a trailing optional argument; providers without
        // cancellation support simply ignore it.
        const response = await ttsProvider.generateTts(text, voiceId, voiceMapKey, controller.signal);
        const finishedCurrent = await pumpAsyncTtsResponses(response, processResponse, isCurrent);
        terminalStatus = finishedCurrent ? 'success' : 'cancelled';
        if (finishedCurrent) completeTtsJob();
    } catch (error) {
        terminalStatus = controller.signal.aborted || !isCurrent() || error?.name === 'AbortError' ? 'cancelled' : 'error';
        if (terminalStatus === 'error') throw error;
        if (isCurrent()) completeTtsJob(); // SillyBunny: the provider gave up by itself, and nothing else ends the job.
    } finally {
        if (ttsGenerationAbortController === controller) ttsGenerationAbortController = null;
        // Every started job ends with exactly one terminal event.
        await eventSource.emit(event_types.TTS_JOB_COMPLETE, { messageId, characterName: char, status: terminalStatus });
    }
}

/** SillyBunny: a browser names why its own voice failed with a code, which goes to the console. The words of a provider stay as they are. @param {any} error */
function reportNarrationFailure(error) {
    if (error?.name === 'SystemTtsError') {
        reportFailure(t`The message could not be read aloud`, error);
        return;
    }
    toastr.error(error.toString());
    console.error(error);
}

function parseMessageSegments(text) {
    if (!extension_settings.tts.multi_voice_enabled) {
        return [{ type: 'other', text: text }];
    }

    const segments = [];
    const segmentRegex = /(\*[^*]*?\*)|(".*?")|(\u201C.*?\u201D)|(\u00AB.*?\u00BB)|(\u300C.*?\u300D)|(\u300E.*?\u300F)|(\uFF02.*?\uFF02)/gim;
    let lastIndex = 0;
    let match;

    segmentRegex.lastIndex = 0;

    while ((match = segmentRegex.exec(text)) !== null) {
        // Add other text before this match
        if (match.index > lastIndex) {
            const otherText = text.substring(lastIndex, match.index).trim();
            if (otherText && otherText.length > 0) {
                segments.push({ type: 'other', text: otherText });
            }
        }

        const matchedText = match[0];
        let segmentType = 'other';
        let content = '';

        if (match[1]) {
            // Asterisk content (*action*)
            segmentType = 'action';
            content = matchedText.slice(1, -1);
        } else if (match[2] || match[3] || match[4] || match[5] || match[6] || match[7]) {
            // Various quote types ("dialogue")
            segmentType = 'dialogue';
            content = matchedText.slice(1, -1);
        }

        // Trim and check for actual content
        content = content.trim();
        if (content.length > 0) {
            segments.push({
                type: segmentType,
                text: content,
            });
        }

        lastIndex = match.index + matchedText.length;
    }

    // Add remaining other text after last match
    if (lastIndex < text.length) {
        const otherText = text.substring(lastIndex).trim();
        if (otherText.length > 0) {
            segments.push({ type: 'other', text: otherText });
        }
    }

    // If no segments found and not empty, treat whole text as other text
    if (segments.length === 0 && text.trim().length > 0) {
        segments.push({ type: 'other', text: text.trim() });
    }

    return segments;
}

// SillyBunny: discard semantic blocks before quote extraction without dropping dialogue wrapped in presentation tags.
function stripTtsTaggedBlocks(text) {
    const formattingTags = new Set([
        'b', 'big', 'em', 'font', 'i', 'mark', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'u',
    ]);
    let filteredText = String(text ?? '');
    let previousText;

    do {
        previousText = filteredText;
        filteredText = filteredText.replace(
            /<([a-z][\w:-]*)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi,
            (_block, tagName, content) => formattingTags.has(tagName.toLowerCase()) ? content : '',
        );
    } while (filteredText !== previousText);

    return filteredText;
}

async function processTtsQueue() {
    // Called each moduleWorker iteration to pull chat messages from queue
    if (currentTtsJob || ttsJobQueue.length <= 0 || audioPaused) {
        return;
    }

    // SillyBunny: the previous chat can have the same speakers. Leave every job queued
    // without holding the worker mutex that also drives audio playback.
    const pendingVoiceMapInit = requestVoiceMapInitialization.pending();
    if (pendingVoiceMapInit) {
        if (!voiceMapWakeupAttachedPromises.has(pendingVoiceMapInit)) {
            voiceMapWakeupAttachedPromises.add(pendingVoiceMapInit);
            pendingVoiceMapInit.then(
                () => { heldJobsVoiceMapFailed = false; },
                () => { heldJobsVoiceMapFailed = true; },
            ).finally(scheduleTtsQueueWakeup);
        }
        return;
    }

    if (heldJobsVoiceMapFailed) {
        heldJobsVoiceMapFailed = false;
        const dropped = ttsJobQueue.splice(0, ttsJobQueue.length);
        console.warn(`TTS: dropped ${dropped.length} queued job(s) because the voice map failed to load.`);
        return;
    }

    console.debug('New message found, running TTS');
    currentTtsJob = ttsJobQueue.shift();

    // Handle segmented jobs that already have processed text
    if (currentTtsJob.segmentType && currentTtsJob.segmentText) {
        const char = currentTtsJob.name;
        const segmentText = currentTtsJob.segmentText;
        const segmentType = currentTtsJob.segmentType;

        console.log(`TTS (${segmentType}): ${segmentText}`);

        try {
            // SillyBunny: The queue holds jobs before dequeue so the audio worker never awaits voice initialization.
            let voiceMapKey = char;

            // If multi-voice is enabled, modify the voice map key based on segment type
            if (extension_settings.tts.multi_voice_enabled && char !== DEFAULT_VOICE_MARKER) {
                switch (segmentType) {
                    case 'dialogue':
                        voiceMapKey = `${char} ("Quotes")`;
                        break;
                    case 'action':
                        voiceMapKey = `${char} (*Text inside asterisks*)`;
                        break;
                    case 'other':
                    default:
                        voiceMapKey = `${char} (Other text)`;
                        break;
                }
            }

            const voiceMapEntry = voiceMap[voiceMapKey] === DEFAULT_VOICE_MARKER ? voiceMap[DEFAULT_VOICE_MARKER] : voiceMap[voiceMapKey];

            if (voiceMapEntry === DISABLED_VOICE_MARKER) {
                const storageKey = `tts_disabled_warned_${char}`;
                if (!accountStorage.getItem(storageKey) || currentTtsJob.manual) {
                    accountStorage.setItem(storageKey, 'true');
                    toastr.info(`TTS voice for ${char} is disabled.`);
                }
                currentTtsJob = null;
                scheduleTtsQueueWakeup();
                return;
            }

            if (!voiceMapEntry) {
                throw `${char} not in voicemap. Configure character in extension settings voice map`;
            }

            updateUiAudioPlayState(); // SillyBunny: the worker waits for the voice, which can take long to make.
            const jobEpoch = ttsPlaybackEpoch;
            const voice = await ttsProvider.getVoice(voiceMapEntry);
            if (!isTtsEpochCurrent(jobEpoch)) return; // SillyBunny: stopped while the provider looked for the voice.
            const voiceId = voice.voice_id;
            if (voiceId == null) {
                toastr.error(`Specified voice for ${char} was not found. Check the TTS extension settings.`);
                throw `Unable to attain voiceId for ${char}`;
            }

            // Pass the full voiceMapKey (e.g., "User ("Quotes")") as well with character name
            await tts(segmentText, voiceId, char, voiceMapKey);
        } catch (error) {
            reportNarrationFailure(error); // SillyBunny: see its declaration.
            currentTtsJob = null;
            scheduleTtsQueueWakeup();
        }
        return;
    }

    let text = currentTtsJob.paragraphText ?? prepareTtsText(currentTtsJob);

    if (extension_settings.tts.narrate_quoted_only) {
        const partJoiner = (ttsProvider?.separator || ' ... ');
        // SillyBunny: Strip tag markup before quote extraction so wrappers preserve dialogue without narrating attributes.
        text = text.replace(/<.*?>/g, '').trim();
        text = joinQuotedBlocks(text, { separator: partJoiner, includeQuotes: true });
    }

    // Remove embedded images
    text = text.replace(/!\[.*?]\([^)]*\)/g, '');

    if (typeof ttsProvider?.processText === 'function') {
        text = await ttsProvider.processText(text);
    }

    // Collapse newlines and spaces into single space
    text = text.replace(/\s+/g, ' ').trim();

    console.log(`TTS: ${text}`);
    const char = currentTtsJob.name;

    // Remove character name from start of the line if power user setting is disabled
    if (char && !power_user.allow_name2_display) {
        const escapedChar = escapeRegex(char);
        text = text.replace(new RegExp(`^${escapedChar}:`, 'gm'), '');
    }

    try {
        if (!text) {
            console.warn('Got empty text in TTS queue job.');
            completeTtsJob();
            return;
        }

        // Parse message into segments if multi-voice is enabled
        const segments = parseMessageSegments(text);

        if (segments.length === 0) {
            console.warn('No valid segments found in text.');
            completeTtsJob();
            return;
        }

        // Add all segments to the queue as separate jobs (in reverse order so they process in correct order)
        for (let i = segments.length - 1; i >= 0; i--) {
            const segmentJob = {
                name: char,
                segmentType: segments[i].type,
                segmentText: segments[i].text,
                paragraphText: currentTtsJob.paragraphText, // SillyBunny: for syncNarrationWork(), because several voices can share a paragraph.
                is_user: currentTtsJob.is_user,
                mes: currentTtsJob.mes,
                extra: currentTtsJob.extra,
                id: currentTtsJob.id,
                manual: currentTtsJob.manual,
            };
            ttsJobQueue.unshift(segmentJob);
        }

        // Clear current job so the segmented jobs can be processed
        currentTtsJob = null;
        scheduleTtsQueueWakeup();
    } catch (error) {
        reportNarrationFailure(error); // SillyBunny: see its declaration.
        currentTtsJob = null;
        scheduleTtsQueueWakeup();
    }
}

/**
 * Extract and join quoted blocks with proper matching pairs and nesting.
 * - Captures outermost quotes and everything inside (including different inner quote styles).
 * - Requires matching opener/closer style (e.g., “ ... ”, 「 ... 」, « ... », etc.).
 * - Ignores incomplete/unclosed quotes (doesn't include them in the result).
 * - Symmetric quotes like "..." and ＂...＂ are supported (not nesting the same symmetric style).
 *
 * @param {string} text - The text to process
 * @param {object} [opts={}] - Optional options object
 * @param {string} [opts.separator=' ... '] - String to join multiple quoted blocks
 * @param {boolean} [opts.includeQuotes=true] - Keep the quote chars around the captured text
 * @param {boolean} [opts.returnEmptyOnNoQuotes=false] - Return an empty string if no quotes are found
 * @param {Array<[string,string]>} [opts.pairs] - Custom quote pairs; defaults cover EN/DE/FR/JP
 * @returns {string} The joined quoted blocks, or the original text if no quotes found
 */
function joinQuotedBlocks(text, opts = {}) {
    const {
        separator = ' ... ',
        includeQuotes = true,
        returnEmptyOnNoQuotes = false,
        pairs = [
            // typographic doubles
            ['„', '“'],          // DE low-high
            ['“', '”'],          // EN
            ['«', '»'],          // FR open « close »
            ['»', '«'],          // Some locales open »
            // typographic singles
            ['‘', '’'],
            ['‚', '‘'],
            // Japanese corner quotes
            ['「', '」'],
            ['『', '』'],
            // symmetric doubles
            ['"', '"'],
            ['＂', '＂'],
        ],
    } = opts;

    if (!text || typeof text !== 'string') return text;

    const openToClose = Object.fromEntries(pairs);

    const segments = [];
    const stack = []; // [{ opener, expectedClose, start }]
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const top = stack[stack.length - 1];

        // Prefer closing the current open pair if the char matches its expected closer
        if (top && ch === top.expectedClose) {
            const finished = stack.pop();
            if (stack.length === 0) {
                // Only collect outermost quotes (contains all nested content)
                segments.push(text.slice(finished.start, i + 1));
            }
            continue;
        }

        // Otherwise, see if this is a new opener
        if (openToClose[ch]) {
            stack.push({ opener: ch, expectedClose: openToClose[ch], start: i });
            continue;
        }

        // If it's a stray closer that doesn't match current top, ignore
    }

    if (!segments.length) return returnEmptyOnNoQuotes ? '' : text;

    const cleaned = includeQuotes
        ? segments
        : segments.map(s => s.slice(1, -1)); // all defined pairs are single-char quotes

    return cleaned.join(separator);
}

async function playFullConversation() {
    resetTtsPlayback();

    if (!extension_settings.tts.enabled) {
        return toastr.warning(t`TTS is disabled. Please enable it in the extension settings.`);
    }

    const context = getContext();

    context.chat.forEach((msg, i) => {
        if (!msg.is_system && msg.mes !== '...' && msg.mes !== '') {
            processAndQueueTtsMessage(msg, i, { manual: false });
        }
    });

    if (ttsJobQueue.length === 0) {
        return toastr.info(t`No messages to narrate.`);
    }
}

globalThis.playFullConversation = playFullConversation;

//#############################//
//  Extension UI and Settings  //
//#############################//

function loadSettings() {
    if (Object.keys(extension_settings.tts).length === 0) {
        Object.assign(extension_settings.tts, defaultSettings);
    }
    for (const key in defaultSettings) {
        if (!(key in extension_settings.tts)) {
            extension_settings.tts[key] = defaultSettings[key];
        }
    }
    $('#tts_provider').val(extension_settings.tts.currentProvider);
    $('#tts_enabled').prop(
        'checked',
        extension_settings.tts.enabled,
    );
    $('#tts_narrate_dialogues').prop('checked', extension_settings.tts.narrate_dialogues_only);
    $('#tts_narrate_quoted').prop('checked', extension_settings.tts.narrate_quoted_only);
    $('#tts_auto_generation').prop('checked', extension_settings.tts.auto_generation);
    $('#tts_periodic_auto_generation').prop('checked', extension_settings.tts.periodic_auto_generation);
    $('#tts_narrate_by_paragraphs').prop('checked', extension_settings.tts.narrate_by_paragraphs);
    $('#tts_narrate_translated_only').prop('checked', extension_settings.tts.narrate_translated_only);
    $('#tts_narrate_user').prop('checked', extension_settings.tts.narrate_user);
    $('#tts_pass_asterisks').prop('checked', extension_settings.tts.pass_asterisks);
    $('#tts_skip_codeblocks').prop('checked', extension_settings.tts.skip_codeblocks);
    $('#tts_skip_tags').prop('checked', extension_settings.tts.skip_tags);
    $('#tts_multi_voice_enabled').prop('checked', extension_settings.tts.multi_voice_enabled);
    $('#tts_apply_regex').prop('checked', extension_settings.tts.apply_regex);
    $('#tts_regex_pattern').val(extension_settings.tts.regex_pattern);
    $('#tts_regex_block').toggle(extension_settings.tts.apply_regex);
    updateRegexPatternWarning();
    $('#playback_rate').val(extension_settings.tts.playback_rate);
    $('#playback_rate_counter').val(Number(extension_settings.tts.playback_rate).toFixed(2));
    $('#playback_rate_block').toggle(extension_settings.tts.currentProvider !== 'System');

    // SillyBunny: `enabled` is undefined until the switch is first used, and jQuery's toggleClass flips the class for an undefined state, which showed Narrate All Chat with TTS off.
    $('body').toggleClass('tts', Boolean(extension_settings.tts.enabled));
}

const defaultSettings = {
    voiceMap: '',
    ttsEnabled: false,
    currentProvider: 'ElevenLabs',
    auto_generation: true,
    narrate_user: false,
    playback_rate: 1,
    multi_voice_enabled: false,
    apply_regex: false,
    regex_pattern: '',
};

function setTtsStatus(status, success) {
    $('#tts_status').text(status);
    if (success) {
        $('#tts_status').removeAttr('style');
    } else {
        $('#tts_status').css('color', 'red');
    }
}

function onRefreshClick() {
    if (!ttsProvider) {
        return;
    }
    Promise.all([
        ttsProvider.onRefreshClick(),
        // updateVoiceMap()
    ]).then(() => {
        extension_settings.tts[ttsProviderName] = ttsProvider.settings;
        saveSettingsDebounced();
        setTtsStatus('Successfully applied settings', true);
        console.info(`Saved settings ${ttsProviderName} ${JSON.stringify(ttsProvider.settings)}`);
        initVoiceMap();
        updateVoiceMap();
    }).catch(error => {
        toastr.error(error.toString());
        console.error(error);
        setTtsStatus(error, false);
    });
}

function onEnableClick() {
    extension_settings.tts.enabled = $('#tts_enabled').is(
        ':checked',
    );
    updateUiAudioPlayState();
    syncTtsWorkerTimer();
    saveSettingsDebounced();
    $('body').toggleClass('tts', extension_settings.tts.enabled);
}


function onAutoGenerationClick() {
    extension_settings.tts.auto_generation = !!$('#tts_auto_generation').prop('checked');
    saveSettingsDebounced();
}


function onPeriodicAutoGenerationClick() {
    extension_settings.tts.periodic_auto_generation = !!$('#tts_periodic_auto_generation').prop('checked');
    saveSettingsDebounced();
}

function onNarrateByParagraphsClick() {
    extension_settings.tts.narrate_by_paragraphs = !!$('#tts_narrate_by_paragraphs').prop('checked');
    saveSettingsDebounced();
}


function onNarrateDialoguesClick() {
    extension_settings.tts.narrate_dialogues_only = !!$('#tts_narrate_dialogues').prop('checked');
    saveSettingsDebounced();
}

function onNarrateUserClick() {
    extension_settings.tts.narrate_user = !!$('#tts_narrate_user').prop('checked');
    saveSettingsDebounced();
}

function onNarrateQuotedClick() {
    extension_settings.tts.narrate_quoted_only = !!$('#tts_narrate_quoted').prop('checked');
    saveSettingsDebounced();
}


function onNarrateTranslatedOnlyClick() {
    extension_settings.tts.narrate_translated_only = !!$('#tts_narrate_translated_only').prop('checked');
    saveSettingsDebounced();
}

function onSkipCodeblocksClick() {
    extension_settings.tts.skip_codeblocks = !!$('#tts_skip_codeblocks').prop('checked');
    saveSettingsDebounced();
}

function onSkipTagsClick() {
    extension_settings.tts.skip_tags = !!$('#tts_skip_tags').prop('checked');
    saveSettingsDebounced();
}

function onPassAsterisksClick() {
    extension_settings.tts.pass_asterisks = !!$('#tts_pass_asterisks').prop('checked');
    saveSettingsDebounced();
    console.log('setting pass asterisks', extension_settings.tts.pass_asterisks);
}

function onMultiVoiceClick() {
    extension_settings.tts.multi_voice_enabled = !!$('#tts_multi_voice_enabled').prop('checked');
    saveSettingsDebounced();
    // Reinitialize voice map to show/hide voices
    initVoiceMap();
}

function onApplyRegexChange() {
    extension_settings.tts.apply_regex = !!$('#tts_apply_regex').prop('checked');
    saveSettingsDebounced();
    $('#tts_regex_block').toggle(extension_settings.tts.apply_regex);
    updateRegexPatternWarning();
}

function onRegexPatternChange() {
    extension_settings.tts.regex_pattern = $('#tts_regex_pattern').val().toString();
    saveSettingsDebounced();
    updateRegexPatternWarning();
}

function updateRegexPatternWarning() {
    const warning = $('#tts_regex_warning');
    if (!extension_settings.tts.apply_regex) {
        warning.hide();
        return;
    }

    const pattern = extension_settings.tts.regex_pattern;
    if (!pattern) {
        warning.hide();
        return;
    }

    const regex = regexFromString(pattern);
    warning.toggle(!regex);
}

//##############//
// TTS Provider //
//##############//

// SillyBunny: only the load queue can publish a lazily resolved provider.
async function loadTtsProviderInternal(provider) {
    //Clear the current config and add new config
    $('#tts_provider_settings').html('');

    if (!provider) {
        throw new Error('No TTS provider is selected.');
    }

    const Provider = await resolveTtsProviderClass(provider);
    if (typeof Provider !== 'function') {
        showProviderUnavailable(provider);
        return;
    }

    const nextProvider = new Provider();
    setTtsStatus('', true);

    // Init provider settings
    $('#tts_provider_settings').append(nextProvider.settingsHtml);
    // SillyBunny: before the provider loads its settings, so the settings normaliser meets the groups and not the raw form. A
    // layout that throws must not stop the load, or the previous provider would keep speaking under this one's form.
    try {
        adoptTtsProviderSettings(document.getElementById('tts_provider_settings'));
    } catch (error) {
        console.error('Could not lay out the TTS provider settings', error);
    }
    if (!(provider in extension_settings.tts)) {
        console.warn(`Provider ${provider} not in Extension Settings, initiatilizing provider in settings`);
        extension_settings.tts[provider] = {};
    }
    await nextProvider.loadSettings(extension_settings.tts[provider]);

    const previousProvider = ttsProvider;
    ttsProviderName = provider;
    ttsProvider = nextProvider;
    await initVoiceMap();
    if (previousProvider !== nextProvider && typeof previousProvider?.dispose === 'function') {
        previousProvider.dispose();
    }
    return nextProvider;
}

const queueTtsProviderLoad = createTtsProviderLoadQueue(loadTtsProviderInternal);

function loadTtsProvider(provider) {
    return queueTtsProviderLoad(String(provider || '').trim());
}

async function ensureTtsProviderLoaded() {
    const providerName = String(extension_settings.tts.currentProvider || $('#tts_provider').val() || defaultSettings.currentProvider || '').trim();
    if (!providerName) {
        throw new Error('No TTS provider is selected.');
    }
    if (!ttsProvider || ttsProviderName !== providerName) {
        await loadTtsProvider(providerName);
    }
    if (!ttsProvider || ttsProviderName !== providerName || typeof ttsProvider.checkReady !== 'function') {
        throw new Error(`TTS provider ${providerName} did not initialize.`);
    }
}

function onTtsProviderChange() {
    const ttsProviderSelection = $('#tts_provider').val();
    extension_settings.tts.currentProvider = ttsProviderSelection;
    $('#playback_rate_block').toggle(extension_settings.tts.currentProvider !== 'System');
    void loadTtsProvider(ttsProviderSelection).catch(error => {
        reportFailure(t`The Text-to-Speech provider could not be loaded`, error); // SillyBunny: names what failed.
    });
}

// Ensure that TTS provider settings are saved to extension settings.
export function saveTtsProviderSettings() {
    extension_settings.tts[ttsProviderName] = ttsProvider.settings;
    updateVoiceMap();
    saveSettingsDebounced();
    console.info(`Saved settings ${ttsProviderName} ${JSON.stringify(ttsProvider.settings)}`);
}


//###################//
// voiceMap Handling //
//###################//

/**
 * Bounded wait for a voice map re-initialisation.
 *
 * Chat change listeners run one after another, so this wait delays the whole chat switch when a
 * provider is slow or unreachable. Keep it short: the initialisation keeps running afterwards,
 * and narration waits for it before looking up a voice.
 */
const VOICE_MAP_INIT_TIMEOUT = 3000;

/**
 * Waits for an in-flight voice map initialisation, bounded so an unresponsive provider cannot
 * hang a chat switch forever.
 * @param {Promise<void>} voiceMapInit Promise returned by initVoiceMap()
 * @returns {Promise<boolean>} True when the initialisation completed within the timeout
 */
async function waitForVoiceMapInit(voiceMapInit) {
    const completed = voiceMapInit.then(() => true);
    const timedOut = delay(VOICE_MAP_INIT_TIMEOUT).then(() => false);
    return Promise.race([completed, timedOut]);
}

async function onChatChanged() {
    await onGenerationEnded();
    resetTtsPlayback();
    const voiceMapInit = initVoiceMap();
    if (!await waitForVoiceMapInit(voiceMapInit)) {
        console.warn(`TTS: voice map initialisation exceeded ${VOICE_MAP_INIT_TIMEOUT}ms, it continues in the background`);
    }
    lastMessage = null;
}

async function onMessageEvent(messageId, lastCharIndex) {
    // If TTS is disabled, do nothing
    if (!extension_settings.tts.enabled) {
        return;
    }

    // Auto generation is disabled
    if (!extension_settings.tts.auto_generation) {
        return;
    }

    const context = getContext();

    // no characters or group selected
    if (!context.groupId && context.characterId === undefined) {
        return;
    }

    // Chat changed
    if (context.chatId !== lastChatId) {
        lastChatId = context.chatId;
        lastMessageHash = getStringHash(context.chat[messageId]?.mes ?? '');

        // Force to speak on the first message in the new chat
        if (context.chat.length === 1) {
            lastMessageHash = -1;
        }
    }

    // clone message object, as things go haywire if message object is altered below (it's passed by reference)
    /** @type {TtsMessage} */
    const message = safeClone(context.chat[messageId]);
    const hashNew = getStringHash(message?.mes ?? '');

    // Ignore prompt-hidden messages
    if (message.is_system) {
        return;
    }

    // if no new messages, or same message, or same message hash, do nothing
    if (hashNew === lastMessageHash) {
        return;
    }

    // if we only want to process part of the message
    if (lastCharIndex) {
        message.mes = message.mes.substring(0, lastCharIndex);
    }

    const isLastMessageInCurrent = () =>
        lastMessage &&
        typeof lastMessage === 'object' &&
        message.swipe_id === lastMessage.swipe_id &&
        message.name === lastMessage.name &&
        message.is_user === lastMessage.is_user &&
        message.mes.indexOf(lastMessage.mes) !== -1;

    // if last message within current message, message got extended. only send diff to TTS.
    if (isLastMessageInCurrent()) {
        const tmp = safeClone(message);
        message.mes = message.mes.replace(lastMessage.mes, '');
        lastMessage = tmp;
    } else {
        lastMessage = safeClone(message);
    }

    // We're currently swiping. Don't generate voice
    if (!message || message.mes === '...' || message.mes === '') {
        return;
    }

    // Don't generate if message doesn't have a display text
    if (extension_settings.tts.narrate_translated_only && !(message?.extra?.display_text)) {
        return;
    }

    // Don't generate if message is a user message and user message narration is disabled
    if (message.is_user && !extension_settings.tts.narrate_user) {
        return;
    }

    // New messages, add new chat to history
    lastMessageHash = hashNew;
    lastChatId = context.chatId;

    console.debug(`Adding message from ${message.name} for TTS processing: "${message.mes}"`);

    if (extension_settings.tts.periodic_auto_generation && isStreamingEnabled()) {
        message.id = messageId;
        ttsJobQueue.push(message);
        syncTtsWorkerTimer();
        scheduleTtsQueueWakeup();
    } else {
        processAndQueueTtsMessage(message, messageId, { manual: false });
    }
}

async function onMessageDeleted() {
    const context = getContext();

    // update internal references to new last message
    lastChatId = context.chatId;

    // compare against lastMessageHash. If it's the same, we did not delete the last chat item, so no need to reset tts queue
    const messageHash = getStringHash((context.chat.length && context.chat[context.chat.length - 1].mes) ?? '');
    if (messageHash === lastMessageHash) {
        return;
    }
    lastMessageHash = messageHash;
    lastMessage = context.chat.length ? safeClone(context.chat[context.chat.length - 1]) : null;

    // stop any tts playback since message might not exist anymore
    resetTtsPlayback();
}

async function onGenerationStarted(generationType, _args, isDryRun) {
    // If dry running or quiet mode, do nothing
    if (isDryRun || ['quiet', 'impersonate'].includes(generationType)) {
        return;
    }

    // If TTS is disabled, do nothing
    if (!extension_settings.tts.enabled) {
        return;
    }

    // Auto generation is disabled
    if (!extension_settings.tts.auto_generation) {
        return;
    }

    // Periodic auto generation is disabled
    if (!extension_settings.tts.periodic_auto_generation) {
        return;
    }

    // If the reply is not being streamed
    if (!isStreamingEnabled()) {
        return;
    }

    // start the timer
    if (!periodicMessageGenerationTimer) {
        periodicMessageGenerationTimer = setInterval(onPeriodicMessageGenerationTick, UPDATE_INTERVAL);
    }
}

async function onGenerationEnded() {
    if (periodicMessageGenerationTimer) {
        clearInterval(periodicMessageGenerationTimer);
        periodicMessageGenerationTimer = null;
    }
    lastPositionOfParagraphEnd = -1;
}

async function onPeriodicMessageGenerationTick() {
    const context = getContext();

    // no characters or group selected
    if (!context.groupId && context.characterId === undefined) {
        return;
    }

    const lastMessageId = context.chat.length - 1;

    // the last message was from the user
    if (context.chat[lastMessageId].is_user) {
        return;
    }

    const lastMessage = safeClone(context.chat[lastMessageId]);
    const lastMessageText = lastMessage?.mes ?? '';

    // look for double ending lines which should indicate the end of a paragraph
    let newLastPositionOfParagraphEnd = lastMessageText
        .indexOf('\n\n', lastPositionOfParagraphEnd + 1);
    // if not found, look for a single ending line which should indicate the end of a paragraph
    if (newLastPositionOfParagraphEnd === -1) {
        newLastPositionOfParagraphEnd = lastMessageText
            .indexOf('\n', lastPositionOfParagraphEnd + 1);
    }

    // send the message to the tts module if we found the new end of a paragraph
    if (newLastPositionOfParagraphEnd > -1) {
        onMessageEvent(lastMessageId, newLastPositionOfParagraphEnd);

        if (periodicMessageGenerationTimer) {
            lastPositionOfParagraphEnd = newLastPositionOfParagraphEnd;
        }
    }
}

function expandCharactersForMultiVoice(characters, multiVoiceEnabled) {
    if (!multiVoiceEnabled) {
        return characters;
    }

    const expandedCharacters = [];
    for (const char of characters) {
        if (char === DEFAULT_VOICE_MARKER || char === 'SillyTavern System') {
            expandedCharacters.push(char);
        } else {
            expandedCharacters.push(`${char} ("Quotes")`);
            expandedCharacters.push(`${char} (*Text inside asterisks*)`);
            expandedCharacters.push(`${char} (Other text)`);
        }
    }
    return expandedCharacters;
}

/**
 * Get characters in current chat
 * @param {boolean} unrestricted - If true, will include all characters in voiceMapEntries, even if they are not in the current chat.
 * @param {string[]} [extraSpeakers=[]] - Speaker names that must have entries even when absent from the character list.
 * @returns {string[]} - Array of character names
 */
export function getCharacters(unrestricted, extraSpeakers = []) {
    const context = getContext();
    const requestedSpeakers = (Array.isArray(extraSpeakers) ? extraSpeakers : [])
        .map(name => String(name || '').trim())
        .filter(Boolean);

    if (unrestricted) {
        // Unrestricted maps still need the persona and any explicitly requested
        // speakers (e.g. Conversation partners) so their mapping can be edited.
        const names = context.characters.map(char => char.name);
        names.unshift(DEFAULT_VOICE_MARKER);
        if (context.name1) names.push(context.name1);
        names.push(...requestedSpeakers);
        return expandCharactersForMultiVoice(names.filter(onlyUnique), extension_settings.tts.multi_voice_enabled);
    }

    let characters = [];
    if (context.groupId === null) {
        // Single char chat
        characters.push(DEFAULT_VOICE_MARKER);
        characters.push(context.name1);
        characters.push(context.name2);
    } else {
        // Group chat
        characters.push(DEFAULT_VOICE_MARKER);
        characters.push(context.name1);
        const group = context.groups.find(group => context.groupId == group.id);
        for (let member of group.members) {
            const character = context.characters.find(char => char.avatar == member);
            if (character) {
                characters.push(character.name);
            }
        }
    }
    characters.push(...requestedSpeakers);
    characters = characters.filter(onlyUnique);

    return expandCharactersForMultiVoice(characters, extension_settings.tts.multi_voice_enabled);
}

export function sanitizeId(input) {
    // Remove any non-alphanumeric characters except underscore (_) and hyphen (-)
    let sanitized = encodeURIComponent(input).replace(/[^a-zA-Z0-9-_]/g, '');

    // Ensure first character is always a letter
    if (!/^[a-zA-Z]/.test(sanitized)) {
        sanitized = 'element_' + sanitized;
    }

    return sanitized;
}

function parseVoiceMap(voiceMapString) {
    let parsedVoiceMap = {};
    for (const [charName, voiceId] of voiceMapString
        .split(',')
        .map(s => s.split(':'))) {
        if (charName && voiceId) {
            parsedVoiceMap[charName.trim()] = voiceId.trim();
        }
    }
    return parsedVoiceMap;
}


/**
 * Apply voiceMap based on current voiceMapEntries
 */
function updateVoiceMap() {
    const tempVoiceMap = {};
    for (const voice of voiceMapEntries) {
        if (voice.voiceId === null) {
            continue;
        }
        tempVoiceMap[voice.name] = voice.voiceId;
    }
    voiceMap = tempVoiceMap;
    console.log(`Voicemap updated to ${JSON.stringify(voiceMap)}`);
    if (!extension_settings.tts[ttsProviderName].voiceMap) {
        extension_settings.tts[ttsProviderName].voiceMap = {};
    }
    Object.assign(extension_settings.tts[ttsProviderName].voiceMap, voiceMap);
    saveSettingsDebounced();
}

class VoiceMapEntry {
    name;
    voiceId;
    selectElement;
    constructor(name, voiceId = DEFAULT_VOICE_MARKER) {
        this.name = name;
        this.voiceId = voiceId;
        this.selectElement = null;
    }

    addUI(voiceIds) {
        let sanitizedName = sanitizeId(this.name);
        let defaultOption = this.name === DEFAULT_VOICE_MARKER ?
            `<option>${DISABLED_VOICE_MARKER}</option>` :
            `<option>${DEFAULT_VOICE_MARKER}</option><option>${DISABLED_VOICE_MARKER}</option>`;
        // SillyBunny: escape the speaker name so character names cannot inject HTML into the voice map.
        let template = `
            <div class='tts_voicemap_block_char flex-container flexGap5'>
                <span id='tts_voicemap_char_${sanitizedName}'>${escapeHtml(this.name)}</span>
                <select id='tts_voicemap_char_${sanitizedName}_voice'>
                    ${defaultOption}
                </select>
            </div>
        `;
        $('#tts_voicemap_block').append(template);

        // Populate voice ID select list
        for (const voiceId of voiceIds) {
            const option = document.createElement('option');
            option.innerText = voiceId.name;
            option.value = voiceId.name;
            $(`#tts_voicemap_char_${sanitizedName}_voice`).append(option);
        }

        this.selectElement = $(`#tts_voicemap_char_${sanitizedName}_voice`);
        this.selectElement.on('change', args => this.onSelectChange(args));
        this.selectElement.val(this.voiceId);
    }

    onSelectChange(args) {
        this.voiceId = this.selectElement.find(':selected').val();
        updateVoiceMap();
    }
}

/**
 * Init voiceMapEntries for character select list.
 * If an initialization is already in progress, it returns the existing Promise instead of starting a new one.
 * @param {boolean} unrestricted - If true, will include all characters in voiceMapEntries, even if they are not in the current chat.
 * @returns {Promise} A promise that resolves when the initialization is complete.
 */
// SillyBunny: Conversation can request voices for speakers outside the current chat.
export function initVoiceMap(unrestricted = false, speakers = []) {
    return requestVoiceMapInitialization(unrestricted, speakers);
}

/**
 * Init voiceMapEntries for character select list.
 * @param {boolean} unrestricted - If true, will include all characters in voiceMapEntries, even if they are not in the current chat.
 */
async function initVoiceMapInternal(unrestricted, speakers, provider, providerName) {
    // Gate initialization if not enabled or TTS Provider not ready. Prevents error popups.
    if (!extension_settings.tts.enabled) {
        return false;
    }
    if (!provider || typeof provider.checkReady !== 'function') {
        throw new Error(`TTS provider ${providerName || ''} did not initialize.`);
    }

    // No provider is loaded, e.g. its extension is missing. The status line already says so.
    if (!ttsProvider) {
        return;
    }

    // Keep errors inside extension UI rather than toastr. Toastr errors for TTS are annoying.
    try {
        // SillyBunny: A provider switch can race this asynchronous refresh.
        await provider.checkReady();
    } catch (error) {
        const message = `TTS Provider not ready. ${error}`;
        setTtsStatus(message, false);
        throw error;
    }

    setTtsStatus('TTS Provider Loaded', true);

    // Get saved voicemap from provider settings, handling new and old representations
    let voiceMapFromSettings = {};
    if ('voiceMap' in extension_settings.tts[providerName]) {
        // Handle previous representation
        if (typeof extension_settings.tts[providerName].voiceMap === 'string') {
            voiceMapFromSettings = parseVoiceMap(extension_settings.tts[providerName].voiceMap);
            // Handle new representation
        } else if (typeof extension_settings.tts[providerName].voiceMap === 'object') {
            voiceMapFromSettings = extension_settings.tts[providerName].voiceMap;
        }
    }

    // Get voiceIds from provider
    let voiceIdsFromProvider;
    try {
        voiceIdsFromProvider = await provider.fetchTtsVoiceObjects();
    } catch (error) {
        toastr.error(t`TTS Provider failed to return voice ids.`);
        throw error;
    }
    if (!Array.isArray(voiceIdsFromProvider)) {
        throw new Error('TTS Provider failed to return voice ids.');
    }
    if (provider !== ttsProvider || providerName !== ttsProviderName) {
        return false;
    }

    // Preserve the last usable map until all provider readiness work succeeds.
    $('#tts_voicemap_block').empty();
    voiceMapEntries = [];
    const characters = getCharacters(unrestricted, speakers);

    // Build UI using VoiceMapEntry objects
    for (const character of characters) {
        if (character === 'SillyTavern System') {
            continue;
        }
        // Check provider settings for voiceIds
        let voiceId;
        if (character in voiceMapFromSettings) {
            voiceId = voiceMapFromSettings[character];
        } else if (character === DEFAULT_VOICE_MARKER) {
            voiceId = DISABLED_VOICE_MARKER;
        } else {
            voiceId = DEFAULT_VOICE_MARKER;
        }
        const voiceMapEntry = new VoiceMapEntry(character, voiceId);
        voiceMapEntry.addUI(voiceIdsFromProvider);
        voiceMapEntries.push(voiceMapEntry);
    }
    updateVoiceMap();
    return true;
}

async function initializeVoiceMapRequest(unrestricted, speakers = []) {
    while (true) {
        const initialChatId = getCurrentChatId();
        const provider = ttsProvider;
        const providerName = ttsProviderName;
        await initVoiceMapInternal(unrestricted, speakers, provider, providerName);
        if (initialChatId === getCurrentChatId() && provider === ttsProvider && providerName === ttsProviderName) {
            return;
        }
    }
}

const requestVoiceMapInitialization = createTtsVoiceMapInitializer(initializeVoiceMapRequest);

export function init() {
    if (ttsShellInitializationPromise) return ttsShellInitializationPromise;
    if (window._ttsExtensionInitialized) return Promise.resolve();
    window._ttsExtensionInitialized = true;
    // Register the capability at activation start so slow shell/provider
    // initialization never leaves early Conversation callers without it.
    registerTtsCapability();
    ttsShellInitializationPromise = initializeTtsExtension();
    return ttsShellInitializationPromise;
}

export function deactivate() {
    resetTtsPlayback();
    unregisterTtsCapability?.();
    unregisterTtsCapability = null;
}

async function initializeTtsExtension() {
    async function addExtensionControls() {
        const settingsHtml = $(await renderExtensionTemplateAsync('tts', 'settings'));
        $('#tts_container').append(settingsHtml);
        $('#tts_refresh').on('click', onRefreshClick);
        $('#tts_enabled').on('click', onEnableClick);
        $('#tts_narrate_dialogues').on('click', onNarrateDialoguesClick);
        $('#tts_narrate_quoted').on('click', onNarrateQuotedClick);
        $('#tts_narrate_translated_only').on('click', onNarrateTranslatedOnlyClick);
        $('#tts_skip_codeblocks').on('click', onSkipCodeblocksClick);
        $('#tts_skip_tags').on('click', onSkipTagsClick);
        $('#tts_pass_asterisks').on('click', onPassAsterisksClick);
        $('#tts_auto_generation').on('click', onAutoGenerationClick);
        $('#tts_periodic_auto_generation').on('click', onPeriodicAutoGenerationClick);
        $('#tts_narrate_by_paragraphs').on('click', onNarrateByParagraphsClick);
        $('#tts_narrate_user').on('click', onNarrateUserClick);
        $('#tts_multi_voice_enabled').on('click', onMultiVoiceClick);
        $('#tts_apply_regex').on('change', onApplyRegexChange);
        $('#tts_regex_pattern').on('input', onRegexPatternChange);

        $('#playback_rate').on('input', function () {
            const value = $(this).val();
            const formattedValue = Number(value).toFixed(2);
            extension_settings.tts.playback_rate = value;
            $('#playback_rate_counter').val(formattedValue);
            saveSettingsDebounced();
        });

        $('#tts_voices').on('click', onTtsVoicesClick);
        for (const provider in ttsProviders) {
            $('#tts_provider').append($('<option />').val(provider).text(provider));
        }
        $('#tts_provider').on('change', onTtsProviderChange);
        $(document).on('click', '.mes_narrate', onNarrateOneMessage);
    }
    await addExtensionControls(); // No init dependencies
    loadSettings(); // Depends on Extension Controls and loadTtsProvider
    // Shell/listeners never wait on provider readiness. A provider failure is
    // logged and retried by the next narration/readiness request.
    ttsProviderReadinessPromise = loadTtsProvider(extension_settings.tts.currentProvider);
    void ttsProviderReadinessPromise.catch(error => {
        console.warn('TTS provider initialization failed; it will be retried on demand.', error);
    });
    addAudioControl(); // Depends on Extension Controls
    syncTtsWorkerTimer(); // Init depends on all the things
    eventSource.on(event_types.MESSAGE_SWIPED, resetTtsPlayback);
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.MESSAGE_DELETED, onMessageDeleted);
    eventSource.on(event_types.GROUP_UPDATED, onChatChanged);
    eventSource.on(event_types.GENERATION_STARTED, onGenerationStarted);
    eventSource.on(event_types.GENERATION_ENDED, onGenerationEnded);
    eventSource.makeLast(event_types.CHARACTER_MESSAGE_RENDERED, (messageId) => onMessageEvent(messageId));
    eventSource.makeLast(event_types.USER_MESSAGE_RENDERED, (messageId) => onMessageEvent(messageId));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'speak',
        callback: async (args, value) => {
            await onNarrateText(args, value);
            return '';
        },
        aliases: ['narrate', 'tts'],
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'voice',
                description: 'character voice name',
                typeList: [ARGUMENT_TYPE.STRING],
                isRequired: false,
                enumProvider: () => Object.keys(voiceMap).map(voiceName => new SlashCommandEnumValue(voiceName, null, enumTypes.enum, enumIcons.voice)),
            }),
        ],
        unnamedArgumentList: [
            new SlashCommandArgument(
                'text', [ARGUMENT_TYPE.STRING], true,
            ),
        ],
        helpString: `
            <div>
                Narrate any text using currently selected character's voice.
            </div>
            <div>
                Use <code>voice="Character Name"</code> argument to set other voice from the voice map.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code>/speak voice="Donald Duck" Quack!</code></pre>
                    </li>
                </ul>
            </div>
        `,
    }));

    document.body.appendChild(audioElement);
}

function registerTtsCapability() {
    unregisterTtsCapability?.();
    unregisterTtsCapability = registerExtensionCapability('tts', Object.freeze({
        ensureReady: ensureTtsInitialized,
        narrateTtsMessage,
    }));
}

export {
    createTtsProviderLoadQueue,
    createTtsVoiceMapInitializer,
    pumpAsyncTtsResponses,
};
