import { t } from './i18n.js';

/**
 * Shares successful imports and in-flight requests. A new URL after failure lets
 * an explicit retry bypass the browser's cached module-load rejection.
 * @param {URL} url
 * @param {(specifier: string) => Promise<object>} importModule
 * @returns {() => Promise<object>}
 */
export function createDeferredModule(url, importModule = specifier => import(specifier)) {
    let pending;
    let failures = 0;

    return () => {
        if (!pending) {
            const specifier = new URL(url);
            if (failures) specifier.searchParams.set('sb-retry', String(failures));
            pending = Promise.resolve().then(() => importModule(specifier.href)).catch(error => {
                pending = undefined;
                failures += 1;
                throw error;
            });
        }
        return pending;
    };
}

/**
 * Runs actions that need a lazily loaded module, one run per key. An action that is activated again while its module is
 * still loading is dropped: the first activation runs once the module is there and the later ones do not queue a second run.
 * The argument of the latest activation is the one that runs, because a user who picks another target while waiting has
 * changed their mind. The key is free again as soon as the load has ended, so a failed load can be tried again, and the action
 * itself runs outside the gate, as it did when its code was already loaded.
 * @returns {<T, A>(
 *     key: string,
 *     load: () => Promise<T|undefined>,
 *     action: (loaded: T, arg: A|undefined) => unknown,
 *     options?: { arg?: A, hold?: () => (() => void)|undefined },
 * ) => Promise<unknown>}
 */
export function createLoadGate() {
    const waiting = new Map();

    /**
     * `load` resolves to undefined when the module failed to load and the failure was already reported; the action is skipped.
     * `hold` runs at once, for the activation that owns the run, and returns the function that restores the control it marked.
     * That function runs when the action has ended, when the load failed and when the action threw.
     */
    return async function run(key, load, action, { arg, hold } = {}) {
        const earlier = waiting.get(key);
        if (earlier) {
            earlier.arg = arg;
            return undefined;
        }
        const own = { arg };
        waiting.set(key, own);
        const release = hold?.();
        try {
            let loaded;
            try {
                loaded = await load();
            } finally {
                waiting.delete(key);
            }
            return loaded === undefined ? undefined : await action(loaded, own.arg);
        } finally {
            release?.();
        }
    };
}

/**
 * A controller that a lazily imported module builds from the shell's dependencies. `load()` imports the module
 * through createDeferredModule, so a failed import is retried on a new URL, and builds the controller once.
 * `current` is the controller after it has been built and null before, for code that may use it only when it is there.
 * @template T
 * @param {URL} url
 * @param {(module: any) => T} create Builds the controller from the loaded module.
 * @param {(specifier: string) => Promise<object>} [importModule]
 * @returns {{ readonly current: T|null, load: () => Promise<T> }}
 */
export function createLazyController(url, create, importModule) {
    const loadModule = createDeferredModule(url, importModule);
    let controller = null;
    let pending = null;

    return {
        get current() {
            return controller;
        },
        load() {
            pending ??= loadModule()
                .then(module => {
                    controller = create(module);
                    return controller;
                })
                .catch(error => {
                    pending = null;
                    throw error;
                });
            return pending;
        },
    };
}

/** The failures that were reported: callers that share one rejected import share its error, and it is reported once. */
const reportedImportFailures = new WeakSet();

/**
 * Says once that a lazily loaded part of the app did not arrive.
 * @param {string} label What did not load, for the console.
 * @param {unknown} error
 */
export function reportImportFailure(label, error) {
    if (error !== null && typeof error === 'object') {
        if (reportedImportFailures.has(error)) return;
        reportedImportFailures.add(error);
    }
    console.error(`[SillyBunny] Could not load ${label}:`, error);
    toastr.error(t`Check the server connection, then reload the page`, t`A part of SillyBunny could not be loaded`, { preventDuplicates: true });
}

/**
 * Awaits an `import()` that a dialog or an action needs. A failed import is logged and shown in one notification per error, and gives
 * undefined, so the caller stops, as `loadControllerOrReport()` does for a tab module in `sillybunny-tabs.js`. Pass the
 * `import('./file.js')` expression itself, so that the build still sees the literal specifier.
 * @template T
 * @param {Promise<T>} importing
 * @param {string} label What did not load, for the console.
 * @returns {Promise<T|undefined>}
 */
export function importOrReport(importing, label) {
    return Promise.resolve(importing).catch(error => {
        reportImportFailure(label, error);
        return undefined;
    });
}
