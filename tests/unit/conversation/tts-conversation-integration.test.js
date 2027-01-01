/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { getExtensionCapability } from '../../../public/scripts/sillybunny-conversation/extension-capabilities.js';
import { SimpleMutex } from '../../../public/scripts/util/SimpleMutex.js';
import { loadTtsModule } from '../../support/util/tts-module-harness.js';

const pub = rel => fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url));
const capabilityRegistryKey = Symbol.for('sillybunny.extensionCapabilities');

let activeHarness = null;

async function drainMacrotasks(rounds = 5) {
    for (let i = 0; i < rounds; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
    }
}

function installCapabilityRegistry(entries) {
    Object.defineProperty(globalThis, capabilityRegistryKey, {
        configurable: true,
        value: new Map(entries),
    });
}

async function importConversationTts() {
    jest.resetModules();
    await jest.unstable_mockModule(pub('script.js'), () => ({ name1: 'User' }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-store-utils.js'), () => ({
        getConversationAttachmentSummary: jest.fn(() => '[Attachment]'),
    }));
    return import(pub('scripts/sillybunny-conversation/tts.js'));
}

afterEach(() => {
    activeHarness?.cleanup();
    activeHarness = null;
    delete globalThis[capabilityRegistryKey];
    delete globalThis.toastr;
    jest.restoreAllMocks();
});

describe('TTS Conversation integration', () => {
    test('uses only the activated TTS capability while preserving manual narration', async () => {
        const conversationTts = await importConversationTts();
        await expect(conversationTts.narrateConversationMessage({ role: 'character', name: 'Mona', mes: 'Hello' })).resolves.toBe(false);

        const narrateTtsMessage = jest.fn(async () => true);
        installCapabilityRegistry([['tts', { narrateTtsMessage }]]);
        const message = { role: 'member', name: 'Mona', mes: 'Hello', extra: { member_avatar: 'mona.png' } };

        await expect(conversationTts.narrateConversationMessage(message)).resolves.toBe(true);
        expect(narrateTtsMessage).toHaveBeenCalledWith(expect.objectContaining({
            name: 'Mona',
            mes: 'Hello',
            is_user: false,
        }), expect.objectContaining({
            manual: false,
            force: false,
            isStillVisible: null,
            propagateErrors: true,
            unrestrictedVoiceMap: true,
        }));

        await expect(conversationTts.narrateConversationMessage(message, { manual: true, force: true })).resolves.toBe(true);
        expect(narrateTtsMessage).toHaveBeenLastCalledWith(expect.any(Object), expect.objectContaining({
            manual: true,
            force: true,
            unrestrictedVoiceMap: true,
        }));
    });

    test('Conversation reports capability failures instead of silently succeeding', async () => {
        const conversationTts = await importConversationTts();
        const narrateTtsMessage = jest.fn(async () => { throw new Error('provider offline'); });
        installCapabilityRegistry([['tts', { narrateTtsMessage }]]);
        globalThis.toastr = { warning: jest.fn(), info: jest.fn() };
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

        await expect(conversationTts.narrateConversationMessage(
            { role: 'character', name: 'Mona', mes: 'Hello' },
            { manual: true },
        )).resolves.toBe(false);
        expect(warn).toHaveBeenCalled();
        expect(globalThis.toastr.warning).toHaveBeenCalled();
        expect(narrateTtsMessage).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ propagateErrors: true }));
    });

    test('auto narration only runs for the exact visible persona, group, and branch', async () => {
        jest.resetModules();
        const chats = new Map();
        const narrateConversationMessage = jest.fn(async () => true);
        const scheduleTimelineRender = jest.fn();
        const isConversationActive = jest.fn((avatar, groupId, { chatId, personaId }) => (
            avatar === 'speaker.png'
            && groupId === 'group-a'
            && chatId === 'branch-a'
            && personaId === 'persona-a'
        ));
        const getConversationAddress = jest.fn((_avatar, { chatId = '', groupId = '', personaId = '' } = {}) => ({ conversationId: `${personaId}|${groupId}`, chatId: chatId || 'main' }));
        const commitChat = jest.fn((address, edit) => {
            const key = `${address.conversationId}|${address.chatId}`;
            if (!chats.has(key)) {
                chats.set(key, { messages: [] });
            }
            edit(chats.get(key));
        });

        await jest.unstable_mockModule(pub('scripts/RossAscends-mods.js'), () => ({
            getMessageTimeStamp: jest.fn(() => 'now'),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/constants.js'), () => ({
            SAFE_TOAST_OPTIONS: {},
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/context.js'), () => ({
            getActiveConversationChat: jest.fn(() => null),
            getConversationAddress,
            getConversationGroupIdForAvatar: jest.fn(() => 'group-a'),
            getConversationPersonaId: jest.fn(() => 'persona-a'),
            getCurrentCharAvatar: jest.fn(() => 'speaker.png'),
            getCurrentCharName: jest.fn(() => 'Speaker'),
            parsePositiveInt: jest.fn(value => Number(value) || 0),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-data-browser.js'), () => ({
            conversationData: { commitChat, chat: jest.fn(() => null) },
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/notifications.js'), () => ({
            isConversationActive,
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/render-scheduler.js'), () => ({
            scheduleTimelineRender,
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/settings-store.js'), () => ({
            getConversationSessionMarker: jest.fn(() => 0),
            resetFollowupCount: jest.fn(),
            setConversationSessionMarker: jest.fn(),
            setLastUserActivity: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/typing.js'), () => ({
            stripPreviewText: jest.fn(value => String(value || '').trim()),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-store-utils.js'), () => ({
            getConversationAttachmentLabels: jest.fn(() => []),
            getConversationAttachmentSummary: jest.fn(() => ''),
            getConversationFileAttachments: jest.fn(() => []),
            getConversationMediaAttachments: jest.fn(() => []),
            getConversationMediaDisplay: jest.fn(() => ''),
            getConversationMediaIndex: jest.fn(() => 0),
            getConversationPromptMediaAttachments: jest.fn(() => []),
            hasConversationMessageContent: jest.fn(() => true),
            normalizeConversationStoredMessage: jest.fn(message => message),
            resolveConversationReminderChatId: jest.fn(() => 'branch-a'),
            safeParseMessages: jest.fn(messages => messages),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/tts.js'), () => ({
            narrateConversationMessage,
        }));

        const { appendConversationChatMessage } = await import(pub('scripts/sillybunny-conversation/conversation-store.js'));
        appendConversationChatMessage('speaker.png', { mes: 'other persona', role: 'character' }, {
            chatId: 'branch-a',
            groupId: 'group-a',
            personaId: 'persona-b',
        });
        appendConversationChatMessage('speaker.png', { mes: 'other group', role: 'character' }, {
            chatId: 'branch-a',
            groupId: 'group-b',
            personaId: 'persona-a',
        });
        appendConversationChatMessage('speaker.png', { mes: 'other branch', role: 'character' }, {
            chatId: 'branch-b',
            groupId: 'group-a',
            personaId: 'persona-a',
        });

        const visibleMessage = appendConversationChatMessage('speaker.png', { mes: 'visible', role: 'character' }, {
            chatId: 'branch-a',
            groupId: 'group-a',
            personaId: 'persona-a',
        });
        expect([...chats.keys()].sort()).toEqual(['persona-a|group-a|branch-a', 'persona-a|group-a|branch-b', 'persona-a|group-b|branch-a', 'persona-b|group-a|branch-a']);
        expect(chats.get('persona-a|group-a|branch-a').messages).toEqual([visibleMessage]);
        expect(narrateConversationMessage).toHaveBeenCalledTimes(1);
        expect(narrateConversationMessage).toHaveBeenCalledWith(visibleMessage, { isStillVisible: expect.any(Function) });
        expect(scheduleTimelineRender).toHaveBeenCalledTimes(1);

        const { isStillVisible } = narrateConversationMessage.mock.calls[0][1];
        expect(isStillVisible()).toBe(true);
        isConversationActive.mockReturnValue(false);
        expect(isStillVisible()).toBe(false);
    });

    test('narrate revalidates visibility immediately before enqueue; manual Speak is unaffected', async () => {
        let visible = true;
        let flipVisibilityOnFetch = false;
        let loadAttempts = 0;
        const generateTts = jest.fn(async () => 'data:audio/wav;base64,');

        class VisibilityProvider {
            constructor() {
                this.settings = {};
                this.settingsHtml = '';
            }
            async loadSettings(settings) {
                loadAttempts += 1;
                if (loadAttempts === 1) throw new Error('initial load offline');
                this.settings = settings || {};
            }
            async checkReady() {}
            async fetchTtsVoiceObjects() {
                if (flipVisibilityOnFetch) {
                    flipVisibilityOnFetch = false;
                    visible = false;
                }
                return [{ name: 'Voice One', voice_id: 'voice-1', lang: 'en-US' }];
            }
            async getVoice(name) { return { name, voice_id: 'voice-1' }; }
            async generateTts(text, voiceId, key, signal) { return generateTts(text, voiceId, key, signal); }
        }

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        activeHarness = await loadTtsModule({
            ttsSettings: {
                enabled: true,
                auto_generation: true,
                narrate_user: true,
                currentProvider: 'VisTest',
                VisTest: { voiceMap: { '[Default Voice]': 'Voice One', Mona: 'Voice One' } },
            },
        });
        activeHarness.ttsModule.registerTtsProvider('VisTest', VisibilityProvider);
        await activeHarness.ttsModule.init();
        await drainMacrotasks();
        expect(loadAttempts).toBe(1);
        expect(warnSpy).toHaveBeenCalled();

        const message = { name: 'Mona', mes: 'Hello' };

        flipVisibilityOnFetch = true;
        await expect(activeHarness.ttsModule.narrateTtsMessage(message, { isStillVisible: () => visible })).resolves.toBe(false);
        await drainMacrotasks();
        expect(generateTts).not.toHaveBeenCalled();
        expect(loadAttempts).toBe(2);

        await expect(activeHarness.ttsModule.narrateTtsMessage(message, { manual: true, isStillVisible: () => false })).resolves.toBe(true);
        await drainMacrotasks();
        expect(activeHarness.cancelTtsPlay).toHaveBeenCalledTimes(1);
        expect(generateTts).toHaveBeenCalledTimes(1);

        await expect(activeHarness.ttsModule.narrateTtsMessage(message, { isStillVisible: () => true })).resolves.toBe(true);
        await drainMacrotasks();
        expect(generateTts).toHaveBeenCalledTimes(2);
    });

    test('provider loads run in order and A -> B -> A ends on A without reusing the stale A promise', async () => {
        activeHarness = await loadTtsModule();
        const releases = [];
        const events = [];
        const queue = activeHarness.ttsModule.createTtsProviderLoadQueue(async provider => {
            events.push(`start:${provider}`);
            await new Promise(resolve => releases.push(resolve));
            events.push(`end:${provider}`);
            return provider;
        });

        const firstA = queue('A');
        expect(queue('A')).toBe(firstA);
        const b = queue('B');
        const secondA = queue('A');
        expect(secondA).not.toBe(firstA);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(events).toEqual(['start:A']);

        releases.shift()();
        await firstA;
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(events).toEqual(['start:A', 'end:A', 'start:B']);
        releases.shift()();
        await b;
        await new Promise(resolve => setTimeout(resolve, 0));
        releases.shift()();
        await secondA;
        expect(events).toEqual(['start:A', 'end:A', 'start:B', 'end:B', 'start:A', 'end:A']);
    });

    test('serialized provider queue continues after a failed load', async () => {
        activeHarness = await loadTtsModule();
        const queue = activeHarness.ttsModule.createTtsProviderLoadQueue(async provider => {
            if (provider === 'broken') throw new Error('broken');
            return provider;
        });

        await expect(queue('broken')).rejects.toThrow('broken');
        await expect(queue('working')).resolves.toBe('working');
    });

    test('voice-map requests coalesce unrestricted and speaker flags without dropping either', async () => {
        activeHarness = await loadTtsModule();
        let releaseFirst;
        const firstGate = new Promise(resolve => { releaseFirst = resolve; });
        const calls = [];
        const request = activeHarness.ttsModule.createTtsVoiceMapInitializer(async (unrestricted, speakers) => {
            calls.push([unrestricted, [...speakers].sort()]);
            if (calls.length === 1) await firstGate;
        });

        const restricted = request(false, ['Mona']);
        expect(request(true, ['Rin'])).toBe(restricted);
        await Promise.resolve();
        expect(calls).toEqual([[false, ['Mona']]]);
        releaseFirst();
        await restricted;
        expect(calls).toEqual([[false, ['Mona']], [true, ['Rin']]]);

        const failingRequest = activeHarness.ttsModule.createTtsVoiceMapInitializer(async () => { throw new Error('voices failed'); });
        await expect(failingRequest(false)).rejects.toThrow('voices failed');
    });

    test('unrestricted voice maps include the persona and requested speakers with multivoice expansion', async () => {
        activeHarness = await loadTtsModule({
            characters: [{ name: 'Roleplay' }],
            groupId: null,
            name1: 'Traveler',
            name2: 'Roleplay',
            ttsSettings: { multi_voice_enabled: true },
        });

        const names = activeHarness.ttsModule.getCharacters(true, ['Mona']);
        expect(names).toContain('[Default Voice]');
        expect(names).toContain('Traveler ("Quotes")');
        expect(names).toContain('Mona ("Quotes")');
        expect(names).toContain('Mona (*Text inside asterisks*)');
        expect(names).toContain('Mona (Other text)');

        activeHarness.extension_settings.tts.multi_voice_enabled = false;
        const plain = activeHarness.ttsModule.getCharacters(true, ['Mona']);
        expect(plain).toEqual(expect.arrayContaining(['[Default Voice]', 'Roleplay', 'Traveler', 'Mona']));
    });

    test('speaker mapping resolves expanded multivoice keys and gates enqueue', async () => {
        const generateTts = jest.fn(async () => 'data:audio/wav;base64,');
        class VoiceMapProvider {
            constructor() {
                this.settings = {};
                this.settingsHtml = '';
            }
            async loadSettings(settings) { this.settings = settings || {}; }
            async checkReady() {}
            async fetchTtsVoiceObjects() {
                return [
                    { name: 'voice-default', voice_id: 'id-default', lang: 'en-US' },
                    { name: 'voice-dialogue', voice_id: 'id-dialogue', lang: 'en-US' },
                    { name: 'voice-action', voice_id: 'id-action', lang: 'en-US' },
                    { name: 'voice-other', voice_id: 'id-other', lang: 'en-US' },
                ];
            }
            async getVoice(voiceName) { return { name: voiceName, voice_id: `id-${voiceName}` }; }
            async generateTts(text, voiceId, key, signal) { return generateTts(text, voiceId, key, signal); }
        }

        activeHarness = await loadTtsModule({
            characters: [{ name: 'Mona' }, { name: 'Rin' }],
            chat: [{ name: 'Rin', mes: 'hi' }],
            ttsSettings: {
                enabled: true,
                auto_generation: true,
                multi_voice_enabled: false,
                currentProvider: 'MapTest',
                MapTest: {
                    voiceMap: {
                        '[Default Voice]': '',
                        Mona: '[Default Voice]',
                    },
                },
            },
        });
        activeHarness.ttsModule.registerTtsProvider('MapTest', VoiceMapProvider);
        await activeHarness.ttsModule.init();
        await drainMacrotasks();

        await expect(activeHarness.ttsModule.narrateTtsMessage({ name: 'Mona', mes: 'Hello' }, { unrestrictedVoiceMap: true }))
            .resolves.toBe(false);
        expect(generateTts).not.toHaveBeenCalled();

        activeHarness.extension_settings.tts.MapTest.voiceMap['[Default Voice]'] = 'voice-default';
        await expect(activeHarness.ttsModule.narrateTtsMessage({ name: 'Mona', mes: 'Hello' }, { unrestrictedVoiceMap: true }))
            .resolves.toBe(true);
        await drainMacrotasks();
        expect(generateTts).toHaveBeenCalledWith('Hello', 'id-voice-default', 'Mona', expect.any(AbortSignal));

        generateTts.mockClear();
        activeHarness.extension_settings.tts.multi_voice_enabled = true;
        activeHarness.extension_settings.tts.MapTest.voiceMap['[Default Voice]'] = '';
        await expect(activeHarness.ttsModule.narrateTtsMessage({ name: 'Rin', mes: 'Hey' }, { unrestrictedVoiceMap: true }))
            .resolves.toBe(false);
        expect(generateTts).not.toHaveBeenCalled();

        Object.assign(activeHarness.extension_settings.tts.MapTest.voiceMap, {
            'Rin ("Quotes")': 'voice-dialogue',
            'Rin (*Text inside asterisks*)': 'voice-action',
            'Rin (Other text)': 'voice-other',
        });
        await expect(activeHarness.ttsModule.narrateTtsMessage({ name: 'Rin', mes: 'Plain line' }, { unrestrictedVoiceMap: true }))
            .resolves.toBe(true);
        await drainMacrotasks();
        expect(generateTts).toHaveBeenCalledWith('Plain line', 'id-voice-other', 'Rin (Other text)', expect.any(AbortSignal));

        generateTts.mockClear();
        activeHarness.state.name2 = 'Rin';
        const speakCommand = activeHarness.slashCommands.get('speak');
        await speakCommand.callback({ voice: 'Rin' }, 'Slash speech');
        await drainMacrotasks();
        expect(generateTts).toHaveBeenCalledWith('Slash speech', 'id-voice-other', 'Rin (Other text)', expect.any(AbortSignal));
    });

    test('queue wakeup survives real SimpleMutex release timing where a microtask is swallowed', async () => {
        const microtaskProcessed = [];
        const microtaskQueue = ['job1', 'job2'];
        const microtaskWrapper = new SimpleMutex(async () => {
            const job = microtaskQueue.shift();
            await Promise.resolve();
            if (job) microtaskProcessed.push(job);
            if (microtaskQueue.length > 0) queueMicrotask(() => void microtaskWrapper.update());
        });
        await microtaskWrapper.update();
        await new Promise(resolve => setTimeout(resolve, 15));
        expect(microtaskProcessed).toEqual(['job1']);

        const spoken = [];
        class MultiJobProvider {
            constructor() {
                this.settings = {};
                this.settingsHtml = '';
            }
            async loadSettings(settings) { this.settings = settings || {}; }
            async checkReady() {}
            async fetchTtsVoiceObjects() { return [{ name: 'Voice One', voice_id: 'v1', lang: 'en-US' }]; }
            async getVoice(name) { return { name, voice_id: 'v1' }; }
            async generateTts(text) {
                spoken.push(text);
                return 'data:audio/wav;base64,';
            }
        }

        activeHarness = await loadTtsModule({
            ttsSettings: {
                enabled: true,
                auto_generation: true,
                narrate_by_paragraphs: true,
                currentProvider: 'WakeupTest',
                WakeupTest: { voiceMap: { '[Default Voice]': 'Voice One', Mona: 'Voice One' } },
            },
        });
        activeHarness.ttsModule.registerTtsProvider('WakeupTest', MultiJobProvider);
        await activeHarness.ttsModule.init();
        await drainMacrotasks();

        await activeHarness.ttsModule.narrateTtsMessage({ name: 'Mona', mes: 'First paragraph\nSecond paragraph' }, { manual: true });
        await drainMacrotasks(8);
        expect(spoken).toEqual(['First paragraph', 'Second paragraph']);
    });

    test('epoch guards discard late chunks and every started job gets one terminal event', async () => {
        let generateImpl = async () => 'chunk-single';
        let capturedSignal = null;

        class StreamingProvider {
            constructor() {
                this.settings = {};
                this.settingsHtml = '';
            }
            async loadSettings(settings) { this.settings = settings || {}; }
            async checkReady() {}
            async fetchTtsVoiceObjects() { return [{ name: 'Voice One', voice_id: 'voice-1', lang: 'en-US' }]; }
            async getVoice(name) { return { name, voice_id: 'voice-1' }; }
            async generateTts(text, voiceId, key, signal) {
                capturedSignal = signal;
                return generateImpl(text, voiceId, key, signal);
            }
        }

        activeHarness = await loadTtsModule({
            ttsSettings: {
                enabled: true,
                auto_generation: true,
                currentProvider: 'EpochTest',
                EpochTest: { voiceMap: { '[Default Voice]': 'Voice One', Mona: 'Voice One' } },
            },
        });
        activeHarness.ttsModule.registerTtsProvider('EpochTest', StreamingProvider);
        await activeHarness.ttsModule.init();
        await drainMacrotasks();

        const emitted = [];
        activeHarness.eventSource.emit.mockImplementation(async (event, payload) => {
            emitted.push([event, payload]);
            const handlers = [...(activeHarness.eventSource.listeners.get(event) || [])];
            for (const handler of handlers) {
                await handler(payload);
            }
        });

        await activeHarness.ttsModule.narrateTtsMessage({ name: 'Mona', mes: 'hello' }, { messageId: 7, manual: true });
        await drainMacrotasks();

        expect(capturedSignal).toBeInstanceOf(AbortSignal);
        expect(emitted.filter(([event]) => event === activeHarness.event_types.TTS_AUDIO_READY)).toHaveLength(1);
        expect(emitted.filter(([event]) => event === activeHarness.event_types.TTS_JOB_COMPLETE)).toEqual([
            [activeHarness.event_types.TTS_JOB_COMPLETE, expect.objectContaining({ messageId: 7, status: 'success' })],
        ]);

        emitted.length = 0;
        let releaseSecond;
        const secondGate = new Promise(resolve => { releaseSecond = resolve; });
        generateImpl = async () => (async function* chunks() {
            yield 'first';
            await secondGate;
            yield 'second';
        })();

        await activeHarness.ttsModule.narrateTtsMessage({ name: 'Mona', mes: 'hello again' }, { messageId: 8, manual: true });
        await drainMacrotasks(3);
        expect(emitted.filter(([event]) => event === activeHarness.event_types.TTS_AUDIO_READY)).toHaveLength(1);
        expect(capturedSignal.aborted).toBe(false);

        await activeHarness.eventSource.emit(activeHarness.event_types.MESSAGE_SWIPED);
        expect(capturedSignal.aborted).toBe(true);
        releaseSecond();
        await drainMacrotasks(4);

        expect(emitted.filter(([event]) => event === activeHarness.event_types.TTS_AUDIO_READY)).toHaveLength(1);
        expect(emitted.filter(([event]) => event === activeHarness.event_types.TTS_JOB_COMPLETE)).toEqual([
            [activeHarness.event_types.TTS_JOB_COMPLETE, expect.objectContaining({ messageId: 8, status: 'cancelled' })],
        ]);
    });

    test('a failed provider job still emits exactly one terminal failure event', async () => {
        class ExplodingProvider {
            constructor() {
                this.settings = {};
                this.settingsHtml = '';
            }
            async loadSettings(settings) { this.settings = settings || {}; }
            async checkReady() {}
            async fetchTtsVoiceObjects() { return [{ name: 'Voice One', voice_id: 'voice-1', lang: 'en-US' }]; }
            async getVoice(name) { return { name, voice_id: 'voice-1' }; }
            async generateTts() { throw new Error('provider exploded'); }
        }

        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        activeHarness = await loadTtsModule({
            ttsSettings: {
                enabled: true,
                auto_generation: true,
                currentProvider: 'FailTest',
                FailTest: { voiceMap: { '[Default Voice]': 'Voice One', Mona: 'Voice One' } },
            },
        });
        activeHarness.ttsModule.registerTtsProvider('FailTest', ExplodingProvider);
        await activeHarness.ttsModule.init();
        await drainMacrotasks();

        const emitted = [];
        activeHarness.eventSource.emit.mockImplementation(async (event, payload) => {
            emitted.push([event, payload]);
        });

        await activeHarness.ttsModule.narrateTtsMessage({ name: 'Mona', mes: 'text' }, { messageId: 3, manual: true });
        await drainMacrotasks();

        expect(emitted.filter(([event]) => event === activeHarness.event_types.TTS_JOB_COMPLETE)).toEqual([
            [activeHarness.event_types.TTS_JOB_COMPLETE, expect.objectContaining({ messageId: 3, status: 'error' })],
        ]);
        expect(activeHarness.toastr.error).toHaveBeenCalledWith(expect.stringContaining('provider exploded'));
    });

    test('capability registration happens at activation start, before shell/provider work finishes', async () => {
        let resolveTemplate;
        const templatePromise = new Promise(resolve => { resolveTemplate = resolve; });
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

        class FailingInitProvider {
            constructor() {
                this.settings = {};
                this.settingsHtml = '';
            }
            async loadSettings() { throw new Error('provider boot failed'); }
            async checkReady() {}
            async fetchTtsVoiceObjects() { return []; }
        }

        activeHarness = await loadTtsModule({
            renderExtensionTemplateAsync: jest.fn(() => templatePromise),
            ttsSettings: {
                enabled: false,
                currentProvider: 'BootFail',
            },
        });
        activeHarness.ttsModule.registerTtsProvider('BootFail', FailingInitProvider);

        expect(getExtensionCapability('tts')).toBeNull();
        const initPromise = activeHarness.ttsModule.init();

        const capability = getExtensionCapability('tts');
        expect(capability).toEqual(expect.objectContaining({
            ensureReady: expect.any(Function),
            narrateTtsMessage: expect.any(Function),
        }));

        resolveTemplate('<div id="tts_settings"><select id="tts_provider"></select><input type="checkbox" id="tts_enabled"><div id="tts_voicemap_block"></div><form id="tts_provider_settings"></form><input id="tts_voices"></div>');
        await expect(initPromise).resolves.toBeUndefined();
        await drainMacrotasks();
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('TTS provider initialization failed'),
            expect.any(Error),
        );

        activeHarness.ttsModule.deactivate();
        expect(getExtensionCapability('tts')).toBeNull();
    });

    test('createTtsVoiceMapInitializer exposes pending() while in flight and clears it on settle', async () => {
        activeHarness = await loadTtsModule();
        let releaseFirst;
        let runs = 0;
        const initialize = jest.fn(async () => {
            runs++;
            if (runs === 1) {
                await new Promise(resolve => { releaseFirst = resolve; });
            }
        });
        const requestInit = activeHarness.ttsModule.createTtsVoiceMapInitializer(initialize);

        expect(requestInit.pending()).toBeNull();
        const first = requestInit(false, ['Alice']);
        expect(requestInit.pending()).toBe(first);
        const coalesced = requestInit(true, ['Bob']);
        expect(coalesced).toBe(first);

        releaseFirst();
        await first;
        expect(requestInit.pending()).toBeNull();
        expect(initialize).toHaveBeenCalledTimes(2);

        const failingInit = activeHarness.ttsModule.createTtsVoiceMapInitializer(async () => {
            throw new Error('init failed');
        });
        await expect(failingInit()).rejects.toThrow('init failed');
        expect(failingInit.pending()).toBeNull();
    });

    test('processTtsQueue holds every job until the voice map settles and drops held jobs on rejection', async () => {
        jest.useFakeTimers();
        try {
            const generateTts = jest.fn(async () => 'data:audio/wav;base64,');
            const processText = jest.fn(async text => text);
            const voices = [
                { name: 'Voice Mapped', voice_id: 'voice-mapped', lang: 'en-US' },
                { name: 'Voice Unmapped', voice_id: 'voice-unmapped', lang: 'en-US' },
            ];
            let nextVoiceFetch = null;

            class PendingVoiceMapProvider {
                constructor() {
                    this.settings = {};
                    this.settingsHtml = '';
                }
                async loadSettings(settings) { this.settings = settings || {}; }
                async checkReady() {}
                async fetchTtsVoiceObjects() {
                    if (nextVoiceFetch) {
                        const pending = nextVoiceFetch;
                        nextVoiceFetch = null;
                        return pending;
                    }
                    return voices;
                }
                async getVoice(name) {
                    const match = voices.find(voice => voice.name === name);
                    return match || { name, voice_id: name };
                }
                async processText(text) { return processText(text); }
                async generateTts(text, voiceId, key, signal) { return generateTts(text, voiceId, key, signal); }
            }

            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
            activeHarness = await loadTtsModule({
                chatId: 'chat-1',
                name1: 'MappedChar',
                name2: 'InitialChar',
                characters: [{ name: 'InitialChar' }, { name: 'UnmappedChar' }, { name: 'StillUnmapped' }],
                chat: [],
                ttsSettings: {
                    enabled: true,
                    auto_generation: true,
                    currentProvider: 'HoldTest',
                    HoldTest: {
                        voiceMap: {
                            '[Default Voice]': '',
                            MappedChar: 'Voice Mapped',
                            UnmappedChar: 'Voice Unmapped',
                        },
                    },
                },
            });
            activeHarness.ttsModule.registerTtsProvider('HoldTest', PendingVoiceMapProvider);
            await activeHarness.ttsModule.init();
            await jest.advanceTimersByTimeAsync(0);
            warnSpy.mockClear();

            let resolveFirstInit;
            nextVoiceFetch = new Promise(resolve => { resolveFirstInit = resolve; });
            activeHarness.state.chatId = 'chat-2';
            activeHarness.state.name2 = 'UnmappedChar';
            const firstInit = activeHarness.ttsModule.initVoiceMap();
            await Promise.resolve();

            activeHarness.state.chat = [{ name: 'UnmappedChar', mes: 'Hello', is_user: false }];
            await activeHarness.eventSource.emit(activeHarness.event_types.CHARACTER_MESSAGE_RENDERED, 0);
            await jest.advanceTimersByTimeAsync(2000);
            expect(processText).not.toHaveBeenCalled();
            expect(generateTts).not.toHaveBeenCalled();
            expect(warnSpy).not.toHaveBeenCalled();

            resolveFirstInit(voices);
            await firstInit;
            // Advance less than UPDATE_INTERVAL so settlement itself must wake the queue instead of the polling timer.
            await jest.advanceTimersByTimeAsync(50);
            expect(generateTts).toHaveBeenCalledTimes(1);
            expect(generateTts).toHaveBeenCalledWith('Hello', 'voice-unmapped', 'UnmappedChar', expect.any(AbortSignal));
            expect(warnSpy).not.toHaveBeenCalled();

            let rejectNextInit;
            nextVoiceFetch = new Promise((_resolve, reject) => { rejectNextInit = reject; });
            const failedInit = activeHarness.ttsModule.initVoiceMap();
            await Promise.resolve();

            activeHarness.state.chat.push({ name: 'MappedChar', mes: 'Immediate', is_user: false });
            await activeHarness.eventSource.emit(
                activeHarness.event_types.CHARACTER_MESSAGE_RENDERED,
                activeHarness.state.chat.length - 1,
            );
            await jest.advanceTimersByTimeAsync(50);
            expect(generateTts).toHaveBeenCalledTimes(1);
            expect(warnSpy).not.toHaveBeenCalled();

            activeHarness.state.chat.push({ name: 'StillUnmapped', mes: 'Late', is_user: false });
            await activeHarness.eventSource.emit(
                activeHarness.event_types.CHARACTER_MESSAGE_RENDERED,
                activeHarness.state.chat.length - 1,
            );
            await jest.advanceTimersByTimeAsync(0);
            await jest.advanceTimersByTimeAsync(20000);
            expect(warnSpy).not.toHaveBeenCalled();
            expect(processText).not.toHaveBeenCalledWith('Late');

            rejectNextInit(new Error('voice map failed'));
            await expect(failedInit).rejects.toThrow('voice map failed');
            await jest.advanceTimersByTimeAsync(0);
            expect(generateTts).toHaveBeenCalledTimes(1);
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('dropped 2 queued job(s)'));

            nextVoiceFetch = Promise.resolve(voices);
            await activeHarness.ttsModule.initVoiceMap();
            activeHarness.state.chat.push({ name: 'MappedChar', mes: 'After failure', is_user: false });
            await activeHarness.eventSource.emit(
                activeHarness.event_types.CHARACTER_MESSAGE_RENDERED,
                activeHarness.state.chat.length - 1,
            );
            await jest.advanceTimersByTimeAsync(50);
            expect(generateTts).toHaveBeenCalledTimes(2);
            expect(generateTts).toHaveBeenLastCalledWith('After failure', 'voice-mapped', 'MappedChar', expect.any(AbortSignal));
        } finally {
            activeHarness?.cleanup();
            activeHarness = null;
            jest.useRealTimers();
        }
    });

    test('onChatChanged stops waiting for a hung initVoiceMap after VOICE_MAP_INIT_TIMEOUT and warns', async () => {
        jest.useFakeTimers();
        try {
            let hangVoiceFetch = false;

            class HungVoiceProvider {
                constructor() {
                    this.settings = {};
                    this.settingsHtml = '';
                }
                async loadSettings(settings) { this.settings = settings || {}; }
                async checkReady() {}
                async fetchTtsVoiceObjects() {
                    if (hangVoiceFetch) {
                        return new Promise(() => {});
                    }
                    return [{ name: 'Voice One', voice_id: 'voice-1', lang: 'en-US' }];
                }
                async getVoice(name) { return { name, voice_id: 'voice-1' }; }
                async generateTts() { return 'data:audio/wav;base64,'; }
            }

            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
            activeHarness = await loadTtsModule({
                ttsSettings: {
                    enabled: true,
                    auto_generation: true,
                    currentProvider: 'HungTest',
                    HungTest: {
                        voiceMap: {
                            '[Default Voice]': 'Voice One',
                            Mona: 'Voice One',
                        },
                    },
                },
            });
            activeHarness.ttsModule.registerTtsProvider('HungTest', HungVoiceProvider);
            await activeHarness.ttsModule.init();
            await jest.advanceTimersByTimeAsync(0);
            warnSpy.mockClear();

            hangVoiceFetch = true;
            let settled = false;
            const run = activeHarness.eventSource
                .emit(activeHarness.event_types.CHAT_CHANGED)
                .then(() => { settled = true; });
            await Promise.resolve();
            await Promise.resolve();

            await jest.advanceTimersByTimeAsync(2999);
            expect(settled).toBe(false);
            expect(warnSpy).not.toHaveBeenCalled();

            await jest.advanceTimersByTimeAsync(1);
            await run;
            expect(settled).toBe(true);
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('3000ms'));
            expect(activeHarness.cancelTtsPlay).toHaveBeenCalled();
        } finally {
            activeHarness?.cleanup();
            activeHarness = null;
            jest.useRealTimers();
        }
    });

    test('a narration is running work that says who speaks and what, and its Pause, Play and Stop are the player\'s', async () => {
        jest.useFakeTimers();
        try {
            const voices = [{ name: 'Voice', voice_id: 'voice', lang: 'en-US' }];
            class Provider {
                settings = {};
                settingsHtml = '';
                async loadSettings(settings) { this.settings = settings || {}; }
                async checkReady() {}
                async fetchTtsVoiceObjects() { return voices; }
                async getVoice() { return voices[0]; }
                async processText(text) { return text; }
                async generateTts() { return 'data:audio/wav;base64,'; }
            }
            activeHarness = await loadTtsModule({
                chatId: 'chat',
                name1: 'User',
                name2: 'Mona',
                characters: [{ name: 'Mona' }],
                chat: [{ name: 'Mona', mes: 'Hello', is_user: false }],
                ttsSettings: { enabled: true, auto_generation: true, currentProvider: 'CardTest', CardTest: { voiceMap: { Mona: 'Voice' } } },
            });
            const { ttsModule, syncWork, eventSource, event_types } = activeHarness;
            ttsModule.registerTtsProvider('CardTest', Provider);
            await ttsModule.init();
            await jest.advanceTimersByTimeAsync(100);
            expect(syncWork).not.toHaveBeenCalled();
            const card = () => syncWork.mock.lastCall;
            const names = () => card()[1].controls.map(({ name }) => name);
            const press = async (name) => {
                card()[1].controls.find(control => control.name === name).run();
                await jest.advanceTimersByTimeAsync(0);
            };

            await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, 0);
            await jest.advanceTimersByTimeAsync(2000);
            expect(card()).toEqual(['narration', expect.objectContaining({ title: 'Mona', text: 'Hello' })]);
            expect(names()).toEqual(['Pause', 'Stop']);
            await press('Pause');
            expect(names()).toEqual(['Play', 'Stop']);
            await press('Play');
            expect(names()).toEqual(['Pause', 'Stop']);
            await press('Stop');
            expect(card()).toEqual(['narration', null]);
        } finally {
            activeHarness?.cleanup();
            activeHarness = null;
            jest.useRealTimers();
        }
    });

    describe('the row of a narration', () => {
        /** A narration of three paragraphs, whose sounds end, fail and load when the test says so. */
        async function narrate(mes = 'One\nTwo\nThree', settings = {}, { generate = async text => `/${text}.wav`, find = async () => {}, press: isPressed = false } = {}) {
            const voices = [{ name: 'Voice', voice_id: 'voice', lang: 'en-US' }];
            class Provider {
                settings = {};
                settingsHtml = '';
                async loadSettings(settings) { this.settings = settings || {}; }
                async checkReady() {}
                async fetchTtsVoiceObjects() { return voices; }
                async getVoice() {
                    await find();
                    return voices[0];
                }
                async processText(text) { return text; }
                async generateTts(text) { return generate(text); }
            }
            activeHarness = await loadTtsModule({
                chatId: 'chat', name1: 'User', name2: 'Mona', characters: [{ name: 'Mona' }],
                chat: [{ name: 'Mona', mes, is_user: false }],
                ttsSettings: { enabled: true, auto_generation: true, narrate_by_paragraphs: true, playback_rate: 1, currentProvider: 'CardTest', CardTest: { voiceMap: { Mona: 'Voice' } }, ...settings },
            });
            const { ttsModule, syncWork, eventSource, event_types } = activeHarness;
            ttsModule.registerTtsProvider('CardTest', Provider);
            // The page is the same for every test, and so are the listeners of the modules before this one.
            $(document).off('click', '.mes_narrate');
            await ttsModule.init();
            await jest.advanceTimersByTimeAsync(100);
            const player = document.getElementById('tts_audio');
            const pass = () => jest.advanceTimersByTimeAsync(1500);
            const row = () => {
                const work = syncWork.mock.lastCall?.[1];
                return work ? work.controls.map(({ name }) => name).join(' ') : null;
            };
            const $sign = $('<div class="mes_narrate fa-bullhorn">').appendTo($('<div class="mes" mesid="0">').appendTo(document.body));
            if (isPressed) $sign.trigger('click');
            else await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, 0);
            await pass();
            return {
                player,
                isReading: () => $sign.hasClass('fa-stop'),
                row,
                text: () => syncWork.mock.lastCall?.[1]?.text ?? null,
                pass,
                sound: () => new URL(player.src).pathname,
                async fire(event) { player.dispatchEvent(new Event(event)); await pass(); },
                async press(name) { syncWork.mock.lastCall[1].controls.find(control => control.name === name).run(); await pass(); },
            };
        }

        beforeEach(() => {
            jest.useFakeTimers();
            jest.spyOn(console, 'warn').mockImplementation(() => {});
        });

        afterEach(() => {
            activeHarness?.cleanup();
            activeHarness = null;
            jest.useRealTimers();
        });

        test('shows the paragraph that is read, and the one that a pause holds', async () => {
            const { fire, press, sound, text } = await narrate();
            expect([sound(), text()]).toEqual(['/One.wav', 'One']);
            await fire('ended');
            expect([sound(), text()]).toEqual(['/Two.wav', 'Two']);
            await press('Pause');
            await fire('error');
            expect(text()).toBe('Three');
        });

        test('shows the whole paragraph while two voices share it', async () => {
            const voices = { voiceMap: { 'Mona ("Quotes")': 'Voice', 'Mona (*Text inside asterisks*)': 'Voice', 'Mona (Other text)': 'Voice' } };
            const { fire, sound, text } = await narrate('She smiled. "Hello"\nThen she left.', { multi_voice_enabled: true, CardTest: voices });
            const read = [];
            for (let count = 0; count < 3; count++) {
                read.push([decodeURI(sound()), text()]);
                await fire('ended');
            }
            expect(read).toEqual([['/She smiled..wav', 'She smiled. "Hello"'], ['/Hello.wav', 'She smiled. "Hello"'], ['/Then she left..wav', 'Then she left.']]);
        });

        test('is over for good after Stop while the provider still looks for the voice', async () => {
            let found;
            const generate = jest.fn(async text => `/${text}.wav`);
            const { pass, press, row } = await narrate('One', {}, { generate, find: () => new Promise((resolve) => { found = resolve; }) });
            expect(row()).toContain('Stop');
            await press('Stop');
            found();
            await pass();
            expect(generate).not.toHaveBeenCalled();
            expect(row()).toBeNull();
        });

        test('shows the message when it is read in one piece', async () => {
            const { text } = await narrate('One\nTwo', { narrate_by_paragraphs: false });
            expect(text()).toBe('One\nTwo');
        });

        test('goes on to the next paragraph after a sound that the browser cannot play, and ends after the last one', async () => {
            const { fire, row, sound } = await narrate();
            expect([sound(), row()]).toEqual(['/One.wav', 'Pause Stop']);
            await fire('error');
            expect([sound(), row()]).toEqual(['/Two.wav', 'Pause Stop']);
            await fire('ended');
            await fire('error');
            expect(row()).toBeNull();
        });

        test('ends with the sound when TTS was switched off in it', async () => {
            const { fire, row } = await narrate('One');
            $('#tts_enabled').prop('checked', false).trigger('click').prop('checked', false);
            activeHarness.extension_settings.tts.enabled = false;
            expect(row()).toEqual('Pause Stop');
            await fire('ended');
            expect(row()).toBeNull();
        });

        test('holds a sound that still loads when Pause is pressed, until Play', async () => {
            const { fire, player, press, row, sound } = await narrate();
            await press('Pause');
            player.play.mockClear();
            await fire('canplay');
            expect(player.play).not.toHaveBeenCalled();
            expect([sound(), row()]).toEqual(['/One.wav', 'Play Stop']);
            await press('Play');
            expect(player.play).toHaveBeenCalledTimes(1);
            await fire('ended');
            expect([sound(), row()]).toEqual(['/Two.wav', 'Pause Stop']);
        });

        test('keeps Play while a paused narration has more to say, and Play goes on with it', async () => {
            const { fire, press, row, sound } = await narrate();
            await press('Pause');
            // The sound that the pause holds turns out to be broken.
            await fire('error');
            expect([sound(), row()]).toEqual(['/One.wav', 'Play Stop']);
            await press('Play');
            expect([sound(), row()]).toEqual(['/Two.wav', 'Pause Stop']);
        });

        test.each([
            ['a message that is only a picture', '![A lake](lake.png)', {}],
            ['a voice that is disabled', 'Hello', { CardTest: { voiceMap: { Mona: 'disabled' } } }],
        ])('ends at once for %s, and so does the Stop sign of the message', async (name, mes, settings) => {
            const { isReading, row } = await narrate(mes, { narrate_by_paragraphs: false, ...settings }, { press: true });
            expect([row(), isReading()]).toEqual([null, false]);
        });

        test('is there while the voice is made, with a Stop, and goes when that fails', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            let fail;
            const { isReading, pass, row } = await narrate('One', {}, { press: true, generate: () => new Promise((resolve, reject) => { fail = reject; }) });
            expect([row(), isReading()]).toEqual(['Stop', true]);
            fail(new Error('No voice'));
            await pass();
            expect([row(), isReading()]).toEqual([null, false]);
        });

        test('goes on with the next paragraph when a voice fails, or its provider gives up by itself', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            const failures = { One: new Error('No voice'), Two: new DOMException('Timed out', 'AbortError') };
            const { pass, sound } = await narrate('One\nTwo\nThree', {}, { generate: async (text) => { if (failures[text]) throw failures[text]; return `/${text}.wav`; } });
            await pass();
            await pass();
            expect(sound()).toBe('/Three.wav');
        });

        test('goes on when the browser refuses to start a sound, and keeps one that a pause held back', async () => {
            const { fire, player, press, row, sound } = await narrate('One\nTwo', {}, { press: true });
            player.play.mockRejectedValueOnce(new DOMException('Paused', 'AbortError'));
            await fire('canplay');
            expect(sound()).toBe('/One.wav');
            await press('Pause');
            player.play.mockRejectedValueOnce(new DOMException('No gesture', 'NotAllowedError'));
            await press('Play');
            expect([sound(), row()]).toEqual(['/Two.wav', 'Pause Stop']);
            player.play.mockRejectedValueOnce(new DOMException('No gesture', 'NotAllowedError'));
            await fire('canplay');
            expect(row()).toBeNull();
        });

        test('leaves no pause behind for the next narration', async () => {
            const { fire, pass, press, row, sound } = await narrate('One');
            await press('Pause');
            await fire('error');
            expect(row()).toBeNull();
            activeHarness.state.chat.push({ name: 'Mona', mes: 'Next', is_user: false });
            await activeHarness.eventSource.emit(activeHarness.event_types.CHARACTER_MESSAGE_RENDERED, 1);
            await pass();
            expect([sound(), row()]).toEqual(['/Next.wav', 'Pause Stop']);
        });
    });

    test('the first job after a chat switch waits for the new chat voice map and narrates with it', async () => {
        jest.useFakeTimers();
        try {
            const narrated = [];
            const voices = [
                { name: 'Voice Old', voice_id: 'voice-old', lang: 'en-US' },
                { name: 'Voice New', voice_id: 'voice-new', lang: 'en-US' },
            ];
            let nextVoiceFetch = null;

            class SlowSwitchProvider {
                constructor() {
                    this.settings = {};
                    this.settingsHtml = '';
                }
                async loadSettings(settings) { this.settings = settings || {}; }
                async checkReady() {}
                async fetchTtsVoiceObjects() {
                    if (nextVoiceFetch) {
                        const pending = nextVoiceFetch;
                        nextVoiceFetch = null;
                        return pending;
                    }
                    return voices;
                }
                async getVoice(name) {
                    const match = voices.find(voice => voice.name === name);
                    return match || { name, voice_id: name };
                }
                async generateTts(text, voiceId) {
                    narrated.push({ text, voiceId });
                    return 'data:audio/wav;base64,';
                }
            }

            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
            activeHarness = await loadTtsModule({
                chatId: 'chat-old',
                name1: 'User',
                name2: 'OldChar',
                characters: [{ name: 'OldChar' }, { name: 'NewChar' }],
                chat: [{ name: 'OldChar', mes: 'Previous', is_user: false }],
                ttsSettings: {
                    enabled: true,
                    auto_generation: true,
                    currentProvider: 'SwitchTest',
                    SwitchTest: {
                        voiceMap: {
                            '[Default Voice]': '',
                            OldChar: 'Voice Old',
                            NewChar: 'Voice New',
                        },
                    },
                },
            });
            activeHarness.ttsModule.registerTtsProvider('SwitchTest', SlowSwitchProvider);
            await activeHarness.ttsModule.init();
            await jest.advanceTimersByTimeAsync(0);
            warnSpy.mockClear();

            let resolveSwitchVoices;
            nextVoiceFetch = new Promise(resolve => { resolveSwitchVoices = resolve; });
            activeHarness.state.chatId = 'chat-new';
            activeHarness.state.name2 = 'NewChar';
            activeHarness.state.chat = [{ name: 'NewChar', mes: 'Hello', is_user: false }];

            const switching = activeHarness.eventSource.emit(activeHarness.event_types.CHAT_CHANGED);
            await Promise.resolve();
            await Promise.resolve();
            await jest.advanceTimersByTimeAsync(3000);
            await switching;
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('3000ms'));

            await activeHarness.eventSource.emit(activeHarness.event_types.CHARACTER_MESSAGE_RENDERED, 0);
            await jest.advanceTimersByTimeAsync(0);
            expect(narrated).toEqual([]);

            await jest.advanceTimersByTimeAsync(2000);
            expect(narrated).toEqual([]);

            resolveSwitchVoices(voices);
            await jest.advanceTimersByTimeAsync(50);
            expect(narrated).toEqual([{ text: 'Hello', voiceId: 'voice-new' }]);
            expect(warnSpy).toHaveBeenCalledTimes(1);
        } finally {
            activeHarness?.cleanup();
            activeHarness = null;
            jest.useRealTimers();
        }
    });
});
