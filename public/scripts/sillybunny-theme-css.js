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
 * `tests/unit/settings/sillybunny-theme-reset-defaults.test.js` holds each group to its source.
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

/** libadwaita's standalone Destructive Red on each tone (`--color-danger` in `sillybunny-theme.css`). */
const DESTRUCTIVE_RED = Object.freeze({ dark: [255, 147, 140], light: [195, 0, 0] });
/** The share of the body colour in `--sb-card-fill` on the dark tone; on the light tone the card fill is the opaque View. */
const CARD_FILL_BODY_SHARE = 0.08;
/** The share of the body colour that `--sb-layer-popover-source` mixes into the blur tint on the dark tone. */
const POPOVER_BODY_SHARE = 0.082;
/** The share of the body colour that the header bar (dark tone) and the bottom bar of a dialog (`--sb-sidebar-bg`) mix into the blur tint. */
const BAR_BODY_SHARE = Object.freeze({ dark: 0.05, light: 0.07 });
/** `--sb-destructive-button-bg` and `--sb-destructive-button-hover-bg`: the share of Destructive Red over the surface under the button. */
const DESTRUCTIVE_BUTTON_FILLS = Object.freeze([0.15, 0.2]);
/** libadwaita's `list.nested`: half the card shade, the ink `#000006` at 36% on the dark tone and 7% on the light tone. */
const NESTED_LIST_SHADE = Object.freeze({ dark: 0.18, light: 0.035 });
const SHADE_INK = [0, 0, 6];

const paintOver = (top, alpha, under) => [0, 1, 2].map(index => top[index] * alpha + under[index] * (1 - alpha));

/** A layer as `color-mix(in srgb, first, second share)` gives it, weighted by alpha, then made opaque as the layers are. */
function layerMix(first, second, share) {
    const firstWeight = (1 - share) * (first[3] ?? 1);
    const secondWeight = share * (second[3] ?? 1);
    return [0, 1, 2].map(index => (first[index] * firstWeight + second[index] * secondWeight) / (firstWeight + secondWeight));
}

/**
 * The fills that a row's text sits on, from the layers of `sillybunny-theme.css`: a group's card fill on the View (pages and
 * editors) and on the Window (dialogs); the Popover, under a menu item; on the light tone, the blur tint, under the item of a menu
 * drawn as a sheet; and, in an expander row on each of the group's rows, the nested shade, a boxed list inside it and the nested
 * shade again.
 */
function rowFillsOf(body, blur, chat, tone) {
    const view = chat.slice(0, 3);
    const card = under => (tone === 'light' ? view : paintOver(body, CARD_FILL_BODY_SHARE * (body[3] ?? 1), under));
    const shade = under => paintOver(SHADE_INK, NESTED_LIST_SHADE[tone], under);
    const popover = tone === 'light' ? view : layerMix(blur, body, POPOVER_BODY_SHARE);
    const sheets = tone === 'light' ? [blur.slice(0, 3)] : [];
    const rows = [view, blur.slice(0, 3)].map(card);
    return [popover, ...sheets, ...rows.flatMap(row => [row, shade(row), shade(card(shade(row)))])];
}

/**
 * The tints that a destructive button's text sits on, at rest and hovered: over the surfaces of a dialog (the Alert, the Window,
 * a header bar and a bottom bar), and over the page, the groups and the nested rows that hold upstream's red buttons.
 */
function destructiveButtonFillsOf(body, blur, chat, tone) {
    const headerbar = tone === 'light' ? chat.slice(0, 3) : layerMix(blur, body, BAR_BODY_SHARE.dark);
    const surfaces = [...rowFillsOf(body, blur, chat, tone), chat.slice(0, 3), blur.slice(0, 3), headerbar, layerMix(blur, body, BAR_BODY_SHARE[tone])];
    return surfaces.flatMap(surface => DESTRUCTIVE_BUTTON_FILLS.map(share => paintOver(DESTRUCTIVE_RED[tone], share, surface.map(Math.round))));
}

/**
 * The share of white (dark tone) or black (light tone) that a text in Destructive Red mixes in, as a CSS percentage: 0% where
 * the red reaches 4.5:1 on every fill that the theme's tints make, else the smallest share that does, and where no share does
 * (tints of mixed tones), the share whose lowest contrast is highest, so the text never reads worse than the red itself.
 * Mixing toward white or black keeps the hue, where a mix toward a coloured body colour would not.
 * @param {(body: number[], blur: number[], chat: number[], tone: 'light'|'dark') => number[][]} fillsOf The fills under the text.
 */
function getDestructiveInkShare(fillsOf, mainTextColor, blurTintColor, chatTintColor) {
    const body = channelsOf(mainTextColor);
    const blur = channelsOf(blurTintColor);
    const chat = channelsOf(chatTintColor);
    const tone = computeSurfaceTone(blurTintColor)?.tone;
    if (!body?.length || !blur?.length || !chat?.length || !tone) {
        return null;
    }

    // The page paints whole channels, so the check uses them too: a share that holds only before rounding would not.
    const round = channels => channels.map(Math.round);
    const fills = fillsOf(body, blur, chat, tone).map(round);
    const target = tone === 'light' ? [0, 0, 0] : [255, 255, 255];
    let best = { percent: 0, lowest: -1 };
    for (let percent = 0; percent <= 100; percent++) {
        const ink = round(mixChannels(target, DESTRUCTIVE_RED[tone], percent / 100));
        const lowest = Math.min(...fills.map(fill => contrastOf(ink, fill)));
        if (lowest >= PLACEHOLDER_CONTRAST) {
            return `${percent}%`;
        }
        if (lowest > best.lowest) {
            best = { percent, lowest };
        }
    }
    return `${best.percent}%`;
}

/**
 * The share that `--sb-color-danger-text` mixes: destructive text on a row's own fill.
 * @param {string} mainTextColor Body colour of the theme, as `rgba(r, g, b, a)`.
 * @param {string} blurTintColor Blur tint of the theme.
 * @param {string} chatTintColor Chat tint of the theme.
 * @returns {string|null} The share such as `10%`, or null when a colour is not readable.
 */
export function getDestructiveTextShare(mainTextColor, blurTintColor, chatTintColor) {
    return getDestructiveInkShare(rowFillsOf, mainTextColor, blurTintColor, chatTintColor);
}

/**
 * The share that `--sb-destructive-button-text` mixes: the label of a destructive button on its own tint. The pressed fill is
 * not held to 4.5:1, because the share that needs would turn the red into pink or brown.
 * @param {string} mainTextColor Body colour of the theme, as `rgba(r, g, b, a)`.
 * @param {string} blurTintColor Blur tint of the theme.
 * @param {string} chatTintColor Chat tint of the theme.
 * @returns {string|null} The share such as `20%`, or null when a colour is not readable.
 */
export function getDestructiveButtonShare(mainTextColor, blurTintColor, chatTintColor) {
    return getDestructiveInkShare(destructiveButtonFillsOf, mainTextColor, blurTintColor, chatTintColor);
}

/**
 * The ten theme colour settings, in the order that themes apply them. `type` names the colour slot, and `selector` is
 * the colour picker that shows the setting.
 */
export const THEME_COLOR_PROPERTIES = Object.freeze([
    Object.freeze({ key: 'main_text_color', selector: '#main-text-color-picker', type: 'main' }),
    Object.freeze({ key: 'italics_text_color', selector: '#italics-color-picker', type: 'italics' }),
    Object.freeze({ key: 'underline_text_color', selector: '#underline-color-picker', type: 'underline' }),
    Object.freeze({ key: 'quote_text_color', selector: '#quote-color-picker', type: 'quote' }),
    Object.freeze({ key: 'blur_tint_color', selector: '#blur-tint-color-picker', type: 'blurTint' }),
    Object.freeze({ key: 'chat_tint_color', selector: '#chat-tint-color-picker', type: 'chatTint' }),
    Object.freeze({ key: 'user_mes_blur_tint_color', selector: '#user-mes-blur-tint-color-picker', type: 'userMesBlurTint' }),
    Object.freeze({ key: 'bot_mes_blur_tint_color', selector: '#bot-mes-blur-tint-color-picker', type: 'botMesBlurTint' }),
    Object.freeze({ key: 'shadow_color', selector: '#shadow-color-picker', type: 'shadow' }),
    Object.freeze({ key: 'border_color', selector: '#border-color-picker', type: 'border' }),
]);

export const PALETTE_PRESETS = Object.freeze({
    'forest-dusk': Object.freeze({
        label: 'Forest Dusk',
        values: Object.freeze({
            main_text_color: 'rgba(131, 179, 142, 1)',
            italics_text_color: 'rgba(131, 179, 142, 0.5)',
            underline_text_color: 'rgba(161, 209, 172, 1)',
            quote_text_color: 'rgba(114, 192, 144, 1)',
            blur_tint_color: 'rgba(55, 60, 63, 1)',
            chat_tint_color: 'rgba(45, 50, 53, 0.05)',
            user_mes_blur_tint_color: 'rgba(75, 80, 83, 0.9)',
            bot_mes_blur_tint_color: 'rgba(65, 70, 73, 0.9)',
            shadow_color: 'rgba(131, 179, 142, 0.4)',
            border_color: 'rgba(131, 179, 142, 0.3)',
            blur_strength: 8,
            shadow_width: 1,
        }),
    }),
    'forest-dawn': Object.freeze({
        label: 'Forest Dawn',
        values: Object.freeze({
            main_text_color: 'rgba(141, 161, 1, 1)',
            italics_text_color: 'rgba(141, 161, 1, 0.6)',
            underline_text_color: 'rgba(245, 125, 38, 1)',
            quote_text_color: 'rgba(53, 167, 124, 1)',
            blur_tint_color: 'rgba(253, 246, 227, 1)',
            chat_tint_color: 'rgba(244, 240, 217, 0.05)',
            user_mes_blur_tint_color: 'rgba(233, 227, 206, 0.9)',
            bot_mes_blur_tint_color: 'rgba(244, 240, 217, 0.9)',
            shadow_color: 'rgba(141, 161, 1, 0.3)',
            border_color: 'rgba(141, 161, 1, 0.25)',
            blur_strength: 8,
            shadow_width: 1,
        }),
    }),
    'rose-glow': Object.freeze({
        label: 'Rose Glow',
        values: Object.freeze({
            main_text_color: 'rgba(235, 188, 186, 1)',
            italics_text_color: 'rgba(235, 188, 186, 0.5)',
            underline_text_color: 'rgba(246, 193, 119, 1)',
            quote_text_color: 'rgba(156, 207, 216, 1)',
            blur_tint_color: 'rgba(25, 23, 36, 1)',
            chat_tint_color: 'rgba(20, 18, 30, 0.05)',
            user_mes_blur_tint_color: 'rgba(38, 35, 53, 0.9)',
            bot_mes_blur_tint_color: 'rgba(33, 32, 46, 0.9)',
            shadow_color: 'rgba(235, 188, 186, 0.4)',
            border_color: 'rgba(235, 188, 186, 0.3)',
            blur_strength: 8,
            shadow_width: 1,
        }),
    }),
});

/**
 * The accent presets: each is `[quote colour, underline colour]`. The preset whose quote colour is the current
 * accent shows as pressed.
 */
export const ACCENT_PRESET_COLORS = Object.freeze({
    blue: Object.freeze(['rgba(53, 132, 228, 1)', 'rgba(129, 208, 255, 1)']),
    cyan: Object.freeze(['rgba(6, 182, 212, 1)', 'rgba(34, 211, 238, 1)']),
    green: Object.freeze(['rgba(16, 185, 129, 1)', 'rgba(52, 211, 153, 1)']),
    yellow: Object.freeze(['rgba(245, 158, 11, 1)', 'rgba(251, 191, 36, 1)']),
    orange: Object.freeze(['rgba(255, 191, 0, 1)', 'rgba(255, 191, 0, 1)']),
    red: Object.freeze(['rgba(239, 68, 68, 1)', 'rgba(248, 113, 113, 1)']),
    pink: Object.freeze(['rgba(236, 72, 153, 1)', 'rgba(244, 114, 182, 1)']),
    purple: Object.freeze(['rgba(168, 85, 247, 1)', 'rgba(192, 132, 252, 1)']),
    gray: Object.freeze(['rgba(107, 114, 128, 1)', 'rgba(156, 163, 175, 1)']),
});

export const ACCENT_PROFILE_SEED_VERSION = 2;
const MAX_ACCENT_PROFILE_NAME_LENGTH = 40;
const ACCENT_PROFILE_SEEDS = Object.freeze([
    { name: 'Warm Signal', quote_text_color: 'rgba(201, 198, 168, 1)', underline_text_color: 'rgba(166, 164, 147, 1)' },
    { name: 'Story Moss', quote_text_color: 'rgba(114, 192, 144, 1)', underline_text_color: 'rgba(161, 209, 172, 1)' },
    { name: 'Forest Dawn', quote_text_color: 'rgba(53, 167, 124, 1)', underline_text_color: 'rgba(245, 125, 38, 1)' },
    { name: 'Rose Glow', quote_text_color: 'rgba(156, 207, 216, 1)', underline_text_color: 'rgba(246, 193, 119, 1)' },
    { name: 'Moonlit Rose', quote_text_color: 'rgba(244, 114, 182, 1)', underline_text_color: 'rgba(251, 207, 232, 1)' },
    { name: 'Tidepool', quote_text_color: 'rgba(6, 182, 212, 1)', underline_text_color: 'rgba(125, 211, 252, 1)' },
    { name: 'Bluebell', quote_text_color: 'rgba(96, 165, 250, 1)', underline_text_color: 'rgba(191, 219, 254, 1)' },
    { name: 'Lavender Ink', quote_text_color: 'rgba(167, 139, 250, 1)', underline_text_color: 'rgba(196, 181, 253, 1)' },
    { name: 'Foxglove', quote_text_color: 'rgba(217, 70, 239, 1)', underline_text_color: 'rgba(249, 168, 212, 1)' },
    { name: 'Copper Sage', quote_text_color: 'rgba(217, 119, 6, 1)', underline_text_color: 'rgba(132, 204, 22, 1)' },
    { name: 'Ember', quote_text_color: 'rgba(239, 68, 68, 1)', underline_text_color: 'rgba(251, 146, 60, 1)' },
    { name: 'Seafoam', quote_text_color: 'rgba(45, 212, 191, 1)', underline_text_color: 'rgba(134, 239, 172, 1)' },
    { name: 'Orchid Static', quote_text_color: 'rgba(192, 132, 252, 1)', underline_text_color: 'rgba(103, 232, 249, 1)' },
    { name: 'Graphite Glow', quote_text_color: 'rgba(107, 114, 128, 1)', underline_text_color: 'rgba(209, 213, 219, 1)' },
    { name: 'Aurora Veil', quote_text_color: 'rgba(52, 211, 153, 1)', underline_text_color: 'rgba(129, 140, 248, 1)' },
    { name: 'Solar Flare', quote_text_color: 'rgba(249, 115, 22, 1)', underline_text_color: 'rgba(250, 204, 21, 1)' },
    { name: 'Mint Glass', quote_text_color: 'rgba(110, 231, 183, 1)', underline_text_color: 'rgba(167, 243, 208, 1)' },
    { name: 'Berry Stain', quote_text_color: 'rgba(190, 24, 93, 1)', underline_text_color: 'rgba(244, 114, 182, 1)' },
    { name: 'Slate Mist', quote_text_color: 'rgba(148, 163, 184, 1)', underline_text_color: 'rgba(203, 213, 225, 1)' },
    { name: 'Desert Bloom', quote_text_color: 'rgba(234, 88, 12, 1)', underline_text_color: 'rgba(244, 114, 182, 1)' },
    { name: 'Glacier', quote_text_color: 'rgba(14, 165, 233, 1)', underline_text_color: 'rgba(186, 230, 253, 1)' },
    { name: 'Coral Reef', quote_text_color: 'rgba(251, 113, 133, 1)', underline_text_color: 'rgba(45, 212, 191, 1)' },
    { name: 'Plum Wine', quote_text_color: 'rgba(126, 34, 206, 1)', underline_text_color: 'rgba(216, 180, 254, 1)' },
    { name: 'Sage Smoke', quote_text_color: 'rgba(74, 222, 128, 1)', underline_text_color: 'rgba(163, 163, 163, 1)' },
    { name: 'Lichen', quote_text_color: 'rgba(132, 204, 22, 1)', underline_text_color: 'rgba(190, 242, 100, 1)' },
    { name: 'Harvest Gold', quote_text_color: 'rgba(202, 138, 4, 1)', underline_text_color: 'rgba(253, 224, 71, 1)' },
    { name: 'Indigo Dusk', quote_text_color: 'rgba(79, 70, 229, 1)', underline_text_color: 'rgba(165, 180, 252, 1)' },
    { name: 'Pearl', quote_text_color: 'rgba(226, 232, 240, 1)', underline_text_color: 'rgba(148, 163, 184, 1)' },
    { name: 'Mango Tango', quote_text_color: 'rgba(251, 146, 60, 1)', underline_text_color: 'rgba(253, 186, 116, 1)' },
    { name: 'Neptune', quote_text_color: 'rgba(37, 99, 235, 1)', underline_text_color: 'rgba(34, 211, 238, 1)' },
]);

/** @returns {{name: string, quote_text_color: string, underline_text_color: string}[]} A fresh copy of the bundled accent profiles. */
export function getSeedAccentProfiles() {
    return ACCENT_PROFILE_SEEDS.map(profile => ({ ...profile }));
}

function normalizeAccentProfile(profile) {
    if (!profile || typeof profile !== 'object') {
        return null;
    }

    const name = typeof profile.name === 'string'
        ? profile.name.trim().replace(/\s+/g, ' ').slice(0, MAX_ACCENT_PROFILE_NAME_LENGTH)
        : '';
    const quoteColor = typeof profile.quote_text_color === 'string' ? profile.quote_text_color.trim() : '';
    const underlineColor = typeof profile.underline_text_color === 'string' ? profile.underline_text_color.trim() : '';

    if (!name || !quoteColor || !underlineColor) {
        return null;
    }

    return {
        name,
        quote_text_color: quoteColor,
        underline_text_color: underlineColor,
    };
}

const getAccentProfileKey = profile => profile.name.toLocaleLowerCase();

/**
 * Cleans the saved accent profiles and adds the bundled ones that a settings file from before the current seed
 * version lacks. A saved profile wins over a seed of the same name in any letter case.
 * @param {{profiles: unknown, seedVersion: unknown}} saved The saved profiles and their seed version.
 * @returns {{profiles: object[], seedVersion: number, changed: boolean}} The profiles and seed version to store;
 * `changed` is true when `profiles` was not an array, an entry was dropped, a seed was added, or `seedVersion` differed
 * from `ACCENT_PROFILE_SEED_VERSION` (field normalisation on kept entries keeps `changed` false).
 */
export function normalizeAccentProfiles({ profiles, seedVersion }) {
    const sourceProfiles = Array.isArray(profiles) ? profiles : [];
    const normalizedProfiles = sourceProfiles.map(normalizeAccentProfile).filter(Boolean);
    const previousSeedVersion = Number.isInteger(seedVersion) ? seedVersion : 0;
    let changed = normalizedProfiles.length !== sourceProfiles.length || !Array.isArray(profiles);

    if (previousSeedVersion < ACCENT_PROFILE_SEED_VERSION) {
        const profileKeys = new Set(normalizedProfiles.map(getAccentProfileKey));
        for (const seedProfile of getSeedAccentProfiles()) {
            const profileKey = getAccentProfileKey(seedProfile);
            if (!profileKeys.has(profileKey)) {
                normalizedProfiles.push(seedProfile);
                profileKeys.add(profileKey);
                changed = true;
            }
        }
    }

    if (seedVersion !== ACCENT_PROFILE_SEED_VERSION) {
        changed = true;
    }

    return { profiles: normalizedProfiles, seedVersion: ACCENT_PROFILE_SEED_VERSION, changed };
}

/**
 * @param {string} presetId Key of `ACCENT_PRESET_COLORS`.
 * @param {unknown} quoteColor The current quote colour, which is the accent.
 * @returns {boolean} True when the preset's quote colour matches `quoteColor`, ignoring whitespace.
 */
export function isAccentPresetPressed(presetId, quoteColor) {
    if (!Object.hasOwn(ACCENT_PRESET_COLORS, presetId)) {
        return false;
    }

    const [presetQuote] = ACCENT_PRESET_COLORS[presetId];
    return Boolean(presetQuote) && presetQuote.replace(/\s+/g, '') === String(quoteColor ?? '').replace(/\s+/g, '');
}

function parseColorChannels(value) {
    const channels = String(value ?? '').match(/[\d.]+/g)?.map(Number);
    return Array.isArray(channels) && channels.length >= 3 ? channels : null;
}

function getRelativeLuminance(channel) {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function getRelativeLuminanceFromChannels(channels) {
    const [red, green, blue] = channels;
    return (0.2126 * getRelativeLuminance(red))
        + (0.7152 * getRelativeLuminance(green))
        + (0.0722 * getRelativeLuminance(blue));
}

function getContrastRatioFromLuminance(firstLuminance, secondLuminance) {
    const lighter = Math.max(firstLuminance, secondLuminance);
    const darker = Math.min(firstLuminance, secondLuminance);
    return (lighter + 0.05) / (darker + 0.05);
}

function mixColorChannels(firstChannels, secondChannels, firstWeight = 1) {
    const secondWeight = 1 - firstWeight;
    return [0, 1, 2].map(index => Math.round(
        (firstChannels[index] * firstWeight) + (secondChannels[index] * secondWeight),
    ));
}

function getContrastAwareInk(backgroundChannelsList) {
    const darkInkChannels = [0, 0, 0];
    const lightInkChannels = [255, 255, 255];
    const darkInkLuminance = getRelativeLuminanceFromChannels(darkInkChannels);
    const lightInkLuminance = getRelativeLuminanceFromChannels(lightInkChannels);
    const darkMinimumContrast = Math.min(...backgroundChannelsList.map(channels => (
        getContrastRatioFromLuminance(darkInkLuminance, getRelativeLuminanceFromChannels(channels))
    )));
    const lightMinimumContrast = Math.min(...backgroundChannelsList.map(channels => (
        getContrastRatioFromLuminance(lightInkLuminance, getRelativeLuminanceFromChannels(channels))
    )));

    return darkMinimumContrast >= lightMinimumContrast ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)';
}

/**
 * Picks the text colour for the primary button (on a tint of the accent) and for a solid accent fill. The accent is the
 * quote colour mixed 62/38 with the body colour.
 * @param {string} quoteColor Quote text colour.
 * @param {string} bodyColor Body text colour.
 * @returns {{onAccent: string, onSolidAccent: string}|null} Black or white for each, or null when a colour has fewer than three channels.
 */
export function computeAccentInks(quoteColor, bodyColor) {
    const quoteChannels = parseColorChannels(quoteColor);
    const bodyChannels = parseColorChannels(bodyColor);
    if (!quoteChannels || !bodyChannels) {
        return null;
    }

    const accentChannels = mixColorChannels(quoteChannels, bodyChannels, 0.62);
    return {
        onAccent: getContrastAwareInk([
            mixColorChannels(accentChannels, [255, 255, 255], 0.88),
            mixColorChannels(accentChannels, [255, 255, 255], 0.82),
        ]),
        onSolidAccent: getContrastAwareInk([accentChannels]),
    };
}

/**
 * Decides whether the page surface is light or dark from the blur tint, and gives the landing ink for it.
 * @param {string} blurTintColor Blur tint colour.
 * @returns {{tone: 'light'|'dark', strong: string, muted: string}|null} The tone and its two inks, or null when the colour has fewer than three channels.
 */
export function computeSurfaceTone(blurTintColor) {
    const blurChannels = parseColorChannels(blurTintColor);
    if (!blurChannels) {
        return null;
    }

    const isLightSurface = getRelativeLuminanceFromChannels(blurChannels) > 0.36;
    return {
        tone: isLightSurface ? 'light' : 'dark',
        strong: isLightSurface ? 'rgba(52, 31, 25, 0.96)' : 'rgba(249, 242, 236, 0.96)',
        muted: isLightSurface ? 'rgba(96, 70, 61, 0.84)' : 'rgba(228, 216, 208, 0.84)',
    };
}
