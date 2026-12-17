import { describe, expect, test } from '@jest/globals';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webfontsRoot = fileURLToPath(new URL('../../../public/webfonts/', import.meta.url));
const WOFF2_SIGNATURE = 'wOF2';
const TRUETYPE_SIGNATURE = '00010000';

// The family name is what a stored font choice and a CSS stack match on, so it never follows
// the font file's internal name ("Inter Variable", "Public Sans Thin").
const PRESET_FAMILIES = Object.freeze({
    Inter: { name: 'Inter', formats: ['woff2'] },
    JetBrainsMono: { name: 'JetBrains Mono', formats: ['truetype'] },
    Roboto: { name: 'Roboto', formats: ['truetype'] },
    PublicSans: { name: 'Public Sans', formats: ['truetype'] },
    SourceSerif4: { name: 'Source Serif 4', formats: ['woff2'] },
});

function listFiles(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const entryPath = path.join(directory, entry.name);
        return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
    });
}

function relativeToWebfonts(filePath) {
    return path.relative(webfontsRoot, filePath).split(path.sep).join('/');
}

function readFontUrls(stylesheetPath) {
    const css = readFileSync(stylesheetPath, 'utf8');
    return [...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map(match => match[2]);
}

const allFiles = listFiles(webfontsRoot);
const woff2Files = allFiles.filter(file => file.endsWith('.woff2'));
const ttfFiles = allFiles.filter(file => file.endsWith('.ttf'));
const stylesheets = allFiles.filter(file => file.endsWith('stylesheet.css'));
const adwaitaFamilies = readdirSync(webfontsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('Adwaita'))
    .map(entry => entry.name);
const keyedFamilies = [...adwaitaFamilies, ...Object.keys(PRESET_FAMILIES)];

function readFontFaces(family) {
    const css = readFileSync(path.join(webfontsRoot, family, 'stylesheet.css'), 'utf8');
    return [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map(match => {
        const declaration = property => match[1].match(new RegExp(`${property}\\s*:\\s*([^;]+);`))?.[1].trim();
        return {
            family: declaration('font-family')?.replace(/^['"]|['"]$/g, ''),
            style: declaration('font-style'),
            display: declaration('font-display'),
            src: declaration('src'),
        };
    });
}

describe('bundled webfonts', () => {
    test('finds the font files this suite guards', () => {
        expect(woff2Files.length).toBeGreaterThan(0);
        expect(stylesheets.length).toBeGreaterThan(0);
        expect(adwaitaFamilies.length).toBeGreaterThan(0);
    });

    // A raw TrueType file (first bytes 00 01 00 00) saved as .woff2 loads without any HTTP
    // error. The browser only discards it while decoding, then falls back to the next font.
    test.each(woff2Files.map(relativeToWebfonts))('%s is a real WOFF2 file', relativePath => {
        const signature = readFileSync(path.join(webfontsRoot, relativePath)).subarray(0, 4).toString('latin1');
        expect(signature).toBe(WOFF2_SIGNATURE);
    });

    // The OpenType sanitizer of a browser rejects a woff2 file saved as .ttf and the reverse only
    // when it decodes the file, so the signature has to match the extension here.
    test.each(ttfFiles.map(relativeToWebfonts))('%s is a real TrueType file', relativePath => {
        const signature = readFileSync(path.join(webfontsRoot, relativePath)).subarray(0, 4).toString('hex');
        expect(signature).toBe(TRUETYPE_SIGNATURE);
    });

    test.each(stylesheets.map(relativeToWebfonts))('%s only references existing files', relativePath => {
        const stylesheetPath = path.join(webfontsRoot, relativePath);
        const missing = readFontUrls(stylesheetPath)
            .map(url => url.split(/[?#]/)[0])
            .filter(url => !existsSync(path.resolve(path.dirname(stylesheetPath), url)));
        expect(missing).toEqual([]);
    });

    // The service worker caches /webfonts/ by full URL, so a rebuilt font under an unchanged URL
    // is served stale. The Noto stylesheets are unmodified upstream files without a key; the
    // Adwaita sheets are SillyBunny's, so their bytes can change and the key must change with them.
    // The preset sheets are SillyBunny's too, and a release bump replaces their files.
    test.each(keyedFamilies)('%s font URLs carry a ?v= cache key', family => {
        const urls = readFontUrls(path.join(webfontsRoot, family, 'stylesheet.css'));
        expect(urls.length).toBeGreaterThan(0);
        expect(urls.filter(url => !/\?v=[\w.-]+$/.test(url))).toEqual([]);
    });

    // A page links a font sheet and may preload a font file of it. The key of the sheet link is the hash of the sheet, which
    // `npm run stamp:css` writes and `stylesheet-cache-keys.test.js` checks. The key of a preload must be the key of the
    // font URL inside the sheet, so that the preload and the sheet fetch one URL.
    describe.each(['index.html', 'login.html'])('%s font links', (page) => {
        const html = readFileSync(fileURLToPath(new URL(`../../../public/${page}`, import.meta.url)), 'utf8');
        const links = [...html.matchAll(/(?:href|data-sb-href)="webfonts\/([^/"]+)\/([^"?]+)(?:\?v=([\w.-]+))?"/g)]
            .map(match => ({ family: match[1], file: match[2], key: match[3] }))
            .filter(link => keyedFamilies.includes(link.family));

        test('finds the font links that this suite guards', () => {
            expect(links.length).toBeGreaterThan(0);
        });

        test.each(links.map(link => [`${link.family}/${link.file}`, link]))('%s has the key of the font URLs in its stylesheet', (_name, link) => {
            const keys = new Set(readFontUrls(path.join(webfontsRoot, link.family, 'stylesheet.css')).map(url => url.match(/\?v=([\w.-]+)$/)?.[1]));

            expect(keys.size).toBe(1);
            // The sheet link carries the hash that `npm run stamp:css` writes for the sheet itself.
            const expectedKey = link.file === 'stylesheet.css' ? /^[0-9a-f]{10}$/ : new RegExp(`^${[...keys][0]}$`);
            expect(link.key).toMatch(expectedKey);
        });
    });

    describe.each(Object.entries(PRESET_FAMILIES))('%s preset', (directory, preset) => {
        const directoryPath = path.join(webfontsRoot, directory);

        test('ships its licence beside the fonts', () => {
            const licences = readdirSync(directoryPath).filter(name => /^(LICENSE|OFL)(\.|$)/.test(name));
            expect(licences.length).toBeGreaterThan(0);
            for (const licence of licences) {
                expect(readFileSync(path.join(directoryPath, licence), 'utf8')).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/i);
            }
        });

        test('declares the exact family name with an upright and an italic face', () => {
            const faces = readFontFaces(directory);
            expect(faces.map(face => face.family)).toEqual([preset.name, preset.name]);
            expect(faces.map(face => face.style).sort()).toEqual(['italic', 'normal']);
            expect(faces.map(face => face.display)).toEqual(['swap', 'swap']);
        });

        test('names each file with the format its bytes are in', () => {
            for (const face of readFontFaces(directory)) {
                const [, file, format] = face.src.match(/url\('([^'?]+)[^']*'\)\s*format\('(\w+)'\)/);
                expect(preset.formats).toContain(format);
                expect(file.endsWith(format === 'woff2' ? '.woff2' : '.ttf')).toBe(true);
            }
        });
    });
});
