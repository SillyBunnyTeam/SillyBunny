import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BASELINE_CONDITIONS, colourOf } from './helpers/css-colour.js';
import { rootScopeOf, toneOf } from './helpers/toast-theme-colours.js';

// The shared focus ring is Accent at 80% (DESIGN.md Elevation, Focus Ring), libadwaita's `$focus_border_opacity_hc`. At its default
// 50% the ring falls under WCAG 2.2 SC 1.4.11's 3:1 in most bundled themes; 80% clears every control that
// tests/focus-ring-surface-contrast.test.js and the keyboard audit name. A theme may recolour the ring but not draw it fainter, so
// this test reads the ring's alpha as the page computes it, in every bundled theme, in both tones, with and without more contrast.
const themesDirectory = new URL('../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));

const RING_ALPHA_FLOOR = 0.8;
const MORE_CONTRAST = new Set([...BASELINE_CONDITIONS, '@media (prefers-contrast: more)']);

/** The tokens that carry the ring: the outline of a switch, a checkbox and a radio, and every inset ring and field edge. */
const RING_TOKENS = ['--sb-focus-ring', '--sb-focus-ring-color'];

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));

/** Every stylesheet and HTML page of the app that is not vendored. */
function appSheets(directory = publicDirectory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) return ['lib', 'node_modules', 'third-party'].includes(entry.name) ? [] : appSheets(full);
        return /\.(css|html)$/.test(entry.name) ? [full] : [];
    });
}

const alphaOf = (theme, token, conditions) => colourOf(`var(${token})`, rootScopeOf(theme, conditions)).alpha;

describe('the shared focus ring is Accent at 80% or stronger', () => {
    test('covers every bundled theme, in both tones', () => {
        expect(themes.map(theme => `${theme.name}.json`)).toEqual(themeFiles);
        expect(new Set(themes.map(toneOf))).toEqual(new Set(['dark', 'light']));
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s draws the ring at 0.80 or more, also under prefers-contrast: more', (_name, theme) => {
        const alphas = Object.fromEntries(RING_TOKENS.flatMap(token => [
            [`${token}`, alphaOf(theme, token)],
            [`${token} (more contrast)`, alphaOf(theme, token, MORE_CONTRAST)],
        ]));
        const under = Object.entries(alphas).filter(([, alpha]) => alpha < RING_ALPHA_FLOOR - 1e-6);

        expect(under.map(([name, alpha]) => `${name}: ${alpha.toFixed(3)}`)).toEqual([]);
    });

    test('more contrast never weakens the ring of any theme', () => {
        const weaker = themes.flatMap(theme => RING_TOKENS
            .filter(token => alphaOf(theme, token, MORE_CONTRAST) < alphaOf(theme, token) - 1e-6)
            .map(token => `${theme.name} ${token}`));

        expect(weaker).toEqual([]);
    });

    test('only the theme sheet and the login page declare the ring tokens, so a surface cannot draw a fainter ring of its own', () => {
        const declaring = appSheets()
            .filter(file => /--sb-focus-ring(?:-color)?\s*:/.test(readFileSync(file, 'utf8')))
            .map(file => path.relative(publicDirectory, file));

        expect(declaring).toEqual(['css/login.css', 'css/sillybunny-theme.css']);
    });

    test('the login page, which sits outside the shell and repeats its tokens, draws the same ring', () => {
        const login = readFileSync(path.join(publicDirectory, 'css', 'login.css'), 'utf8');
        const declared = name => [...login.matchAll(new RegExp(`${name}:\\s*([^;]+);`, 'g'))].map(match => match[1]);

        expect(declared('--sb-focus-ring')).toEqual(['color-mix(in srgb, var(--sb-accent) 80%, transparent)']);
        expect(declared('--sb-focus-ring-color')).toEqual(['var(--sb-focus-ring)']);
    });
});
