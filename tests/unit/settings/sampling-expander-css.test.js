import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const css = readFileSync(new URL('../../../public/css/sillybunny-tabs/220-row-controls-and-expanders.css', import.meta.url), 'utf8');

describe('sampling expander row CSS', () => {
    test('centres the title block against the slider with or without a subtitle', () => {
        expect(css).toMatch(/\.ds-row-expander__toggle\s*\{[^}]*align-items:\s*center;/s);
    });

    test('keeps transmission help on the wire row instead of duplicating it as a sampler block', () => {
        expect(css).not.toContain('.sb-sampling-wire-help');
    });
});
