import { t } from './i18n.js';
import { hasNotice, raiseNotice, withdrawNotice } from './sillybunny-request-errors.js';

const UNKNOWN_EXTENSION_LOAD_ERROR = 'Unknown extension load error';

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function getErrorTargetUrl(error) {
    const target = error?.target ?? error?.currentTarget;
    const url = target?.src ?? target?.href;

    return isNonEmptyString(url) ? url.trim() : '';
}

function stringifyObjectError(error) {
    if (!error || typeof error !== 'object') {
        return '';
    }

    try {
        const seen = new WeakSet();
        const json = JSON.stringify(error, (_, value) => {
            if (typeof value === 'object' && value !== null) {
                if (seen.has(value)) {
                    return '[Circular]';
                }

                seen.add(value);
            }

            if (typeof value === 'function') {
                return `[Function ${value.name || 'anonymous'}]`;
            }

            return value;
        });

        return json && json !== '{}' ? json : '';
    } catch {
        return '';
    }
}

export function formatExtensionLoadError(error) {
    if (error instanceof Error && isNonEmptyString(error.message)) {
        return error.message.trim();
    }

    if (isNonEmptyString(error)) {
        return error.trim();
    }

    if (isNonEmptyString(error?.message)) {
        return error.message.trim();
    }

    if (error?.reason !== undefined && error.reason !== error) {
        const reason = formatExtensionLoadError(error.reason);

        if (reason !== UNKNOWN_EXTENSION_LOAD_ERROR) {
            return reason;
        }
    }

    const targetUrl = getErrorTargetUrl(error);

    if (targetUrl) {
        return `Load failed for ${targetUrl}`;
    }

    if (isNonEmptyString(error?.type)) {
        return `Load failed (${error.type.trim()})`;
    }

    const jsonError = stringifyObjectError(error);

    if (jsonError) {
        return jsonError;
    }

    const stringified = String(error ?? '').trim();

    if (stringified && stringified !== '[object Object]') {
        return stringified;
    }

    return UNKNOWN_EXTENSION_LOAD_ERROR;
}

export function createExtensionScriptLoadError(name, url, event) {
    const targetUrl = getErrorTargetUrl(event) || (isNonEmptyString(url) ? url.trim() : '');
    const extensionName = isNonEmptyString(name) ? ` for "${name.trim()}"` : '';
    const source = targetUrl ? `: ${targetUrl}` : '';
    const error = new Error(`Could not load extension script${extensionName}${source}`);

    error.cause = event;
    error.extensionName = name;
    error.extensionScriptUrl = targetUrl;

    return error;
}

const REPORTED_KEY = 'sillybunny_failed_extensions_reported';
const FAILED_NOTICE = 'failed-extensions';

/** @returns {string[]} The names that the last start reported. A stored value that is no list counts as none. */
function readReported(storage) {
    try {
        const names = JSON.parse(storage.getItem(REPORTED_KEY) || '[]');
        return Array.isArray(names) ? names : [];
    } catch {
        return [];
    }
}

/**
 * Tells the user which extensions that are switched on did not load. The same extensions are reported once, and not at each start.
 * A later activation, such as the one that follows the connection to Extras, brings a message that is still there up to date.
 * @param {string[]} names Their display names.
 * @param {() => unknown} showDetails Opens the list of extensions, which has the reasons.
 * @param {Pick<Storage, 'getItem'|'setItem'>} storage Remembers what was reported, for the account.
 */
export function reportFailedExtensions(names, showDetails, storage) {
    const reported = readReported(storage);
    if (names.length !== reported.length || names.some(name => !reported.includes(name))) {
        storage.setItem(REPORTED_KEY, JSON.stringify(names));
    }
    if (!names.length) {
        withdrawNotice(FAILED_NOTICE);
        return;
    }
    if (names.every(name => reported.includes(name)) && !hasNotice(FAILED_NOTICE)) {
        return;
    }
    raiseNotice(FAILED_NOTICE, {
        type: 'warning',
        title: names.length === 1 ? t`1 extension could not be loaded` : t`${names.length} extensions could not be loaded`,
        text: names.join(', '),
        from: { page: 'extensions' },
        button: { label: t`Show Details`, run: showDetails },
        action: { name: 'show-extensions', values: {} },
        isNews: names.some(name => !reported.includes(name)),
    });
}

/**
 * An extension that was updated or switched needs a reload, which the user can start from the message. The message stays when the
 * user decides not to leave the page yet.
 * @param {string} extensionName Its folder.
 * @param {(name: string) => string} describe Gives the title.
 */
export function raiseReloadNotice(extensionName, describe) {
    raiseNotice(`extension-reload:${extensionName}`, {
        type: 'success',
        title: describe(extensionName.replace(/^\//, '')),
        text: t`Reload the page to apply pending extension updates`,
        from: { extension: extensionName.replace(/^(?:third-party)?\/?/, 'third-party/') },
        button: { label: t`Reload`, run: async () => (await import('./sillybunny-safe-reload.js')).reloadSafely() },
        staysAfterButton: true,
        kept: false,
    });
}
