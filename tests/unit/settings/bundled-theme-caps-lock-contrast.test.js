import { describe, expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';

import { contrastRatio } from '../../support/helpers/css-colour.js';

const themesDirectory = new URL('../../../default/content/themes/', import.meta.url);
const themeFiles = readdirSync(themesDirectory).filter(file => file.endsWith('.json')).sort();
const themes = themeFiles.map(file => JSON.parse(readFileSync(new URL(file, themesDirectory), 'utf8')));
const MINIMUM_CONTRAST = 3;
const CAPS_LOCK_OPACITY = 0.8;

function rgb(value) {
    const channels = /^rgba?\(([^)]+)\)$/.exec(value)?.[1].split(',').slice(0, 3).map(Number);
    if (!channels) throw new Error(`Not an rgb() colour: ${value}`);
    return channels;
}

function paintedForeground(theme, opacity) {
    const foreground = rgb(theme.main_text_color);
    const blur = rgb(theme.blur_tint_color);
    const surface = blur.map((channel, index) => channel * 0.9 + foreground[index] * 0.1);
    return {
        foreground: foreground.map((channel, index) => channel * opacity + surface[index] * (1 - opacity)),
        surface,
    };
}

describe('bundled theme Caps Lock indicator contrast', () => {
    test('covers every bundled theme', () => {
        expect(themes.length).toBeGreaterThan(0);
        expect(themes.map(theme => `${theme.name}.json`)).toEqual(themeFiles);
    });

    test.each(themes.map(theme => [theme.name, theme]))('%s gives the indicator at least 3:1 contrast', (_name, theme) => {
        const { foreground, surface } = paintedForeground(theme, CAPS_LOCK_OPACITY);
        expect(contrastRatio(foreground, surface)).toBeGreaterThanOrEqual(MINIMUM_CONTRAST);
    });

    test('the former quiet-mark opacity fails the non-text contrast minimum', () => {
        const ratios = themes.map(theme => {
            const { foreground, surface } = paintedForeground(theme, 0.3);
            return contrastRatio(foreground, surface);
        });
        expect(Math.min(...ratios)).toBeLessThan(MINIMUM_CONTRAST);
    });
});
