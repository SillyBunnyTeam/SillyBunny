/**
 * Two saved regex presets, the first of them selected. The Regex extension keeps its presets in the account settings
 * (`extension_settings.regex_presets`), which is the only place the app stores them, so this need is settings only.
 * See `index.js` for the shape of a need module.
 */

import { enableExtensions, extensionSettings, mergeById } from '../need-kit.js';
import { fixture as regexScripts } from './regex-scripts.js';

/** `first` and `second` are the two presets' ids and names. */
export const fixture = Object.freeze({
    first: Object.freeze({ id: 'audit-regex-preset-first', name: 'Audit Preset First' }),
    second: Object.freeze({ id: 'audit-regex-preset-second', name: 'Audit Preset Second' }),
});

const preset = (entry, isSelected, scripts) => ({ ...entry, isSelected, global: scripts.map(({ id }) => ({ id })), scoped: [], preset: [] });

export default {
    requires: ['regex-scripts'],
    settings(settings) {
        enableExtensions(settings, ['regex']);
        const extensions = extensionSettings(settings);
        extensions.regex_presets = mergeById(extensions.regex_presets, [
            preset(fixture.first, true, [regexScripts.enabled]),
            preset(fixture.second, false, [regexScripts.enabled, regexScripts.disabled]),
        ]);
    },
};
