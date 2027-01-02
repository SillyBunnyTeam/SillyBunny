import { cancelStatusCheck, resultCheckStatus } from '../script.js';
import { importOrReport } from './deferred-module.js';
import { event_types, eventSource } from './events.js';
import { t } from './i18n.js';
import { fixToastrForDialogs } from './popup.js';
import { SECRET_KEYS, resolveSecretKey, secret_state } from './secrets.js';
import { guardConnection, prepareConnection } from './sillybunny-connection-state.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { SERVER_INPUTS, textgen_types } from './textgen-settings.js';

/** Marks the body of each notice, so a test or a stylesheet can find it without depending on its wording. */
export const CONNECTION_NOTICE_KINDS = Object.freeze({
    notConnected: 'not-connected',
    missingKey: 'missing-key',
    noServerKey: 'no-server-key',
});

/**
 * @param {string} kind One of {@link CONNECTION_NOTICE_KINDS}.
 * @param {string} text
 * @returns {HTMLDivElement}
 */
function createNoticeBody(kind, text) {
    const body = document.createElement('div');
    body.className = 'sb-connection-notice-body';
    body.dataset.sbConnectionNotice = kind;
    body.textContent = text;
    return body;
}

/** @type {Map<string, JQuery>} Notices on screen, by title. */
const liveNotices = new Map();

/**
 * @param {string} title
 * @returns {boolean} True while a notice with this title is still on screen.
 */
function isNoticeLive(title) {
    return Boolean(liveNotices.get(title)?.[0]?.isConnected);
}

/**
 * Shows a notice. Callers check {@link isNoticeLive} first, so that pressing Send again does not stack a copy
 * or replace a toast the user is about to press.
 * @param {HTMLElement} message
 * @param {string} title
 * @param {typeof globalThis.toastr} toast
 * @param {{ action?: import('./sillybunny-notification-storage.js').KeptAction }} [kept] What its button does after a load of the page.
 */
function showNotice(message, title, toast, kept) {
    const shown = toast.warning(message, title, {
        about: `connection-notice:${title}`,
        kept,
        timeOut: 8000,
        extendedTimeOut: 4000,
        closeButton: true,
        escapeHtml: false,
        onHidden: () => {
            liveNotices.delete(title);
            // A per-toast onHidden replaces the global one, which keeps the toast container alive inside open dialogs.
            fixToastrForDialogs();
        },
    });
    liveNotices.set(title, shown);
    return shown;
}

/**
 * Tells the user that Send did nothing because no API is connected, and offers to open Connections.
 * @param {object} [deps]
 * @param {typeof globalThis.toastr} [deps.toast]
 * @param {(target: string) => unknown} [deps.openTarget]
 */
export function notifyNotConnected({ toast = globalThis.toastr, openTarget = openShellTarget } = {}) {
    const title = t`Not connected to API!`;
    if (isNoticeLive(title)) {
        return;
    }

    const body = createNoticeBody(CONNECTION_NOTICE_KINDS.notConnected, t`Your message was not sent. Connect a model first, then send it again`);

    const showMe = document.createElement('button');
    showMe.type = 'button';
    showMe.className = 'menu_button';
    showMe.textContent = t`Show Me`;

    const message = document.createElement('div');
    message.append(body, showMe);

    const shown = showNotice(message, title, toast, { action: { name: 'open-page', values: { page: 'connections' }, label: showMe.textContent } });
    showMe.addEventListener('click', () => {
        toast.clear(shown, { force: true });
        openTarget('connections');
    }, { once: true });
}

/**
 * Answers Connect pressed with an empty key: marks the key field, moves focus into it and says what is missing.
 * The mark clears as soon as the user types, so the field does not stay red while they fix it.
 * @param {Element | null | undefined} keyInput The key field of the selected source.
 * @param {object} [deps]
 * @param {typeof globalThis.toastr} [deps.toast]
 */
export function flagMissingKey(keyInput, { toast = globalThis.toastr } = {}) {
    if (keyInput instanceof HTMLElement) {
        keyInput.setAttribute('aria-invalid', 'true');
        keyInput.addEventListener('input', () => keyInput.removeAttribute('aria-invalid'), { once: true });
        keyInput.focus();
    }

    const title = t`Missing key`;
    if (isNoticeLive(title)) {
        return;
    }
    showNotice(createNoticeBody(CONNECTION_NOTICE_KINDS.missingKey, t`Enter your API key, then press Connect`), title, toast);
}

/**
 * Tells the user that a server gets no API key. Its button works in the notification centre too, until a key is chosen.
 * @param {object} notice
 * @param {string} notice.server Address of the server
 * @param {boolean} notice.isDeleted Whether the key of the server was deleted
 * @param {string} [notice.previousKey] Label of the key that was used before. Without one there is no button.
 * @param {() => unknown} notice.onUse Uses that key with the server
 * @param {string} notice.about Names the notice
 * @param {Record<string, string>} [notice.values] What `onUse` needs after a load of the page
 * @param {object} [deps]
 * @param {typeof globalThis.toastr} [deps.toast]
 * @returns {() => void} Closes the notice
 */
export function notifyNoServerKey({ server, isDeleted, previousKey, onUse, about, values }, { toast = globalThis.toastr } = {}) {
    const message = document.createElement('div');
    message.append(createNoticeBody(CONNECTION_NOTICE_KINDS.noServerKey, isDeleted
        ? t`Choose another one in Manage API keys`
        : t`Choose one in Manage API keys`));
    if (previousKey) {
        const use = document.createElement('button');
        use.type = 'button';
        use.className = 'menu_button';
        use.textContent = t`Use “${previousKey}”`;
        use.addEventListener('click', event => {
            event.stopPropagation();
            use.disabled = true;
            void onUse();
        });
        message.append(use);
    }
    // The address is the user's own text, so it is never read as markup.
    const title = document.createElement('span');
    title.textContent = isDeleted ? t`The API key for ${server} was deleted` : t`No API key was sent to ${server}`;
    const shown = toast.warning(message, title, {
        escapeHtml: false,
        about,
        kept: { action: previousKey && { name: 'use-server-key', values, label: t`Use “${previousKey}”`, ends: true } },
        // A per-toast onHidden replaces the global one, which keeps the toast container alive inside open dialogs.
        onHidden: fixToastrForDialogs,
    });
    return () => toast.clear(shown, { force: true });
}

const SERVER_FIELDS = '[data-server-history], #custom_api_url_text, #azure_base_url';

/** @type {typeof import('./sillybunny-server-keys.js') | undefined} */
let serverKeys;

/** Loads the code that gives a server its own key. Most connections do not need it, so the start does not load it. */
async function loadServerKeys() {
    return serverKeys ??= await importOrReport(import('./sillybunny-server-keys.js'), 'the keys of the servers');
}

/** @param {string | null} key Stored key @returns {boolean} Whether its source has more than one server, because the user sets the address */
function isServerKey(key) {
    return key === SECRET_KEYS.CUSTOM || key === SECRET_KEYS.AZURE_OPENAI
        || Object.entries(textgen_types).some(([name, type]) => SERVER_INPUTS[type] && SECRET_KEYS[name] === key);
}

/**
 * Keeps the stored key of one server from another server: before each status check, and when the address of the server changes.
 * Call it once at the start of the app, before the first check.
 */
export function watchServerKeys() {
    guardConnection({
        prepare() {
            const key = resolveSecretKey();
            if (!serverKeys && (!isServerKey(key) || !secret_state[key])) return null;
            const change = serverKeys ? serverKeys.settleServerKey() : loadServerKeys().then(loaded => loaded ? loaded.settleServerKey() ?? true : false);
            return change?.catch(error => {
                toastr.error(t`Could not select this server’s API key`);
                throw error;
            }) ?? null;
        },
        cancelRunning: () => cancelStatusCheck('Canceled because the server gets another key'),
        finish(ready) {
            if (ready) serverKeys.startStatusCheck();
            else resultCheckStatus();
        },
    });
    $(document).on('input change', SERVER_FIELDS, event => {
        // A typed address is complete when the user leaves the field. Code sets the whole address at once and sends no `change`.
        if (event.type === 'change' || !event.originalEvent) void prepareConnection();
    });
    eventSource.on(event_types.MAIN_API_CHANGED, prepareConnection);
}

/**
 * Prepares the delete of a stored key, so that the server does not make a key of another server active.
 * @param {string} key Stored key
 * @param {string} [id] ID of the key to delete, the active one without it
 * @returns {Promise<string | undefined>} ID of the key to delete. Rejects when the delete would send a key to another server.
 */
export async function replaceDeletedKey(key, id) {
    return isServerKey(key) ? (await loadServerKeys()).replaceDeletedKey(key, id) : id;
}

export async function finishDeletedKey(key, id) {
    if (isServerKey(key)) (await loadServerKeys()).finishDeletedKey(key, id);
}
