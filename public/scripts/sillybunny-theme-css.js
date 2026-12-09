/**
 * Merges a fresh theme snapshot over the stored theme, so saving never drops keys the
 * snapshot does not carry, such as legacy SillyTavern layout keys in bundled themes.
 * @param {object|null|undefined} stored Stored theme object, if the theme exists.
 * @param {object} snapshot Snapshot of the theme keys taken from the current settings.
 * @returns {object} Theme object to write.
 */
export function mergeThemeUpdate(stored, snapshot) {
    return { ...(stored ?? {}), ...snapshot };
}

/**
 * Normalizes Custom CSS for comparisons, so line endings and surrounding whitespace never
 * count as a change.
 * @param {unknown} css Custom CSS.
 * @returns {string} Normalized CSS.
 */
export function normalizeThemeCss(css) {
    return String(css ?? '').replace(/\r\n?/g, '\n').trim();
}

/**
 * Gets the Custom CSS a theme carries. Selecting a theme applies it only when it is a
 * string, so '' clears the Custom CSS and a missing key leaves it alone.
 * @param {object|null|undefined} theme Theme object.
 * @returns {string|null} Theme Custom CSS, or null when the theme carries none.
 */
export function getThemeCustomCss(theme) {
    return typeof theme?.custom_css === 'string' ? theme.custom_css : null;
}

/**
 * Builds an imported theme. The template's keys take the file's values, and Custom CSS
 * comes only from the file, never from the importer's current settings.
 * @param {object} parsed Parsed theme file.
 * @param {object} template Theme keys taken from the current settings.
 * @returns {object} Theme to save.
 */
export function buildImportedTheme(parsed, template) {
    const theme = { ...template };
    delete theme.custom_css;

    for (const key in parsed) {
        if (Object.hasOwn(theme, key)) {
            theme[key] = parsed[key];
        }
    }

    const customCss = getThemeCustomCss(parsed);

    if (customCss !== null) {
        theme.custom_css = customCss;
    }

    return theme;
}

/**
 * Checks whether a stored theme keeps a copy of the given Custom CSS. Blank CSS counts as
 * kept, since replacing it loses nothing.
 * @param {object[]} themes Stored themes.
 * @param {unknown} css Custom CSS.
 * @returns {boolean} Whether replacing the CSS keeps a copy of it.
 */
export function isCssStoredInThemes(themes, css) {
    const target = normalizeThemeCss(css);

    if (!target) {
        return true;
    }

    return themes.some(theme => {
        const themeCss = getThemeCustomCss(theme);
        return themeCss !== null && normalizeThemeCss(themeCss) === target;
    });
}

/**
 * Checks whether the current Custom CSS differs from the CSS a theme stores. A theme
 * without Custom CSS counts as storing none.
 * @param {object|null|undefined} theme Stored theme, if there is one.
 * @param {unknown} liveCss Current Custom CSS.
 * @returns {boolean} Whether the Custom CSS has changes the theme does not store.
 */
export function isThemeCssDirty(theme, liveCss) {
    return normalizeThemeCss(getThemeCustomCss(theme) ?? '') !== normalizeThemeCss(liveCss);
}

/**
 * Checks whether switching to a theme needs confirmation: the theme's Custom CSS would
 * replace the current Custom CSS, and no stored theme keeps a copy of the current CSS.
 * @param {object} nextTheme Theme to switch to.
 * @param {unknown} liveCss Current Custom CSS.
 * @param {object[]} themes Stored themes.
 * @returns {boolean} Whether to ask before switching.
 */
export function shouldConfirmCssReplace(nextTheme, liveCss, themes) {
    const nextCss = getThemeCustomCss(nextTheme);

    if (nextCss === null || normalizeThemeCss(nextCss) === normalizeThemeCss(liveCss)) {
        return false;
    }

    return !isCssStoredInThemes(themes, liveCss);
}

/**
 * Adds CSS below the current Custom CSS, with a blank line between them.
 * @param {unknown} css Current Custom CSS.
 * @param {string} addition CSS to add.
 * @returns {string} Combined CSS.
 */
export function appendCustomCss(css, addition) {
    const currentCss = String(css ?? '');
    return currentCss.trim() ? `${currentCss.trimEnd()}\n\n${addition}` : addition;
}

/**
 * Gets the Custom CSS to apply when an AI wand generation finishes. Append adds the result
 * below the CSS as it is now, so edits made during generation stay. Replace gives null when
 * the CSS changed during generation and is not blank, since replacing it would drop those
 * changes.
 * @param {object} options Generation state.
 * @param {string} options.mode Apply mode picked in the wand popup: 'replace' or 'append'.
 * @param {unknown} options.startCss Custom CSS when generation started.
 * @param {unknown} options.liveCss Custom CSS now.
 * @param {string} options.generatedCss CSS the AI returned.
 * @returns {string|null} CSS to apply, or null when replacing needs confirmation.
 */
export function getGeneratedCustomCss({ mode, startCss, liveCss, generatedCss }) {
    if (mode === 'append') {
        return appendCustomCss(liveCss, generatedCss);
    }

    const currentCss = normalizeThemeCss(liveCss);
    return !currentCss || currentCss === normalizeThemeCss(startCss) ? generatedCss : null;
}

/**
 * Gets the theme name to select for a saved selection of the bundled theme that was renamed to "Libadwaita Dark".
 * The old name is kept when a loaded theme still has it, which is a copy the user edited: the server removes
 * only unedited copies of the old file.
 * @param {string} selectedName Theme name in the saved settings.
 * @param {{name?: string}[]} loadedThemes The themes loaded from the user's data folder.
 * @returns {string|null} The name to select, or null when the selection stays as it is.
 */
export function getRenamedBundledThemeName(selectedName, loadedThemes) {
    if (selectedName !== 'Libadwaita' || loadedThemes.some(theme => theme?.name === 'Libadwaita')) {
        return null;
    }
    return 'Libadwaita Dark';
}

/**
 * What "Reset Theme to Default Libadwaita Dark" writes into the settings. The keys of a saved theme (the ten colors,
 * Custom CSS, the selected theme) come from `default/content/themes/Libadwaita Dark.json`, the file SillyBunny ships, and not
 * from the user's saved copy, which an Update may have changed. The effect keys, `blur_strength`, `shadow_width` and
 * `google_font` are the fresh-install values: the first four are the `defaultValue` of `THEME_EFFECT_PROPERTIES` in
 * `power-user.js`, the rest are in `default/content/settings.json` and in the `power_user` defaults there. The bundled
 * theme file's own `shadow_width` is a legacy key that no code reads, so it is not the source of that value.
 * `tests/unit/sillybunny-theme-reset-defaults.test.js` holds each group to its source.
 */
export const THEME_RESET_DEFAULTS = Object.freeze({
    theme: 'Libadwaita Dark',
    main_text_color: 'rgba(255, 255, 255, 1)',
    italics_text_color: 'rgba(170, 170, 172, 1)',
    underline_text_color: 'rgba(170, 170, 172, 1)',
    quote_text_color: 'rgba(129, 208, 255, 1)',
    blur_tint_color: 'rgba(34, 34, 38, 0.9)',
    chat_tint_color: 'rgba(29, 29, 32, 0.9)',
    user_mes_blur_tint_color: 'rgba(29, 29, 32, 0.9)',
    bot_mes_blur_tint_color: 'rgba(29, 29, 32, 0.9)',
    shadow_color: 'rgba(0, 0, 6, 0.36)',
    border_color: 'rgba(0, 0, 6, 0.5)',
    custom_css: '',
    'customCSS-bg-blur': 0,
    'customCSS-bg-opacity': 1,
    sheldBlurStrength: 0,
    sheldBackgroundColor: 'transparent',
    blur_strength: 13,
    shadow_width: 2,
    google_font: '',
});

/** The share of the body colour in `--sb-input-placeholder` that the stylesheet starts from, when a theme has the contrast without more. */
const PLACEHOLDER_BASE_BODY_SHARE = 78;
/** The weight of the body colour in the deepest layer that `sillybunny-theme.css` mixes (`--sb-layer-popover-source`), which is the surface that a placeholder sits on with the least contrast. */
const DEEPEST_LAYER_BODY_SHARE = 0.082;
const PLACEHOLDER_CONTRAST = 4.5;

const channelsOf = color => String(color ?? '').match(/[\d.]+/g)?.map(Number);
const mixChannels = (first, second, firstWeight) => [0, 1, 2].map(index => first[index] * firstWeight + second[index] * (1 - firstWeight));

function luminanceOf(channels) {
    const [red, green, blue] = channels.map(value => {
        const unit = Math.min(255, Math.max(0, value)) / 255;
        return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastOf(first, second) {
    const [lighter, darker] = [luminanceOf(first), luminanceOf(second)].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * The share of the body colour that `--sb-input-placeholder` mixes over the blur tint, as a CSS percentage: the stylesheet's
 * own 78% where that reaches 4.5:1 on every surface that the tints make, and the smallest share above it that does where it
 * does not (100% is the body colour itself). The surfaces are the two tints and each of them in the deepest layer mix, which
 * bound the layers and the entry fills that a placeholder sits on.
 * @param {string} mainTextColor Body colour of the theme, as `rgba(r, g, b, a)`.
 * @param {string} blurTintColor Blur tint of the theme.
 * @param {string} chatTintColor Chat tint of the theme.
 * @returns {string|null} The share such as `84%`, or null when a colour is not readable.
 */
export function getPlaceholderBodyShare(mainTextColor, blurTintColor, chatTintColor) {
    const body = channelsOf(mainTextColor);
    const blur = channelsOf(blurTintColor);
    const chat = channelsOf(chatTintColor);
    if (!body?.length || !blur?.length || !chat?.length) {
        return null;
    }

    const surfaces = [blur, chat].flatMap(tint => [tint.slice(0, 3), mixChannels(body, tint, DEEPEST_LAYER_BODY_SHARE)]);
    const [bodyAlpha, blurAlpha] = [body[3] ?? 1, blur[3] ?? 1];
    // `color-mix()` weights each colour by its alpha, and what the mix leaves transparent shows the surface under it.
    const painted = (surface, percent) => {
        const bodyWeight = (percent / 100) * bodyAlpha;
        const blurWeight = (1 - percent / 100) * blurAlpha;
        return [0, 1, 2].map(index => body[index] * bodyWeight + blur[index] * blurWeight + surface[index] * (1 - bodyWeight - blurWeight));
    };
    for (let percent = PLACEHOLDER_BASE_BODY_SHARE; percent < 100; percent++) {
        if (surfaces.every(surface => contrastOf(painted(surface, percent), surface) >= PLACEHOLDER_CONTRAST)) {
            return `${percent}%`;
        }
    }
    return '100%';
}
