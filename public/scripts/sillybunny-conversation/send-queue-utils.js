/**
 * SillyBunny: pure, dependency-free helpers for the conversation-mode send queue.
 * Extracted from attachments.js so the coalescing/merging logic can be unit-tested
 * without the heavy DOM + jQuery imports that attachments.js pulls in.
 *
 * Fork-specific helpers live in their own self-contained files where possible, which keeps
 * upstream-origin files free of SillyBunny changes.
 */

import { getConversationMessageRevision } from './message-identity-utils.js';

const DEFAULT_COALESCE_WINDOW_MS = 5000;

export function createConversationMessageRevisionEntries(messages) {
    return (Array.isArray(messages) ? messages : [])
        .filter(message => message?.id)
        .map(message => ({
            messageId: String(message.id),
            revision: getConversationMessageRevision(message),
        }));
}

/** A round that a page carries on after the chat was opened: the members still to speak, and when it began. */
function normalizeQueueRound(round) {
    const remaining = (Array.isArray(round?.remaining) ? round.remaining : []).filter(avatar => typeof avatar === 'string' && avatar);
    return remaining.length && Number.isFinite(round?.started) ? { remaining, started: round.started } : null;
}

export function createConversationQueueItem({
    avatar,
    attachmentContext = '',
    chatId,
    coalesced = false,
    createdAt = Date.now(),
    force = false,
    groupId = '',
    messageIds = [],
    messageRevisions = [],
    personaId,
    replyTarget = null,
    round = null,
    tail = '',
    text = '',
    conversationKey,
} = {}) {
    return {
        avatar: String(avatar || '').trim(),
        chatId: String(chatId || '').trim(),
        coalesced: Boolean(coalesced),
        groupId: String(groupId || '').trim(),
        messageIds: Array.from(new Set((Array.isArray(messageIds) ? messageIds : []).map(String).filter(Boolean))),
        messageRevisions: Array.isArray(messageRevisions) ? messageRevisions.map(item => ({
            messageId: String(item?.messageId || ''),
            revision: String(item?.revision || ''),
        })).filter(item => item.messageId && item.revision) : [],
        personaId: String(personaId || '').trim(),
        replyTarget: replyTarget?.messageId && replyTarget?.revision ? {
            messageId: String(replyTarget.messageId),
            revision: String(replyTarget.revision),
        } : null,
        conversationKey: String(conversationKey || '').trim(),
        round: normalizeQueueRound(round),
        tail: String(tail || ''),
        text: String(text || ''),
        attachmentContext: String(attachmentContext || ''),
        createdAt: Number.isFinite(Number(createdAt)) ? Number(createdAt) : Date.now(),
        force: Boolean(force),
    };
}

export function createConversationQueueReplyTarget(triggerMessages, messages) {
    const triggeringUserMessage = [...(Array.isArray(triggerMessages) ? triggerMessages : [])].reverse().find(message => message?.role === 'user');
    const targetMessageId = String(triggeringUserMessage?.extra?.conversation_reply_to?.messageId || '').trim();
    if (!targetMessageId) {
        return null;
    }

    const targetMessage = (Array.isArray(messages) ? messages : []).find(message => String(message?.id || '') === targetMessageId);
    return targetMessage ? {
        messageId: targetMessageId,
        revision: getConversationMessageRevision(targetMessage),
    } : null;
}

export function createResumedRoundQueueItem({ view, address, round, messages, avatar, createdAt }) {
    const triggers = Array.isArray(round?.triggers) ? round.triggers : [];
    const triggerMessages = triggers.map(id => messages.find(message => message.id === id));
    if (!triggers.length || !triggerMessages.every(Boolean)) {
        return null;
    }
    return createConversationQueueItem({
        avatar,
        chatId: address.chatId,
        coalesced: true,
        createdAt,
        groupId: view.id,
        messageIds: triggers,
        messageRevisions: createConversationMessageRevisionEntries(triggerMessages),
        personaId: view.personaId,
        replyTarget: createConversationQueueReplyTarget(triggerMessages, messages),
        round: { remaining: round.remaining, started: round.started },
        conversationKey: view.id,
        text: triggerMessages.at(-1).mes ?? '',
    });
}

export function createForcedConversationQueueItem(identity, messages) {
    const triggeringMessage = [...(Array.isArray(messages) ? messages : [])].reverse().find(message => message?.role === 'user');
    return createConversationQueueItem({
        ...identity,
        attachmentContext: '',
        force: true,
        messageIds: triggeringMessage?.id ? [triggeringMessage.id] : [],
        messageRevisions: createConversationMessageRevisionEntries(triggeringMessage ? [triggeringMessage] : []),
        replyTarget: createConversationQueueReplyTarget(triggeringMessage ? [triggeringMessage] : [], messages),
        text: '',
    });
}

export function resolveConversationQueueTriggerMessages(queueItem, messages) {
    const messageIds = Array.isArray(queueItem?.messageIds) ? queueItem.messageIds.map(String).filter(Boolean) : [];
    if (!messageIds.length) {
        return [];
    }

    const messagesById = new Map((Array.isArray(messages) ? messages : []).map(message => [String(message?.id || ''), message]));
    const resolved = messageIds.map(messageId => messagesById.get(messageId));
    if (!resolved.every(Boolean)) {
        return null;
    }

    const revisions = new Map((Array.isArray(queueItem?.messageRevisions) ? queueItem.messageRevisions : [])
        .map(item => [String(item?.messageId || ''), String(item?.revision || '')]));
    if (messageIds.some(messageId => !revisions.get(messageId))) {
        return null;
    }
    return resolved.every(message => revisions.get(String(message.id)) === getConversationMessageRevision(message)) ? resolved : null;
}

export function getLastConversationQueueUserMessage(queueItem, messages) {
    const resolved = resolveConversationQueueTriggerMessages(queueItem, messages);
    if (!resolved) {
        return null;
    }

    return [...resolved].reverse().find(message => message?.role === 'user') || null;
}

export function resolveConversationQueueReplyTarget(queueItem, messages, anchorAvatar) {
    const triggeringUserMessage = getLastConversationQueueUserMessage(queueItem, messages);
    const targetMessageId = String(triggeringUserMessage?.extra?.conversation_reply_to?.messageId || '').trim();
    if (!targetMessageId) {
        return { explicit: false, valid: true, speakerAvatar: '', targetMessage: null };
    }

    const capturedTarget = queueItem?.replyTarget;
    const targetMessage = (Array.isArray(messages) ? messages : []).find(message => String(message?.id || '') === targetMessageId);
    if (
        !capturedTarget
        || String(capturedTarget.messageId || '') !== targetMessageId
        || !targetMessage
        || String(capturedTarget.revision || '') !== getConversationMessageRevision(targetMessage)
        || ['user', 'system'].includes(targetMessage.role || '')
    ) {
        return { explicit: true, valid: false, speakerAvatar: '', targetMessage: targetMessage || null };
    }

    const speakerAvatar = targetMessage.role === 'member'
        ? String(targetMessage.extra?.member_avatar || '').trim()
        : String(anchorAvatar || '').trim();
    return { explicit: true, valid: Boolean(speakerAvatar), speakerAvatar, targetMessage };
}

export function requeueConversationQueueItem(queue, queueItem) {
    if (!Array.isArray(queue) || !queueItem || queue.includes(queueItem)) {
        return false;
    }

    queue.unshift(queueItem);
    return true;
}

/**
 * Two queue items belong to the same conversation thread when they target the same
 * persona + thread + branch and neither is a forced (non-coalescable) item.
 */
export function isSameQueueConversation(left, right) {
    return Boolean(
        left
        && right
        && !left.force
        && !right.force
        && String(left.personaId || '') === String(right.personaId || '')
        && left.avatar === right.avatar
        && String(left.groupId || '') === String(right.groupId || '')
        && String(left.conversationKey || '') === String(right.conversationKey || '')
        && String(left.chatId || '') === String(right.chatId || ''),
    );
}

/**
 * Merge multiple same-thread queue items into a single item. User texts and
 * attachment contexts are joined with a blank line. The earliest `createdAt` is
 * preserved, the latest is recorded in `latestQueuedAt`, and `messageCount` reflects
 * how many sends were grouped.
 */
export function mergeConversationQueueItems(items) {
    if (items.length <= 1) {
        return items[0] || null;
    }

    const first = items[0];
    return {
        ...first,
        text: items.map(item => item.text).filter(Boolean).join('\n\n'),
        attachmentContext: items.map(item => item.attachmentContext).filter(Boolean).join('\n\n'),
        createdAt: first.createdAt,
        latestQueuedAt: items[items.length - 1]?.createdAt || first.createdAt,
        messageCount: items.length,
        messageIds: Array.from(new Set(items.flatMap(item => Array.isArray(item.messageIds) ? item.messageIds : []).filter(Boolean))),
        messageRevisions: items.flatMap(item => Array.isArray(item.messageRevisions) ? item.messageRevisions : []),
        replyTarget: items[items.length - 1]?.replyTarget || null,
    };
}

/**
 * SillyBunny: debounce-from-last-arrival coalescing for the conversation send queue.
 *
 * Before this fix the window was a single 600ms `setTimeout` measured from when an
 * item was *shifted off* the queue. That left two gaps: (1) 600ms is too short for a
 * human to type a follow-up, and (2) the window only opened in the narrow gap before
 * a generation started, so messages typed *while the character was replying* were
 * never merged — each got its own sequential generation ("delay not firing off").
 *
 * The new behaviour: wait the coalesce window, then drain same-thread items from
 * `queue`. If a new item arrived during the wait, restart the window so a rapid
 * burst of messages keeps extending it until the user goes quiet for the full window.
 * This also merges messages that piled up during the previous generation, because
 * they are already sitting in `queue` when the next coalesce starts.
 *
 * On `force` items or when the window is disabled (`windowMs <= 0`) we skip waiting.
 *
 * @param {object} firstItem - The item already shifted off the front of the queue.
 * @param {Array} queue - The live queue array (mutated as items are drained).
 * @param {object} [options]
 * @param {number} [options.windowMs=DEFAULT_COALESCE_WINDOW_MS] - Idle window per round.
 * @param {function} [options.timeoutRef=setTimeout] - Injectable timer (for tests).
 * @returns {Promise<object|null>} The (possibly merged) queue item, or null.
 */
export async function coalesceConversationQueueItems(firstItem, queue, options = {}) {
    if (!firstItem || firstItem.force || firstItem.coalesced) {
        return firstItem || null;
    }

    const timeout = typeof options.timeoutRef === 'function' ? options.timeoutRef : setTimeout;
    const windowMs = typeof options.windowMs === 'number' ? options.windowMs : DEFAULT_COALESCE_WINDOW_MS;

    if (windowMs <= 0) {
        firstItem.coalesced = true;
        return firstItem;
    }

    let items = [firstItem];

    // Wait the idle window. Restart it whenever new same-thread messages land during
    // the wait, so a burst of user messages stays grouped until the user goes quiet
    // for the full window.
    while (true) {
        await new Promise(resolve => timeout(resolve, windowMs));

        const beforeLength = items.length;
        while (queue.length && isSameQueueConversation(firstItem, queue[0])) {
            items.push(queue.shift());
        }

        if (items.length === beforeLength) {
            break; // nothing new arrived; stop extending
        }
    }

    const merged = mergeConversationQueueItems(items);
    if (merged) {
        merged.coalesced = true;
    }
    return merged;
}
