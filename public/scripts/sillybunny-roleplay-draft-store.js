/**
 * Drafts of the Roleplay composer and of an inline message edit, kept in `sessionStorage` so that a reload of the tab
 * (a killed renderer, a discarded tab, a server restart) gives them back. They never leave the browser.
 *
 * A draft is one entry for each kind and chat. The storage holds the drafts of one account, and a bounded number of entries
 * and characters: when a write would exceed a cap, the entry that was set longest ago goes first. The first change starts a
 * short delay, and the write after it takes the later changes too, so typing does not write on every key. A write that
 * would store what the storage holds already is skipped.
 */

import { noteDraftWrite } from './sillybunny-request-errors.js';

const STORAGE_KEY = 'sb_roleplay_drafts';

/** How long after the first unwritten change the store writes. */
const WRITE_DELAY_MS = 1000;

/** The most entries, and the most characters of the stored JSON. An entry that is over the second cap by itself is not kept. */
const LIMITS = Object.freeze({ entries: 24, characters: 200_000 });

const VERSION = 1;

/**
 * @typedef {object} Draft
 * @property {string} kind What the draft belongs to: `composer` or `edit`.
 * @property {string} chat The chat that it belongs to.
 * @property {string} text
 * @property {number} [mes] The id of the message of an edit.
 * @property {string} [identity] The identity of that message, which stays when its id changes.
 * @property {string} [base] The hash of the message text that the edit started from.
 */

/**
 * @param {unknown} value
 * @returns {value is Draft}
 */
function isDraft(value) {
    const draft = /** @type {Record<string, unknown>|null} */ (value);
    return Boolean(draft) && typeof draft === 'object'
        && typeof draft.kind === 'string' && typeof draft.chat === 'string' && typeof draft.text === 'string';
}

/**
 * @param {object} options
 * @param {() => string} options.account The account that the drafts belong to. Another account can log in in the same tab.
 * @param {() => Storage} [options.storage] Read on each use: the storage can be blocked, and then reading it throws.
 */
export function createDraftStore({ account, storage = () => globalThis.sessionStorage }) {
    /** Oldest first: a draft that is set again moves to the end. @type {Draft[]|null} */
    let entries = null;
    let changed = false;
    /** @type {ReturnType<typeof setTimeout>|null} */
    let timer = null;
    /** What the storage holds after the last read or write, null when it holds nothing. @type {string|null} */
    let held = null;

    function load() {
        if (entries) {
            return entries;
        }
        entries = [];
        try {
            held = storage().getItem(STORAGE_KEY);
            const stored = JSON.parse(held);
            if (stored?.v === VERSION && stored.account === account() && Array.isArray(stored.entries)) {
                entries = stored.entries.filter(entry => isDraft(entry) && entry.text.trim());
            } else if (held !== null) {
                storage().removeItem(STORAGE_KEY);
                held = null;
            }
        } catch {
            // Blocked or not JSON: the page starts with no drafts.
        }
        return entries;
    }

    const toJson = drafts => JSON.stringify({ v: VERSION, account: account(), entries: drafts });

    function serialize() {
        // An entry that cannot fit goes first, so that it does not push out the others.
        entries = load().filter(entry => toJson([entry]).length <= LIMITS.characters).slice(-LIMITS.entries);
        while (entries.length) {
            const json = toJson(entries);
            if (json.length <= LIMITS.characters) {
                return json;
            }
            entries.shift();
        }
        return null;
    }

    function write() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        if (!changed) {
            return;
        }
        const json = serialize();
        changed = false;
        if (json === held) {
            return;
        }
        try {
            if (json === null) {
                storage().removeItem(STORAGE_KEY);
            } else {
                storage().setItem(STORAGE_KEY, json);
            }
            held = json;
            noteDraftWrite('session', true);
        } catch {
            // The storage is blocked or full. The draft then lives in memory only.
            noteDraftWrite('session', false);
        }
    }

    function schedule() {
        changed = true;
        timer ??= setTimeout(write, WRITE_DELAY_MS);
    }

    /** @returns {number} */
    const find = (kind, chat) => load().findIndex(entry => entry.kind === kind && entry.chat === chat);

    /**
     * Removes a draft and writes at once: a draft that outlives a send or a save would come back after a reload.
     * @param {string} kind
     * @param {string} chat
     */
    function remove(kind, chat) {
        const index = find(kind, chat);
        if (index === -1) {
            return;
        }
        load().splice(index, 1);
        changed = true;
        write();
    }

    return {
        /** @returns {Draft[]} All drafts, in a copy that the caller can go through while it sets and removes them. */
        list: () => [...load()],

        /**
         * @param {string} kind
         * @param {string} chat
         * @returns {Draft|null}
         */
        get(kind, chat) {
            return load()[find(kind, chat)] ?? null;
        },

        /**
         * Sets the draft of a kind and chat. Text with nothing but blanks removes it.
         * @param {string} kind
         * @param {string} chat
         * @param {Omit<Draft, 'kind' | 'chat'>} fields
         */
        set(kind, chat, fields) {
            if (!fields.text.trim()) {
                remove(kind, chat);
                return;
            }
            const index = find(kind, chat);
            if (index !== -1) {
                load().splice(index, 1);
            }
            load().push({ ...fields, kind, chat });
            schedule();
        },

        remove,

        /** Writes what is waiting, for a page that is going away. */
        flush: write,
    };
}
