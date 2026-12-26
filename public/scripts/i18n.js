// SillyBunny: power-user.js and secrets.js are loaded dynamically in initLocales() to keep i18n.js out of the script.js import cycle.
import { formatSettingsMacroExamples } from './sillybunny-settings-macros.js';

const storageKey = 'language';
const overrideLanguage = getStoredLanguage();
const localeFile = String(overrideLanguage || navigator.language || navigator.userLanguage || 'en').toLowerCase();
var langs;
// Don't change to let/const! It will break module loading.
var localeData;

function getStoredLanguage() {
    try {
        return localStorage.getItem(storageKey);
    } catch (error) {
        // SillyBunny: iOS WebKit can throw on localStorage before the boot UI exists.
        console.warn('Unable to read stored language override.', error);
        return null;
    }
}

function safeSetLocalStorageItem(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Ignore storage write failures in Safari Private Browsing.
    }
}

function safeGetLocalStorageItem(key) {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function safeRemoveLocalStorageItem(key) {
    try {
        localStorage.removeItem(key);
    } catch {
        // Ignore storage write failures in Safari Private Browsing.
    }
}

/**
 * Array of translations keys if they should be tracked, or null if they are not tracked.
 * @type {Set<string>|null}
 *
 * Don't change to let/const! It will break module loading. script.js suspends
 * module evaluation on a top-level await for the window load event
 * (see the top-level await in script.js), so this file's body may not have run yet when a DOM-ready
 * handler calls t`...`; a let/const binding is still in its temporal dead zone
 * then and throws, aborting the caller. `localeData` above is var for the same
 * reason.
 */
var trackMissingDynamicTranslate = null;
var localesInitialized = false;
var isObservingLocale = false;

// SillyBunny: .mes_text and .mes_reasoning hold message prose only; the reasoning header sits outside them.
var CHAT_PROSE_SELECTOR = '.mes_text, .mes_reasoning';

export const getCurrentLocale = () => localeFile;

/**
 * Adds additional localization data to the current locale file.
 * @param {string} localeId Locale ID (e.g. 'fr-fr' or 'zh-cn')
 * @param {Record<string, string>} data Localization data to add
 */
export function addLocaleData(localeId, data) {
    if (!localeData) {
        console.warn('Localization data not loaded yet. Additional data will not be added.');
        return;
    }

    if (localeId !== localeFile) {
        console.debug('Ignoring addLocaleData call for different locale', localeId);
        return;
    }

    let added = false;
    for (const [key, value] of Object.entries(data)) {
        // Overrides for default locale data are not allowed
        if (!Object.hasOwn(localeData, key)) {
            localeData[key] = value;
            added = true;
        }
    }

    if (added && localesInitialized && !isObservingLocale) {
        startLocaleObserver();
    }
}

/**
 * Starts observing the document for data-i18n elements when a translation map is loaded.
 */
function startLocaleObserver() {
    if (isObservingLocale) return;
    isObservingLocale = true;
    observer.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-i18n'],
    });
}

/**
 * An observer that will check if any new i18n elements are added to the document
 * @type {MutationObserver}
 */
const observer = new MutationObserver(mutations => {
    // SillyBunny: skip scanning entirely when no translation map is active (e.g. default en-us).
    if (!localeData || isEmptyLocaleData()) return;
    mutations.forEach(mutation => {
        // SillyBunny: message prose never carries data-i18n, and streaming rewrites it many times a second.
        if (isInsideChatProse(mutation.target)) return;
        mutation.addedNodes.forEach(node => {
            if (node.nodeType === Node.ELEMENT_NODE && node instanceof Element) {
                if (node.matches(CHAT_PROSE_SELECTOR) || isInsideChatProse(node)) return;
                if (node.hasAttribute('data-i18n')) {
                    translateElement(node);
                }
                node.querySelectorAll('[data-i18n]').forEach(element => {
                    translateElement(element);
                });
            }
        });
        if (mutation.attributeName === 'data-i18n' && mutation.target instanceof Element) {
            translateElement(mutation.target);
        }
    });
});

/**
 * @param {Node} node Mutation target
 * @returns {boolean} True when the node is message prose or sits inside it
 */
function isInsideChatProse(node) {
    return node instanceof Element && node.closest(CHAT_PROSE_SELECTOR) !== null;
}

/**
 * Translates a template string with named arguments
 *
 * Uses the template literal with all values replaced by index placeholder for translation key.
 *
 * @example
 * ```js
 * toastr.warning(t`Tag ${tagName} not found.`);
 * ```
 * Should be translated in the translation files as:
 * ```
 * Tag ${0} not found. -> Tag ${0} nicht gefunden.
 * ```
 *
 * @param {TemplateStringsArray} strings - Template strings array
 * @param  {...any} values - Values for placeholders in the template string
 * @returns {string} Translated and formatted string
 */
export function t(strings, ...values) {
    let str = strings.reduce((result, string, i) => result + string + (values[i] !== undefined ? `\${${i}}` : ''), '');
    let translatedStr = translate(str);

    // Replace indexed placeholders with actual values
    return translatedStr.replace(/\$\{(\d+)\}/g, (match, index) => values[index]);
}

/**
 * Translates a given key or text
 *
 * If the translation is based on a key, that one is used to find a possible translation in the translation file.
 * The original text still has to be provided, as that is the default value being returned if no translation is found.
 *
 * For in-code text translation on a format string, using the template literal `t` is preferred.
 *
 * @param {string} text - The text to translate
 * @param {string?} key - The key to use for translation. If not provided, text is used as the key.
 * @returns {string} - The translated text
 */
export function translate(text, key = null) {
    const translationKey = key || text;
    if (translationKey === null || translationKey === undefined) {
        console.trace('WARN: No translation key provided');
        return '';
    }
    if (trackMissingDynamicTranslate && localeData && !Object.hasOwn(localeData, translationKey)) {
        trackMissingDynamicTranslate.add(translationKey);
    }
    return localeData?.[translationKey] || text;
}

/**
 * Fetches the locale data for the given language.
 * @param {string} language Language code
 * @returns {Promise<Record<string, string>>} Locale data
 */
async function getLocaleData(language) {
    let supportedLang = findLang(language);
    if (!supportedLang) {
        return {};
    }

    const data = await fetch(`./locales/${language}.json`).then(response => {
        console.log(`Loading locale data from ./locales/${language}.json`);
        if (!response.ok) {
            return {};
        }
        return response.json();
    });

    return data;
}

/**
 * Gets a language object for the given language code.
 * @param {string} language Language code
 */
function findLang(language) {
    const supportedLang = langs.find(x => x.lang === language);

    const isEn = language.startsWith('en'); // includes 'en', and more specific locales like 'en-us', 'en-au', etc
    if (!supportedLang && !isEn) {
        console.warn(`Unsupported language: ${language}`);
    }
    return supportedLang;
}

/**
 * Translates a given element based on its data-i18n attribute.
 * @param {Element} element The element to translate
 */
function translateElement(element) {
    // SillyBunny: an attribute can be removed before its queued mutation is delivered.
    const translationKeys = element.getAttribute('data-i18n');
    if (translationKeys === null) return;
    // SillyBunny: with no translation map (default English) no key can resolve, so skip parsing them.
    if (localeData && !isEmptyLocaleData()) {
        translateElementKeys(element, translationKeys);
    }
    // SillyBunny: restore code styling after translation writes subtitle text.
    formatSettingsMacroExamples(element);
}

/**
 * @returns {boolean} True when the loaded locale map holds no entries
 */
function isEmptyLocaleData() {
    for (const key in localeData) {
        if (Object.hasOwn(localeData, key)) return false;
    }
    return true;
}

/**
 * @param {Element} element The element to translate
 * @param {string} translationKeys Value of its data-i18n attribute
 */
function translateElementKeys(element, translationKeys) {
    const keys = translationKeys.split(';'); // Multi-key entries are ; delimited
    for (const key of keys) {
        const attributeMatch = key.match(/\[(\S+)\](.+)/); // [attribute]key
        if (attributeMatch) { // attribute-tagged key
            const localizedValue = localeData?.[attributeMatch[2]];
            if (localizedValue || localizedValue === '') {
                // SillyBunny: avoid re-firing shell observers for unchanged translations.
                if (element.getAttribute(attributeMatch[1]) !== localizedValue) element.setAttribute(attributeMatch[1], localizedValue);
            }
        } else { // No attribute tag, treat as 'text'
            const localizedValue = localeData?.[key];
            if (localizedValue || localizedValue === '') {
                if (element.textContent !== localizedValue) element.textContent = localizedValue;
            }
        }
    }
}

/**
 * Checks if the given locale is supported and not English.
 * @param {string} [locale=null] The locale to check (defaults to the current locale)
 * @returns {boolean} True if the locale is not English and supported
 */
function isSupportedNonEnglish(locale = null) {
    const lang = locale || localeFile;
    return lang && lang != 'en' && findLang(lang);
}

async function getMissingTranslations() {
    /** @type {Array<{key: string, language: string, value: string}>} */
    const missingData = [];

    if (trackMissingDynamicTranslate) {
        missingData.push(...Array.from(trackMissingDynamicTranslate).map(key => ({ key, language: localeFile, value: key })));
    }

    // Determine locales to search for untranslated strings
    const langsToProcess = isSupportedNonEnglish() ? [findLang(localeFile)] : langs;

    for (const language of langsToProcess) {
        const localeData = await getLocaleData(language.lang);
        $(document).find('[data-i18n]').each(function () {
            const keys = $(this).data('i18n').split(';'); // Multi-key entries are ; delimited
            for (const key of keys) {
                const attributeMatch = key.match(/\[(\S+)\](.+)/); // [attribute]key
                if (attributeMatch) { // attribute-tagged key
                    const localizedValue = localeData?.[attributeMatch[2]];
                    if (!localizedValue) {
                        missingData.push({ key, language: language.lang, value: String($(this).attr(attributeMatch[1])) });
                    }
                } else { // No attribute tag, treat as 'text'
                    const localizedValue = localeData?.[key];
                    if (!localizedValue) {
                        missingData.push({ key, language: language.lang, value: $(this).text().trim() });
                    }
                }
            }
        });
    }

    // Remove duplicates
    const uniqueMissingData = [];
    for (const { key, language, value } of missingData) {
        if (!uniqueMissingData.some(x => x.key === key && x.language === language && x.value === value)) {
            uniqueMissingData.push({ key, language, value });
        }
    }

    // Sort by language, then key
    uniqueMissingData.sort((a, b) => a.language.localeCompare(b.language) || a.key.localeCompare(b.key));

    // Map to { language: { key: value } }
    const missingDataMap = Object.fromEntries(uniqueMissingData.map(({ key, value }) => [key, value]));

    console.log(`Missing Translations (${uniqueMissingData.length}):`);
    console.table(uniqueMissingData);
    console.log(`Full map of missing data (${Object.keys(missingDataMap).length}):`);
    console.log(missingDataMap);

    if (trackMissingDynamicTranslate) {
        const trackMissingDynamicTranslateMap = Object.fromEntries(Array.from(trackMissingDynamicTranslate).map(key => [key, key]));
        console.log(`Dynamic translations missing (${Object.keys(trackMissingDynamicTranslateMap).length}):`);
        console.log(trackMissingDynamicTranslateMap);
    }

    toastr.success(`Found ${uniqueMissingData.length} missing translations. See browser console for details.`);
}

/**
 * Applies localization to a given root element or HTML string.
 * @param {Document|string} root The root element or HTML string to apply localization to
 * @returns {Document|string} Translated root, in the same format as the input (Document or HTML string)
 */
export function applyLocale(root = document) {
    if (!localeData || Object.keys(localeData).length === 0) {
        return root;
    }

    const $root = root instanceof Document ? $(root) : $(new DOMParser().parseFromString(root, 'text/html'));

    //find all the elements with `data-i18n` attribute
    $root.find('[data-i18n]').each(function () {
        translateElement(this);
    });

    if (root !== document) {
        return $root.get(0).body.innerHTML;
    }
}

// SillyBunny: the handler is named so addLanguagesToDropdown can bind it to a select it fills later.
async function onUiLanguageSelectChange() {
    const language = String($(this).val());

    if (language) {
        safeSetLocalStorageItem(storageKey, language);
    } else {
        safeRemoveLocalStorageItem(storageKey);
    }

    location.reload();
}

// SillyBunny: the settings split detaches #ui_language_select before the languages arrive, so the
// Data & Security tab calls this again with its container. A select that is already filled is skipped.
export function addLanguagesToDropdown(root = document) {
    if (!Array.isArray(langs)) {
        return;
    }
    const uiLanguageSelects = $(root).find('#ui_language_select, #onboarding_ui_language_select')
        .filter((_index, select) => select.dataset.sbLanguagesLoaded !== 'true');
    for (const langObj of langs) { // Set the value to the language code
        const option = document.createElement('option');
        option.value = langObj.lang; // Set the value to the language code
        option.innerText = langObj.display; // Set the display text to the language name
        uiLanguageSelects.append(option);
    }
    uiLanguageSelects.each((_index, select) => { select.dataset.sbLanguagesLoaded = 'true'; });
    uiLanguageSelects.on('change', onUiLanguageSelectChange);

    const selectedLanguage = safeGetLocalStorageItem(storageKey);
    if (selectedLanguage) {
        uiLanguageSelects.val(selectedLanguage);
    }
}

export async function initLocales() {
    // SillyBunny: power-user.js and secrets.js are part of the import cycle around script.js. A static import of them
    // puts this module into that cycle, and with it every module that imports t() and that a cycle member imports.
    // script.js has loaded both before it calls initLocales(), so these imports wait for no request.
    // SillyTavern's static import of power-user.js also made power-user.js the first module of the cycle to start,
    // which the cycle needs. A module script in index.html keeps that order.
    const [loadedLangs, { registerDebugFunction }, { updateSecretDisplay }] = await Promise.all([
        fetch('/locales/lang.json').then(response => response.json()),
        import('./power-user.js'),
        import('./secrets.js'),
    ]);
    langs = loadedLangs;
    localeData = await getLocaleData(localeFile);
    document.documentElement.lang = localeFile;
    applyLocale();
    // SillyBunny: the language change handler is bound inside addLanguagesToDropdown, per select.
    addLanguagesToDropdown();
    updateSecretDisplay();

    localesInitialized = true;
    // SillyBunny: default English has no translation map; attach the observer only when translations exist.
    if (localeData && !isEmptyLocaleData()) {
        startLocaleObserver();
    }

    if (safeGetLocalStorageItem('trackDynamicTranslate') === 'true' && isSupportedNonEnglish()) {
        trackMissingDynamicTranslate = new Set();
    }

    registerDebugFunction('getMissingTranslations', 'Get missing translations',
        'Detects missing localization data in the current locale and dumps the data into the browser console. ' +
        'If the current locale is English, searches all other locales.',
        getMissingTranslations);
    registerDebugFunction('trackDynamicTranslate', 'Track dynamic translation',
        'Toggles tracking of dynamic translations, which will be dumped into the missing translations translations too. ' +
        'This includes things translated via the t`...` function and translate(). It will only track strings translated <b>after</b> this is toggled on, '
        + 'and when they actually pop up, so refreshing the page and opening popups, etc, is needed. Will only track if the current locale is not English.',
        () => {
            const isTracking = safeGetLocalStorageItem('trackDynamicTranslate') !== 'true';
            safeSetLocalStorageItem('trackDynamicTranslate', isTracking ? 'true' : 'false');
            if (isTracking && isSupportedNonEnglish()) {
                trackMissingDynamicTranslate = new Set();
                toastr.success('Dynamic translation tracking enabled.');
            } else if (isTracking) {
                trackMissingDynamicTranslate = null;
                toastr.warning('Dynamic translation tracking enabled, but will not be tracked with locale English.');
            } else {
                trackMissingDynamicTranslate = null;
                toastr.info('Dynamic translation tracking disabled.');
            }
        });
    registerDebugFunction('applyLocale', 'Apply locale', 'Reapplies the currently selected locale to the page.', applyLocale);
}
