import { jest } from '@jest/globals';

/** The label of a button is no part of the text. */
function textOf(value) {
    if (typeof value?.cloneNode === 'function') {
        const copy = value.cloneNode(true);
        copy.querySelectorAll('button').forEach(node => node.remove());
        return copy.textContent;
    }
    return value === undefined || value === null ? '' : String(value.text?.() ?? value);
}

/**
 * A toastr that keeps what it shows. `live` holds the messages that nobody has taken away, oldest first. A message takes the place
 * of an earlier one with the same `about`, as in the real store. Nothing else merges, so the same words twice are there twice. The
 * real store has its own tests, and `useToastrHarness()` runs it.
 */
export function createToastrRecorder() {
    const live = [];
    const listeners = new Set();
    const take = (entry) => {
        entry.$toast[0].parentElement = null;
        live.splice(live.indexOf(entry), 1);
        listeners.forEach(listener => listener());
    };
    const show = type => jest.fn((message, title, options = {}) => {
        live.filter(earlier => options.about && earlier.options.about === options.about).forEach(take);
        const entry = { type, title: textOf(title), text: textOf(message), message, options, attributes: {}, $toast: [{ parentElement: {}, isConnected: true, closest: () => null }] };
        entry.$toast.attr = (name, value) => { entry.attributes[name] = value; };
        live.push(entry);
        return entry.$toast;
    });
    return {
        live,
        options: {},
        subscribe: jest.fn(),
        info: show('info'),
        success: show('success'),
        warning: show('warning'),
        error: show('error'),
        clear: jest.fn(($toast) => {
            const entry = live.find(other => other.$toast === $toast);
            if (entry) {
                take(entry);
            }
        }),
        remove: jest.fn(),
        /** What the notification centre's store says of these messages, for `followNotificationStore()`. */
        store: {
            /** The entries from before the last load of the page. A test puts its own here before the app starts. @type {{ entry: any }[]} */
            entries: [],
            has: element => live.some(({ $toast }) => $toast[0] === element),
            subscribe: listener => listeners.add(listener),
        },
        /** The user takes a message away, with Dismiss or Clear, or the list drops it. */
        dismiss: take,
        /** Presses the button of an entry, which ends it unless its options say that its button works in place. */
        press(entry) {
            const button = entry.message.querySelector('button');
            if (live.includes(entry) && entry.options.tapToDismiss !== false) {
                take(entry);
            }
            button.click();
        },
        /** What the user reads, for an assertion on all of it: `type | title | text`. */
        lines: () => live.map(({ type, title, text }) => [type, title, text].join(' | ')),
    };
}
