/**
 * Keeps what the user has not sent or saved in Roleplay across a reload of the tab: the text of the composer
 * (`#send_textarea`) and the text of an open inline message edit, each for the chat that it belongs to.
 *
 * Upstream has one composer for all chats, and its text stays in the box when another chat opens. The "Restore User Input"
 * setting (RossAscends-mods.js) also keeps the text in `localStorage`, once for the account and all its tabs, and puts it in
 * the box when the page starts. This module leaves both as they are. Its rules keep the draft of each chat safe from that:
 *
 * - An `input` while a chat is open makes the box the draft of that chat. A text that came into the box in another way is the
 *   draft of no chat.
 * - A text that the user typed moves with the box: it becomes the draft of the next chat and leaves the earlier one. When the
 *   next chat has a draft already, both drafts stay as they are until the user types there.
 * - A text that was restored and that nobody typed in stays with its chat: the box is empty when another chat opens.
 *
 * A restore fills only an empty box, with one exception. At the first chat with a draft after the page starts, and before the
 * user types, a text in the box is one that the browser put back by itself when upstream's saved text is empty, and the draft
 * replaces it. The composer is left alone while that setting is off. An edit is restored only on the message that it started
 * from, and only while that message has the same text. A restore never focuses a field, so the on-screen keyboard of a phone
 * stays closed.
 *
 * script.js loads this module when a draft is stored, or on the first input in either box while a chat is open.
 */

import { characters, chat, chatElement, getCurrentChatId, messageEdit, showMoreMessages, this_chid } from '../script.js';
import { eventSource, event_types } from './events.js';
import { getCommitChatKey, getMessageIdentity, hashCommitText } from './generation-commit-plan.js';
import { selected_group } from './group-chats.js';
import { power_user } from './power-user.js';
import { autoFitSendTextAreaDebounced } from './RossAscends-mods.js';
import { reportClosedEdit } from './server-generations.js';
import { createDraftStore } from './sillybunny-roleplay-draft-store.js';
import { isTemporaryChat } from './sillybunny-temporary-chat-state.js';
import { getCurrentUserHandle } from './user.js';
import { delay, trimSpaces } from './utils.js';

const COMPOSER_ID = 'send_textarea';
const COMPOSER = 'composer';
const EDIT = 'edit';

/** How many pages of older messages a restore may load to reach the message of an edit. */
const MAX_OLDER_PAGES = 100;

/** How long a restore waits for another load of older messages that is under way. */
const LOAD_WAIT_MS = 50;

const store = createDraftStore({ account: getCurrentUserHandle });

/** The open chat, empty when it keeps no drafts (no chat, a temporary chat). */
let owner = '';

/** The chat whose draft the box holds, empty when the text is the draft of no chat. */
let boxChat = '';

/** True when the user typed in the box since the draft of `boxChat` was put there. */
let typed = false;

/**
 * True until the first chat with a draft has opened since the page started. Only until then, and only while nobody has typed,
 * can a text in the box be one that the browser put back by itself when the page loaded, so only then may a draft replace it.
 */
let firstDraftPending = true;

let started = false;

/** @returns {string} The key of the chat on screen. Another chat can get it after a delete or a rename, so those move the drafts. */
function getChatKey() {
    const chatId = isTemporaryChat() ? '' : getCurrentChatId();
    return chatId ? getCommitChatKey({ avatar: characters[this_chid]?.avatar, group: selected_group }, chatId) : '';
}

function getComposer() {
    const box = document.getElementById(COMPOSER_ID);
    return box instanceof HTMLTextAreaElement ? box : null;
}

/** @returns {{ box: HTMLTextAreaElement, id: number }|null} The inline edit that is open, with the id of its message. */
function getOpenEdit() {
    const box = chatElement[0]?.querySelector('textarea.edit_textarea');
    const id = Number(box?.closest('.mes')?.getAttribute('mesid'));
    return box instanceof HTMLTextAreaElement && Number.isInteger(id) ? { box, id } : null;
}

/** The composer follows the upstream setting that lets the user keep a typed text out of a reload. */
const keepsComposer = () => power_user.restore_user_input !== false;

function getUpstreamComposerText() {
    try {
        return localStorage.getItem(`${getCurrentUserHandle()}_userInput`);
    } catch {
        // The storage is blocked, so upstream could not keep a text either.
        return null;
    }
}

/**
 * Puts a text in the box without an `input` event: on that event, upstream copies the box into the text that it keeps for all
 * tabs of the account.
 */
function fillBox(box, text) {
    box.value = text;
    if (!globalThis.CSS?.supports?.('field-sizing', 'content')) {
        autoFitSendTextAreaDebounced();
    }
}

function saveComposer(box) {
    const chatOfText = box.value.trim() && keepsComposer() ? owner : '';
    if (boxChat && boxChat !== chatOfText) {
        store.remove(COMPOSER, boxChat);
    }
    boxChat = chatOfText;
    typed = true;
    if (boxChat) {
        store.set(COMPOSER, boxChat, { text: box.value });
    }
}

/** For a chat that opens or closes: applies the rules for a text that is in the box, and gives an empty box the draft of the open chat. */
function settleComposer() {
    const box = getComposer();
    if (!box || !keepsComposer()) {
        return;
    }
    // Code that changed the box without an `input` did not touch the draft, so the draft stays with its chat.
    if (boxChat && store.get(COMPOSER, boxChat)?.text !== box.value) {
        boxChat = '';
    }
    if (boxChat && boxChat !== owner) {
        if (!typed) {
            fillBox(box, '');
            boxChat = '';
        } else if (owner && !store.get(COMPOSER, owner)) {
            store.set(COMPOSER, owner, { text: box.value });
            store.remove(COMPOSER, boxChat);
            boxChat = owner;
        }
    }
    const draft = owner && store.get(COMPOSER, owner);
    if (!draft || boxChat === owner) {
        return;
    }
    // Upstream fills the box at start only from a saved text that is not empty. With an empty one, a text in the box at the first
    // chat with a draft comes from the browser's own form restore (Firefox restores a text area after a reload), so it is stale.
    if (firstDraftPending && !typed && box.value && box.value !== draft.text && getUpstreamComposerText() === '') {
        fillBox(box, '');
    }
    firstDraftPending = false;
    if (!box.value.trim()) {
        fillBox(box, draft.text);
    }
    // Upstream can have put the same text back at start.
    if (box.value === draft.text) {
        boxChat = owner;
        typed = false;
    }
}

/** Saves the open edit, or removes the draft when the edit holds what the message holds. */
function saveEdit() {
    const open = getOpenEdit();
    const message = open && chat[open.id];
    if (!owner || !message) {
        return;
    }
    const original = trimSpaces(message.mes ?? '');
    if (open.box.value === original) {
        store.remove(EDIT, owner);
        return;
    }
    store.set(EDIT, owner, { text: open.box.value, mes: open.id, identity: getMessageIdentity(message), base: hashCommitText(original) });
}

/**
 * The id of a message changes when an earlier one is deleted, also by another tab, and two messages can have the same text.
 * @returns {number} The id of the message that an edit started from, -1 when it is gone or has another text.
 */
function findEditedMessage({ mes, identity, base }) {
    const isEdited = message => getMessageIdentity(message) === identity && hashCommitText(trimSpaces(message?.mes ?? '')) === base;
    return isEdited(chat[mes]) ? mes : chat.findIndex(isEdited);
}

/** For the delete of a message: an edit that is still open is saved again with its new message id, and one whose message is gone leaves no draft. */
function settleEditAfterDelete() {
    if (getOpenEdit()) {
        saveEdit();
        return;
    }
    const draft = owner && store.get(EDIT, owner);
    if (draft && findEditedMessage(draft) === -1) {
        store.remove(EDIT, owner);
    }
}

/**
 * For the update that ends an edit, by a save or a cancel. Clearing the chat (another chat opens, or the same one again)
 * cancels an open edit the same way, and that edit is the one to restore. The clear removes the messages in the same task,
 * so the draft goes only when messages are still on screen after the task.
 */
function settleEditAfterUpdate(id) {
    if (getOpenEdit()) {
        saveEdit();
        return;
    }
    const key = owner;
    setTimeout(() => {
        if (!key || key !== owner || getOpenEdit() || !chatElement[0]?.querySelector('.mes')) {
            return;
        }
        // The message can have another id than the draft says, because the user can move it while the edit is open.
        if (store.get(EDIT, key)?.identity === getMessageIdentity(chat[id])) {
            store.remove(EDIT, key);
        }
    }, 0);
}

const getOldestMessageOnScreen = () => Number(chatElement[0]?.querySelector('.mes')?.getAttribute('mesid'));

/**
 * Opens the unsaved edit of a chat again, after a load of the older messages that its message is among. The chat can be
 * cleared or replaced during each load, by a branch with the same messages too, and the user can open another edit. The
 * restore then ends and leaves the draft in the store for the next time that the chat opens.
 */
async function restoreEdit(key) {
    const draft = key && !getOpenEdit() && store.get(EDIT, key);
    if (!draft) {
        return;
    }
    if (findEditedMessage(draft) === -1) {
        store.remove(EDIT, key);
        const replacement = chat[draft.mes];
        if (replacement && !replacement.is_user) {
            reportClosedEdit({ mesId: draft.mes, identity: draft.identity, text: draft.text });
        }
        return;
    }
    for (let page = 0; page < MAX_OLDER_PAGES; page++) {
        const id = findEditedMessage(draft);
        const oldest = getOldestMessageOnScreen();
        if (key !== getChatKey() || id === -1 || Number.isNaN(oldest) || getOpenEdit()) {
            return;
        }
        if (chatElement[0]?.querySelector(`.mes[mesid="${id}"]`)) {
            await messageEdit(id, { draftText: draft.text });
            return;
        }
        await showMoreMessages();
        // The call returns at once while another load is under way.
        if (getOldestMessageOnScreen() === oldest) {
            await delay(LOAD_WAIT_MS);
        }
    }
}

function onChatChanged() {
    owner = getChatKey();
    settleComposer();
    restoreEdit(owner).catch(error => console.error('Could not restore the message edit.', error));
}

/**
 * Follows the chats that get another key or are gone.
 * @param {(chat: string) => string} rename Gives the key that a chat has now, empty when the chat is gone.
 */
function rekeyDrafts(rename) {
    for (const { kind, chat: from, ...fields } of store.list()) {
        const to = rename(from);
        if (to === from) {
            continue;
        }
        if (to) {
            store.set(kind, to, fields);
        }
        store.remove(kind, from);
    }
    owner = owner && rename(owner);
    boxChat = boxChat && rename(boxChat);
}

const dropDrafts = isGone => rekeyDrafts(chat => (isGone(chat) ? '' : chat));

function onChatRenamed({ avatarId, groupId, oldFileName, newFileName }) {
    const keyOf = file => getCommitChatKey({ avatar: avatarId, group: groupId }, file.replace(/\.jsonl$/, ''));
    rekeyDrafts(chat => (chat === keyOf(oldFileName) ? keyOf(newFileName) : chat));
    // The rename of the open chat opened it again before this event, so its drafts come back here.
    onChatChanged();
}

function onCharacterRenamed(oldAvatar, newAvatar) {
    const [oldKey, newKey] = [oldAvatar, newAvatar].map(avatar => getCommitChatKey({ avatar }, ''));
    rekeyDrafts(chat => (chat.startsWith(oldKey) ? newKey + chat.slice(oldKey.length) : chat));
}

function onInput({ target }) {
    if (!(target instanceof HTMLTextAreaElement)) {
        return;
    }
    if (target.id === COMPOSER_ID) {
        saveComposer(target);
    } else if (target.classList.contains('edit_textarea')) {
        saveEdit();
    }
}

/** For a page that goes away or hides. The edit is saved again, because a move of its message up or down sends no `input`. */
function flushDrafts() {
    saveEdit();
    store.flush();
}

/**
 * Starts the module. Calling it again does not start it twice.
 * @param {Event} [input] The `input` that loaded the module, which came before the listener of this module.
 */
export function startRoleplayDrafts(input) {
    if (!started) {
        started = true;
        listen();
        // The chat that is open now was loaded before this module was.
        onChatChanged();
    }
    if (input) {
        onInput(input);
    }
}

function listen() {
    document.addEventListener('input', onInput);
    window.addEventListener('pagehide', flushDrafts);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushDrafts();
        }
    });
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.MESSAGE_UPDATED, settleEditAfterUpdate);
    eventSource.on(event_types.MESSAGE_DELETED, settleEditAfterDelete);
    eventSource.on(event_types.CHAT_RENAMED, onChatRenamed);
    eventSource.on(event_types.CHARACTER_RENAMED, onCharacterRenamed);
    // These two events give only the file name, so the drafts of every chat with that name go.
    eventSource.on(event_types.CHAT_DELETED, file => dropDrafts(chat => chat.startsWith('character:') && chat.endsWith(`:${file}`)));
    eventSource.on(event_types.GROUP_CHAT_DELETED, file => dropDrafts(chat => chat.startsWith('group:') && chat.endsWith(`:${file}`)));
    eventSource.on(event_types.CHARACTER_DELETED, ({ character }) => dropDrafts(chat => chat.startsWith(getCommitChatKey({ avatar: character.avatar }, ''))));
}
