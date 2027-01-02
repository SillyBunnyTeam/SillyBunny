import {
    characters,
    chat_metadata,
    getRequestHeaders,
    isChatLoading,
    queueChatFileChange,
    refreshCsrfToken,
    reloadChatMutex,
    saveChatConditional,
    saveChatDebounced,
    saveSettings,
    saveSettingsDebounced,
} from '../script.js';
import { fetchChatRaw, fetchGroupChatRaw } from './chat-reload-guard.js';
import { getAttachmentOwner } from './chats.js';
import { fetchWithCsrfRetry } from './csrf-token-refresh.js';
import { extension_settings } from './extensions.js';
import { queueGroupChatFileChange } from './group-chats.js';
import { compressRequest } from './request-compression.js';
import { delay } from './utils.js';

/*
 * The lists of files in the Data Bank. An upload, a dialog or a download can take long, and the user can open another chat meanwhile. So
 * each of them takes the owner of the list once, at its start, and the file goes to that owner.
 */

const LOAD_POLL_MS = 50;
const MAX_CONFLICTS = 3;

/** @typedef {import('./chats.js').AttachmentOwner} AttachmentOwner */

/** The owners whose last change is in this page only. @type {WeakSet<AttachmentOwner>} */
const unsavedOwners = new WeakSet();

/** @param {AttachmentOwner} owner The owner of the list of a chat */
function isOpen(owner) {
    if (!owner.file) return !owner.isLeft();
    const open = getAttachmentOwner('chat');
    return open.file === owner.file && open.group === owner.group && open.avatar === owner.avatar;
}

/** Whether the metadata of the open chat is about to be replaced by what the server has. */
const isMetadataLoading = () => isChatLoading || reloadChatMutex.isBusy;

/** @param {AttachmentOwner} owner */
async function waitForLoad(owner) {
    while (isMetadataLoading() && isOpen(owner)) await delay(LOAD_POLL_MS);
}

/**
 * Changes the list of an owner, also when its chat is not open any more.
 * @template {{ url: string }} T
 * @param {AttachmentOwner} owner
 * @param {(list: T[]) => T[]} change Gives the same list when it runs again on its result
 * @param {() => void} [onLost] Called when a change that waited for a chat to load could not be made in the end
 * @returns {Promise<boolean>} False when the owner is gone or its chat file could not be changed. The list is as it was then.
 */
export async function changeAttachments(owner, change, onLost = () => {}) {
    const changed = list => change(Array.isArray(list) ? list : []);
    if (owner.source === 'global') {
        extension_settings.attachments = changed(extension_settings.attachments);
        saveSettingsDebounced();
        return true;
    }
    if (owner.source === 'character') {
        if (!characters.some(({ avatar }) => avatar === owner.avatar)) return false;
        extension_settings.character_attachments ??= {};
        extension_settings.character_attachments[owner.avatar] = changed(extension_settings.character_attachments[owner.avatar]);
        saveSettingsDebounced();
        return true;
    }
    return changeChat(owner, changed, onLost);
}

/**
 * Saves the list of an owner now.
 * @param {AttachmentOwner} owner
 * @param {AttachmentOwner} [earlierOwner] Who had the file before
 * @returns {Promise<boolean>} Whether the file is at least as safe there as it was with its earlier owner
 */
export async function saveAttachments(owner, earlierOwner = owner) {
    if (owner.source !== 'chat') return await saveSettings(0, { returnResult: true }) === true;
    // A chat without a file ends with the page.
    return owner.file ? !unsavedOwners.has(owner) : owner === earlierOwner;
}

async function changeChat(owner, changed, onLost) {
    unsavedOwners.add(owner);
    for (let conflicts = 0; conflicts < MAX_CONFLICTS;) {
        if (isOpen(owner)) {
            chat_metadata.attachments = changed(chat_metadata.attachments);
            if (!owner.file) return true;
            if (isMetadataLoading()) {
                // What loads the chat can wait for a listener that waits for this change, so the change is made again later.
                void waitForLoad(owner).then(() => changeChat(owner, changed, onLost)).then(isChanged => isChanged || onLost());
                return true;
            }
            if (await saveChatConditional() === true) break;
            if (!isOpen(owner)) continue;
            saveChatDebounced();
            return true;
        }
        if (!owner.file) return false;
        const result = await changeClosedChat(owner, changed);
        if (result === 'failed') return false;
        if (result === 'saved') break;
        if (result === 'conflict' && ++conflicts === MAX_CONFLICTS) return false;
    }
    unsavedOwners.delete(owner);
    return true;
}

/**
 * Changes the list in the file of a chat that is not open. The server compares the save with the file that was read, so what another page
 * saves in between is never overwritten.
 * @param {AttachmentOwner} owner
 * @param {(list: unknown) => object[]} changed
 * @returns {Promise<'saved'|'failed'|'conflict'|'opened'>}
 */
async function changeClosedChat(owner, changed) {
    const { avatar, name, group, file } = owner;
    const change = async (signal) => {
        if (isOpen(owner)) return { status: 'opened' };
        const headers = getRequestHeaders();
        const { messages, metadata } = group
            ? await fetchGroupChatRaw({ chatId: file, headers })
            : await fetchChatRaw({ characterName: name, fileName: file, avatarUrl: avatar, headers });
        if (isOpen(owner)) return { status: 'opened' };

        const chat = [{ chat_metadata: { ...metadata, attachments: changed(metadata.attachments) }, user_name: 'unused', character_name: 'unused' }, ...messages];
        const body = JSON.stringify(group ? { id: file, chat } : { ch_name: name, file_name: file, avatar_url: avatar, chat });
        const response = await fetchWithCsrfRetry(group ? '/api/chats/group/save' : '/api/chats/save',
            () => compressRequest({ method: 'POST', headers: getRequestHeaders(), cache: 'no-cache', body, signal }), { refreshCsrfToken });
        const { error, integrity } = await response.json().catch(() => ({}));
        if (!response.ok) {
            if (error === 'integrity') return { status: 'conflict' };
            throw new Error(`The chat was not saved: HTTP ${response.status}`);
        }

        // A chat that was already opening can have read its file before this save.
        const updateOpenedChat = () => {
            if (!isOpen(owner) || chat_metadata.integrity !== metadata.integrity) return;
            chat_metadata.attachments = changed(chat_metadata.attachments);
            chat_metadata.integrity = integrity;
        };
        if (isMetadataLoading()) void waitForLoad(owner).then(updateOpenedChat);
        else updateOpenedChat();
        return { status: 'saved', integrity };
    };
    try {
        const { status } = await (group ? queueGroupChatFileChange(file, change) : queueChatFileChange({ avatar, file }, change));
        return status;
    } catch (error) {
        console.error('[Data Bank] Could not change the files of a chat that is not open:', error);
        return 'failed';
    }
}
