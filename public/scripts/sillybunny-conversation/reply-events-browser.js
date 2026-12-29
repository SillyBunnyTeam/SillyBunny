/**
 * The event stream of the mode on this page (`reply-events.js`): the data module, the finalizer, the send queue and the
 * notices. The stream is one connection per visible page for every conversation of the user.
 */

import { event_types, eventSource } from '../events.js';
import { getActiveGenerationIds, onActiveGenerationsChange, onServerOwnedReplyMissing, pageId } from '../resumable-generation.js';
import { queueForcedConversationReply } from './send-queue.js';
import { t } from '../i18n.js';
import { raiseNotice, withdrawNotice } from '../sillybunny-request-errors.js';
import { SAFE_TOAST_OPTIONS } from './constants.js';
import { getConversationName } from './context.js';
import { conversationData } from './conversation-data-browser.js';
import { getCharacterForAvatar } from './media.js';
import { isPendingServerReply } from './pending-reply.js';
import { acknowledgeGenerations, finalizePendingReplies, wasReplyLanded } from './reply-finalizer-browser.js';
import { createReplyEvents } from './reply-events.js';
import { hasAnyConversationModeUsage } from './settings-store.js';

/**
 * Queues the forced reply that a lost reply is asked for again with.
 * @param {{ conversationId: string, chatId: string }} address
 * @param {{ remaining: string[], started: number }|null} round For a group, the lost member and the members that were to follow it.
 */
export function regenerateLostReply(address, round) {
    const view = conversationData.get(address.conversationId);
    if (!view) {
        return;
    }
    const anchor = view.characters.find(avatar => getCharacterForAvatar(avatar)) ?? view.characters[0] ?? '';
    queueForcedConversationReply(anchor, { chatId: address.chatId, groupId: view.kind === 'group' ? view.id : '', personaId: view.personaId, round });
}

/** The lost replies that the user can still ask for again: the chat of each, and the last message that it had. @type {Map<string, { conversationId: string, chatId: string, last: string }>} */
const lostReplies = new Map();
const lostNoticeOf = id => `lost-reply:${id}`;
const lastMessageOf = address => conversationData.chat(address)?.messages.at(-1)?.id ?? '';

/** The conversation, and its chat too when it has several. */
function getChatName({ conversation, chat }) {
    const name = getConversationName(conversation);
    const chats = conversationData.get(conversation)?.chats ?? [];
    const chatName = chats.length > 1 ? chats.find(entry => entry.id === chat)?.name : '';
    return chatName ? `${name}: ${chatName}` : name;
}

/**
 * @param {{ item: Record<string, any>, regenerate: (() => void)|null }} notice
 */
export function showLostReplyNotice({ item, regenerate }) {
    const name = getChatName(item);
    raiseNotice(lostNoticeOf(item.id), {
        type: 'warning',
        title: t`Reply in “${name}” was lost`,
        text: t`The server restarted before the reply was finished`,
        button: regenerate ? { label: t`Regenerate`, run: regenerate } : undefined,
    });
    if (regenerate) {
        const address = { conversationId: item.conversation, chatId: item.chat };
        lostReplies.set(item.id, { ...address, last: lastMessageOf(address) });
    }
}

/** A reply can no longer be asked for in its place once its chat has moved on or is gone, so its message goes. */
function withdrawLostReplies(isOver) {
    for (const [id, lost] of lostReplies) {
        if (isOver(lost)) {
            lostReplies.delete(id);
            withdrawNotice(lostNoticeOf(id));
        }
    }
}

export function showFailedReplyNotice(item) {
    const name = getChatName(item);
    globalThis.toastr?.error?.(t`The model did not return a reply`, t`Reply in “${name}” was not added`, { ...SAFE_TOAST_OPTIONS });
}

const events = createReplyEvents({
    data: conversationData,
    pageId,
    getActiveGenerationIds,
    isVisible: () => document.visibilityState !== 'hidden',
    hasUsage: hasAnyConversationModeUsage,
    page: {
        async reloadChat(address) {
            // A reply that is in the chat already needs landing and no read. A read made while this page lands it can
            // come back with the message that the landing replaced, and the server's list reports a reply as soon as it
            // is written, which is while a page that has the chat open is landing it.
            if (!conversationData.chat(address)?.messages.some(isPendingServerReply)) {
                await conversationData.reloadChat(address);
            }
            await finalizePendingReplies(address);
        },
        wasLanded: wasReplyLanded,
        acknowledge: acknowledgeGenerations,
        showLost: showLostReplyNotice,
        showFailed: showFailedReplyNotice,
        regenerate: regenerateLostReply,
    },
});

let installed = false;

/**
 * When a stream breaks and the server no longer holds the reply (for example, a frozen tab wakes past retention), the
 * server may have written the reply to disk already: reload and land a loaded chat, or refresh the list for an unloaded one.
 * @param {import('../generation-commit-plan.js').GenerationCommitPlan} plan
 */
function onMissingServerReply(plan) {
    const conversationId = plan?.chat?.conversation;
    const chatId = plan?.file;
    if (typeof conversationId !== 'string' || !conversationId || typeof chatId !== 'string' || !chatId) {
        return;
    }
    const address = { conversationId, chatId };
    if (conversationData.chat(address)) {
        conversationData.reloadChat(address)
            .then(() => finalizePendingReplies(address))
            .catch(error => console.warn('Conversation Mode: could not reload chat after a missing server reply', error));
        return;
    }
    Promise.resolve(conversationData.refresh())
        .catch(error => console.warn('Conversation Mode: could not refresh conversations after a missing server reply', error));
}

/** Follows the replies of the conversations over the event stream, for as long as the page is visible or reads a reply. Runs once. */
export function installReplyEvents() {
    if (installed) {
        events.sync();
        return;
    }
    installed = true;
    document.addEventListener('visibilitychange', events.sync);
    onActiveGenerationsChange(events.sync);
    onServerOwnedReplyMissing(onMissingServerReply);
    eventSource.on(event_types.PERSONA_CHANGED, events.sync);
    conversationData.subscribe((event) => {
        if (event.type === 'list' || event.type === 'status') {
            events.sync();
        } else if (event.type === 'chat') {
            withdrawLostReplies(lost => conversationData.chat(lost) && lastMessageOf(lost) !== lost.last);
        }
    });
    conversationData.onRemoval(({ conversationId, chatId }) => {
        withdrawLostReplies(lost => lost.conversationId === conversationId && (!chatId || lost.chatId === chatId));
    });
    events.sync();
}
