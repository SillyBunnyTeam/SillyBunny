import { t } from '../i18n.js';
import { openShellTarget, SHELL_TARGETS } from '../sillybunny-home/shell-targets.js';
import { openBundledExtras, openKeyboardShortcuts } from '../sillybunny-home/windows.js';

/**
 * Help targets that are Home windows and not shell tabs. `shell-targets.js` stays free of window modules, so the
 * two kinds meet here.
 */
const WINDOW_OPENERS = Object.freeze({
    shortcuts: () => openKeyboardShortcuts(),
    'bundled-extras': () => openBundledExtras(),
});

/**
 * The name of each place as the app shows it: a tab by its label in the sidebar of Backend or Customize, a window by
 * its title. Backend's Editor tab is named Prompt Editor, because Characters has an Editor tab too. Functions, so the
 * names follow the language that is active when a page opens.
 */
const PAGE_NAMES = Object.freeze({
    connections: () => t`Connections`,
    presets: () => t`Presets`,
    characters: () => t`Characters`,
    personas: () => t`Persona`,
    groups: () => t`Groups`,
    sampling: () => t`Sampling`,
    'prompt-editor': () => t`Prompt Editor`,
    formatting: () => t`Formatting`,
    'world-info': () => t`World Info`,
    agents: () => t`Agents`,
    extensions: () => t`Extensions`,
    'chat-style': () => t`Chat Style`,
    backgrounds: () => t`Backgrounds & Effects`,
    server: () => t`Server`,
    appearance: () => t`Appearance`,
    interface: () => t`Interface`,
    'data-security': () => t`Data`,
    shortcuts: () => t`Keyboard Shortcuts`,
    'bundled-extras': () => t`Bundled Extras`,
    'mode-menu': () => t`Mode Menu`,
    'ui-theme': () => t`UI Theme`,
    customize: () => t`Customize`,
});

/** Every place that a Help topic can name as its target. */
export const HELP_TARGETS = Object.freeze([...SHELL_TARGETS, ...Object.keys(WINDOW_OPENERS)]);

/**
 * @param {string} target
 * @returns {boolean}
 */
export const isHelpTarget = target => HELP_TARGETS.includes(target);

/**
 * @param {string} target One of {@link HELP_TARGETS}.
 * @returns {string} The name of the place, which the open-page button shows after "Open".
 */
export function getTargetPageName(target) {
    const name = PAGE_NAMES[target];
    if (!name) {
        throw new Error(`Unknown Help target: ${target}`);
    }
    return name();
}

/**
 * @param {string} target One of {@link HELP_TARGETS}.
 * @param {object} [openers] The functions that open a place, for a test that runs without the app.
 * @param {(target: string) => unknown} [openers.openShell]
 * @param {Record<string, () => void>} [openers.windows]
 * @returns {unknown}
 */
export function openHelpTarget(target, { openShell = openShellTarget, windows = WINDOW_OPENERS } = {}) {
    const openWindow = windows[target];
    if (openWindow) {
        return openWindow();
    }
    if (!SHELL_TARGETS.includes(target)) {
        throw new Error(`Unknown Help target: ${target}`);
    }
    return openShell(target);
}

/**
 * The topic that the next plain opening of Help shows. Nothing is stored: a reload or a second opening goes back to
 * the front page, which is what a user who never used the open-page button sees.
 * @type {string | null}
 */
let returnTopicId = null;

/** @param {string} topicId The topic whose open-page button was used. */
export function rememberHelpReturn(topicId) {
    returnTopicId = topicId;
}

/**
 * @returns {string | null} The remembered topic id. The value is cleared, so only one opening returns to it.
 */
export function takeHelpReturn() {
    const topicId = returnTopicId;
    returnTopicId = null;
    return topicId;
}
