export function installI18nGlobals() {
    // Seed minimal localStorage so i18n module load stays quiet in Node Jest.
    if (!global.localStorage) {
        global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    }

    // i18n.js creates its MutationObserver while the module loads, and Node has none.
    if (!global.MutationObserver) {
        global.MutationObserver = class {
            observe() {}
            disconnect() {}
            takeRecords() { return []; }
        };
    }
}
