import { t } from './i18n.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { raiseNotice, withdrawNotice } from './sillybunny-request-errors.js';

/**
 * Lists the choices for a model input whose suggestions live in a separate `<select>`.
 * The input stays the control that a model is written to, so exact, custom and bracket-tagged IDs are kept as typed.
 * The current value comes first, and a select option with the same value is not listed twice.
 * @param {HTMLInputElement} input The control that holds the model ID.
 * @param {HTMLSelectElement | null} select The control that lists the known models, or null when it is missing.
 * @returns {HTMLOptionElement[]} Current value followed by the options of the select.
 */
export function getInputOptionsFromSelect(input, select) {
    const valueOption = new Option(input.value, input.value);
    if (!(select instanceof HTMLSelectElement)) {
        return [valueOption];
    }

    return [valueOption, ...Array.from(select.options).filter(option => option.value !== input.value)];
}

/** The model of an Azure deployment comes from the deployment, so another one is what the user set. */
const SOURCES_WITHOUT_CHOICE = new Set(['azure_openai']);

/** A profile that is being applied loads the list of its source first and selects its own model after that. */
const isProfileApplying = () => document.querySelector('#connection_profile_spinner:not(.hidden)') !== null;

/**
 * Tells the user that the model they chose was replaced, because the model list of the provider no longer has it.
 * @param {object} change
 * @param {string} change.source The Chat Completion source.
 * @param {string} change.previous The model before the list was loaded.
 * @param {string} change.builtIn The model that a new install has for this source, which nobody chose.
 * @param {string} change.current The model after it.
 */
export function reportReplacedModel({ source, previous, builtIn, current }) {
    if (!previous || !current || previous === current || previous === builtIn || SOURCES_WITHOUT_CHOICE.has(source) || isProfileApplying()) {
        return;
    }
    const provider = document.querySelector('#chat_completion_source option:checked')?.textContent.trim() || source;
    raiseNotice(`replaced-model:${source}`, {
        type: 'warning',
        title: t`Your model was changed to “${current}”`,
        text: t`${provider} no longer lists “${previous}”`,
        from: { page: 'connections' },
        onclick: () => openShellTarget('connections'),
        action: { name: 'open-page', values: { page: 'connections' } },
    });
}

const presetNoticeOf = (kind, name) => `preset-save:${kind}:${name}`;

/** A preset or template that was not saved is named, because the user can read the message after another one was chosen. @param {string} name @param {string} [kind] */
export function reportUnsavedPreset(name, kind = 'openai') {
    raiseNotice(presetNoticeOf(kind, name), { type: 'error', title: t`Your preset could not be saved`, text: t`Check the server connection, then save “${name}” again`, from: { page: 'presets' } });
}

/** @param {string} name @param {string} [kind] */
export const reportSavedPreset = (name, kind = 'openai') => withdrawNotice(presetNoticeOf(kind, name));
