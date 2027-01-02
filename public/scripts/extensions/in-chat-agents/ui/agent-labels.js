import { t } from '../../../i18n.js';

export function companionLabels() {
    return {
        trigger: [['auto', t`Auto`], ['manual', t`Manual`]],
        displayMode: [
            ['card', t`Note card`],
            ['panel', t`Tracker panel only`],
            ['hidden', t`Hidden feedback note`],
        ],
        format: [['markdown', t`Markdown`], ['html', t`HTML`], ['text', t`Text`]],
        batch: t`Batch`,
        feedback: t`Feed Recent Notes`,
    };
}

export function companionSummary(config, enabled) {
    const labels = companionLabels();
    const optionLabel = key => labels[key].find(([value]) => value === config[key])?.[1] ?? config[key];
    const feedback = labels.feedback;
    const depth = config.feedback?.depth;
    return [
        enabled ? t`On` : t`Off`,
        ...['trigger', 'displayMode', 'format'].map(optionLabel),
        config.batch ? labels.batch : '',
        config.feedback?.enabled ? t`${feedback} ×${depth}` : '',
    ].filter(Boolean).join(' · ');
}

/**
 * The dialog of Delete Agent and Restore Default, which the list row menu and the editor both open.
 * @param {'delete' | 'restore-default'} actionId
 * @returns {{ heading: string, text: string, confirmLabel: string }}
 */
export function agentDestructiveActionCopy(actionId) {
    return actionId === 'delete'
        ? { heading: t`Delete Agent`, text: t`Deleting an agent turns it off everywhere and cannot be undone.`, confirmLabel: t`Delete` }
        : { heading: t`Restore Default`, text: t`The agent returns to its bundled version and keeps its connection profile and model.`, confirmLabel: t`Restore Default` };
}

/**
 * The error line of the agent editor. A refresh failure happens after the agent was saved, so it needs its own words.
 * @param {'save-failed' | 'refresh-failed'} code
 */
export function agentSaveErrorCopy(code) {
    return code === 'refresh-failed'
        ? t`The agent was saved, but the list could not be refreshed.`
        : t`The agent could not be saved.`;
}

/** What a failed action on one agent says, by the id of the action. @type {Record<string, (name: string) => string>} */
const AGENT_FAILURES = {
    open: name => t`“${name}” could not be opened`,
    on: name => t`“${name}” could not be turned on`,
    off: name => t`“${name}” could not be turned off`,
    pin: name => t`“${name}” could not be pinned`,
    unpin: name => t`“${name}” could not be unpinned`,
    duplicate: name => t`“${name}” could not be duplicated`,
    export: name => t`“${name}” could not be exported`,
    update: name => t`“${name}” could not be updated`,
    delete: name => t`“${name}” could not be deleted`,
    'restore-default': name => t`The defaults for “${name}” could not be restored`,
    'convert-companion': name => t`“${name}” could not be converted`,
    'convert-inline': name => t`“${name}” could not be converted`,
    'apply-target': name => t`“${name}” could not be run`,
    'apply-last': name => t`“${name}” could not be run`,
    'run-last': name => t`“${name}” could not be run`,
    'preview-prompt': () => t`The agent’s prompt could not be shown`,
    'preview-feedback': () => t`The agent’s prompt could not be shown`,
};

/** @param {string} action @param {string} [name] Not needed for the preview of a prompt. @returns {string} */
export const agentFailure = (action, name = '') => AGENT_FAILURES[action](name);

/** What a failed action on the selected agents says. Some of them can have changed before it. @param {string} action @returns {string} */
export function bulkAgentFailure(action) {
    switch (action) {
        case 'group': return t`Your agent group could not be saved`;
        case 'delete': return t`Not all selected agents could be deleted`;
        case 'convert-companion': return t`Not all selected agents could be converted`;
        default: return t`Not all selected agents could be changed`;
    }
}

/** @param {string} page Its title @returns {string} */
export const pageFailure = page => t`${page} could not be opened`;
