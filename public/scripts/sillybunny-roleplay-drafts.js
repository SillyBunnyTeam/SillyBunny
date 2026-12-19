/**
 * Keeps what the user has not sent or saved in Roleplay across a reload of the tab: the text of the composer
 * (`#send_textarea`) and the text of an open inline message edit, each for the chat that it belongs to.
 *
 * Upstream keeps one composer text for the whole account in `localStorage` (RossAscends-mods.js, the "Restore User Input"
 * setting) and puts it in the box when the page starts, whatever chat opens. That text is shared by every tab, it outlives
 * the tab, and the last second of typing is missing when the page goes away. This module does not replace it: it keeps
 * a text for each chat in `sessionStorage` and fills the box only when it is still empty after upstream was done, so that
 * the two never write the box at once. The composer is left alone when that setting is off. Upstream also leaves the text
 * in the box when another chat opens, so this module does the same: the box belongs to the chat on screen, and its
 * text moves with the box. An edit is restored only when its message still has the text that it started from. A restore
 * never focuses a field, so the on-screen keyboard of a phone stays closed.
 *
 * script.js loads this module on the first input in either box, or when a draft is stored, so a start without a draft
 * does not fetch it.
 */

import { characters, chat, chatElement, getCurrentChatId, messageEdit, showMoreMessages, this_chid } from '../script.js';
import { eventSource, event_types } from './events.js';
import { getCommitChatKey, getMessageIdentity, hashCommitText } from './generation-commit-plan.js';
import { selected_group } from './group-chats.js';
import { createDraftStore } from './sillybunny-roleplay-draft-store.js';
import { power_user } from './power-user.js';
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

/** The chat that the composer belongs to now, empty when the open chat keeps no drafts (no chat, a temporary chat). */
let owner = '';

let started = false;

/** Counts the restores, so that one that waits for older messages stops when a chat opens. */
let restoreRun = 0;

/** @returns {string} The key of the chat on screen. A chat that is made later can have the key of one that was deleted. */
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

function saveComposer() {
    const box = getComposer();
    if (owner && box && keepsComposer()) {
        store.set(COMPOSER, owner, { text: box.value });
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
        if (key && key === owner && store.get(EDIT, key)?.mes === Number(id) && !getOpenEdit() && chatElement[0]?.querySelector('.mes')) {
            store.remove(EDIT, key);
        }
    }, 0);
}

function restoreComposer(key) {
    const box = getComposer();
    const draft = store.get(COMPOSER, key);
    if (!box || !draft || box.value.trim() || !keepsComposer()) {
        return;
    }
    box.value = draft.text;
    // The box resizes to what it holds on this event.
    box.dispatchEvent(new Event('input', { bubbles: true }));
}

const getOldestMessageOnScreen = () => Number(chatElement[0]?.querySelector('.mes')?.getAttribute('mesid'));

/**
 * Opens the unsaved edit of a chat again, after a load of the older messages that its message is among. The chat can be
 * cleared or replaced during each load, and the user can open another edit. The restore then ends and leaves the draft in
 * the store for the next time that the chat opens.
 */
async function restoreEdit(key, run) {
    const draft = key && !getOpenEdit() && store.get(EDIT, key);
    if (!draft) {
        return;
    }
    if (findEditedMessage(draft) === -1) {
        store.remove(EDIT, key);
        return;
    }
    for (let page = 0; page < MAX_OLDER_PAGES; page++) {
        const id = findEditedMessage(draft);
        const oldest = getOldestMessageOnScreen();
        if (run !== restoreRun || key !== getChatKey() || id === -1 || Number.isNaN(oldest) || getOpenEdit()) {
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
    const previous = owner;
    owner = getChatKey();
    const run = ++restoreRun;
    if (!owner) {
        return;
    }
    const box = getComposer();
    if (box?.value.trim()) {
        // The text stayed in the box when the chat changed, so it is this chat's now and no longer the earlier chat's.
        if (previous && previous !== owner && store.get(COMPOSER, previous)?.text === box.value) {
            store.remove(COMPOSER, previous);
        }
        saveComposer();
    } else {
        restoreComposer(owner);
    }
    restoreEdit(owner, run).catch(error => console.error('Could not restore the message edit.', error));
}

function onInput(event) {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)) {
        return;
    }
    if (target.id === COMPOSER_ID) {
        saveComposer();
    } else if (target.classList.contains('edit_textarea')) {
        saveEdit();
    }
}

/** Writes what the boxes hold now, for a page that goes away or hides: its last keys may not have been saved yet. */
function flushDrafts() {
    saveComposer();
    saveEdit();
    store.flush();
}

/** Starts the module. Calling it again does nothing. */
export function startRoleplayDrafts() {
    if (started) {
        return;
    }
    started = true;
    document.addEventListener('input', onInput);
    window.addEventListener('pagehide', flushDrafts);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushDrafts();
        }
    });
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    // A send empties the box without a key press, and an edit ends in a save, a cancel or the delete of its message.
    eventSource.on(event_types.MESSAGE_SENT, saveComposer);
    eventSource.on(event_types.MESSAGE_UPDATED, settleEditAfterUpdate);
    eventSource.on(event_types.MESSAGE_DELETED, settleEditAfterDelete);
    // The chat that is open now was loaded before this module was.
    onChatChanged();
    saveEdit();
}
