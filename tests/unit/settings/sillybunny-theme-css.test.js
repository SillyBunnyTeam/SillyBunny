import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contrastRatio } from '../../support/helpers/css-colour.js';

import {
    ACCENT_PRESET_COLORS,
    ACCENT_PROFILE_SEED_VERSION,
    PALETTE_PRESETS,
    THEME_COLOR_PROPERTIES,
    appendCustomCss,
    buildImportedTheme,
    computeAccentInks,
    computeSurfaceTone,
    getDestructiveButtonShare,
    getDestructiveTextShare,
    getGeneratedCustomCss,
    getPlaceholderBodyShare,
    getSeedAccentProfiles,
    getThemeCustomCss,
    isAccentPresetPressed,
    isCssStoredInThemes,
    isThemeCssDirty,
    mergeThemeUpdate,
    normalizeAccentProfiles,
    normalizeThemeCss,
    shouldConfirmCssReplace,
} from '../../../public/scripts/sillybunny-theme-css.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function readBundledTheme(name) {
    return JSON.parse(readFileSync(path.join(repoRoot, 'default', 'content', 'themes', `${name}.json`), 'utf8'));
}

const PALETTE_SNAPSHOT_KEYS = [
    'name',
    'main_text_color',
    'italics_text_color',
    'underline_text_color',
    'quote_text_color',
    'blur_tint_color',
    'chat_tint_color',
    'user_mes_blur_tint_color',
    'bot_mes_blur_tint_color',
    'shadow_color',
    'border_color',
    'customCSS-bg-blur',
    'customCSS-bg-opacity',
    'sheldBlurStrength',
    'sheldBackgroundColor',
];

function getPaletteSnapshot(name) {
    return Object.fromEntries(PALETTE_SNAPSHOT_KEYS.map(key => [key, key === 'name' ? name : `live-${key}`]));
}

describe('mergeThemeUpdate', () => {
    test('updating a bundled theme keeps every stored key and saves the snapshot CSS', () => {
        const stored = readBundledTheme('Catppuccin Mocha');
        const merged = mergeThemeUpdate(stored, { ...getPaletteSnapshot(stored.name), custom_css: 'edited {}' });
        const storedKeys = Object.keys(stored);

        expect(merged.custom_css).toBe('edited {}');
        expect(Object.keys(merged).slice(0, storedKeys.length)).toEqual(storedKeys);
        expect(Object.keys(merged)).toEqual(expect.arrayContaining(PALETTE_SNAPSHOT_KEYS));
    });

    test('snapshot values replace the stored values they carry', () => {
        const stored = { name: 'Mine', main_text_color: 'old', chat_width: 50, custom_css: 'a {}' };
        const merged = mergeThemeUpdate(stored, { name: 'Mine', main_text_color: 'new' });

        expect(merged).toEqual({ name: 'Mine', main_text_color: 'new', chat_width: 50, custom_css: 'a {}' });
    });

    test('returns a copy of the snapshot when nothing is stored', () => {
        const snapshot = { name: 'New', main_text_color: 'c' };

        expect(mergeThemeUpdate(undefined, snapshot)).toEqual(snapshot);
        expect(mergeThemeUpdate(null, snapshot)).toEqual(snapshot);
        expect(mergeThemeUpdate(undefined, snapshot)).not.toBe(snapshot);
    });

    test('leaves both inputs unchanged', () => {
        const stored = { name: 'Mine', main_text_color: 'old' };
        const snapshot = { name: 'Mine', main_text_color: 'new' };

        mergeThemeUpdate(stored, snapshot);

        expect(stored).toEqual({ name: 'Mine', main_text_color: 'old' });
        expect(snapshot).toEqual({ name: 'Mine', main_text_color: 'new' });
    });
});

describe('Custom CSS values', () => {
    test('normalization ignores line endings and surrounding whitespace', () => {
        expect(normalizeThemeCss('  a {}\r\nb {}\n')).toBe('a {}\nb {}');
        expect(normalizeThemeCss(undefined)).toBe('');
        expect(normalizeThemeCss(null)).toBe('');
    });

    test('a theme carries Custom CSS only as a string, empty included', () => {
        expect(getThemeCustomCss({ custom_css: 'a {}' })).toBe('a {}');
        expect(getThemeCustomCss({ custom_css: '' })).toBe('');
        expect(getThemeCustomCss({ name: 'Palette only' })).toBeNull();
        expect(getThemeCustomCss({ custom_css: 42 })).toBeNull();
        expect(getThemeCustomCss(undefined)).toBeNull();
    });
});

describe('buildImportedTheme', () => {
    test('takes Custom CSS from the file, empty included', () => {
        const template = getPaletteSnapshot('Shared');

        expect(buildImportedTheme({ name: 'Shared', custom_css: 'a {}' }, template).custom_css).toBe('a {}');
        expect(buildImportedTheme({ name: 'Shared', custom_css: '' }, template).custom_css).toBe('');
    });

    test('never takes Custom CSS from the template', () => {
        const template = { ...getPaletteSnapshot('Shared'), custom_css: 'importer {}' };

        expect(buildImportedTheme({ name: 'Shared', main_text_color: 'red' }, template)).not.toHaveProperty('custom_css');
    });

    test('takes the file values for template keys and drops everything else', () => {
        const stored = readBundledTheme('Catppuccin Mocha');
        const theme = buildImportedTheme(stored, getPaletteSnapshot('Placeholder'));

        expect(theme.name).toBe('Catppuccin Mocha');
        expect(theme.main_text_color).toBe(stored.main_text_color);
        expect(theme['sheldBlurStrength']).toBe('live-sheldBlurStrength');
        expect(theme.custom_css).toBe(stored.custom_css);
        expect(theme).not.toHaveProperty('chat_width');
        expect(Object.keys(theme).sort()).toEqual([...PALETTE_SNAPSHOT_KEYS, 'custom_css'].sort());
    });
});

describe('isCssStoredInThemes', () => {
    const themes = [
        { name: 'Palette only' },
        { name: 'Empty', custom_css: '' },
        { name: 'Mine', custom_css: 'a {}\r\nb {}' },
    ];

    test('blank Custom CSS counts as stored', () => {
        expect(isCssStoredInThemes([], '')).toBe(true);
        expect(isCssStoredInThemes([], '  \n')).toBe(true);
        expect(isCssStoredInThemes([], undefined)).toBe(true);
    });

    test('matches a stored copy despite line endings and surrounding whitespace', () => {
        expect(isCssStoredInThemes(themes, 'a {}\nb {}\n')).toBe(true);
    });

    test('unsaved Custom CSS is not stored', () => {
        expect(isCssStoredInThemes(themes, 'c {}')).toBe(false);
    });

    test('Custom CSS saved only in a deleted theme is not stored in the remaining themes', () => {
        const remaining = themes.filter(theme => theme.name !== 'Mine');

        expect(isCssStoredInThemes(remaining, 'a {}\nb {}')).toBe(false);
    });
});

describe('isThemeCssDirty', () => {
    test('matches the stored copy despite line endings and surrounding whitespace', () => {
        expect(isThemeCssDirty({ name: 'Mine', custom_css: 'a {}\r\nb {}' }, '\na {}\nb {}  ')).toBe(false);
    });

    test('an edit the theme does not store is unsaved', () => {
        expect(isThemeCssDirty({ name: 'Mine', custom_css: 'a {}' }, 'a { color: red; }')).toBe(true);
    });

    test('a theme without Custom CSS counts as storing none', () => {
        expect(isThemeCssDirty({ name: 'Palette only' }, '')).toBe(false);
        expect(isThemeCssDirty({ name: 'Palette only' }, 'a {}')).toBe(true);
    });

    test('Custom CSS without a current theme is unsaved unless blank', () => {
        expect(isThemeCssDirty(undefined, ' ')).toBe(false);
        expect(isThemeCssDirty(undefined, 'a {}')).toBe(true);
    });
});

describe('shouldConfirmCssReplace', () => {
    const themes = [
        { name: 'Mine', custom_css: 'mine {}' },
        { name: 'Preset', custom_css: 'preset {}' },
        { name: 'Plain', custom_css: '' },
        { name: 'Palette only' },
    ];
    const getTheme = name => themes.find(theme => theme.name === name);

    test('asks when the switch replaces unsaved Custom CSS', () => {
        expect(shouldConfirmCssReplace(getTheme('Preset'), 'edited {}', themes)).toBe(true);
    });

    test('asks when the switch clears unsaved Custom CSS', () => {
        expect(shouldConfirmCssReplace(getTheme('Plain'), 'edited {}', themes)).toBe(true);
    });

    test('does not ask when a theme stores the current Custom CSS', () => {
        expect(shouldConfirmCssReplace(getTheme('Preset'), 'mine {}\n', themes)).toBe(false);
    });

    test('does not ask when the current Custom CSS is blank', () => {
        expect(shouldConfirmCssReplace(getTheme('Preset'), '', themes)).toBe(false);
    });

    test('does not ask when the theme leaves Custom CSS alone', () => {
        expect(shouldConfirmCssReplace(getTheme('Palette only'), 'edited {}', themes)).toBe(false);
    });

    test('does not ask when the theme CSS matches the current CSS', () => {
        expect(shouldConfirmCssReplace({ name: 'Copy', custom_css: 'edited {}' }, ' edited {}\r\n', themes)).toBe(false);
    });
});

describe('appendCustomCss', () => {
    test('adds CSS below the current CSS with one blank line between them', () => {
        expect(appendCustomCss('a {}\n\n  ', 'b {}')).toBe('a {}\n\nb {}');
    });

    test('blank Custom CSS takes the addition as is', () => {
        expect(appendCustomCss(' \n', 'b {}')).toBe('b {}');
        expect(appendCustomCss(undefined, 'b {}')).toBe('b {}');
    });
});

describe('getGeneratedCustomCss', () => {
    const generatedCss = 'generated {}';

    test('Replace applies the result when the CSS did not change during generation', () => {
        expect(getGeneratedCustomCss({ mode: 'replace', startCss: 'a {}', liveCss: 'a {}\r\n', generatedCss })).toBe(generatedCss);
    });

    test('Replace asks when the CSS changed during generation', () => {
        expect(getGeneratedCustomCss({ mode: 'replace', startCss: 'a {}', liveCss: 'a {}\nb {}', generatedCss })).toBeNull();
    });

    test('Replace asks when CSS was typed into blank Custom CSS during generation', () => {
        expect(getGeneratedCustomCss({ mode: 'replace', startCss: '', liveCss: 'typed {}', generatedCss })).toBeNull();
    });

    test('Replace applies the result when the CSS was cleared during generation', () => {
        expect(getGeneratedCustomCss({ mode: 'replace', startCss: 'a {}', liveCss: ' ', generatedCss })).toBe(generatedCss);
    });

    test('Append adds the result below the CSS as it is now', () => {
        expect(getGeneratedCustomCss({ mode: 'append', startCss: 'a {}', liveCss: 'a {}\nb {}', generatedCss })).toBe('a {}\nb {}\n\ngenerated {}');
    });

    test('Append to blank Custom CSS gives the result alone', () => {
        expect(getGeneratedCustomCss({ mode: 'append', startCss: '', liveCss: '', generatedCss })).toBe(generatedCss);
    });
});

describe('getPlaceholderBodyShare', () => {
    test('keeps the stylesheet share where a theme already has 4.5:1 on its surfaces', () => {
        expect(getPlaceholderBodyShare('rgba(255, 255, 255, 1)', 'rgba(34, 34, 38, 0.9)', 'rgba(29, 29, 32, 0.9)')).toBe('78%');
    });

    test('raises the share where the body colour is near the tint, up to the body colour itself', () => {
        const solarizedDark = readBundledTheme('Solarized Dark');
        const share = getPlaceholderBodyShare(solarizedDark.main_text_color, solarizedDark.blur_tint_color, solarizedDark.chat_tint_color);

        expect(parseInt(share, 10)).toBeGreaterThan(90);
        expect(getPlaceholderBodyShare('rgb(120, 120, 120)', 'rgb(100, 100, 100)', 'rgb(100, 100, 100)')).toBe('100%');
    });

    test('counts the transparency of the body colour, which lets the surface show through', () => {
        const opaque = getPlaceholderBodyShare('rgba(225, 215, 239, 1)', 'rgba(40, 42, 54, 1)', 'rgba(33, 34, 44, 1)');
        const translucent = getPlaceholderBodyShare('rgba(225, 215, 239, 0.74)', 'rgba(40, 42, 54, 1)', 'rgba(33, 34, 44, 1)');

        expect(parseInt(translucent, 10)).toBeGreaterThan(parseInt(opaque, 10));
    });

    test('gives null for a colour that cannot be read, so the stylesheet default holds', () => {
        expect(getPlaceholderBodyShare('', 'rgba(0, 0, 0, 1)', 'rgba(0, 0, 0, 1)')).toBeNull();
        expect(getPlaceholderBodyShare('rgba(1, 2, 3, 1)', undefined, 'rgba(0, 0, 0, 1)')).toBeNull();
    });

    test('is the share that the stylesheet reads and that the theme colours set', () => {
        const stylesheet = readFileSync(path.join(repoRoot, 'public', 'css', 'sillybunny-theme.css'), 'utf8');
        const powerUser = readFileSync(path.join(repoRoot, 'public', 'scripts', 'power-user.js'), 'utf8');

        expect(stylesheet).toMatch(/--sb-input-placeholder: color-mix\(in srgb, var\(--SmartThemeBodyColor\) var\(--sb-placeholder-body-share, 78%\), var\(--SmartThemeBlurTintColor\)\);/);
        expect(powerUser).toMatch(/setProperty\('--sb-placeholder-body-share', getPlaceholderBodyShare\(power_user\.main_text_color, power_user\.blur_tint_color, power_user\.chat_tint_color\)\)/);
    });
});

describe('getDestructiveTextShare', () => {
    test('keeps libadwaita\'s red where it already has 4.5:1 on the row fills', () => {
        expect(getDestructiveTextShare('rgba(255, 255, 255, 1)', 'rgba(34, 34, 38, 0.9)', 'rgba(29, 29, 32, 0.9)')).toBe('0%');
    });

    test('mixes toward white on a dark tone whose rows are light enough to weaken the red', () => {
        const lime = readBundledTheme('Lime');
        expect(parseInt(getDestructiveTextShare(lime.main_text_color, lime.blur_tint_color, lime.chat_tint_color), 10)).toBeGreaterThan(0);
    });

    test('never draws the text with less contrast than the red itself where no share reaches 4.5:1', () => {
        // A light blur tint over a dark chat tint, and tints that are transparent: a mix toward black or white only lowers the
        // contrast on some of their rows.
        expect(getDestructiveTextShare('rgba(20, 20, 20, 1)', 'rgba(235, 235, 235, 1)', 'rgba(30, 30, 30, 1)')).toBe('0%');
        expect(getDestructiveTextShare('rgba(220, 220, 210, 1)', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)')).toBe('0%');
    });

    test('holds 4.5:1 on the menu sheet of a light theme whose blur tint is darker than its chat tint', () => {
        // In the mobile layout a menu is a sheet on the blur tint, not a popover on the chat tint.
        const share = parseInt(getDestructiveTextShare('rgba(40, 30, 20, 1)', 'rgba(200, 185, 160, 1)', 'rgba(225, 210, 185, 1)'), 10);
        const ink = [195, 0, 0].map(channel => Math.round(channel * (1 - share / 100)));
        expect(contrastRatio(ink, [200, 185, 160])).toBeGreaterThanOrEqual(4.5);
    });

    test('gives null for a colour that cannot be read, so the stylesheet\'s 0% holds', () => {
        expect(getDestructiveTextShare('', 'rgba(0, 0, 0, 1)', 'rgba(0, 0, 0, 1)')).toBeNull();
    });

    test('is the share that the stylesheet reads and that the theme colours set', () => {
        const stylesheet = readFileSync(path.join(repoRoot, 'public', 'css', 'sillybunny-theme.css'), 'utf8');
        const powerUser = readFileSync(path.join(repoRoot, 'public', 'scripts', 'power-user.js'), 'utf8');

        expect(stylesheet).toMatch(/--sb-color-danger-text: color-mix\(in srgb, var\(--sb-color-danger\), white var\(--sb-destructive-text-share, 0%\)\);/);
        expect(stylesheet).toMatch(/--sb-color-danger-text: color-mix\(in srgb, var\(--sb-color-danger\), black var\(--sb-destructive-text-share, 0%\)\);/);
        expect(powerUser).toMatch(/setProperty\('--sb-destructive-text-share', getDestructiveTextShare\(power_user\.main_text_color, power_user\.blur_tint_color, power_user\.chat_tint_color\)\)/);
    });
});

describe('getDestructiveButtonShare', () => {
    const libadwaitaDark = ['rgba(255, 255, 255, 1)', 'rgba(34, 34, 38, 0.9)', 'rgba(29, 29, 32, 0.9)'];

    test('lightens the label of a button where the red has 4.5:1 on a row but not on its own tint', () => {
        expect(getDestructiveTextShare(...libadwaitaDark)).toBe('0%');
        expect(getDestructiveButtonShare(...libadwaitaDark)).toBe('20%');
    });

    test('keeps libadwaita\'s red on a tint that is dark enough', () => {
        expect(getDestructiveButtonShare('rgba(255, 255, 255, 1)', 'rgba(10, 10, 12, 1)', 'rgba(5, 5, 6, 1)')).toBe('0%');
    });

    test('darkens the label on a light tone, and holds 4.5:1 on the tint over a blur tint darker than the chat tint', () => {
        const share = parseInt(getDestructiveButtonShare('rgba(40, 30, 20, 1)', 'rgba(200, 185, 160, 1)', 'rgba(225, 210, 185, 1)'), 10);
        const ink = [195, 0, 0].map(channel => Math.round(channel * (1 - share / 100)));
        const hovered = [200, 185, 160].map((channel, index) => Math.round([195, 0, 0][index] * 0.2 + channel * 0.8));
        expect(share).toBeGreaterThan(0);
        expect(contrastRatio(ink, hovered)).toBeGreaterThanOrEqual(4.5);
    });

    test('gives null for a colour that cannot be read, so the stylesheet\'s 0% holds', () => {
        expect(getDestructiveButtonShare('', 'rgba(0, 0, 0, 1)', 'rgba(0, 0, 0, 1)')).toBeNull();
    });

    test('is the share that the stylesheet reads and that the theme colours set', () => {
        const stylesheet = readFileSync(path.join(repoRoot, 'public', 'css', 'sillybunny-theme.css'), 'utf8');
        const powerUser = readFileSync(path.join(repoRoot, 'public', 'scripts', 'power-user.js'), 'utf8');

        for (const end of ['white', 'black']) {
            expect(stylesheet).toContain(`--sb-destructive-button-text: color-mix(in srgb, var(--sb-color-danger), ${end} var(--sb-destructive-button-share, 0%));`);
        }
        expect(powerUser).toMatch(/setProperty\('--sb-destructive-button-share', getDestructiveButtonShare\(power_user\.main_text_color, power_user\.blur_tint_color, power_user\.chat_tint_color\)\)/);
    });
});

describe('computeAccentInks', () => {
    const body = 'rgba(207, 207, 197, 1)';

    test.each([
        ['a black accent takes white ink on both surfaces', 'rgba(0, 0, 0, 1)', 'rgb(255, 255, 255)', 'rgb(255, 255, 255)'],
        ['a dark grey accent takes black ink on the tints and white ink on the solid fill', 'rgba(40, 40, 40, 1)', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)'],
        ['a mid grey accent takes black ink on both surfaces', 'rgba(64, 64, 64, 1)', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)'],
    ])('%s', (_name, quote, onAccent, onSolidAccent) => {
        expect(computeAccentInks(quote, body)).toEqual({ onAccent, onSolidAccent });
    });

    test('a colour with fewer than three channels gives null', () => {
        expect(computeAccentInks('red', body)).toBeNull();
        expect(computeAccentInks('rgba(1, 2)', body)).toBeNull();
        expect(computeAccentInks('rgba(0, 0, 0, 1)', '')).toBeNull();
        expect(computeAccentInks(undefined, body)).toBeNull();
    });
});

describe('computeSurfaceTone', () => {
    test('a light blur tint gives the dark landing ink', () => {
        expect(computeSurfaceTone('rgba(253, 246, 227, 1)')).toEqual({
            tone: 'light',
            strong: 'rgba(52, 31, 25, 0.96)',
            muted: 'rgba(96, 70, 61, 0.84)',
        });
    });

    test('a dark blur tint gives the light landing ink', () => {
        expect(computeSurfaceTone('rgba(25, 23, 36, 1)')).toEqual({
            tone: 'dark',
            strong: 'rgba(249, 242, 236, 0.96)',
            muted: 'rgba(228, 216, 208, 0.84)',
        });
    });

    test('the tone turns light above a relative luminance of 0.36, which lies between grey 161 and grey 162', () => {
        expect(computeSurfaceTone('rgba(161, 161, 161, 1)').tone).toBe('dark');
        expect(computeSurfaceTone('rgba(162, 162, 162, 1)').tone).toBe('light');
    });

    test('an unparsable colour gives null', () => {
        expect(computeSurfaceTone('red')).toBeNull();
        expect(computeSurfaceTone(undefined)).toBeNull();
    });
});

describe('palette and accent data', () => {
    test('THEME_COLOR_PROPERTIES lists the ten colours with the picker of each', () => {
        expect(THEME_COLOR_PROPERTIES).toHaveLength(10);
        expect(THEME_COLOR_PROPERTIES[0]).toEqual({ key: 'main_text_color', selector: '#main-text-color-picker', type: 'main' });
        expect(THEME_COLOR_PROPERTIES[4]).toEqual({ key: 'blur_tint_color', selector: '#blur-tint-color-picker', type: 'blurTint' });
        expect(THEME_COLOR_PROPERTIES.at(-1)).toEqual({ key: 'border_color', selector: '#border-color-picker', type: 'border' });
    });

    test('every palette preset sets all ten colours', () => {
        expect(Object.keys(PALETTE_PRESETS)).toEqual(['forest-dusk', 'forest-dawn', 'rose-glow']);
        for (const preset of Object.values(PALETTE_PRESETS)) {
            for (const { key } of THEME_COLOR_PROPERTIES) {
                expect(typeof preset.values[key]).toBe('string');
            }
        }
    });

    test('every accent preset names two colours and all tables are deeply frozen', () => {
        expect(Object.keys(ACCENT_PRESET_COLORS)).toEqual(['blue', 'cyan', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'gray']);
        expect(ACCENT_PRESET_COLORS.blue).toEqual(['rgba(53, 132, 228, 1)', 'rgba(129, 208, 255, 1)']);
        for (const pair of Object.values(ACCENT_PRESET_COLORS)) {
            expect(pair).toHaveLength(2);
            expect(typeof pair[0]).toBe('string');
            expect(typeof pair[1]).toBe('string');
            expect(Object.isFrozen(pair)).toBe(true);
        }
        expect(Object.isFrozen(ACCENT_PRESET_COLORS)).toBe(true);
        expect(Object.isFrozen(THEME_COLOR_PROPERTIES)).toBe(true);
        expect(Object.isFrozen(PALETTE_PRESETS)).toBe(true);
        expect(THEME_COLOR_PROPERTIES.every(Object.isFrozen)).toBe(true);
        expect(Object.values(PALETTE_PRESETS).every(preset => Object.isFrozen(preset) && Object.isFrozen(preset.values))).toBe(true);
    });
});

describe('isAccentPresetPressed', () => {
    test('matches the primary colour of the preset and ignores whitespace', () => {
        expect(isAccentPresetPressed('blue', 'rgba(53, 132, 228, 1)')).toBe(true);
        expect(isAccentPresetPressed('blue', ' rgba( 53,132,228,1 ) ')).toBe(true);
    });

    test('does not match another colour, an unknown preset, prototype keys, or a missing colour', () => {
        expect(isAccentPresetPressed('blue', 'rgba(6, 182, 212, 1)')).toBe(false);
        expect(isAccentPresetPressed('teal', 'rgba(53, 132, 228, 1)')).toBe(false);
        expect(isAccentPresetPressed('toString', 'rgba(53, 132, 228, 1)')).toBe(false);
        expect(isAccentPresetPressed('__proto__', 'rgba(53, 132, 228, 1)')).toBe(false);
        expect(isAccentPresetPressed('blue', undefined)).toBe(false);
    });
});

describe('normalizeAccentProfiles', () => {
    const profile = (name, quote = 'rgba(1, 2, 3, 1)', underline = 'rgba(4, 5, 6, 1)') => ({ name, quote_text_color: quote, underline_text_color: underline });

    test('seeds the bundled profiles once, below the current seed version', () => {
        const result = normalizeAccentProfiles({ profiles: [], seedVersion: 0 });

        expect(result.profiles).toEqual(getSeedAccentProfiles());
        expect(result.seedVersion).toBe(ACCENT_PROFILE_SEED_VERSION);
        expect(result.changed).toBe(true);
    });

    test('does not seed at the current seed version, and reports no change for clean input', () => {
        const kept = [profile('Mine')];
        const result = normalizeAccentProfiles({ profiles: kept, seedVersion: ACCENT_PROFILE_SEED_VERSION });

        expect(result).toEqual({ profiles: kept, seedVersion: ACCENT_PROFILE_SEED_VERSION, changed: false });
    });

    test('a seed whose name matches a saved profile in lower case is not added', () => {
        const result = normalizeAccentProfiles({ profiles: [profile('WARM SIGNAL')], seedVersion: 1 });

        expect(result.profiles.filter(({ name }) => name.toLowerCase() === 'warm signal')).toEqual([profile('WARM SIGNAL')]);
        expect(result.profiles).toHaveLength(getSeedAccentProfiles().length);
    });

    test('trims a name to 40 characters, collapses its whitespace and trims the colours', () => {
        const result = normalizeAccentProfiles({
            profiles: [profile(`  ${'a'.repeat(30)}   ${'b'.repeat(30)}  `, ' rgba(1, 2, 3, 1) ', ' rgba(4, 5, 6, 1) ')],
            seedVersion: ACCENT_PROFILE_SEED_VERSION,
        });

        expect(result.profiles).toEqual([profile(`${'a'.repeat(30)} ${'b'.repeat(9)}`)]);
        expect(result.changed).toBe(false);
    });

    test('drops a profile that lacks a name or a colour, and reports the change', () => {
        const result = normalizeAccentProfiles({
            profiles: [null, 'x', profile(''), profile('No quote', ''), profile('No underline', 'rgba(1, 2, 3, 1)', ' '), profile('Kept')],
            seedVersion: ACCENT_PROFILE_SEED_VERSION,
        });

        expect(result.profiles).toEqual([profile('Kept')]);
        expect(result.changed).toBe(true);
    });

    test('treats a stored value that is not an array as empty and reports the change', () => {
        const result = normalizeAccentProfiles({ profiles: undefined, seedVersion: ACCENT_PROFILE_SEED_VERSION });

        expect(result).toEqual({ profiles: [], seedVersion: ACCENT_PROFILE_SEED_VERSION, changed: true });
    });

    test('treats a seed version that is not an integer as 0', () => {
        const result = normalizeAccentProfiles({ profiles: [], seedVersion: '1' });

        expect(result.profiles).toEqual(getSeedAccentProfiles());
    });

    test('does not re-seed when seedVersion is above the current seed version, and normalises the stored version', () => {
        const kept = [profile('Mine')];
        const result = normalizeAccentProfiles({ profiles: kept, seedVersion: ACCENT_PROFILE_SEED_VERSION + 1 });

        expect(result).toEqual({ profiles: kept, seedVersion: ACCENT_PROFILE_SEED_VERSION, changed: true });
    });

    test('getSeedAccentProfiles returns fresh copies', () => {
        const [first] = getSeedAccentProfiles();
        first.name = 'changed';

        expect(getSeedAccentProfiles()[0].name).toBe('Warm Signal');
    });
});
