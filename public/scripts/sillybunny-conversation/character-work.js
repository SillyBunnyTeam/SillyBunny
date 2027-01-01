/*
 * What characters do now, for the timeline of their conversation and for the running work in the notification centre: writing, and making a
 * picture. A picture is one piece of work from its prompt to the message that carries it.
 */

import { getConversationGroupIdForAvatar, getConversationKey, getConversationPersonaId, getConversationRecord } from './context.js';
import { afterConversationRender, scheduleTimelineRender } from './render-scheduler.js';
import { activeTypingParticipants, imageWorks } from './state.js';

/**
 * @typedef {object} ImageWork
 * @property {number} id
 * @property {string} conversation The key of its conversation and chat.
 * @property {string} avatar The character that makes it.
 * @property {string} name
 * @property {boolean} isAsked The user asked for it, and waits.
 * @property {boolean} isDrawing The image extension works on it. It makes one picture at a time.
 * @property {number} [progress] How far the picture is, from 0 to 1, when that is known.
 * @property {AbortController} controller
 * @property {AbortSignal} signal
 */

let lastId = 0;

/** The key of a conversation and its chat, for what its characters do now. @returns {string} Empty when there is none. */
export function getConversationWorkKey(anchorAvatar, { chatId, groupId, personaId }) {
    if (!anchorAvatar) {
        return '';
    }
    const storageKey = getConversationKey(anchorAvatar, groupId || '', { personaId });
    const resolvedChatId = chatId || getConversationRecord(anchorAvatar, { groupId, personaId })?.activeChatId || '';
    return resolvedChatId ? `${storageKey}:${resolvedChatId}` : storageKey;
}

/** The pictures that are being made for a conversation. */
export const getImageWorks = conversation => [...imageWorks].filter(work => work.conversation === conversation);

export const isMakingPicture = (conversation, avatar) => getImageWorks(conversation).some(work => work.avatar === avatar);

/** A character that writes is running work in the notification centre, in any conversation. */
export function syncTypingWork(conversation, avatar) {
    const participant = isMakingPicture(conversation, avatar) ? null : activeTypingParticipants.get(conversation)?.get(avatar);
    void import('../sillybunny-running-work.js')
        .then(({ syncTyping }) => syncTyping(`${conversation}:${avatar}`, participant ? { avatar, name: participant.name } : null))
        .catch(error => console.warn('[SillyBunny] Running work did not load:', error));
}

/** Tells the notification centre how the picture is now, also that it is over. @param {ImageWork} work */
function syncWork(work) {
    void import('../sillybunny-running-work.js')
        .then(({ syncPicture }) => syncPicture(work.id, imageWorks.has(work) ? {
            title: work.name,
            from: { avatar: work.avatar },
            progress: work.progress,
            isAsked: work.isAsked,
            stop: () => stopImageWork(work.id),
        } : null))
        .catch(error => console.warn('[SillyBunny] Running work did not load:', error));
}

/** The picture has started or ended. */
function syncAll(work) {
    // A character that makes a picture does not write meanwhile.
    syncTypingWork(work.conversation, work.avatar);
    syncWork(work);
    scheduleTimelineRender();
}

/** @param {ImageWork} work */
function endWork(work) {
    if (imageWorks.delete(work)) syncAll(work);
}

/**
 * Runs the whole work of a picture.
 * @template T
 * @param {object} picture
 * @param {string} picture.avatar
 * @param {string} [picture.name]
 * @param {boolean} [picture.isAsked]
 * @param {string} [picture.anchorAvatar] The character whose conversation it is for, when another member makes it.
 * @param {string} [picture.chatId]
 * @param {string|null} [picture.groupId]
 * @param {string} [picture.personaId]
 * @param {(work: ImageWork) => Promise<T>} task
 * @returns {Promise<T>}
 */
export async function withImageWork({ avatar, name = 'Character', isAsked = false, anchorAvatar = avatar, chatId = '', groupId = getConversationGroupIdForAvatar(anchorAvatar), personaId = getConversationPersonaId() }, task) {
    const controller = new AbortController();
    /** @type {ImageWork} */
    const work = { id: lastId += 1, conversation: getConversationWorkKey(anchorAvatar, { chatId, groupId, personaId }), avatar, name, isAsked, isDrawing: false, controller, signal: controller.signal };
    imageWorks.add(work);
    syncAll(work);
    // What the page shows of it changes when another conversation opens.
    afterConversationRender(() => {
        if (!imageWorks.has(work)) return true;
        syncWork(work);
        return false;
    });
    try {
        return await task(work);
    } finally {
        endWork(work);
    }
}

/** @param {ImageWork} work @param {number} [progress] */
export function reportImageProgress(work, progress) {
    if (!imageWorks.has(work) || work.progress === progress) return;
    work.progress = progress;
    syncWork(work);
}

/** Stops one picture, whatever it is at, and says so once. @param {number} id */
export function stopImageWork(id) {
    const work = [...imageWorks].find(candidate => candidate.id === id);
    if (!work) return;
    endWork(work);
    work.controller.abort(new DOMException('Aborted', 'AbortError'));
    globalThis.toastr?.info?.('Image generation stopped');
}
