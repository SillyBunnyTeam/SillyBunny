/**
 * The conversation data module of this page: `createConversationData()` on the browser's `fetch`, the clock and the
 * page's reload, and the hooks that start it and write what it holds when the page is left.
 */

import { createConversationData } from './conversation-data.js';

const API_PREFIX = '/api/sillybunny-conversation';
// The browser keeps at most 64 KiB of request bodies alive for a page that is closing, so a body is sent with the flag
// only when it is well under that.
const KEEPALIVE_MAX_CHARACTERS = 60_000;
const RELOAD_FLAG = 'sb_conversation_reloaded_after_migration';
const TOAST_OPTIONS = Object.freeze({ escapeHtml: true });
const LEGACY_STORE_PARTS = ['characters', 'groups', 'reminders', 'legacyThreadPersonaAssignments'];

/** The name that the user knows a chat by. The first chat is "Main" in every conversation, so it goes by its conversation's name. */
async function nameOfChat({ id, chatId }, characters) {
    const view = conversationData.get(id);
    const name = view?.chats.find(chat => chat.id === chatId)?.name;
    if (!view || (name && name !== 'Main')) {
        return name ?? '';
    }
    const { resolveConversationName } = await import('./conversation-list-model.js');
    const memberNames = view.characters.map(avatar => characters.find(character => character.avatar === avatar)?.name).filter(Boolean);
    return resolveConversationName({ name: view.name, isGroup: view.kind === 'group', memberNames, characterName: memberNames[0] });
}

export async function fetchJson(path, body, { keepalive = false } = {}) {
    // Snapshot the body before awaiting dynamic imports so in-place mutations cannot alter the request payload.
    const text = JSON.stringify(body ?? {});
    // Loaded when the first request goes out, so that this module can be imported before the page's own modules are.
    const [{ characters, getRequestHeaders }, { compressRequest }, { fetchSave }, { noteServerAnswer }] = await Promise.all([import('../../script.js'), import('../request-compression.js'), import('../csrf-token-refresh.js'), import('../sillybunny-request-errors.js')]);
    const response = await fetchSave(`${API_PREFIX}${path}`, async () => {
        const init = { method: 'POST', headers: getRequestHeaders(), body: text, cache: 'no-cache' };
        return keepalive && text.length < KEEPALIVE_MAX_CHARACTERS ? { ...init, keepalive: true } : await compressRequest(init);
    });
    noteServerAnswer(response, response.headers.get('X-Chat-Recovered') ? await nameOfChat(body, characters) : '');
    const json = await response.json().catch(() => null);
    return { status: response.status, json };
}

// The page gives the module how to read its settings when the hooks are installed, so that this file imports nothing from the page.
let readModeObject = () => null;

/** Whether the settings that this page loaded still hold the old store, because the server moved it afterwards. */
function isSettingsStale() {
    const store = readModeObject();
    if (!store || typeof store !== 'object') {
        return false;
    }
    const hasOldParts = LEGACY_STORE_PARTS.some((part) => {
        const value = store[part];
        return Array.isArray(value) ? value.length > 0 : Boolean(value) && typeof value === 'object' && Object.keys(value).length > 0;
    });
    return hasOldParts || Number(store.version) < 2;
}

/** Reloads the page, once per tab session, so that a cause that the reload cannot fix does not loop. */
export function reloadPageOnce(flag = RELOAD_FLAG) {
    try {
        if (sessionStorage.getItem(flag)) {
            return false;
        }
        sessionStorage.setItem(flag, '1');
    } catch {
        return false;
    }
    window.location.reload();
    return true;
}

async function fetchText(path, body) {
    const text = JSON.stringify(body ?? {});
    const [{ getRequestHeaders }, { compressRequest }] = await Promise.all([import('../../script.js'), import('../request-compression.js')]);
    const response = await fetch(`${API_PREFIX}${path}`, await compressRequest({ method: 'POST', headers: getRequestHeaders(), body: text, cache: 'no-cache' }));
    const disposition = response.headers.get('content-disposition') ?? '';
    const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    const plainName = /filename="([^"]+)"/i.exec(disposition)?.[1];
    return { status: response.status, text: await response.text(), fileName: encodedName ? decodeURIComponent(encodedName) : plainName ?? '' };
}

export const conversationData = createConversationData({
    fetchJson,
    fetchText,
    now: () => Date.now(),
    setTimer: (callback, delay) => setTimeout(callback, delay),
    clearTimer: handle => clearTimeout(handle),
    random: () => Math.random().toString(36).slice(2, 8).padEnd(6, '0'),
    isSettingsStale,
    reloadPage: () => reloadPageOnce(),
});

function showDataEvent(event) {
    const toastr = globalThis.toastr;
    if (!toastr) {
        return;
    }
    if (event.type === 'status' && event.status.state === 'failed') {
        toastr.error('Loading is tried again automatically.', 'Conversations are not available', { ...TOAST_OPTIONS, preventDuplicates: true, timeOut: 0, extendedTimeOut: 0 });
    } else if (event.type === 'error') {
        toastr.error('Try the change again.', 'A conversation change was not saved', { ...TOAST_OPTIONS, preventDuplicates: true });
    } else if (event.type === 'conflict' && (event.lostEdits > 0 || event.lostDeletes > 0)) {
        toastr.warning('Some edits or deletions made on this page were replaced by the version saved elsewhere.', 'The chat changed elsewhere', { ...TOAST_OPTIONS, preventDuplicates: true });
    }
}

/**
 * Downloads a chat as the JSONL file that the server stores, under the name that the server made from the chat's name.
 * @param {{ conversationId: string, chatId: string }} address
 */
export async function downloadConversationChat(address) {
    const { fileName, text } = await conversationData.exportChat(address);
    const { download } = await import('../utils.js');
    download(text, fileName || 'chat.jsonl', 'application/x-ndjson');
}

let hooksInstalled = false;

/**
 * Starts the module when the settings are loaded and writes what waits when the page goes away. Runs once.
 * @param {{ eventSource: { on: Function }, settingsLoaded: string, refreshOn?: string[], getModeObject: () => any }} page
 * `getModeObject` returns the mode's object in `settings.json`. `refreshOn` names the events after which the server has
 * changed conversations that the page holds (a character or a persona that was deleted, a character that was renamed),
 * so that the list is read again.
 */
export function installConversationDataHooks({ eventSource, settingsLoaded, refreshOn = [], getModeObject }) {
    if (hooksInstalled || typeof window === 'undefined') {
        return;
    }
    hooksInstalled = true;
    readModeObject = getModeObject;
    eventSource.on(settingsLoaded, () => {
        void conversationData.start();
    });
    for (const eventName of refreshOn) {
        eventSource.on(eventName, () => {
            void conversationData.refresh();
        });
    }
    conversationData.subscribe(showDataEvent);
    const flushForLeaving = () => {
        void conversationData.flush({ keepalive: true });
    };
    window.addEventListener('pagehide', flushForLeaving);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushForLeaving();
        }
    });
    window.addEventListener('beforeunload', (event) => {
        if (conversationData.hasPendingWrites()) {
            event.preventDefault();
            event.returnValue = true;
        }
    });
}
