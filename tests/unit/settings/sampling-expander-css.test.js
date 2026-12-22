import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const tabsCss = readFileSync(new URL('../../../public/css/sillybunny-tabs/220-row-controls-and-expanders.css', import.meta.url), 'utf8');
const settingsCss = readFileSync(new URL('../../../public/css/sillybunny-settings/240-settings-categories-and-rows.css', import.meta.url), 'utf8');

describe('sampling expander row CSS', () => {
    test('centres the title block against the slider with or without a subtitle', () => {
        expect(tabsCss).toMatch(/\.ds-row-expander__toggle\s*\{[^}]*align-items:\s*center;/s);
    });

    test('formats transmission help on the actual wire row subtitle', () => {
        expect(settingsCss).toMatch(/\.sb-sampling-wire\s*>\s*\.ds-row-text,\s*[^{]+\.sb-sampling-wire\s*>\s*\.ds-row-text\s*>\s*\.ds-row-subtitle\s*\{[^}]*flex:\s*0\s+0\s+100%;/s);
        expect(settingsCss).toMatch(/\.sb-sampling-wire\s*>\s*\.ds-row-text\s*>\s*\.ds-row-subtitle\s*\{[^}]*white-space:\s*pre-line;/s);
    });
});
