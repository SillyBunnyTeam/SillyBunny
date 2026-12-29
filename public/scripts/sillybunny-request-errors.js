import { MODEL_FAILURE_REASON } from './generation-commit-plan.js';
import { t } from './i18n.js';
import { extractProviderMessage } from './sillybunny-provider-message.js';

export { extractProviderMessage };

/** The kinds of failure that a status code points at. Each has one hint for what the user can do. */
export const REQUEST_ERROR_HINT_KINDS = Object.freeze({
    key: 'key',
    model: 'model',
    rate: 'rate',
    down: 'down',
});

/**
 * @param {number} status HTTP status of the failed response, or 0 when the failure was not an HTTP error.
 * @returns {string} The hint kind for this status, or an empty string when no hint fits.
 */
export function hintKindFor(status) {
    if (status === 401 || status === 403) {
        return REQUEST_ERROR_HINT_KINDS.key;
    }
    if (status === 404) {
        return REQUEST_ERROR_HINT_KINDS.model;
    }
    if (status === 429) {
        return REQUEST_ERROR_HINT_KINDS.rate;
    }
    if (status >= 500) {
        return REQUEST_ERROR_HINT_KINDS.down;
    }
    return '';
}

/**
 * @param {string} kind One of {@link REQUEST_ERROR_HINT_KINDS}.
 * @returns {string} What the user can do about this kind of failure, or an empty string for an unknown kind.
 */
export function getRequestErrorHint(kind) {
    switch (kind) {
        case REQUEST_ERROR_HINT_KINDS.key:
            return t`The provider didn’t accept your API key. Check it in Backend ▸ Connections.`;
        case REQUEST_ERROR_HINT_KINDS.model:
            return t`The provider couldn’t find the selected model or address. Check both in Backend ▸ Connections.`;
        case REQUEST_ERROR_HINT_KINDS.rate:
            return t`The provider is limiting your requests, or your credits ran out. Wait a moment and try again, or check your account with the provider.`;
        case REQUEST_ERROR_HINT_KINDS.down:
            return t`The provider couldn’t be reached or is having problems. Try again in a few minutes.`;
        default:
            return '';
    }
}

/**
 * @param {Response} response A failed response from one of the generation routes.
 * @returns {number} The status the provider answered with. The server turns a provider 401 into 400, so that the
 *   browser does not reset its Basic auth, and sends the original in a header.
 */
export function getFailureStatus(response) {
    const upstream = Number(response.headers?.get?.('X-Upstream-Status'));
    return Number.isInteger(upstream) && upstream >= 400 ? upstream : response.status;
}

/**
 * Decides what a failed request tells the user.
 * @param {object} failure
 * @param {number} [failure.status] HTTP status of the response.
 * @param {string} [failure.statusText] HTTP reason phrase. Used only when the provider said nothing.
 * @param {unknown} [failure.body] Response body as text, or parsed.
 * @param {string} [failure.message] A message the caller already extracted. Wins over the body.
 * @returns {{ message: string, hintKind: string }}
 */
export function describeRequestError({ status = 0, statusText = '', body = '', message = '' } = {}) {
    const text = String(message || '').trim() || extractProviderMessage(body) || String(statusText || '').trim();
    return {
        message: text || (status ? `${t`Unknown error`} (${status})` : t`Unknown error`),
        hintKind: hintKindFor(status),
    };
}

/**
 * Reads a response body that a caller threw as is, which is how the generation routes report a failed request.
 * @param {unknown} thrown Whatever was thrown.
 * @returns {{ status: number, body: object } | null} Null for real errors, which their own code already reported, and for bodies with nothing to say.
 */
export function getThrownResponseFailure(thrown) {
    if (!thrown || typeof thrown !== 'object' || thrown instanceof Error) {
        return null;
    }
    const { status } = /** @type {{ status?: unknown }} */ (thrown);
    const isErrorBody = Boolean(/** @type {{ error?: unknown }} */ (thrown).error);
    if (!isErrorBody && !extractProviderMessage(thrown)) {
        return null;
    }
    if (Number.isInteger(status)) {
        return { status: /** @type {number} */ (status), body: thrown };
    }
    // The server reports a network failure as a code such as ECONNREFUSED, which means the provider could not be reached.
    return { status: status ? 503 : 0, body: thrown };
}

/**
 * Builds the error to throw after a failed response was reported, so callers that show the error text later
 * (the conversation toast, extensions) get the provider's sentence instead of only a status number.
 * @param {object} failure Same shape as the argument of {@link describeRequestError}.
 * @returns {Error}
 */
export function createFailedResponseError({ status = 0, body = '' } = {}) {
    return new Error(extractProviderMessage(body) || `Got response status ${status}`);
}

/**
 * Shows a failed request as an error toast: what went wrong, and a hint for what to do when the status says so.
 * @param {object} options
 * @param {string} options.title Toast title.
 * @param {number} [options.status]
 * @param {string} [options.statusText]
 * @param {unknown} [options.body]
 * @param {string} [options.message]
 * @param {object} [options.toastOptions] Extra toastr options.
 * @param {typeof globalThis.toastr} [options.toast]
 * @returns {{ message: string, hintKind: string }} What was shown.
 */
export function showRequestError({ title, status = 0, statusText = '', body = '', message = '', toastOptions = {}, toast = globalThis.toastr }) {
    const description = describeRequestError({ status, statusText, body, message });
    if (!description.hintKind) {
        toast.error(description.message, title, toastOptions);
        return description;
    }

    const content = document.createElement('div');
    const what = document.createElement('div');
    what.textContent = description.message;
    const hint = document.createElement('div');
    hint.className = 'sb-request-error-hint';
    hint.dataset.sbRequestErrorHint = description.hintKind;
    hint.textContent = getRequestErrorHint(description.hintKind);
    content.append(what, hint);
    // escapeHtml covers the title as well as the message, so callers must pass a title that they trust.
    toast.error(content, title, { ...toastOptions, escapeHtml: false });
    return description;
}

// Notices of a state: a failure that repeats, or that can end

/** The toast of each notice and its words, by the state that it is about. @type {Map<string, { toast: any, words: string }>} */
const notices = new Map();

/**
 * Raises a notification about a state that has one entry at most, such as "this chat is not saved". A notice with the
 * same key takes the place of the earlier one, whatever its words are, and `withdrawNotice()` ends it when the state is
 * over. Every text is shown as text.
 * @param {string} key The state, and what it belongs to.
 * @param {object} notice
 * @param {'error'|'warning'|'info'|'success'} notice.type An info or success message has a button or a click action, or nothing keeps it.
 * @param {string} notice.title
 * @param {string} notice.text
 * @param {{ label: string, run: () => unknown }} [notice.button] A press on it also ends the notice.
 * @param {() => unknown} [notice.onclick] What a click on the notice does.
 * @param {boolean} [notice.staysAfterButton] A press on the button leaves the notice, for the caller to withdraw.
 * @param {boolean} [notice.critical] It stays on screen until it is dismissed or withdrawn. Only for lost work, or when the user cannot go on.
 * @param {number} [notice.timeOut]
 */
export function raiseNotice(key, { type, title, text, button, staysAfterButton = false, onclick, critical = false, timeOut }) {
    const { toastr } = globalThis;
    if (!toastr) {
        return;
    }
    const words = `${title}\u0000${text}`;
    const earlier = notices.get(key);
    if (critical && !button && earlier?.words === words && earlier.toast[0]?.closest('#toast-container')) {
        // It is on screen already. A chat that cannot be saved fails again at each message, and the banner would come and go each time.
        return;
    }
    withdrawNotice(key);
    const options = {
        ...(onclick && { onclick: () => void onclick() }),
        ...(critical ? { timeOut: 0, extendedTimeOut: 0 } : timeOut && { timeOut }),
        ...(staysAfterButton && { tapToDismiss: false }),
    };
    if (critical) {
        // It runs once the user has dismissed the notice, whose button can hold what the user wrote.
        options.onHidden = () => {
            if (notices.get(key)?.toast === toast) {
                notices.delete(key);
            }
            // The option of a call replaces the global one, which keeps the toast container alive inside open dialogs.
            toastr.options.onHidden?.();
        };
    }
    const toast = button
        ? toastr[type](...withButton(title, text, button), { ...options, escapeHtml: false })
        : toastr[type](text, title, { ...options, escapeHtml: true });
    notices.set(key, { toast, words });
}

/** @returns {[HTMLElement, HTMLElement]} The message and the title. `escapeHtml` is off for a node, so both hold their texts as text. */
function withButton(title, text, button) {
    const heading = document.createElement('span');
    heading.textContent = title;
    const content = document.createElement('div');
    content.textContent = text;
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'menu_button';
    control.textContent = button.label;
    control.addEventListener('click', () => void button.run());
    const message = document.createElement('div');
    message.append(content, control);
    return [message, heading];
}

/** Ends the notice with this key, on screen or in the notification centre, because its state is over. */
export function withdrawNotice(key) {
    const toast = notices.get(key)?.toast;
    notices.delete(key);
    // A card that the user dismissed has no parent any more.
    if (toast?.[0]?.parentElement) {
        globalThis.toastr.clear(toast, { force: true });
    }
}

/**
 * Why a reply that the server finished alone is not in its chat. A reason that only the server knows can hold a path, so it is not
 * shown, and the server has written it to its console.
 * @param {string} [reason] Of the failed commit
 */
export function describeFailedReply(reason = '') {
    return MODEL_FAILURE_REASON.test(reason)
        ? t`The model did not return a reply`
        : t`Please check SillyBunny’s server console for details`;
}

/** How many automatic summaries of each chat have failed one after the other. @type {Map<string, number>} */
const failedSummaries = new Map();
export const summaryNoticeOf = chat => `chat-summary:${chat}`;

/**
 * Notes the end of an automatic summary. One failure is repaired by the next summary, and the memory of the chat grows old only
 * when they keep failing, so the user is told from the second one on.
 * @param {string} chat The chat file or conversation.
 * @param {string} name What the user calls it.
 * @param {boolean} worked
 */
export function noteAutomaticSummary(chat, name, worked) {
    if (worked) {
        failedSummaries.delete(chat);
        withdrawNotice(summaryNoticeOf(chat));
        return;
    }
    const count = (failedSummaries.get(chat) ?? 0) + 1;
    failedSummaries.set(chat, count);
    if (count > 1) {
        raiseNotice(summaryNoticeOf(chat), {
            type: 'warning',
            title: t`Your chat could not be summarized`,
            text: t`The last ${count} automatic summaries for “${name}” failed`,
        });
    }
}

/** The storages of this browser that refused a draft since the page loaded. @type {Set<string>} */
const refusedStorages = new Set();

/**
 * Notes whether the browser kept a draft. Nothing is lost at the moment that it does not, so the user is told once for each load
 * of the page, and the message goes when a later draft is kept.
 * @param {'local'|'session'} storage
 * @param {boolean} worked
 */
export function noteDraftWrite(storage, worked) {
    const notice = `drafts:${storage}`;
    if (worked) {
        withdrawNotice(notice);
    } else if (!refusedStorages.has(storage)) {
        refusedStorages.add(storage);
        raiseNotice(notice, {
            type: 'warning',
            title: t`Drafts could not be saved in this browser`,
            text: t`Your browser’s storage for SillyBunny is full or blocked`,
        });
    }
}

/**
 * Runs the Continue that the user pressed, and says so when the model added nothing, because the reply then stays as it was.
 * @param {{ mes: string, extra?: Record<string, any> }[]} chat The messages of the open chat, which the reply changes in place.
 * @param {() => Promise<unknown>} generate Gives a `String` for a reply that came to its end, and nothing after an error or a stop.
 */
export async function runContinue(chat, generate) {
    const read = () => JSON.stringify([chat.length, chat.at(-1)?.mes?.trimEnd(), chat.at(-1)?.extra?.reasoning]);
    const before = read();
    const reply = await generate();
    if (reply instanceof String && read() === before) {
        toastr.info(t`The model added nothing to the reply`);
    }
}

const SERVER_UPDATE_KEY = 'sb_server_updated_to';

/** Notes the version of an update that this page started, for the page that the reload brings. @param {string} version */
export function markServerUpdate(version) {
    try {
        sessionStorage.setItem(SERVER_UPDATE_KEY, version);
    } catch {
        // Without storage the update has no message.
    }
}

/** Says once that the server runs the version that the user updated to. */
export function announceServerUpdate() {
    try {
        const version = sessionStorage.getItem(SERVER_UPDATE_KEY);
        sessionStorage.removeItem(SERVER_UPDATE_KEY);
        if (version) {
            toastr.success(t`SillyBunny was updated to ${version}`);
        }
    } catch {
        // Blocked storage held no version either.
    }
}
