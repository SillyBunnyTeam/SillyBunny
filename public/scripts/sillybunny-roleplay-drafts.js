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
import { selected_group } from './group-chats.js';
import { createDraftStore } from './sillybunny-roleplay-draft-store.js';
import { power_user } from './power-user.js';
import { isTemporaryChat } from './sillybunny-temporary-chat-state.js';
import { getCurrentUserHandle } from './user.js';
import { trimSpaces } from './utils.js';

const COMPOSER_ID = 'send_textarea';
const COMPOSER = 'composer';
const EDIT = 'edit';

/** How many pages of older messages a restore may render to reach the message of an edit. */
const MAX_OLDER_PAGES = 100;

const store = createDraftStore({ account: getCurrentUserHandle });

/** The chat that the composer belongs to now, empty when the open chat keeps no drafts (no chat, a temporary chat). */
let owner = '';

let started = false;

/** Counts the restores, so that one that waits for older messages stops when another chat opens. */
let restoreRun = 0;

/** True while an edit is being restored: its draft stays until the editor is open, whatever else is updated meanwhile. */
let restoring = false;

/** @returns {string} The chat on screen, as a key that no other chat has. */
function getChatKey() {
    if (isTemporaryChat()) {
        return '';
    }
    const chatId = getCurrentChatId();
    if (!chatId) {
        return '';
    }
    return selected_group ? `g:${selected_group}:${chatId}` : `c:${characters[this_chid]?.avatar}:${chatId}`;
}

/** The fingerprint of the text that an edit started from. It tells an unchanged message from one that changed underneath. */
function fingerprint(text) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
        hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
    }
    return `${text.length}.${(hash >>> 0).toString(36)}`;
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
    if (!owner || !open) {
        return;
    }
    const original = trimSpaces(chat[open.id]?.mes ?? '');
    if (!chat[open.id] || open.box.value === original) {
        store.remove(EDIT, owner);
        return;
    }
    store.set(EDIT, owner, { text: open.box.value, mes: open.id, base: fingerprint(original) });
}

/** For the delete of a message: an edit that is still open is saved again with its new message id, and one that is gone leaves no draft. */
function settleEditAfterDelete() {
    if (getOpenEdit()) {
        saveEdit();
    } else if (owner && !restoring) {
        store.remove(EDIT, owner);
    }
}

/**
 * For the update that ends an edit, by a save or a cancel. Clearing the chat (another chat opens, or the same one again)
 * cancels an open edit the same way, and that edit is the one to restore. The clear removes the messages in the same task,
 * so the draft goes only when messages are still on screen after the task.
 */
function settleEditAfterUpdate() {
    if (getOpenEdit()) {
        saveEdit();
        return;
    }
    const key = owner;
    setTimeout(() => {
        if (key && key === owner && !restoring && !getOpenEdit() && chatElement[0]?.querySelector('.mes')) {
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

/** Renders older messages until the message is on screen. @returns {Promise<boolean>} */
async function renderMessage(id) {
    const isRendered = () => Boolean(chatElement[0]?.querySelector(`.mes[mesid="${id}"]`));
    for (let page = 0; page < MAX_OLDER_PAGES && !isRendered(); page++) {
        const first = Number(chatElement[0]?.querySelector('.mes')?.getAttribute('mesid'));
        await showMoreMessages();
        if (!(Number(chatElement[0]?.querySelector('.mes')?.getAttribute('mesid')) < first)) {
            break;
        }
    }
    return isRendered();
}

async function restoreEdit(key, run) {
    const draft = store.get(EDIT, key);
    if (!draft || getOpenEdit()) {
        return;
    }
    const original = trimSpaces(chat[draft.mes ?? -1]?.mes ?? '');
    if (!chat[draft.mes ?? -1] || fingerprint(original) !== draft.base || draft.text === original) {
        store.remove(EDIT, key);
        return;
    }
    restoring = true;
    try {
        if (!await renderMessage(draft.mes)) {
            store.remove(EDIT, key);
            return;
        }
        if (run !== restoreRun || key !== getChatKey() || getOpenEdit()) {
            return;
        }
        await messageEdit(draft.mes, { draftText: draft.text });
    } finally {
        if (run === restoreRun) {
            restoring = false;
        }
    }
}

function onChatChanged() {
    const previous = owner;
    owner = getChatKey();
    const run = ++restoreRun;
    restoring = false;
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
