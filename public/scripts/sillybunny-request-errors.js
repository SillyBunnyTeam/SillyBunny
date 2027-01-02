import { hasHeldSaves, isAccountRefusal } from './csrf-token-refresh.js';
import { importOrReport } from './deferred-module.js';
import { MODEL_FAILURE_REASON } from './generation-commit-plan.js';
import { t } from './i18n.js';
import { extractProviderMessage, isMarkup } from './sillybunny-provider-message.js';
import { isStopError } from './util/abort-error.js';

export { extractProviderMessage };

/*
 * What a failed action tells the user: a title that says what failed, and one line that follows the cause. The browser's own words for a
 * failure ("Failed to fetch", a module address, a TypeError) mean nothing to the user, so they go to the console and never into a message.
 */

/** An error whose message is for the user: what the server or a provider answered, or a rule of the app. Every other message is technical. */
export class StatedError extends Error {
    name = 'StatedError';
}

/**
 * The error of a request that the server refused, with the server's words when its answer has any.
 * @param {number} status
 * @param {any} answer The answer: parsed, or as text when it is not JSON.
 * @returns {Error & { status: number, data: any }}
 */
export function createAnswerError(status, answer) {
    const reason = [answer?.error, answer?.message, answer].find(words => typeof words === 'string' && words.trim() && !isMarkup(words));
    return Object.assign(reason ? new StatedError(reason.trim()) : new Error(`Request failed with status ${status}`), { status, data: answer });
}

/** How browsers word a request, a module, a stylesheet or a stream that did not arrive. */
const CONNECTION_FAILURE = /^(?:TypeError: )?(?:Failed to fetch|NetworkError|Network ?error|Load failed|The network connection was lost|Error in input stream|error loading dynamically imported module|Importing a module script failed|Failed to load stylesheet|Server unreachable)/i;

/** @param {any} error @returns {boolean} Whether the server could not be reached, so that there is no answer to read. */
function isConnectionFailure(error) {
    return error?.name === 'TimeoutError' || error?.code === 'network'
        || CONNECTION_FAILURE.test(String(error?.message ?? error))
        // jQuery gives the request in place of an error.
        || (typeof error?.readyState === 'number' && error.status === 0)
        || (Boolean(error?.cause) && isConnectionFailure(error.cause));
}

/** @param {any} error @returns {string} The words for the user that an error carries, or an empty string. */
export function reasonOf(error) {
    if (error instanceof StatedError) {
        return error.message.trim();
    }
    // The generation code throws the body of a refused request: as it is, or as the text of an error.
    const body = error instanceof Error ? error.message : error;
    return typeof body === 'object' || /^\s*[{[]/.test(body) ? extractProviderMessage(body) : '';
}

/** @param {unknown} error @returns {string} One line about the cause. It is plain text. */
export function describeFailure(error) {
    return isConnectionFailure(error)
        ? t`Check the server connection, then try again`
        : reasonOf(error) || t`Please check your browser’s console for details`;
}

/**
 * Runs the step that follows a change that is saved, such as drawing its list again. The user hears that this step failed, and the
 * caller goes on, so that nobody reads it as a change that was not saved.
 * @template T
 * @param {string} title
 * @param {() => Promise<T>|T} step
 * @returns {Promise<T|undefined>}
 */
export async function runAfterSave(title, step) {
    try {
        return await step();
    } catch (error) {
        reportFailure(title, error);
        return undefined;
    }
}

/**
 * Tells the user that an action failed, and writes the error to the console. Use it for the step that the title names: a page that could
 * not be drawn again after its change was saved has not failed to save. A request that the user stopped has not failed either.
 * @param {string} title What failed, such as “Your prompt could not be saved”. Shown as text.
 * @param {unknown} error
 * @param {object} [options] More options for toastr.
 * @param {'error'|'warning'} [options.type]
 */
export function reportFailure(title, error, { type = 'error', ...options } = {}) {
    console.error(`[SillyBunny] ${title}:`, error);
    if (isStopError(error)) return;
    globalThis.toastr?.[type]?.(describeFailure(error), title, { ...options, escapeHtml: true });
}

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
            return t`The provider did not accept your API key. Check it in Backend ▸ Connections`;
        case REQUEST_ERROR_HINT_KINDS.model:
            return t`The provider could not find the selected model or address. Check both in Backend ▸ Connections`;
        case REQUEST_ERROR_HINT_KINDS.rate:
            return t`The provider is limiting your requests, or your credits ran out. Wait a moment and try again, or check your account with the provider`;
        case REQUEST_ERROR_HINT_KINDS.down:
            return t`The provider could not be reached or is having problems. Try again in a few minutes`;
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
    const message = extractProviderMessage(body);
    return message ? new StatedError(message) : new Error(`Got response status ${status}`);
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

/** What the server adds to an answer that the page asked for anyway, and the function that tells the user. */
const ANSWER_REPORTS = Object.freeze({
    'X-Chat-Recovered': 'reportRecoveredChat',
    'X-Conversations-Not-Renamed': 'reportIncompleteRename',
    'X-Conversations-Not-Deleted': 'reportKeptConversations',
});

const loadSignedOut = () => importOrReport(import('./sillybunny-signed-out.js'), 'the sign-in check');

/** Tells the user that the account of this page is not signed in. */
export function noteSignedOut() {
    void loadSignedOut().then(module => module?.showSignedOut());
}

/**
 * Notes that the server refused to save the settings or a chat because of the account of this page. One message about the account
 * stands for all of them, and the page saves them again after the sign-in.
 * @param {Response} response
 * @param {string} [what] What the save is of. The settings, unless it says something else.
 * @returns {Promise<boolean>} Whether that was the reason, so that the caller has no message of its own.
 */
export async function noteRefusedSave(response, what) {
    if (!await isAccountRefusal(response)) {
        return false;
    }
    const signedOut = await loadSignedOut();
    return Boolean(await signedOut?.holdRefusedSave({ hasNoAccount: Boolean(response.headers.get('X-Signed-Out')), what }));
}

/**
 * Tells the user what the headers of an answer say beside its body. The code that does it loads only when there is something
 * to tell, which is rare.
 * @param {Response} response
 * @param {import('./sillybunny-server-notifications.js').Subject} [subject] What the request was about. Not needed for a request whose
 *     answer can say only that the account was signed out.
 */
export function noteServerAnswer(response, subject) {
    const header = key => response?.headers?.get?.(key) ?? null;
    if (response?.status === 403 && header('X-Signed-Out') !== null) {
        noteSignedOut();
    } else if (response?.status === 403) {
        void loadSignedOut().then(module => module?.checkSignIn());
    }
    for (const [key, report] of Object.entries(ANSWER_REPORTS)) {
        if (header(key) !== null) {
            void importOrReport(import('./sillybunny-server-notifications.js'), 'the notifications of the server').then(module => module?.[report](subject));
        }
    }
}

// Notices of a state: a failure that repeats, or that can end

/**
 * @typedef {object} Notice
 * @property {any} [toast] Unset for one from before the last load of the page.
 * @property {string} words
 * @property {boolean} [holdsWork] This page alone holds what it is about.
 * @property {() => boolean} isLetGo The user has dismissed it, or the list has dropped it.
 * @property {() => void} end
 * @property {{ chat: { avatar?: string, group?: string }, file: string }} [chat] The Roleplay chat that it is about.
 * @property {() => boolean} [holds]
 */

/** @type {Map<string, Notice>} */
const notices = new Map();
/** @type {{ has: (element: Element) => boolean, entries: { entry: any }[] }|null} */
let store = null;

const isLetGo = key => notices.get(key).isLetGo();
const wordsOfNotice = (title, text) => `${title}\u0000${text}`.replace(/\s+/g, ' ');

/**
 * Lets go of a notice, and of all that its actions hold, once the user has dismissed it or the list has dropped it. The notices of the
 * last load of the page, which the list has too, are withdrawn and settled as any other.
 * @param {{ has: (element: Element) => boolean, subscribe: (listener: (change?: { hasLoaded?: boolean }) => void) => unknown, entries: { entry: any }[] }} notificationStore
 */
export function followNotificationStore(notificationStore) {
    store = notificationStore;
    adoptNotices();
    notificationStore.subscribe(({ hasLoaded = false } = {}) => {
        if (hasLoaded) {
            adoptNotices();
        }
        for (const key of [...notices.keys()].filter(isLetGo)) {
            notices.delete(key);
        }
    });
}

function adoptNotices() {
    for (const { entry } of store.entries.filter(({ entry: { isFromBefore, about } }) => isFromBefore && about && !notices.has(about))) {
        const { title, text } = entry.texts();
        const { action, chat } = entry.kept;
        notices.set(entry.about, {
            words: wordsOfNotice(title, text),
            isLetGo: () => entry.state !== 'listed',
            end: entry.dismiss,
            chat,
            holds: action?.ends ? followKeptState(action, entry.about) : undefined,
        });
    }
}

/**
 * Whether the state of a notice from before the last load of the page still holds. What can tell loads when it is asked for the first
 * time, and until then the state holds.
 * @param {import('./sillybunny-notification-storage.js').KeptAction} action
 * @param {string} key
 * @returns {() => boolean}
 */
function followKeptState(action, key) {
    let holds;
    return () => {
        if (!holds) {
            holds = () => true;
            void importOrReport(import('./sillybunny-notification-kept.js'), 'the action of a notification')
                .then(module => module?.loadAction(action, key))
                .then((loaded) => {
                    if (loaded?.holds) {
                        ({ holds } = loaded);
                        settleNotices();
                    }
                });
        }
        return holds();
    };
}

// Running work

/** What runs now. The module that shows it loads with the first work, and then reads it here, so that an answer that comes late brings nothing back. */
const runningWorks = new Map();

/**
 * Says what runs under a key now, for its row in the notification centre.
 * @param {string} key
 * @param {import('./sillybunny-running-work.js').Work|null} work Null when nothing runs.
 */
export function showRunningWork(key, work) {
    if (!work && !runningWorks.has(key)) return;
    if (work) runningWorks.set(key, work);
    else runningWorks.delete(key);
    void import('./sillybunny-running-work.js').then(({ syncWork }) => syncWork(key, runningWorks.get(key) ?? null)).catch(error => console.warn('[SillyBunny] Running work did not load:', error));
}

/** Shows work for as long as its task runs. @template T @param {string} key @param {import('./sillybunny-running-work.js').Work} work @param {() => Promise<T>} task @returns {Promise<T>} */
export async function withRunningWork(key, work, task) {
    showRunningWork(key, work);
    try {
        return await task();
    } finally {
        showRunningWork(key, null);
    }
}

// Notices

/**
 * Raises a notification about one thing, such as "this chat is not saved". The key names that thing: a notice with the same key
 * takes the place of the earlier one, whatever its words are, and two chats with the same name keep a notice each. A notice ends
 * when its caller withdraws it, when `holds()` says that its state is over, or when its chat is renamed or deleted. Every text is
 * shown as text.
 * @param {string} key What it is about, and whose. The name of a thing is not enough, because two things can share it.
 * @param {object} notice
 * @param {'error'|'warning'|'info'|'success'} notice.type An info or success message has a button or a click action, or nothing keeps it.
 * @param {string} notice.title
 * @param {string} notice.text
 * @param {import('./sillybunny-toast-form.js').MessageSource} [notice.from] Who or what it is about. The owner of `chat`, unless it says something else.
 * @param {{ label: string, run: () => unknown }} [notice.button] A press on it also ends the notice.
 * @param {() => unknown} [notice.onclick] What a click on the notice does.
 * @param {boolean} [notice.staysAfterButton] A press on the button leaves the notice, for the caller to withdraw.
 * @param {{ name: string, values: Record<string, any> }} [notice.action] What the button or the click does after a load of the page, by a name in
 *     sillybunny-notification-kept.js and plain values. Without it the notice has its words only.
 * @param {boolean} [notice.kept] Whether it is there after a load of the page. Not when it would mean nothing then, or comes back by itself.
 * @param {boolean} [notice.isNews] A notice that is there already with these words stays as it is, without a banner.
 * @param {boolean} [notice.critical] It stays on screen until it is dismissed or withdrawn. Only for work that this page alone holds, or when the user cannot go on.
 * @param {boolean} [notice.holdsWork] Whether leaving the page would lose something. A critical notice says so, unless it is told otherwise.
 * @param {number} [notice.timeOut]
 * @param {number} [notice.raisedAt] When it happened, if that is not now. Such a notice goes into the notification centre without a banner.
 * @param {Notice['chat']} [notice.chat]
 * @param {() => boolean} [notice.holds] Asked again by `settleNotices()`. An action that would no longer do what the notice says is over.
 */
export function raiseNotice(key, { type, title, text, button, staysAfterButton = false, onclick, action, kept = true, isNews = true, critical = false, holdsWork = critical, timeOut, raisedAt, chat, from = chat?.chat, holds }) {
    const { toastr } = globalThis;
    if (!toastr) {
        return;
    }
    const words = wordsOfNotice(title, text);
    const earlier = notices.get(key);
    // One that is on screen already stays, too: a chat that cannot be saved fails again at each message, and the banner would come and go each time.
    if (earlier?.words === words && (isNews ? critical && !button && earlier.toast?.[0]?.closest('#toast-container') : !earlier.isLetGo())) {
        return;
    }
    const options = {
        about: key, // The notification centre takes away the earlier message about the same thing.
        ...(from && { from }),
        ...(onclick && { onclick: () => void onclick() }),
        ...(critical ? { timeOut: 0, extendedTimeOut: 0 } : timeOut && { timeOut }),
        ...(staysAfterButton && { tapToDismiss: false }),
        ...(raisedAt !== undefined && { raisedAt }),
        kept: kept && {
            ...(chat && { chat }),
            ...(action && { action: { ...action, ...(button && { label: button.label }), ...(staysAfterButton && { stays: true }), ...(holds && { ends: true }) } }),
        },
    };
    const toast = button
        ? toastr[type](...withButton(title, text, button), { ...options, escapeHtml: false })
        : toastr[type](text, title, { ...options, escapeHtml: true });
    const isStored = Boolean(store?.has(toast?.[0]));
    notices.set(key, {
        toast,
        words,
        holdsWork,
        isLetGo: () => isStored && !store.has(toast[0]),
        // A card that the user dismissed has no parent any more.
        end: () => toast?.[0]?.parentElement && globalThis.toastr.clear(toast, { force: true }),
        chat,
        holds,
    });
}

export const hasNotice = key => notices.has(key) && !isLetGo(key);

/** Whether this page alone holds work of the user, as a notice says or because it waits for a sign-in, so that leaving would lose it. */
export const isWorkHeld = () => hasHeldSaves() || [...notices.values()].some(({ holdsWork }) => holdsWork);

/** Ends every notice that a rule picks. @param {(notice: Notice, key: string) => boolean} isOver */
export function withdrawNotices(isOver) {
    for (const [key, notice] of [...notices]) {
        if (isOver(notice, key)) {
            withdrawNotice(key);
        }
    }
}

/** Ends every notice whose state is over. Call it when something that a notice can depend on has changed. */
export const settleNotices = () => withdrawNotices(({ holds }) => holds?.() === false);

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
    const notice = notices.get(key);
    notices.delete(key);
    notice?.end();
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
 * @param {import('./sillybunny-toast-form.js').MessageSource} [from]
 */
export function noteAutomaticSummary(chat, name, worked, from) {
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
            from,
        });
    }
}

/**
 * Says that a lorebook could not be saved. The user can have opened another one by then, so the message names its own and opens it.
 * @param {string} name
 * @param {(name: string) => unknown} open
 * @param {unknown} [error] Why, when the caller knows: an entry is not at fault when the server could not be reached.
 */
export function noteUnsavedLorebook(name, open, error) {
    raiseNotice(unsavedLorebookNoticeOf(name), {
        type: 'error',
        title: t`World Info could not be saved`,
        text: isConnectionFailure(error)
            ? t`Check the server connection, then save again`
            : t`Check the entries in “${name}”, then save again`,
        from: { page: 'world-info' },
        onclick: () => open(name),
        action: { name: 'open-lorebook', values: { name } },
    });
}

export const unsavedLorebookNoticeOf = name => `world-info-save:${name}`;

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
            kept: false,
        });
    }
}

/**
 * Runs the Continue that the user pressed, and says so when the model added nothing, because the reply then stays as it was.
 * @param {{ mes: string, extra?: Record<string, any> }[]} chat The messages of the open chat, which the reply changes in place.
 * @param {() => Promise<unknown>} generate Gives a `String` for a reply that came to its end, and nothing after an error or a stop.
 */
export async function runContinue(chat, generate) {
    const read = () => JSON.stringify([chat.length, chat.at(-1)?.mes?.trimEnd(), chat.at(-1)?.extra?.reasoning || '']);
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
