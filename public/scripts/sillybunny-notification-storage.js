/*
 * SillyBunny: the entries of the notification centre in this browser's storage, so that the next load of the page has them again.
 *
 * Each entry has a key of its own, `sb-notification:<run>:<account>:<id>`, so that two tabs can write at the same moment without losing
 * anything of each other. `run` is the start of the server under which the entry was written. The entries of another start are over,
 * whoever they belong to, and go unread.
 *
 * It holds words and plain values, never markup or an address. Whatever can write to the storage of this origin can have changed them,
 * so each entry is checked as it is read, and a wrong one goes.
 */

import { isTemporaryChat } from './sillybunny-temporary-chat-state.js';

const PREFIX = 'sb-notification:';
const TYPES = ['error', 'warning', 'info', 'success'];
/** What a `MessageSource` can name. */
const SOURCES = ['avatar', 'group', 'persona', 'conversation', 'page', 'extension'];
/** The longest texts, in characters. The end of a longer title or text is left out as it is written. */
const LENGTHS = Object.freeze({ title: 1000, text: 20_000, name: 1000, about: 5000, entry: 300_000 });
/** More critical entries than this are no list of notifications. */
const MOST_CRITICAL = 100;

/**
 * @typedef {object} KeptAction What a press does after a load of the page, by a name in `sillybunny-notification-kept.js`.
 * @property {string} name
 * @property {Record<string, any>} values Checked by that module, because only it knows what the action needs.
 * @property {string} [label] The words of its button. Without them it is what a press on the entry does.
 * @property {boolean} [stays] The entry stays after a press, for the action to end.
 * @property {boolean} [ends] The action says when the state of the entry is over.
 */

/**
 * @typedef {object} KeptNotification What is left of a message after a load of the page.
 * @property {'error'|'warning'|'info'|'success'} type
 * @property {string} title
 * @property {string} text Each line of it is a line of the message.
 * @property {number} time When it happened.
 * @property {boolean} [seen] The open list has drawn it.
 * @property {boolean} [critical]
 * @property {boolean} [hasOwn] The message had something of its own, so that no other one is a repeat of it by its words.
 * @property {string} [about]
 * @property {import('./sillybunny-toast-form.js').MessageSource} [from]
 * @property {{ chat: { avatar?: string, group?: string }, file: string }} [chat] The Roleplay chat that it is about.
 * @property {KeptAction} [action]
 */

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const isName = (value, length = LENGTHS.name) => typeof value === 'string' && value !== '' && value.length <= length;

/** What the object has of `names`. */
function pickNames(value, names) {
    const found = isObject(value) ? names.filter(name => isName(value[name])) : [];
    return found.length > 0 ? Object.fromEntries(found.map(name => [name, value[name]])) : undefined;
}

function readChat(value) {
    const chat = isObject(value) && isName(value.file) ? pickNames(value.chat, ['avatar', 'group']) : undefined;
    return chat && { chat, file: value.file };
}

function readAction(value) {
    if (!isObject(value) || !isName(value.name) || !isObject(value.values)) {
        return undefined;
    }
    const { name, values, label, stays, ends } = value;
    return { name, values, ...(isName(label) && { label }), ...(stays === true && { stays }), ...(ends === true && { ends }) };
}

/** @param {string|null} stored @returns {KeptNotification|null} Null for anything that this module has not written. */
function read(stored) {
    let value;
    try {
        value = stored !== null && stored.length <= LENGTHS.entry ? JSON.parse(stored) : null;
    } catch {
        return null;
    }
    if (!isObject(value) || !TYPES.includes(value.type) || !Number.isFinite(value.time) || value.time < 0
        || typeof value.title !== 'string' || typeof value.text !== 'string' || !(value.title || value.text)
        || value.title.length > LENGTHS.title || value.text.length > LENGTHS.text) {
        return null;
    }
    const { type, title, text, time, about } = value;
    const [from, chat, action] = [pickNames(value.from, SOURCES), readChat(value.chat), readAction(value.action)];
    return {
        type,
        title,
        text,
        // The clock can have been set back since.
        time: Math.min(time, Date.now()),
        ...(value.seen === true && { seen: true }),
        ...(value.critical === true && (type === 'error' || type === 'warning') && { critical: true }),
        ...(value.hasOwn === true && { hasOwn: true }),
        ...(isName(about, LENGTHS.about) && { about }),
        ...(from && { from: /** @type {any} */ (from) }),
        ...(chat && { chat }),
        ...(action && { action }),
    };
}

/** An action whose values are too long is left out. @param {KeptNotification} notification */
function write({ title, text, about, action, ...rest }) {
    const entry = { ...rest, title: title.slice(0, LENGTHS.title), text: text.slice(0, LENGTHS.text), ...(isName(about, LENGTHS.about) && { about }) };
    const stored = JSON.stringify({ ...entry, action });
    return stored.length <= LENGTHS.entry ? stored : JSON.stringify(entry);
}

/**
 * What a load of the page needs of a message beside its words, as its call says it with the option `kept`. Nothing of a temporary chat is
 * ever saved, so while one is open only a message that says it is about something else is stored.
 * @param {{ action?: KeptAction, chat?: KeptNotification['chat'], text?: string }|false|undefined} kept False for a message that means something on this page
 *     only. `text` takes the place of the text of the message, when that offers something that ends with the page.
 * @param {import('./sillybunny-toast-form.js').MessageSource|null} from
 */
export function readKept(kept, from) {
    const isElsewhere = from !== null && ('conversation' in from || 'page' in from);
    return kept !== false && (isElsewhere || !isTemporaryChat()) && { ...kept };
}

let hasFailed = false;

/** Storage can be full or blocked. The list then lasts as long as the page, and nothing else depends on it. */
function useStorage(use, otherwise) {
    try {
        return use(globalThis.localStorage);
    } catch (error) {
        if (!hasFailed) {
            hasFailed = true;
            console.warn('[SillyBunny] This browser could not store the notifications, so they last as long as the page:', error);
        }
        return otherwise;
    }
}

const listKeys = storage => Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(key => key?.startsWith(PREFIX));

/** Takes the entries of a deleted account out of this browser. @param {string} handle */
export function forgetNotificationsOf(handle) {
    useStorage((storage) => {
        for (const key of listKeys(storage).filter(name => name.split(':')[2]?.startsWith(`${encodeURIComponent(handle)}@`))) {
            storage.removeItem(key);
        }
    }, undefined);
}

export function createNotificationStorage() {
    /** What the keys of this account and this start of the server begin with. Empty until both are known. */
    let base = '';
    let count = 0;
    /** In the order in which they are written, for the entries of one moment. */
    const createKey = () => `${base}${Date.now().toString(36)}-${String(count += 1).padStart(6, '0')}-${Math.random().toString(36).slice(2, 10)}`;

    return {
        get isOpen() {
            return base !== '';
        },
        /**
         * From now on new entries belong to this account and this start of the server.
         * @param {{ handle: string, created?: number, run: string }} page `created` tells an account from a deleted one with the same name.
         * @param {{ key?: string }[]} [records] The entries that there are. They belong to the start that they came under.
         */
        open({ handle, created, run }, records = []) {
            if (base) {
                records.forEach((record) => { record.key ??= createKey(); });
            }
            base = `${PREFIX}${encodeURIComponent(run)}:${encodeURIComponent(handle)}@${created ?? ''}:`;
        },
        /**
         * Reads the entries of this account, newest first, and takes away what is over, wrong or too much.
         * @param {number} limit For how many the list has room. Critical ones and the last of the others stay in a list that is full.
         * @returns {{ key: string, stored: string, notification: KeptNotification }[]}
         */
        load: limit => useStorage((storage) => {
            const run = base.slice(0, base.indexOf(':', PREFIX.length) + 1);
            const found = [];
            for (const key of listKeys(storage)) {
                if (key.startsWith(base)) {
                    const stored = storage.getItem(key);
                    const notification = read(stored);
                    if (notification) found.push({ key, stored, notification });
                    else storage.removeItem(key);
                } else if (!key.startsWith(run)) {
                    storage.removeItem(key);
                }
            }
            found.sort((a, b) => b.notification.time - a.notification.time || (a.key < b.key ? 1 : -1));
            const critical = found.filter(({ notification }) => notification.critical).slice(0, MOST_CRITICAL);
            const ordinary = found.filter(({ notification }) => !notification.critical).slice(0, Math.max(1, limit - critical.length));
            const kept = found.filter(entry => critical.includes(entry) || ordinary.includes(entry));
            found.filter(entry => !kept.includes(entry)).forEach(({ key }) => storage.removeItem(key));
            return kept;
        }, []),
        /**
         * Brings the copy of an entry up to date.
         * @param {{ key?: string, stored?: string }} record What the storage has of it, as far as this tab knows.
         * @param {KeptNotification|null} notification Null when the entry has no place in the storage.
         */
        save(record, notification) {
            const next = notification && write(notification);
            // An entry from before a new start of the server stays as it is, and goes with the next load of the page.
            if (next === (record.stored ?? null) || (record.key && !record.key.startsWith(base))) {
                return;
            }
            useStorage((storage) => {
                if (next === null) {
                    storage.removeItem(record.key);
                } else if (record.stored === undefined || storage.getItem(record.key) !== null) {
                    // One that was there and is not any more has been dismissed in another tab.
                    record.key ??= createKey();
                    storage.setItem(record.key, next);
                }
                record.stored = next ?? undefined;
            }, undefined);
        },
    };
}
