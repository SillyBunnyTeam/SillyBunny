import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { parse } from '@adobe/css-tools';

const sheet = name => readFileSync(new URL(`../../../public/css/sillybunny-${name}.css`, import.meta.url), 'utf8');
const theme = sheet('theme');
const entities = sheet('entity-list');
const editor = sheet('character-editor');

function rule(source, selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return source.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`))?.[1] ?? '';
}

function luminance(channels) {
    return channels.map(channel => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }).reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index], 0);
}

const mix = (first, second, weight) => first.map((value, index) => value * weight + second[index] * (1 - weight));
const contrast = (first, second) => (Math.max(luminance(first), luminance(second)) + 0.05) / (Math.min(luminance(first), luminance(second)) + 0.05);

function hoverRules(source) {
    const matches = [];
    const visit = (rules, hover = false) => {
        for (const entry of rules) {
            const guarded = hover || (entry.type === 'media' && /\(hover:\s*hover\)/.test(entry.media));
            for (const selector of entry.selectors ?? []) {
                if (selector.includes(':hover') && /sb-boolean-radio-option|menu_button_primary|popup-button-ok/.test(selector)) matches.push({ selector, guarded });
            }
            if (entry.rules) visit(entry.rules, guarded);
        }
    };
    visit(parse(source).stylesheet.rules);
    return matches;
}

describe('Characters menu contrast and token contracts', () => {
    test('segmented and primary hover fills require hover capability, not press state', () => {
        const matches = hoverRules(theme);
        expect(matches.length).toBeGreaterThan(0);
        expect(matches.every(match => match.guarded)).toBe(true);
        expect(theme).toMatch(/\.menu_button\.menu_button_primary[^{}]*:active/);
    });

    test('keeps dark favorites gold and uses readable gold on light row states', () => {
        const scope = ':is(.sb-character-list, #rm_group_members, #rm_group_add_members)';
        expect(rule(entities, scope)).toContain('--sb-favorite-ink: var(--golden);');
        const light = rule(entities, `:root[data-sb-surface-tone='light'] ${scope}`);
        const weight = Number(light.match(/var\(--golden\)\s+(\d+)%/)?.[1]) / 100;
        const golden = [248, 211, 0];
        const body = [51, 51, 56];
        const ink = mix(golden, body, weight);
        expect(ink[0]).toBeGreaterThan(ink[1]);
        expect(ink[1]).toBeGreaterThan(ink[2]);
        for (const fill of [0, 0.07, 0.1, 0.13, 0.16]) {
            expect(contrast(ink, mix(body, [250, 250, 251], fill))).toBeGreaterThanOrEqual(4.5);
        }
    });

    test('selected toggles use body ink on a raised fill and draw the focus ring outside the toggle', () => {
        const selector = '.sb-boolean-radio-option > input[type="radio"]';
        expect(rule(theme, '.sb-boolean-radio-option > span')).toContain('color: var(--SmartThemeBodyColor);');
        expect(rule(theme, `${selector}:checked + span`)).toContain('background: var(--sb-toggle-raised-bg);');
        expect(rule(theme, `${selector}:checked + span`)).not.toMatch(/color:/);
        expect(rule(theme, `${selector}:focus-visible + span`)).toContain('outline: 2px solid var(--sb-focus-ring-color);');
        expect(rule(theme, `${selector}:focus-visible + span`)).toContain('outline-offset: 0;');
        expect(rule(theme, `${selector}:focus-visible + span`)).not.toContain('box-shadow');
    });

    test('migrated placeholders override the legacy important color', () => {
        for (const [source, selector] of [
            [editor, '.sb-editor-sheet .text_pole::placeholder'],
            [sheet('character-list'), '.sb-character-list .text_pole::placeholder'],
            [sheet('editor-shell'), '.sb-list-editor .text_pole::placeholder'],
            [sheet('tag-manager'), '#tag_view_list .text_pole::placeholder'],
        ]) {
            expect(rule(source, selector)).toContain('color: var(--sb-input-placeholder) !important;');
        }
        expect(rule(editor, '.ds-field-subtitle')).toContain('opacity: 1;');
    });

    test('tinted small text uses body ink rather than another alpha layer', () => {
        for (const selector of ['.ds-entity-row__badge', '.ds-entity-row:is(.is-selected, .is-selection-selected) .ds-entity-row__subtitle']) {
            expect(rule(entities, selector)).toContain('color: var(--SmartThemeBodyColor);');
        }
        expect(rule(entities, '.ds-entity-row__tags .tag.sb-tag-overflow')).toContain('color: var(--SmartThemeBodyColor) !important;');
    });

    test('the Tag Manager row subtitle takes the muted ink of the shared rows', () => {
        expect(rule(entities, '.ds-entity-row__subtitle')).toContain('color: var(--sb-muted-fg);');
        expect(sheet('tag-manager')).not.toMatch(/\.ds-entity-row__subtitle/);
        expect(sheet('tag-manager')).not.toMatch(/color:\s*var\(--SmartThemeBodyColor\)\s*!important/);
    });

    test('editor chrome uses shared motion and prefixed sticky geometry', () => {
        expect(rule(editor, '.sb-editor-header')).toMatch(/position: -webkit-sticky;\s*position: sticky;/);
        expect(editor).not.toContain('max-height 200ms ease');
        expect(theme).toContain('--sb-transition-fast: var(--sb-duration-fast)');
        expect(theme).not.toContain('transition: transform 100ms var(--sb-ease-out)');
        expect(rule(editor, '#right-nav-panel.openDrawer #rm_ch_create_block')).toContain('scrollbar-gutter: auto;');
        expect(rule(theme, '.select2-container--default .select2-results__options')).toContain('background-color: var(--sb-layer-popover);');
    });

    test('Select2 and Quick Reply menu rows are 32px on fine pointers and 44px on coarse pointers, the coarse rule last', () => {
        const heights = selector => {
            const found = { fine: [], coarse: [] };
            const positions = { fine: [], coarse: [] };
            let position = 0;
            const visit = (rules, coarse = false) => {
                for (const entry of rules) {
                    position++;
                    const height = entry.declarations?.find(declaration => declaration.property === 'height')?.value;
                    if (entry.selectors?.includes(selector) && height) {
                        found[coarse ? 'coarse' : 'fine'].push(height);
                        positions[coarse ? 'coarse' : 'fine'].push(position);
                    }
                    if (entry.rules) visit(entry.rules, coarse || (entry.type === 'media' && /pointer:\s*coarse/.test(entry.media)));
                }
            };
            visit(parse(theme).stylesheet.rules);
            return { found, positions };
        };
        for (const selector of ['.select2-container--default .select2-results__option', '.list-group.ctx-menu .list-group-item']) {
            const { found, positions } = heights(selector);
            expect(found).toEqual({ fine: ['32px'], coarse: ['44px'] });
            // Equal specificity, so only source order lets the coarse height win.
            expect(positions.coarse[0]).toBeGreaterThan(positions.fine[0]);
        }
    });

    test('migrated cards and overlays use their own radius roles without decorative accent', () => {
        expect(rule(editor, '.sb-editor-sheet .ds-pref-group')).toContain('border-radius: var(--sb-radius-card);');
        expect(rule(sheet('editor-shell'), '.sb-list-editor .ds-pref-group')).toContain('border-radius: var(--sb-radius-card);');
        // Import's groups are the shared groups; their frame is held equal to the editor's by the framing check of character-import.e2e.js.
        expect(sheet('character-import')).not.toMatch(/\.ds-pref-group/);
        expect(sheet('tag-manager')).not.toContain('--sb-radius-dialog');
        // The Tag Manager sheet is the shared dialog frame (sillybunny-editor/dialog.js).
        expect(rule(theme, '.sb-dialog-host[data-presentation=\'sheet\'] .sb-dialog')).toContain('border-radius: var(--sb-radius-overlay) var(--sb-radius-overlay) 0 0;');
        expect(rule(sheet('editor-shell'), '.sb-status-page__icon')).toContain('color: var(--sb-muted-fg);');
    });
});
