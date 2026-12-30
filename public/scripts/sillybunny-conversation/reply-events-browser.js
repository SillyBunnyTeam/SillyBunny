/**
 * The event stream of the mode on this page (`reply-events.js`): the data module, the finalizer, the send queue and the
 * notices. The stream is one connection per visible page for every conversation of the user.
 */

import { event_types, eventSource } from '../events.js';
import { getActiveGenerationIds, onActiveGenerationsChange, onServerOwnedReplyMissing, pageId } from '../resumable-generation.js';
import { queueForcedConversationReply } from './send-queue.js';
import { hashCommitText } from '../generation-commit-plan.js';
import { t } from '../i18n.js';
import { online_status } from '../../script.js';
import { notifyNotConnected } from '../sillybunny-connection-notices.js';
import { describeFailedReply, hasNotice, raiseNotice, withdrawNotice } from '../sillybunny-request-errors.js';
import { SAFE_TOAST_OPTIONS } from './constants.js';
import { getConversationChatName } from './context.js';
import { conversationData } from './conversation-data-browser.js';
import { getCharacterForAvatar } from './media.js';
import { getConversationMessageRevision } from './message-identity-utils.js';
import { hasConversationChat, isListLoaded, openConversationById } from './notifications.js';
import { isPendingServerReply } from './pending-reply.js';
import { acknowledgeGenerations, finalizePendingReplies, wasReplyLanded } from './reply-finalizer-browser.js';
import { createReplyEvents } from './reply-events.js';
import { hasAnyConversationModeUsage } from './settings-store.js';
import { conversationState, sendQueue } from './state.js';

/**
 * Queues the forced reply that a lost reply is asked for again with.
 * @param {{ conversationId: string, chatId: string }} address
 * @param {{ round?: { remaining: string[], started: number }|null, tail?: string }} [options] `round`: for a group, the lost member and the members that were to follow it.
 * @returns {boolean} Whether it is queued.
 */
export function regenerateLostReply(address, options) {
    const view = conversationData.get(address.conversationId);
    if (!view) {
        return false;
    }
    const anchor = view.characters.find(avatar => getCharacterForAvatar(avatar)) ?? view.characters[0] ?? '';
    return queueForcedConversationReply(anchor, { chatId: address.chatId, groupId: view.kind === 'group' ? view.id : '', personaId: view.personaId, ...options });
}

/** Where a chat ends now, with the text of its last message. A chat that is not loaded has not changed on this page. */
const describeEnd = address => hashCommitText(getConversationMessageRevision(conversationData.chat(address)?.messages.at(-1)));

/** What `events.regenerate()` reads of a lost reply. */
const RETRY_FIELDS = ['id', 'conversation', 'chat', 'member', 'round', 'triggers', 'token'];

/**
 * The message goes once its chat has moved on, was edited at its end or is gone. It stays through a press that cannot act.
 * @param {{ item: Record<string, any>, point?: string|null, regenerate: (() => Promise<boolean>)|null }} notice
 */
export function showLostReplyNotice({ item, point, regenerate }) {
    const name = getConversationChatName(item.conversation, item.chat);
    const key = `lost-reply:${item.id}`;
    const address = { conversationId: item.conversation, chatId: item.chat };
    const values = { item: Object.fromEntries(RETRY_FIELDS.map(field => [field, item[field]])), point, end: describeEnd(address) };
    const { run, holds } = createLostReplyAction(values, key, regenerate);
    raiseNotice(key, {
        type: 'warning',
        title: t`Reply in “${name}” was lost`,
        text: t`The server restarted before the reply was finished`,
        from: { conversation: item.conversation },
        ...(regenerate && { button: { label: t`Regenerate`, run }, staysAfterButton: true, action: { name: 'regenerate-conversation-reply', values } }),
        holds: () => (regenerate ? holds() : hasConversationChat(address)),
    });
}

/**
 * What the notice of a lost reply does, also after a load of the page.
 * @param {{ item: Record<string, any>, point?: string|null, end: string }} values `end` is where the chat ended when the reply was lost.
 * @param {string} key
 * @param {(() => Promise<boolean>)|null} [regenerate]
 */
export function createLostReplyAction({ item, point, end }, key, regenerate = () => events.regenerate(item, point)) {
    const address = { conversationId: item.conversation, chatId: item.chat };
    return {
        async run() {
            if (conversationState.conversationReplyBusy || sendQueue.length) {
                globalThis.toastr?.warning?.(t`Wait for the current reply to finish, then regenerate`);
            } else if (online_status === 'no_connection') {
                notifyNotConnected();
            } else if (await openConversationById(address.conversationId, { chatId: address.chatId }) && hasNotice(key)) {
                await regenerate?.();
                withdrawNotice(key);
            }
        },
        holds: () => !isListLoaded() || (hasConversationChat(address) && (!conversationData.chat(address) || describeEnd(address) === end)),
    };
}

export function showFailedReplyNotice(item) {
    const title = t`Reply in “${getConversationChatName(item.conversation, item.chat)}” was not added`;
    const options = { ...SAFE_TOAST_OPTIONS, about: `failed-reply:${item.conversation}:${item.chat}`, from: { conversation: item.conversation } };
    if (['trigger-changed', 'target-changed'].includes(item.reason)) {
        globalThis.toastr?.warning?.(t`The chat changed in the meantime`, title, options);
    } else {
        globalThis.toastr?.error?.(describeFailedReply(item.reason), title, options);
    }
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
        }
    });
    events.sync();
}
