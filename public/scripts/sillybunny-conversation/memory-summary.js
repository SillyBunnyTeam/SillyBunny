import {
    MEMORY_SUMMARY_INTERVAL_MESSAGES,
    MEMORY_SUMMARY_MIN_MESSAGES,
    MEMORY_SUMMARY_MIN_RESPONSE_TOKENS,
    MEMORY_SUMMARY_RECENT_MESSAGES,
    MEMORY_SUMMARY_RESPONSE_TOKENS,
} from './constants.js';
import {
    getActiveConversationChat,
    getConversationGroupIdForAvatar,
    getConversationChatName,
    getConversationPersonaId,
    getConversationRecord,
    getConversationKey,
    getCurrentCharAvatar,
    parsePositiveInt,
} from './context.js';
import { t } from '../i18n.js';
import { noteAutomaticSummary, showRunningWork } from '../sillybunny-request-errors.js';
import { conversationData } from './conversation-data-browser.js';
import { generateConversationRaw } from './generation.js';
import { getConversationMessagesRevision } from './message-identity-utils.js';
import { isPendingServerReply } from './pending-reply.js';
import { getCharacterForAvatar, getConversationDisplayName, getConversationParticipants, getParticipantNamesForDisplay } from './media.js';
import { getConversationPersonaName } from './personas.js';
import { formatConversationTranscript } from './prompt.js';
import {
    getConversationMemorySummary,
    getSettings,
    saveConversationMemorySummary,
} from './settings-store.js';
import { memorySummaryBusyAvatars, memorySummaryTimers } from './state.js';
import { hasConversationMessageContent } from './conversation-store.js';
import { onIncomingMessage } from './message-writer.js';

let memorySummaryInstalled = false;

export function installMemorySummary() {
    if (memorySummaryInstalled) {
        return;
    }
    memorySummaryInstalled = true;
    onIncomingMessage(scheduleConversationMemorySummary);
}

export function buildConversationMemoryPrompt(avatar, messages, { groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const character = getCharacterForAvatar(avatar);
    const participants = getParticipantNamesForDisplay(getConversationParticipants(avatar, getSettings(avatar, { groupId, personaId }), { groupId, personaId }));
    return [
        `Main DM: ${character?.name || 'Character'} with ${getConversationPersonaName(personaId, 'User')}.`,
        participants.length > 1 ? `Other possible participants: ${participants.slice(1).join(', ')}.` : '',
        'Summarize durable DM memory only: relationship tone, promises, unresolved topics, preferences, private jokes, boundaries, and emotionally important beats.',
        'Ignore filler small talk unless it changes the relationship. Keep it compact and useful for future replies.',
        '',
        formatConversationTranscript(messages.slice(-MEMORY_SUMMARY_RECENT_MESSAGES)),
    ].filter(Boolean).join('\n');
}

export async function updateConversationMemorySummary(avatar = getCurrentCharAvatar(), { chatId = '', force = false, groupId = getConversationGroupIdForAvatar(avatar), notify = false, personaId = getConversationPersonaId() } = {}) {
    const memoryKey = `${getConversationKey(avatar, groupId, { personaId })}:${chatId}`;
    if (!avatar || !memoryKey || memorySummaryBusyAvatars.has(memoryKey)) {
        return false;
    }

    const chat = getActiveConversationChat(avatar, { chatId, create: false, groupId, personaId });
    const messages = Array.isArray(chat?.messages) ? chat.messages.filter(message => hasConversationMessageContent(message) && message.role !== 'system' && !isPendingServerReply(message)) : [];
    if (!messages.length || (!force && messages.length < MEMORY_SUMMARY_MIN_MESSAGES)) {
        if (notify) {
            toastr.info(`Memory appears after at least ${MEMORY_SUMMARY_MIN_MESSAGES} messages, or when there is enough chat to summarize`);
        }
        return false;
    }

    const conversationRecord = getConversationRecord(avatar, { create: false, groupId, personaId });
    const lastSummarizedCount = parsePositiveInt(chat?.memoryMessageCount ?? conversationRecord?.memoryMessageCount, 0, 0);
    if (!force && messages.length - lastSummarizedCount < MEMORY_SUMMARY_INTERVAL_MESSAGES) {
        return false;
    }
    const sourceRevision = getConversationMessagesRevision(messages);

    const name = getConversationChatName(conversationRecord?.id, chat?.id);
    memorySummaryBusyAvatars.add(memoryKey);
    if (notify) {
        showRunningWork(`conversation-memory:${memoryKey}`, {
            title: getConversationDisplayName(avatar, undefined, { groupId, personaId }),
            text: t`Refreshing the current conversation’s memory…`,
            from: conversationRecord?.id && groupId ? { conversation: conversationRecord.id, avatar } : { avatar },
            hasRing: true,
        });
    }
    try {
        const previousSummary = getConversationMemorySummary(avatar, { chatId, groupId, personaId });
        const prompt = [
            previousSummary ? `Existing DM memory summary:\n${previousSummary}` : '',
            buildConversationMemoryPrompt(avatar, messages, { groupId, personaId }),
            'Return the updated memory summary in concise bullets. No preamble.',
        ].filter(Boolean).join('\n\n');
        const settings = getSettings(avatar, { groupId, personaId });
        const response = await generateConversationRaw({
            prompt,
            systemPrompt: 'You maintain a concise private DM memory summary for realistic ongoing chat continuity.',
            responseLengthCeiling: MEMORY_SUMMARY_RESPONSE_TOKENS,
            responseLengthFloor: MEMORY_SUMMARY_MIN_RESPONSE_TOKENS,
            trimNames: false,
            cacheScope: 'conversation-mode-memory',
        }, settings);

        if (response?.trim()) {
            const currentChat = getActiveConversationChat(avatar, { chatId, create: false, groupId, personaId });
            const currentMessages = Array.isArray(currentChat?.messages)
                ? currentChat.messages.filter(message => hasConversationMessageContent(message) && message.role !== 'system' && !isPendingServerReply(message))
                : [];
            if (getConversationMessagesRevision(currentMessages) !== sourceRevision) {
                return false;
            }
            saveConversationMemorySummary(avatar, response.trim(), messages.length, { chatId, groupId, personaId });
            noteAutomaticSummary(memoryKey, name, true);
            if (notify) {
                toastr.success('Conversation memory refreshed');
            }
            return true;
        }
        if (!notify) {
            noteAutomaticSummary(memoryKey, name, false, { conversation: conversationRecord?.id });
        }
    } catch (error) {
        console.warn('Conversation Mode: memory summary update failed', error);
        if (notify) {
            toastr.warning('Conversation memory refresh failed. Check console for details.');
        } else {
            noteAutomaticSummary(memoryKey, name, false, { conversation: conversationRecord?.id });
        }
    } finally {
        memorySummaryBusyAvatars.delete(memoryKey);
        showRunningWork(`conversation-memory:${memoryKey}`, null);
    }

    return false;
}

let memorySummaryTeardownBound = false;
let subscribedMemoryRemoval = null;
let unsubscribeMemoryRemoval = null;

function getMemorySummaryTimerApi() {
    const schedule = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const cancel = typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    return { schedule, cancel };
}

function bindMemorySummaryTeardown() {
    const onRemoval = conversationData?.onRemoval;
    if (typeof onRemoval === 'function' && subscribedMemoryRemoval !== onRemoval) {
        unsubscribeMemoryRemoval?.();
        subscribedMemoryRemoval = onRemoval;
        unsubscribeMemoryRemoval = onRemoval((removed) => {
            clearConversationMemorySummaryTimers(removed);
        });
    }
    if (memorySummaryTeardownBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return;
    }
    memorySummaryTeardownBound = true;
    window.addEventListener('pagehide', () => clearConversationMemorySummaryTimers());
}

function clearConversationMemorySummaryTimers(target = null) {
    const { cancel } = getMemorySummaryTimerApi();
    const conversationId = target?.conversationId ? String(target.conversationId) : '';
    const chatId = target?.chatId ? String(target.chatId) : '';
    for (const [memoryKey, timer] of [...memorySummaryTimers.entries()]) {
        if (conversationId) {
            const matches = chatId
                ? memoryKey === `${conversationId}:${chatId}`
                : memoryKey.startsWith(`${conversationId}:`);
            if (!matches) {
                continue;
            }
        }
        cancel(timer);
        memorySummaryTimers.delete(memoryKey);
    }
}

export function scheduleConversationMemorySummary(avatar = getCurrentCharAvatar(), { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    if (!avatar) {
        return;
    }

    const { schedule, cancel } = getMemorySummaryTimerApi();
    const capturedChatId = chatId || getConversationRecord(avatar, { create: false, groupId, personaId })?.activeChatId || '';
    const memoryKey = `${getConversationKey(avatar, groupId, { personaId })}:${capturedChatId}`;
    const existingTimer = memorySummaryTimers.get(memoryKey);
    if (existingTimer) {
        cancel(existingTimer);
    }

    bindMemorySummaryTeardown();
    const timer = schedule(() => {
        memorySummaryTimers.delete(memoryKey);
        void updateConversationMemorySummary(avatar, { chatId: capturedChatId, groupId, personaId });
    }, 2500);
    memorySummaryTimers.set(memoryKey, timer);
}
