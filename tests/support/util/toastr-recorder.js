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
 * A toastr that keeps what it shows. `live` holds the messages that nobody has taken away, oldest first, as the
 * notification centre holds them: the same error or warning again takes the place of the earlier one.
 */
export function createToastrRecorder() {
    const live = [];
    const take = (entry) => {
        entry.$toast[0].parentElement = null;
        live.splice(live.indexOf(entry), 1);
    };
    const show = type => jest.fn((message, title, options = {}) => {
        const entry = { type, title: textOf(title), text: textOf(message), message, options, $toast: [{ parentElement: {}, isConnected: true, closest: () => null }] };
        const repeated = live.find(other => other.type === type && other.title === entry.title && other.text === entry.text);
        if (repeated && (type === 'error' || type === 'warning')) {
            take(repeated);
        }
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
        /** Presses the button of an entry. */
        press: ({ message }) => message.querySelector('button').click(),
        /** What the user reads, for an assertion on all of it: `type | title | text`. */
        lines: () => live.map(({ type, title, text }) => [type, title, text].join(' | ')),
    };
}
