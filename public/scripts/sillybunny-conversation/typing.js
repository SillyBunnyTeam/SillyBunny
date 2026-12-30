import { STATUS_NOTICE_COOLDOWN_MS } from './constants.js';
import {
    getActiveConversationChat,
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationRecord,
    getConversationKey,
    getCurrentCharAvatar,
    parsePositiveInt,
} from './context.js';
import { getCharacterForAvatar } from './media.js';
import { isConversationActive } from './notifications.js';
import { getAvailabilityCopy } from './personas.js';
import { waitForDelay } from './reply-delay.js';
import { scheduleInterfaceRefresh } from './render-scheduler.js';
import { getCharacterStatus } from './schedule.js';
import { getConversationSessionMarker, getLastUserActivity, setConversationSessionMarker } from './settings-store.js';
import { activeTypingParticipants } from './state.js';
import { getReplyDelayFactor } from './talkativeness-utils.js';
import { getTalkativeness } from './talkativeness.js';
import { appendConversationChatMessage } from './conversation-store.js';

/**
 * What a character is doing now, with the text for it. A status that needs no activity of its own (the user's status
 * and a character without a routine) gets the line of its status.
 */
export function getConversationActivityContext(settings, avatar, now = new Date(), { personaId = getConversationPersonaId() } = {}) {
    const current = getCharacterStatus(avatar, now, { personaId });
    if (current.activity) {
        return current;
    }
    return { ...current, activity: getAvailabilityCopy(current.status).detail.replace(/\.$/, '').toLowerCase() };
}

export function getReplyDelayMs(messageText, settings, avatar, { personaId = getConversationPersonaId() } = {}) {
    if (settings?.simulate_reply_delay === false) {
        return 0;
    }

    const current = getConversationActivityContext(settings, avatar, new Date(), { personaId });
    const status = current.status || 'online';
    const baseMs = { online: 450, idle: 900, dnd: 1600, offline: 2200 }[status] ?? 450;
    const perCharMs = { online: 18, idle: 32, dnd: 52, offline: 68 }[status] ?? 18;
    const delay = baseMs + String(messageText || '').length * perCharMs * getReplyDelayFactor(getTalkativeness(avatar));
    return Math.min(9000, Math.max(350, Math.round(delay)));
}

export async function waitForReplyDelay(messageText, settings, avatar, { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const delay = getReplyDelayMs(messageText, settings, avatar, { personaId });
    if (delay <= 0) {
        return;
    }

    if (isConversationActive(avatar, groupId, { chatId, personaId })) {
        scheduleInterfaceRefresh();
    }
    await waitForDelay(delay);
}

/** How many replies each participant writes now, by conversation and avatar. The same character can write several at once. @type {Map<string, number>} */
const replyCounts = new Map();

/** The key of a conversation in `activeTypingParticipants`. @returns {string} Empty when there is none. */
function getTypingKey(anchorAvatar, { chatId, groupId, personaId }) {
    if (!anchorAvatar) {
        return '';
    }
    const storageKey = getConversationKey(anchorAvatar, groupId || '', { personaId });
    const resolvedChatId = chatId || getConversationRecord(anchorAvatar, { groupId, personaId })?.activeChatId || '';
    return resolvedChatId ? `${storageKey}:${resolvedChatId}` : storageKey;
}

function getTypingParticipantMap(avatar = getCurrentCharAvatar(), { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    return activeTypingParticipants.get(getTypingKey(avatar || getCurrentCharAvatar(), { chatId, groupId, personaId })) ?? null;
}

export function getActiveTypingParticipants(avatar = getCurrentCharAvatar(), { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const participantMap = getTypingParticipantMap(avatar, { chatId, groupId, personaId });
    return participantMap ? Array.from(participantMap.values()).filter(participant => participant?.avatar) : [];
}

export function getPrimaryTypingParticipant(avatar = getCurrentCharAvatar(), { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const participants = getActiveTypingParticipants(avatar, { chatId, groupId, personaId });
    return participants.length ? participants[participants.length - 1] : null;
}

/** A character that writes is running work in the notification centre, in any conversation. */
function syncTypingWork(conversation, avatar) {
    const participant = activeTypingParticipants.get(conversation)?.get(avatar);
    void import('../sillybunny-running-work.js')
        .then(({ syncTyping }) => syncTyping(`${conversation}:${avatar}`, participant ? { avatar, name: participant.name } : null))
        .catch(error => console.warn('[SillyBunny] Running work did not load:', error));
}

export async function withTypingParticipant(participant, task, avatar = getCurrentCharAvatar(), { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const anchorAvatar = avatar || getCurrentCharAvatar();
    const participantAvatar = participant?.avatar || anchorAvatar;
    const conversationKey = getTypingKey(anchorAvatar, { chatId, groupId, personaId });
    let participantMap = activeTypingParticipants.get(conversationKey) ?? null;
    if (!participantMap && conversationKey) {
        participantMap = new Map();
        activeTypingParticipants.set(conversationKey, participantMap);
    }
    const countKey = `${conversationKey}:${participantAvatar}`;
    if (participantMap && participantAvatar) {
        replyCounts.set(countKey, (replyCounts.get(countKey) ?? 0) + 1);
        participantMap.set(participantAvatar, participant || { avatar: participantAvatar, name: 'Character' });
        syncTypingWork(conversationKey, participantAvatar);
    }

    const isActive = isConversationActive(anchorAvatar, groupId, { chatId, personaId });
    if (isActive) {
        scheduleInterfaceRefresh();
    }
    try {
        return await task();
    } finally {
        if (participantMap && participantAvatar) {
            const left = replyCounts.get(countKey) - 1;
            if (left > 0) {
                replyCounts.set(countKey, left);
            } else {
                replyCounts.delete(countKey);
                participantMap.delete(participantAvatar);
            }
            if (!participantMap.size) {
                activeTypingParticipants.delete(conversationKey);
            }
            syncTypingWork(conversationKey, participantAvatar);
        }
        if (isConversationActive(anchorAvatar, groupId, { chatId, personaId })) {
            scheduleInterfaceRefresh();
        }
    }
}

export function maybePostDelayedReplyNotice(avatar, settings, { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId(), statusAvatar = avatar } = {}) {
    const current = getConversationActivityContext(settings, statusAvatar, new Date(), { personaId });
    // A status that the user chose is answered by the auto-responder, which says more than this notice does.
    if (current.source === 'manual') {
        return;
    }
    if (!['dnd', 'offline'].includes(current.status)) {
        return;
    }

    const lastUserActivity = getLastUserActivity(avatar, Date.now(), { chatId, groupId, personaId });
    const markerKey = 'sb_conv_busy_reply_notice';
    const markerValue = getConversationSessionMarker(avatar, markerKey, { chatId, groupId, personaId });
    const markerTime = parsePositiveInt(markerValue.split(':')[1], 0, 0);
    if (markerTime > 0 && Date.now() - markerTime < STATUS_NOTICE_COOLDOWN_MS) {
        return;
    }

    const character = getCharacterForAvatar(statusAvatar);
    const charName = character?.name || 'This character';
    appendConversationChatMessage(avatar, {
        role: 'system',
        name: 'Status',
        mes: `${charName} is ${current.activity} right now. Replies may take a little longer.`,
        extra: { conversation_mode_notice: true, availability: current.status, member_avatar: statusAvatar },
    }, { chatId, groupId, personaId });
    setConversationSessionMarker(avatar, markerKey, `${lastUserActivity}:${Date.now()}`, { chatId, groupId, personaId });
}

export { stripPreviewText } from './conversation-summary.js';

export { splitChatroomMessages } from './generation-utils.js';

/** The preview of a conversation in the list: what the list shows for its active chat, which the server and the cache work out from the last message. */
export function getLastConversationPreview(avatar, { groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    return getActiveConversationChat(avatar, { groupId, personaId })?.preview ?? '';
}
