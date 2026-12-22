import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { colourOf, contrastRatio, declaredValue, displayed, paint, parseStylesheet } from '../../support/helpers/css-colour.js';
import { rootScopeOf } from '../../support/helpers/toast-theme-colours.js';

// Upstream `<small>` elements that become shell text on a settings page: on Connections, the note of an extension's provider is
// the group's description and a one-line help text is a row caption; on TTS, Fish Audio's notes are captions in the Saved Voices
// group. style.css draws every `small` in the body colour at 0.7 opacity, so each needs a rule that gives it back the ink of the
// shell text it became. This test reads that ink for every bundled theme on a group of the settings page (the card fill over the
// canvas) and holds it to the ink of the shell's own group description and row subtitle. Without the rule, the lookup falls back
// to style.css's `small`, as the cascade does.
const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themes = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort()
    .map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

const readSheet = path => parseStylesheet(readFileSync(new URL(path, import.meta.url), 'utf8'));
const UPSTREAM = readSheet('../../../public/style.css');
const SHEETS = [UPSTREAM, readSheet('../../../public/css/sillybunny-tabs.css'), readSheet('../../../public/css/sillybunny-settings.css')];

const GROUP_DESCRIPTION = '#sb-settings-page .sb-settings-mounted-shell .ds-pref-group-header > .ds-pref-group-subtitle';
const ROW_SUBTITLE = '.ds-row-subtitle';
const PROVIDER_NOTE = '#sb-settings-page .sb-connections-panel .sb-connections-provider-card #custom_provider_info';
const CAPTION_SMALL = '#sb-settings-page .sb-connections-panel .ds-row-entry__caption small';
const FISH_AUDIO_NOTE = '#sb-settings-page .fish_audio_tts_settings :is(#fish_audio_saved_voices, .ds-pref-group) > small';

function declaredOrSmall(selector, property) {
    try {
        return declaredValue(SHEETS, { selector, property });
    } catch {
        return declaredValue([UPSTREAM], { selector: 'small', property });
    }
}

/** The contrast of a text colour at an opacity on a settings group of the theme. */
function ratioOnGroup(theme, colour, opacity) {
    const root = rootScopeOf(theme);
    const group = paint(colourOf('var(--sb-card-fill)', root), displayed(colourOf('var(--sb-layer-canvas)', root)));
    const ink = colourOf(colour, root);
    return Number(contrastRatio(paint({ ...ink, alpha: ink.alpha * opacity }, group), group).toFixed(2));
}

/** The contrast of a caption `small` whose colour is its own or inherited from a row subtitle. */
function captionRatio(theme, selector, subtitle) {
    const colour = declaredOrSmall(selector, 'color');
    return ratioOnGroup(theme, colour === 'inherit' ? subtitle : colour, Number(declaredOrSmall(selector, 'opacity')));
}

describe('upstream small text that became shell text on a settings page', () => {
    test.each(themes.map(theme => [theme.name, theme]))('%s draws it like the shell\'s own descriptions and captions', (name, theme) => {
        const description = declaredValue(SHEETS, { selector: GROUP_DESCRIPTION, property: 'color' });
        const subtitle = declaredValue(SHEETS, { selector: ROW_SUBTITLE, property: 'color' });
        // The note takes the group description's colour from its class; only its opacity is the small's.
        const note = ratioOnGroup(theme, description, Number(declaredOrSmall(PROVIDER_NOTE, 'opacity')));
        const caption = captionRatio(theme, CAPTION_SMALL, subtitle);
        const fishAudio = captionRatio(theme, FISH_AUDIO_NOTE, subtitle);
        const shellCaption = ratioOnGroup(theme, subtitle, 1);

        expect({ name, note, caption, fishAudio }).toEqual({ name, note: ratioOnGroup(theme, description, 1), caption: shellCaption, fishAudio: shellCaption });
    });
});
