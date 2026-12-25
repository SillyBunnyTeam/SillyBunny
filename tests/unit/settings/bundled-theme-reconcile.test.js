import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../src/util.js', () => ({
    color: {
        blue: value => value,
        yellow: value => value,
    },
    getConfigValue: jest.fn((_key, defaultValue) => defaultValue),
    isValidUrl: jest.fn(() => false),
    sanitizeFileName: value => String(value ?? ''),
    recoverFileWriteSync: jest.fn(),
    setPermissionsSync: jest.fn(),
    trimTrailingSlashes: value => String(value ?? '').replace(/\/+$/, ''),
}));
// content-manager loads the thumbnail module, which needs more of util.js than this mock gives.
jest.unstable_mockModule('../../../src/endpoints/thumbnails.js', () => ({ invalidateThumbnail: jest.fn() }));

/** @type {import('../src/endpoints/content-manager.js')} */
let contentManager;

const tempRoots = [];
const testsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const bundledThemesDirectory = path.join(testsDirectory, '..', 'default', 'content', 'themes');

// Dark V 1.0 palette shipped under the Libadwaita name by pre-release seeds.
const LIBADWAITA_QUOTE_COLORS = {
    'Libadwaita Dark': 'rgba(129, 208, 255, 1)',
    'Libadwaita Light': 'rgba(4, 97, 190, 1)',
};

const STALE_LIBADWAITA_SEED = {
    name: 'Libadwaita',
    blur_strength: 13,
    main_text_color: 'rgba(207, 207, 197, 1)',
    quote_text_color: 'rgba(198, 193, 151, 1)',
};

function makeThemesDirectory() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bundled-themes-'));
    tempRoots.push(root);
    const themes = path.join(root, 'themes');
    fs.mkdirSync(themes, { recursive: true });
    return { root, themes };
}

function sha256(buffer) {
    return createHash('sha256').update(buffer).digest('hex');
}

beforeAll(async () => {
    contentManager = await import('../../../src/endpoints/content-manager.js');
});

afterEach(() => {
    for (const root of tempRoots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

describe('bundled Libadwaita theme reconcile', () => {
    test('replaces byte-identical stale pre-release seeds with the bundled theme', () => {
        const directories = makeThemesDirectory();
        const staleDirectory = path.join(testsDirectory, 'support', 'fixtures', 'stale-libadwaita-themes');

        for (const name of ['Libadwaita Light.json']) {
            fs.copyFileSync(path.join(staleDirectory, name), path.join(directories.themes, name));
        }

        contentManager.reconcileManagedBundledThemes(directories);

        for (const name of ['Libadwaita Light.json']) {
            const reconciled = fs.readFileSync(path.join(directories.themes, name));
            expect(sha256(reconciled)).toBe(sha256(fs.readFileSync(path.join(bundledThemesDirectory, name))));
            expect(JSON.parse(reconciled.toString('utf8')).quote_text_color).toBe(LIBADWAITA_QUOTE_COLORS[path.parse(name).name]);
        }
    });

    test('leaves user-edited Libadwaita Light theme files untouched', () => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, 'Libadwaita Light.json');
        const userContent = `${JSON.stringify({ ...STALE_LIBADWAITA_SEED, name: 'Libadwaita Light' }, null, 4)}\n`;
        fs.writeFileSync(targetPath, userContent);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(fs.readFileSync(targetPath, 'utf8')).toBe(userContent);
    });

    test('leaves current bundled copies byte-identical', () => {
        const directories = makeThemesDirectory();
        const bundled = fs.readFileSync(path.join(bundledThemesDirectory, 'Libadwaita Light.json'));
        const targetPath = path.join(directories.themes, 'Libadwaita Light.json');
        fs.writeFileSync(targetPath, bundled);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(sha256(fs.readFileSync(targetPath))).toBe(sha256(bundled));
    });

    test('bundled Libadwaita themes keep a blue accent that reads on their own surfaces', () => {
        for (const name of ['Libadwaita Dark.json', 'Libadwaita Light.json']) {
            const theme = JSON.parse(fs.readFileSync(path.join(bundledThemesDirectory, name), 'utf8'));
            expect(theme.quote_text_color).toBe(LIBADWAITA_QUOTE_COLORS[path.parse(name).name]);
        }
    });

    test('is a no-op when the themes directory is missing', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bundled-themes-'));
        tempRoots.push(root);

        expect(() => contentManager.reconcileManagedBundledThemes({ root, themes: path.join(root, 'themes') })).not.toThrow();
    });
});

describe('retired bundled theme Libadwaita, renamed Libadwaita Dark', () => {
    const fixturesDirectory = path.join(testsDirectory, 'support', 'fixtures', 'stale-libadwaita-themes');
    // One unedited copy for each version of Libadwaita.json that was shipped.
    const SHIPPED_COPIES = [
        'pr-870-Libadwaita.json',
        'Libadwaita.json',
        'early-pre-release-Libadwaita.json',
        path.join('pre-release', 'Libadwaita.json'),
    ];

    test.each(SHIPPED_COPIES)('removes an unedited copy of the shipped file %s', (fixture) => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, 'Libadwaita.json');
        fs.copyFileSync(path.join(fixturesDirectory, fixture), targetPath);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(fs.existsSync(targetPath)).toBe(false);
    });

    test('keeps an edited copy as the user\'s own theme', () => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, 'Libadwaita.json');
        const edited = JSON.parse(fs.readFileSync(path.join(fixturesDirectory, 'pr-870-Libadwaita.json'), 'utf8'));
        edited.quote_text_color = 'rgba(1, 2, 3, 1)';
        const userContent = `${JSON.stringify(edited, null, 4)}\n`;
        fs.writeFileSync(targetPath, userContent);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(fs.readFileSync(targetPath, 'utf8')).toBe(userContent);
    });

    test('does not touch Libadwaita Dark.json', () => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, 'Libadwaita Dark.json');
        const bundled = fs.readFileSync(path.join(bundledThemesDirectory, 'Libadwaita Dark.json'));
        fs.writeFileSync(targetPath, bundled);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(sha256(fs.readFileSync(targetPath))).toBe(sha256(bundled));
    });
});

describe('bundled theme text contrast revision', () => {
    const themeFile = 'Everforest Dark.json';
    const previousCopy = () => fs.readFileSync(path.join(testsDirectory, 'support', 'fixtures', 'stale-bundled-themes', themeFile));

    test('replaces an unmodified copy of the previous bundled theme with the revised one', () => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, themeFile);
        fs.writeFileSync(targetPath, previousCopy());

        contentManager.reconcileManagedBundledThemes(directories);

        const reconciled = fs.readFileSync(targetPath);
        expect(sha256(reconciled)).toBe(sha256(fs.readFileSync(path.join(bundledThemesDirectory, themeFile))));
        expect(sha256(reconciled)).not.toBe(sha256(previousCopy()));
    });

    test('leaves an edited copy of the previous bundled theme untouched', () => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, themeFile);
        const edited = JSON.parse(previousCopy().toString('utf8'));
        edited.italics_text_color = 'rgba(200, 120, 90, 0.5)';
        const userContent = `${JSON.stringify(edited, null, 4)}\n`;
        fs.writeFileSync(targetPath, userContent);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(fs.readFileSync(targetPath, 'utf8')).toBe(userContent);
    });

    // The versions of these themes from before the first revision, which no earlier stale list named.
    test.each([
        ['Dark V 1.0', 'Dark V 1.0 (2024-06).json'],
        ['Dark V 1.0', 'Dark V 1.0 (2024-08).json'],
        ['Black Orange', 'Black Orange (2026-05).json'],
    ])('replaces an unmodified copy of an older version of %s (%s) with the bundled theme', (name, olderCopy) => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, `${name}.json`);
        const older = fs.readFileSync(path.join(testsDirectory, 'support', 'fixtures', 'stale-bundled-themes', 'older-versions', olderCopy));
        fs.writeFileSync(targetPath, older);

        contentManager.reconcileManagedBundledThemes(directories);

        const reconciled = fs.readFileSync(targetPath);
        expect(sha256(reconciled)).toBe(sha256(fs.readFileSync(path.join(bundledThemesDirectory, `${name}.json`))));
        expect(sha256(reconciled)).not.toBe(sha256(older));
    });

    test('leaves an edited copy of an older version of Black Orange untouched', () => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, 'Black Orange.json');
        const edited = JSON.parse(fs.readFileSync(path.join(testsDirectory, 'support', 'fixtures', 'stale-bundled-themes', 'older-versions', 'Black Orange (2026-05).json'), 'utf8'));
        edited.italics_text_color = 'rgba(200, 120, 90, 0.5)';
        const userContent = `${JSON.stringify(edited, null, 4)}\n`;
        fs.writeFileSync(targetPath, userContent);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(fs.readFileSync(targetPath, 'utf8')).toBe(userContent);
    });

    test('does not create a copy the user no longer has', () => {
        const directories = makeThemesDirectory();

        contentManager.reconcileManagedBundledThemes(directories);

        expect(fs.existsSync(path.join(directories.themes, themeFile))).toBe(false);
    });
});

describe('bundled theme revisions that only pre-release builds shipped', () => {
    const stalePath = (...parts) => path.join(testsDirectory, 'support', 'fixtures', ...parts);

    test.each([
        ['Everforest Dark.json', stalePath('stale-bundled-themes', 'pre-release', 'Everforest Dark.json')],
        ['Libadwaita Light.json', stalePath('stale-libadwaita-themes', 'pre-release', 'Libadwaita Light.json')],
    ])('replaces an unmodified pre-release copy of %s with the bundled theme', (themeFile, fixturePath) => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, themeFile);
        fs.copyFileSync(fixturePath, targetPath);

        contentManager.reconcileManagedBundledThemes(directories);

        const bundled = fs.readFileSync(path.join(bundledThemesDirectory, themeFile));
        expect(sha256(fs.readFileSync(targetPath))).toBe(sha256(bundled));
        expect(sha256(fs.readFileSync(fixturePath))).not.toBe(sha256(bundled));
    });

    test('leaves an edited pre-release copy untouched', () => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, 'Everforest Dark.json');
        const edited = JSON.parse(fs.readFileSync(stalePath('stale-bundled-themes', 'pre-release', 'Everforest Dark.json'), 'utf8'));
        edited.bot_mes_blur_tint_color = 'rgba(1, 2, 3, 0.5)';
        const userContent = `${JSON.stringify(edited, null, 4)}\n`;
        fs.writeFileSync(targetPath, userContent);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(fs.readFileSync(targetPath, 'utf8')).toBe(userContent);
    });
});

describe('bundled themes whose field focus edge takes the focus ring', () => {
    const fixtureDirectory = path.join(testsDirectory, 'support', 'fixtures', 'stale-bundled-themes', 'field-focus-edge');
    const fixture = name => fs.readFileSync(path.join(fixtureDirectory, `${name}.json`));
    const bundled = name => fs.readFileSync(path.join(bundledThemesDirectory, `${name}.json`));
    const THEMES = ['Verdant', 'Verdant Light', 'Hacker-Terminal-Light'];
    // The copy of the last release, and the one of revision 1 of the text colours (on staging, not yet released).
    const OLDER_COPIES = [
        ['Verdant', 'Verdant (release)'],
        ['Verdant Light', 'Verdant Light (release)'],
        ['Verdant Light', 'Verdant Light (revision 1)'],
        ['Hacker-Terminal-Light', 'Hacker-Terminal-Light (release)'],
        ['Hacker-Terminal-Light', 'Hacker-Terminal-Light (revision 1)'],
    ];

    test.each(THEMES)('a new install seeds the bundled %s with the ring as its field edge', async (name) => {
        const directories = makeThemesDirectory();
        const folder = path.join(bundledThemesDirectory, '..');
        const index = THEMES.map(theme => ({ filename: `themes/${theme}.json`, type: 'theme', folder }));

        // A content directory without a manifest manages no card, so only the themes are seeded.
        const managedDirectory = fs.mkdtempSync(path.join(directories.root, 'no-manifest-'));

        await contentManager.seedContentForUser(index, directories, [], { managedDirectory });

        const seeded = fs.readFileSync(path.join(directories.themes, `${name}.json`));
        expect(sha256(seeded)).toBe(sha256(bundled(name)));
        expect(JSON.parse(seeded.toString('utf8')).custom_css).toContain('border-color: var(--sb-entry-focus-border) !important;');
    });

    test.each(OLDER_COPIES)('replaces an unmodified older copy of %s (%s) with the bundled theme', (name, copy) => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, `${name}.json`);
        fs.writeFileSync(targetPath, fixture(copy));

        contentManager.reconcileManagedBundledThemes(directories);

        expect(sha256(fs.readFileSync(targetPath))).toBe(sha256(bundled(name)));
        expect(sha256(fixture(copy))).not.toBe(sha256(bundled(name)));
    });

    test.each(OLDER_COPIES)('leaves an edited older copy of %s (%s) untouched', (name, copy) => {
        const directories = makeThemesDirectory();
        const targetPath = path.join(directories.themes, `${name}.json`);
        const edited = JSON.parse(fixture(copy).toString('utf8'));
        edited.italics_text_color = 'rgba(200, 120, 90, 0.5)';
        const userContent = `${JSON.stringify(edited, null, 4)}\n`;
        fs.writeFileSync(targetPath, userContent);

        contentManager.reconcileManagedBundledThemes(directories);

        expect(fs.readFileSync(targetPath, 'utf8')).toBe(userContent);
    });
});
