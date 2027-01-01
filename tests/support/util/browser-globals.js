export function captureBrowserGlobals() {
    const originalGlobals = {
        document: global.document,
        window: global.window,
        HTMLElement: global.HTMLElement,
        Element: global.Element,
        MutationObserver: global.MutationObserver,
        localStorage: global.localStorage,
        fetch: global.fetch,
        scheduler: global.scheduler,
        $: global.$,
    };

    return () => {
        global.document = originalGlobals.document;
        global.window = originalGlobals.window;
        global.HTMLElement = originalGlobals.HTMLElement;
        global.Element = originalGlobals.Element;
        global.MutationObserver = originalGlobals.MutationObserver;
        global.localStorage = originalGlobals.localStorage;
        global.fetch = originalGlobals.fetch;
        global.scheduler = originalGlobals.scheduler;
        global.$ = originalGlobals.$;
    };
}
