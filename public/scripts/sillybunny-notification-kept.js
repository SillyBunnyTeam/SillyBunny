/*
 * SillyBunny: the entries of the notification centre from before the last load of the page. It draws their cards, when the list opens, from
 * the words that the browser's storage kept, and does what their buttons say.
 *
 * A function cannot be stored, so an action is a name of `ACTIONS` with plain values, as the actions of a notification of GNOME's
 * applications are. The function that it names is the one that the message had before the load, and looks at its target at the press. An
 * action that is not in the table, or whose values are not what it needs, has no button.
 */

import { importOrReport } from './deferred-module.js';
import { translate } from './i18n.js';
import { SHELL_TARGETS, openExtensionSettings, openShellTarget } from './sillybunny-home/shell-targets.js';
import { notificationStore } from './sillybunny-toast-motion.js';
import { NOTIFICATION_FORM_CLASS, dismissButtonHtml } from './sillybunny-toast-form.js';
import { arrangeButtons, bindPresses, markClickable, markFirstWord } from './sillybunny-toast-notification.js';

const isText = value => typeof value === 'string';
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = names => value => names.includes(value);
const isRoleplayChat = value => isObject(value) && isText(value.file) && isObject(value.chat) && [value.chat.avatar, value.chat.group].filter(isText).length === 1;

/** The settings of the extensions that a notification opens, by their place on the Extensions page. */
const EXTENSION_SETTINGS = { expressions: '.expression_settings', vectors: '.vectors_settings' };

/**
 * @typedef {object} NoticeAction
 * @property {() => unknown} run
 * @property {() => boolean} [holds] False once the state of the notice is over.
 *
 * @typedef {object} NamedAction
 * @property {Record<string, (value: any) => boolean>} values What each value has to be. No other value reaches the action.
 * @property {(values: any, key: string) => NoticeAction|Promise<NoticeAction>} create `key` names the notice.
 */

/** @type {Record<string, NamedAction>} */
const ACTIONS = {
    'open-page': {
        values: { page: oneOf(SHELL_TARGETS) },
        create: ({ page }) => ({ run: () => openShellTarget(page) }),
    },
    'open-getting-started': {
        values: {},
        create: async () => {
            const { openFromHomeTile, openGettingStarted } = await import('./sillybunny-home/windows.js');
            return { run: () => openFromHomeTile('getting-started', openGettingStarted) };
        },
    },
    'open-extension-settings': {
        values: { extension: oneOf(Object.keys(EXTENSION_SETTINGS)) },
        create: ({ extension }) => ({ run: () => openExtensionSettings(EXTENSION_SETTINGS[extension]) }),
    },
    'show-extensions': {
        values: {},
        create: async () => ({ run: (await import('./extensions.js')).showExtensionsDetails }),
    },
    'install-webllm': {
        values: {},
        create: async () => ({ run: (await import('./extensions/shared.js')).openWebLlmInstaller }),
    },
    'show-details': {
        values: { title: isText, text: isText },
        create: ({ title, text }) => ({ run: () => showDetails(title, text) }),
    },
    /** The message says that a press takes it away, and every press does. */
    dismiss: {
        values: {},
        create: () => ({ run: () => {} }),
    },
    'open-lorebook': {
        values: { name: isText },
        create: async ({ name }) => {
            const { openWorldInfoEditor } = await import('./world-info.js');
            return { run: () => openWorldInfoEditor(name) };
        },
    },
    'allow-media': {
        values: { entity: isText },
        create: async ({ entity }) => {
            const { allowBlockedMedia } = await import('./sillybunny-blocked-media.js');
            return { run: () => allowBlockedMedia(entity) };
        },
    },
    'open-companion-panel': {
        values: { target: isRoleplayChat },
        create: async (values) => {
            const { extension_settings } = await import('./extensions.js');
            if (extension_settings.disabledExtensions.includes('in-chat-agents')) {
                // Its panel is gone with the extension, whose modules must not start here.
                const { openRoleplayChat } = await import('./server-generations.js');
                return { run: () => openRoleplayChat(values.target) };
            }
            return (await import('./extensions/in-chat-agents/companion/companion-panel.js')).createCompanionAction(values);
        },
    },
    'open-conversation': {
        values: { conversation: isText, chat: isText },
        create: async values => (await import('./sillybunny-conversation/notifications.js')).createMessageAction(values),
    },
    'open-reminder': {
        values: { conversation: isText, reminder: isText },
        create: async values => (await import('./sillybunny-conversation/notifications.js')).createReminderAction(values),
    },
    'regenerate-conversation-reply': {
        values: { item: isObject, point: isText, end: isText },
        create: async (values, key) => (await import('./sillybunny-conversation/reply-events-browser.js')).createLostReplyAction(values, key),
    },
    'regenerate-reply': {
        values: { item: isObject, target: isRoleplayChat, end: isText },
        create: async (values, key) => (await import('./server-generations.js')).createLostReplyAction(values, key),
    },
    'show-closed-edit': {
        values: { text: isText },
        create: async (values, key) => (await import('./server-generations.js')).createClosedEditAction(values, key),
    },
    'use-server-key': {
        values: { key: isText, url: isText, id: isText },
        create: async values => (await import('./sillybunny-server-keys.js')).createServerKeyAction(values),
    },
};

/** @param {string} title @param {string} text */
async function showDetails(title, text) {
    const { Popup } = await import('./popup.js');
    const heading = document.createElement('h3');
    heading.textContent = title;
    const details = document.createElement('samp');
    details.className = 'justifyLeft';
    details.style.whiteSpace = 'pre-wrap';
    details.textContent = text;
    const content = document.createElement('div');
    content.append(...(title ? [heading] : []), details);
    // Its own heading would turn the element into text.
    await Popup.show.text(null, content, { allowVerticalScrolling: true });
}

/** @param {string} text @returns {Node[]} */
const createLines = text => text.split('\n').flatMap((line, index) => (index > 0 ? [document.createElement('br'), document.createTextNode(line)] : [document.createTextNode(line)]));

/**
 * @param {import('./sillybunny-notification-storage.js').KeptAction|undefined} action
 * @returns {Record<string, any>|null} The values that the action takes, or null when this page does not know the action or cannot use them.
 */
function readValues(action) {
    const named = action && Object.hasOwn(ACTIONS, action.name) ? ACTIONS[action.name] : null;
    if (!named) {
        return null;
    }
    const checks = Object.entries(named.values);
    return checks.every(([name, check]) => check(action.values[name])) ? Object.fromEntries(checks.map(([name]) => [name, action.values[name]])) : null;
}

/**
 * @param {import('./sillybunny-notification-storage.js').KeptAction} action
 * @param {string} key Names the notice.
 * @returns {Promise<NoticeAction|null>}
 */
export async function loadAction(action, key) {
    const values = readValues(action);
    return values && ACTIONS[action.name].create(values, key);
}

/** The code of an action loads with its first press. */
async function run(action, key) {
    const loaded = await importOrReport(loadAction(action, key), 'the action of a notification');
    await loaded?.run();
}

/** @type {HTMLElement|null} */
let dismissButton = null;
function createDismissButton() {
    if (!dismissButton) {
        const holder = document.createElement('div');
        holder.innerHTML = dismissButtonHtml(translate);
        dismissButton = /** @type {HTMLElement} */ (holder.firstElementChild);
        dismissButton.className = 'toast-close-button';
    }
    return /** @type {HTMLElement} */ (dismissButton.cloneNode(true));
}

/**
 * Draws the card of an entry from before the last load of the page, with the parts that toastr gives a message.
 * @param {any} entry
 */
export function drawKeptCard(entry) {
    const { type, title, text } = { type: entry.type, ...entry.texts() };
    const { action } = entry.kept;
    const isUsable = readValues(action) !== null;
    const press = () => void run(action, entry.about);
    const card = document.createElement('div');
    card.className = `toast toast-${type} ${NOTIFICATION_FORM_CLASS}`;
    const dismiss = createDismissButton();
    dismiss.addEventListener('click', () => entry.dismiss());
    card.append(dismiss);
    if (title) {
        const heading = document.createElement('div');
        heading.className = 'toast-title';
        heading.textContent = title;
        card.append(heading);
    }
    const message = document.createElement('div');
    message.className = 'toast-message';
    const words = document.createElement('div');
    words.append(...createLines(text));
    message.append(words);
    if (isUsable && action.label) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = action.label;
        button.addEventListener('click', press);
        message.append(button);
        arrangeButtons(message);
    }
    if (text || message.childElementCount > 1) {
        card.append(message);
    }
    if (entry.from) {
        card.dataset.sbPicture = '';
    }
    markFirstWord(card);
    Object.assign(entry, { element: card, $toast: jQuery(card), options: isUsable && !action.label ? { onclick: press } : { tapToDismiss: false } });
    bindPresses(entry.$toast, {
        options: entry.options,
        endsWithButton: !action?.stays,
        isLeaving: () => entry.state !== 'listed',
        isListed: () => true,
        isKept: () => notificationStore.has(card),
        dismiss: entry.dismiss,
        closeList: notificationStore.closeView,
    });
    markClickable(card, entry.options, { listed: true });
}
