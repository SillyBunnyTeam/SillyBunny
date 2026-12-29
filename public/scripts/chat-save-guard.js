import { getCommitChatKey } from './generation-commit-plan.js';
import { t } from './i18n.js';
import { noteRefusedSave, raiseNotice, withdrawNotice } from './sillybunny-request-errors.js';

export function getDebouncedChatSaveAbortReason({
    scheduledGroupId,
    currentGroupId,
    scheduledCharacterId,
    currentCharacterId,
    scheduledChatId,
    currentChatId,
    scheduledGeneration,
    currentGeneration,
} = {}) {
    if (scheduledGroupId !== currentGroupId) {
        return 'group';
    }

    if (scheduledCharacterId !== currentCharacterId) {
        return 'character';
    }

    if (scheduledChatId !== currentChatId) {
        return 'chat';
    }

    if (scheduledGeneration !== currentGeneration) {
        return 'chat generation';
    }

    return '';
}

export function getQueuedChatSaveAbortReason({
    scheduledGroupId,
    currentGroupId,
    scheduledCharacterId,
    currentCharacterId,
    scheduledChatId,
    currentChatId,
    scheduledGeneration,
    currentGeneration,
} = {}) {
    if (scheduledGroupId !== undefined && scheduledGroupId !== currentGroupId) {
        return 'group';
    }

    if (scheduledCharacterId !== undefined && scheduledCharacterId !== currentCharacterId) {
        return 'character';
    }

    if (scheduledChatId !== undefined && scheduledChatId !== currentChatId) {
        return 'chat';
    }

    if (scheduledGeneration !== undefined && scheduledGeneration !== currentGeneration) {
        return 'chat generation';
    }

    return '';
}

/**
 * A serial queue slot for chat saves that cannot hold the queue forever.
 *
 * Solo and group chat saves run one after another, so that each save sends the integrity slug that the save
 * before it received. A save that never settles (a request the server never answers, or a confirmation popup
 * that nobody closes) would then block every later save of the page. After the hard timeout the slot aborts
 * the save's signal and lets the next save start. The aborted request may still reach the server, but the
 * server's integrity check refuses it once a newer save has rotated the slug, so it cannot overwrite that save.
 */

/** Matches upstream's `SAVE_CHAT_HARD_TIMEOUT` in `public/script.js`. */
const CHAT_SAVE_HARD_TIMEOUT_MS = 60_000;

/**
 * Queues one save behind `queue`.
 * The timer starts when the save starts, so a save that waits behind a slow one keeps its full time.
 * @template T
 * @param {Promise<unknown>} queue The queue tail that this save waits for
 * @param {(signal: AbortSignal) => Promise<T>} runSave Runs the save; it must stop and change nothing once the signal aborts
 * @param {object} [options]
 * @param {number} [options.timeoutMs] Time after which the save is abandoned and the queue moves on
 * @param {string} [options.label] Name for the log lines
 * @returns {{ task: Promise<T>, next: Promise<void> }} `task` is the save's own result; `next` is the new queue tail
 */
export function enqueueChatSave(queue, runSave, { timeoutMs = CHAT_SAVE_HARD_TIMEOUT_MS, label = 'Chat save' } = {}) {
    const controller = new AbortController();
    /** @type {() => void} */
    let releaseSlot = () => {};
    const next = new Promise(resolve => { releaseSlot = resolve; });

    const task = queue
        .catch(error => console.warn(`Previous ${label.toLowerCase()} failed before queued save.`, error))
        .then(() => {
            const timer = setTimeout(() => {
                console.warn(`${label} did not settle within ${timeoutMs} ms. It is abandoned, and the next save starts.`);
                controller.abort(new Error(`${label} timed out`));
                releaseSlot();
            }, timeoutMs);
            const run = Promise.resolve().then(() => runSave(controller.signal));
            run.catch(() => {}).finally(() => {
                clearTimeout(timer);
                releaseSlot();
            });
            return run;
        });

    return { task, next };
}

/**
 * @typedef {object} SavedChat A Roleplay chat file
 * @property {{ avatar?: string, group?: string }} chat Its character or group
 * @property {string} file
 */

const saveNoticeOf = ({ chat, file }) => `chat-save:${getCommitChatKey(chat, file)}`;

/**
 * Tells the user that a chat is not saved, until a save of that chat file works. The newest messages exist only in this page
 * then, so the message stays on screen, and it does not ask for a reload, which would lose them.
 * @param {SavedChat} target
 * @param {object} [options]
 * @param {boolean} [options.wouldShrink] The server refused the save, because it would have removed most of the chat file.
 */
export function reportUnsavedChat(target, { wouldShrink = false } = {}) {
    raiseNotice(saveNoticeOf(target), {
        type: 'error',
        ...(wouldShrink
            ? {
                title: t`Chat not saved`,
                text: t`This save would have wiped messages, so the chat file was left unchanged. Reload the page to resync.`,
            }
            : {
                title: t`Your chat could not be saved`,
                text: t`Check the server connection and keep this page open until the chat saves`,
            }),
        critical: true,
        chat: target,
    });
}

/**
 * Looks why the server refused a save. When it was the account, the message about the account stands for every chat, also for one
 * that had a message of its own.
 * @param {SavedChat} target
 * @param {Response} response
 * @param {RequestInit} [request] As in `noteRefusedSave()`
 * @returns {Promise<boolean>} Whether it was the account.
 */
export async function isChatHeldForSignIn(target, response, request) {
    const isHeld = await noteRefusedSave(response, request);
    if (isHeld) {
        withdrawNotice(saveNoticeOf(target));
    }
    return isHeld;
}

/** The chat file holds everything now. @param {SavedChat} target */
export const reportSavedChat = target => withdrawNotice(saveNoticeOf(target));
