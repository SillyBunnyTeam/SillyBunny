import { afterAll, describe, expect, jest, test } from '@jest/globals';
import fs, { readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';
import { importPowerUserModule } from '../../support/util/power-user-harness.js';
import {
    CSS_REVISED_THEMES,
    THEME_COLOR_KEYS,
    THEME_REVISED_KEYS,
    THEME_TEXT_KEYS,
    THEME_TINT_KEYS,
    REVISED_THEMES,
    THEME_TEXT_REVISION,
    hashThemeCss,
    planThemeTextRepair,
} from '../../../public/scripts/sillybunny-theme-revisions.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));
const { reconcileManagedBundledThemes } = await import('../../../src/endpoints/content-manager.js');
const { powerUser, cleanup } = await importPowerUserModule();

afterAll(() => {
    cleanup();
});

const readJson = url => JSON.parse(readFileSync(url, 'utf8'));
const bundled = name => readJson(new URL(`../../../default/content/themes/${name}.json`, import.meta.url));
/** The file as it shipped before the text colors were raised. */
const previous = name => readJson(new URL(`../../support/fixtures/stale-bundled-themes/${name}.json`, import.meta.url));

const bundledNames = readdirSync(new URL('../../../default/content/themes/', import.meta.url)).map(file => file.replace(/\.json$/, ''));
const unrevisedNames = bundledNames.filter(name => !Object.hasOwn(REVISED_THEMES, name));

/** The Dark V migration renames this theme to Libadwaita Dark before the repair runs, so a saved palette never carries its name. */
const RENAMED_BEFORE_REPAIR = ['Dark V 1.0'];

/**
 * Managed themes whose file the server replaces, but whose saved palette no revision repairs: the user keeps the colors that were
 * copied into the settings until the theme is selected again, and then gets the colors of the new file.
 */
const REPLACED_WITHOUT_PALETTE_REPAIR = ['Black Orange', 'Hacker-Terminal'];

/**
 * Bundled themes that replace a retired file of another name. The server does not replace a copy of them, but the client renames a saved
 * selection of the retired theme before the repair runs, so a saved palette of the retired theme is found under the new name.
 */
const RENAMES_OF_RETIRED_THEMES = { 'Libadwaita Dark': 'Libadwaita.json' };

/** Names of the bundled themes the server reconciles, observed by running reconcileManagedBundledThemes against an empty folder. */
function managedThemeNames() {
    const tempThemesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-theme-revisions-'));
    const checkedFiles = [];
    const realExistsSync = fs.existsSync.bind(fs);
    const existsSpy = jest.spyOn(fs, 'existsSync').mockImplementation((targetPath) => {
        if (typeof targetPath === 'string' && targetPath.startsWith(tempThemesDir) && targetPath !== tempThemesDir) {
            checkedFiles.push(path.basename(targetPath));
            return false;
        }
        return realExistsSync(targetPath);
    });
    try {
        reconcileManagedBundledThemes({ themes: tempThemesDir });
    } finally {
        existsSpy.mockRestore();
        fs.rmSync(tempThemesDir, { recursive: true, force: true });
    }
    const retiredFiles = new Set(Object.values(RENAMES_OF_RETIRED_THEMES));
    for (const retiredFile of retiredFiles) {
        expect(checkedFiles).toContain(retiredFile);
    }
    const managedNames = checkedFiles
        .filter(file => !retiredFiles.has(file) && file.endsWith('.json'))
        .map(file => file.replace(/\.json$/, ''));
    return [...new Set([...managedNames, ...Object.keys(RENAMES_OF_RETIRED_THEMES)])];
}

const paletteOf = theme => Object.fromEntries(THEME_COLOR_KEYS.map(key => [key, theme[key]]));

/** What a user has saved after selecting the previous Everforest Dark. */
function savedEverforestDark(overrides = {}) {
    const old = previous('Everforest Dark');
    return {
        themeName: 'Everforest Dark',
        palette: paletteOf(old),
        customCss: old.custom_css,
        themes: [bundled('Everforest Dark')],
        ...overrides,
    };
}

describe('revised theme text colors: matching', () => {
    test('an exact old palette and old CSS take the new text colors and the new CSS', () => {
        const revised = bundled('Everforest Dark');

        expect(planThemeTextRepair(savedEverforestDark())).toEqual({
            text: Object.fromEntries(THEME_REVISED_KEYS.map(key => [key, revised[key]])),
            css: revised.custom_css,
        });
        expect(revised.italics_text_color).not.toBe(previous('Everforest Dark').italics_text_color);
    });

    test('an old palette with edited CSS takes only the new text colors and keeps the CSS', () => {
        const plan = planThemeTextRepair(savedEverforestDark({ customCss: `${previous('Everforest Dark').custom_css}\n#chat { gap: 2px; }` }));

        expect(plan.text.italics_text_color).toBe(bundled('Everforest Dark').italics_text_color);
        expect(plan.css).toBeNull();
    });

    test('line endings and surrounding whitespace in the saved CSS do not count as an edit', () => {
        const css = `\n${previous('Everforest Dark').custom_css.replace(/\n/g, '\r\n')}  `;

        expect(planThemeTextRepair(savedEverforestDark({ customCss: css })).css).toBe(bundled('Everforest Dark').custom_css);
    });

    test('old CSS is kept when the loaded theme does not carry the revised CSS', () => {
        const plan = planThemeTextRepair(savedEverforestDark({ themes: [previous('Everforest Dark')] }));

        expect(plan.text.italics_text_color).toBe(bundled('Everforest Dark').italics_text_color);
        expect(plan.css).toBeNull();
    });

    test('a palette the user changed is left alone, whatever the CSS is', () => {
        for (const key of THEME_COLOR_KEYS) {
            const palette = { ...savedEverforestDark().palette, [key]: 'rgba(1, 2, 3, 1)' };

            expect([key, planThemeTextRepair(savedEverforestDark({ palette }))]).toEqual([key, null]);
        }
    });

    test('a palette that already has the new colors is left alone', () => {
        expect(planThemeTextRepair(savedEverforestDark({ palette: paletteOf(bundled('Everforest Dark')) }))).toBeNull();
    });

    test('the same palette under another theme name is left alone', () => {
        expect(planThemeTextRepair(savedEverforestDark({ themeName: 'My Everforest' }))).toBeNull();
        expect(planThemeTextRepair(savedEverforestDark({ themeName: undefined }))).toBeNull();
    });

    test('a theme that was not revised is left alone', () => {
        expect(unrevisedNames.length).toBeGreaterThan(0);
        const theme = bundled(unrevisedNames[0]);

        expect(planThemeTextRepair({ themeName: theme.name, palette: paletteOf(theme), customCss: theme.custom_css, themes: [theme] })).toBeNull();
    });

    test('a theme whose CSS did not change takes only the text colors', () => {
        const theme = bundled('Amber Dusk');
        const plan = planThemeTextRepair({ themeName: 'Amber Dusk', palette: REVISED_THEMES['Amber Dusk'].old, customCss: theme.custom_css, themes: [theme] });

        expect(plan).toEqual({ text: expect.objectContaining({ italics_text_color: theme.italics_text_color }), css: null });
    });
});

describe('revised theme text colors: the field focus edge', () => {
    const fixture = name => readJson(new URL(`../../support/fixtures/stale-bundled-themes/field-focus-edge/${name}.json`, import.meta.url));
    // The saved palette of the last release. A palette saved by revision 1 already carries the new text colors, and the repair has run for it.
    const OLDER_COPIES = [
        ['Verdant', 'Verdant (release)'],
        ['Verdant Light', 'Verdant Light (release)'],
        ['Hacker-Terminal-Light', 'Hacker-Terminal-Light (release)'],
    ];

    test.each(OLDER_COPIES)('a user of the older %s (%s) gets the CSS with the ring as the field edge', (name, copy) => {
        const old = fixture(copy);
        const plan = planThemeTextRepair({ themeName: name, palette: paletteOf(old), customCss: old.custom_css, themes: [bundled(name)] });

        expect(plan.css).toBe(bundled(name).custom_css);
        expect(plan.css).toContain('border-color: var(--sb-entry-focus-border) !important;');
    });

    test.each(OLDER_COPIES)('a user who edited the CSS of the older %s (%s) keeps it', (name, copy) => {
        const old = fixture(copy);
        const plan = planThemeTextRepair({ themeName: name, palette: paletteOf(old), customCss: `${old.custom_css}\nbody { color: red; }`, themes: [bundled(name)] });

        expect(plan.css).toBeNull();
    });

    test.each(OLDER_COPIES)('a user who changed the saved palette of the older %s (%s) is left alone', (name, copy) => {
        const old = fixture(copy);
        const palette = { ...paletteOf(old), border_color: 'rgba(1, 2, 3, 0.5)' };

        expect(planThemeTextRepair({ themeName: name, palette, customCss: old.custom_css, themes: [bundled(name)] })).toBeNull();
    });
});

describe('revised theme text colors: the data', () => {
    test('has an entry for every managed theme that is still selected under its own name, and for no other', () => {
        const managed = managedThemeNames();

        expect(managed.filter(name => !bundledNames.includes(name))).toEqual([]);
        expect(Object.keys(REVISED_THEMES).sort()).toEqual(managed.filter(name => ![...RENAMED_BEFORE_REPAIR, ...REPLACED_WITHOUT_PALETTE_REPAIR].includes(name)).sort());
    });

    test('has no entry for a theme the Dark V migration renames, or for a theme that is replaced without a palette repair', () => {
        for (const name of [...RENAMED_BEFORE_REPAIR, ...REPLACED_WITHOUT_PALETTE_REPAIR]) {
            expect(Object.hasOwn(REVISED_THEMES, name)).toBe(false);
        }
    });

    test.each(Object.keys(REVISED_THEMES))('%s carries the colors and CSS of its bundled file as the new version', (name) => {
        const theme = bundled(name);
        const revision = REVISED_THEMES[name];

        expect(revision.text).toEqual(Object.fromEntries(THEME_REVISED_KEYS.map(key => [key, theme[key]])));
        expect(hashThemeCss(theme.custom_css)).toBe(revision.newCss);
        // The three colors a revision does not touch are the ones the file still has.
        for (const key of THEME_COLOR_KEYS.filter(key => !THEME_REVISED_KEYS.includes(key))) {
            expect([key, revision.old[key]]).toEqual([key, theme[key]]);
        }
    });

    test('a saved palette takes the message tints that the bundled file moved after the text colors', () => {
        const dracula = bundled('Dracula');
        const old = REVISED_THEMES.Dracula.old;
        const plan = planThemeTextRepair({ themeName: 'Dracula', palette: old, customCss: dracula.custom_css, themes: [dracula] });

        expect(Object.keys(plan.text)).toEqual([...THEME_REVISED_KEYS]);
        expect(old.user_mes_blur_tint_color).not.toBe(dracula.user_mes_blur_tint_color);
        expect(plan.text.user_mes_blur_tint_color).toBe(dracula.user_mes_blur_tint_color);
        expect(plan.text.bot_mes_blur_tint_color).toBe(dracula.bot_mes_blur_tint_color);
    });

    test('a user who changed one message tint, or the chat tint, keeps the whole saved palette', () => {
        const dracula = bundled('Dracula');
        for (const key of THEME_TINT_KEYS) {
            const palette = { ...REVISED_THEMES.Dracula.old, [key]: 'rgba(1, 2, 3, 0.5)' };

            expect([key, planThemeTextRepair({ themeName: 'Dracula', palette, customCss: dracula.custom_css, themes: [dracula] })]).toEqual([key, null]);
        }
    });

    test.each(Object.keys(REVISED_THEMES))('%s changed a text color or its CSS', (name) => {
        const revision = REVISED_THEMES[name];
        const textChanged = THEME_TEXT_KEYS.some(key => revision.old[key] !== revision.text[key]);

        expect(textChanged || revision.oldCss !== revision.newCss).toBe(true);
    });

    test('the previous Everforest Dark file is what the data calls the old version', () => {
        const old = previous('Everforest Dark');
        const revision = REVISED_THEMES['Everforest Dark'];

        expect(revision.old).toEqual(paletteOf(old));
        expect(revision.oldCss).toBe(hashThemeCss(old.custom_css));
        expect(revision.newCss).not.toBe(revision.oldCss);
    });

    test('the revision number recorded by power-user.js matches THEME_TEXT_REVISION', async () => {
        const dracula = bundled('Dracula');
        await powerUser.loadPowerUserSettings(
            {
                power_user: {
                    theme: 'Dracula',
                    ...REVISED_THEMES.Dracula.old,
                    custom_css: dracula.custom_css,
                    sb_theme_text_revision: THEME_TEXT_REVISION - 1,
                },
            },
            { themes: [dracula], context: [], instruct: [], sysprompt: [], reasoning: [] },
        );

        expect(powerUser.power_user.sb_theme_text_revision).toBe(THEME_TEXT_REVISION);
    });
});

describe('corrected Custom CSS: a saved copy of a theme whose destructive buttons were corrected', () => {
    /** The files of v2.0.0, whose repair recorded revision 1, and those of v1.8.4, from before any revision. */
    const release = name => readJson(new URL(`../../support/fixtures/stale-bundled-themes/destructive-buttons/${name}.json`, import.meta.url));
    const COPIES_BEFORE_REVISIONS = {
        'Hacker-Terminal-Light': 'field-focus-edge/Hacker-Terminal-Light (release)',
        Lime: 'older-versions/Lime (2026-04)',
        Verdant: 'field-focus-edge/Verdant (release)',
        'Verdant Light': 'field-focus-edge/Verdant Light (release)',
    };
    const beforeRevisions = name => (Object.hasOwn(COPIES_BEFORE_REVISIONS, name)
        ? readJson(new URL(`../../support/fixtures/stale-bundled-themes/${COPIES_BEFORE_REVISIONS[name]}.json`, import.meta.url))
        : release(name));
    const names = Object.keys(CSS_REVISED_THEMES);

    /** Loads a settings file as the page does at startup, and returns what it then holds. */
    async function load({ saved, revision, css = saved.custom_css, palette = {}, themes = [bundled(saved.name)] }) {
        const settings = { theme: saved.name, ...paletteOf(saved), ...palette, custom_css: css };
        delete powerUser.power_user.sb_theme_text_revision;
        if (revision !== undefined) settings.sb_theme_text_revision = revision;
        await powerUser.loadPowerUserSettings({ power_user: settings }, { themes, context: [], instruct: [], sysprompt: [], reasoning: [] });
        const { custom_css, sb_theme_text_revision } = powerUser.power_user;
        return { palette: paletteOf(powerUser.power_user), css: custom_css, revision: sb_theme_text_revision };
    }

    test('names the six themes', () => {
        expect(names).toEqual(['Black Orange', 'Hacker-Terminal', 'Hacker-Terminal-Light', 'Lime', 'Verdant', 'Verdant Light']);
    });

    test.each(names)('%s: the hashes are those of the shipped files', (name) => {
        const { oldCss, newCss } = CSS_REVISED_THEMES[name];

        expect(hashThemeCss(bundled(name).custom_css)).toBe(newCss);
        expect([...new Set([beforeRevisions(name), release(name)].map(theme => hashThemeCss(theme.custom_css)))]).toEqual([...oldCss]);
        expect(paletteOf(release(name))).toEqual(paletteOf(bundled(name)));
    });

    test.each(names)('%s: the copy of v2.0.0 takes the corrected CSS once and keeps its colors', async (name) => {
        const saved = release(name);
        const current = { palette: paletteOf(saved), css: bundled(name).custom_css, revision: THEME_TEXT_REVISION };

        expect(current.css).not.toBe(saved.custom_css);
        expect(await load({ saved, revision: 1 })).toEqual(current);
        expect(await load({ saved })).toEqual(current);
        expect(await load({ saved, revision: THEME_TEXT_REVISION })).toEqual({ ...current, css: saved.custom_css });
    });

    test.each(names)('%s: a copy from before revision 1 takes the colors and the corrected CSS in one step', async (name) => {
        const theme = bundled(name);

        expect(await load({ saved: beforeRevisions(name) })).toEqual({ palette: paletteOf(theme), css: theme.custom_css, revision: THEME_TEXT_REVISION });
    });

    test.each(names)('%s: CSS that the user edited stays, and so does the CSS under a palette that the user edited', async (name) => {
        const saved = release(name);
        const edited = `${saved.custom_css}\n#chat { gap: 2px; }`;
        const border_color = 'rgba(1, 2, 3, 0.5)';

        expect(await load({ saved, revision: 1, css: edited })).toEqual({ palette: paletteOf(saved), css: edited, revision: THEME_TEXT_REVISION });
        expect(await load({ saved, revision: 1, palette: { border_color } })).toEqual({ palette: { ...paletteOf(saved), border_color }, css: saved.custom_css, revision: THEME_TEXT_REVISION });
    });

    test('the CSS stays when the user has a theme file of their own under that name', async () => {
        const saved = release('Verdant');

        expect((await load({ saved, revision: 1, themes: [saved] })).css).toBe(saved.custom_css);
    });

    test('Black Orange from before v1.6.3, which had another palette, keeps its colors and CSS until it is selected again', async () => {
        const saved = readJson(new URL('../../support/fixtures/stale-bundled-themes/older-versions/Black Orange (2026-05).json', import.meta.url));

        expect(await load({ saved })).toEqual({ palette: paletteOf(saved), css: saved.custom_css, revision: THEME_TEXT_REVISION });
    });

    test('a settings file that has been through revision 1 does not take its colors a second time', async () => {
        const saved = { ...bundled('Dracula'), ...REVISED_THEMES.Dracula.old };

        expect((await load({ saved, revision: 1 })).palette).toEqual(REVISED_THEMES.Dracula.old);
    });
});

describe('revised theme text colors: running once', () => {
    test('power-user.js repairs when the saved revision is below the current one, records it, and skips once current', async () => {
        const dracula = bundled('Dracula');
        const loadData = { themes: [dracula], context: [], instruct: [], sysprompt: [], reasoning: [] };

        await powerUser.loadPowerUserSettings(
            {
                power_user: {
                    theme: 'Dracula',
                    ...REVISED_THEMES.Dracula.old,
                    custom_css: dracula.custom_css,
                    sb_theme_text_revision: 0,
                },
            },
            loadData,
        );
        expect(powerUser.power_user.main_text_color).toBe(dracula.main_text_color);
        expect(powerUser.power_user.sb_theme_text_revision).toBe(THEME_TEXT_REVISION);

        await powerUser.loadPowerUserSettings(
            {
                power_user: {
                    theme: 'Dracula',
                    ...REVISED_THEMES.Dracula.old,
                    custom_css: dracula.custom_css,
                    sb_theme_text_revision: THEME_TEXT_REVISION,
                },
            },
            loadData,
        );
        expect(powerUser.power_user.main_text_color).toBe(REVISED_THEMES.Dracula.old.main_text_color);
    });

    test('the Dark V 1.0 migration writes the Libadwaita Dark quote the theme ships', async () => {
        const libadwaita = bundled('Libadwaita Dark');
        await powerUser.loadPowerUserSettings(
            {
                power_user: {
                    theme: 'Dark V 1.0',
                    quote_text_color: 'rgba(198, 193, 151, 1)',
                    underline_text_color: 'rgba(145, 145, 145, 1)',
                    sb_theme_text_revision: THEME_TEXT_REVISION,
                },
            },
            { themes: [libadwaita], context: [], instruct: [], sysprompt: [], reasoning: [] },
        );

        expect(powerUser.power_user.theme).toBe('Libadwaita Dark');
        expect(powerUser.power_user.quote_text_color).toBe(libadwaita.quote_text_color);
    });
});
