import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const tabsCss = readFileSync(new URL('../../../public/css/sillybunny-tabs/220-row-controls-and-expanders.css', import.meta.url), 'utf8');
const settingsCss = readFileSync(new URL('../../../public/css/sillybunny-settings/240-settings-categories-and-rows.css', import.meta.url), 'utf8');
const samplingCss = readFileSync(new URL('../../../public/css/sillybunny-settings/210-sampling-and-prompting.css', import.meta.url), 'utf8');
const composedSheets = ['sillybunny-theme.css', 'sillybunny-tabs.css', 'sillybunny-settings.css']
    .map(name => readFileSync(new URL(`../../../public/css/${name}`, import.meta.url), 'utf8'));

describe('sampling expander row CSS', () => {
    test('centres the title block against the slider with or without a subtitle', () => {
        expect(tabsCss).toMatch(/\.ds-row-expander__toggle\s*\{[^}]*align-items:\s*center;/s);
    });

    test('lets a sampler header move its slider under the title when the two do not fit', () => {
        expect(samplingCss).toMatch(/\.ds-row-slider\.ds-row-expander__header\s*\{[^}]*flex-wrap:\s*wrap;/s);
    });

    test('formats transmission help on the actual wire row subtitle', () => {
        expect(settingsCss).toMatch(/\.sb-sampling-wire\s*>\s*\.ds-row-text,\s*[^{]+\.sb-sampling-wire\s*>\s*\.ds-row-text\s*>\s*\.ds-row-subtitle\s*\{[^}]*flex:\s*0\s+0\s+100%;/s);
        expect(settingsCss).toMatch(/\.sb-sampling-wire\s*>\s*\.ds-row-text\s*>\s*\.ds-row-subtitle\s*\{[^}]*white-space:\s*pre-line;/s);
    });
});

describe('the sampler headers', () => {
    test('take their height from the row tokens: no rule sets the min-height of a sampler header', () => {
        const rules = composedSheets.flatMap(css => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)])
            .filter(([, selector, body]) => selector.includes('.ds-row-expander__header') && /(^|[\s;])min-height\s*:/.test(body))
            .map(([, selector]) => selector.replace(/\s+/g, ' ').trim());
        expect(rules).toEqual([]);
    });
});
