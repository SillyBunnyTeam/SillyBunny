/** @jest-environment jsdom */
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

const indexHtml = readFileSync(new URL('../../../public/index.html', import.meta.url), 'utf8');
const template = new DOMParser().parseFromString(indexHtml, 'text/html').querySelector('#entry_edit_template');

describe('World Info entry title', () => {
    // setCommentPlaceholder() writes the entry's keywords as the placeholder. The locale observer translates every
    // inserted node that has data-i18n, so a binding here replaces the keywords with the generic text in any translated UI.
    test('has no translation binding that would overwrite the keyword placeholder', () => {
        const title = template?.querySelector('textarea[name="comment"]');

        expect(title).not.toBeNull();
        expect(title.getAttribute('placeholder')).toBe('Entry Title/Memo');
        expect(title.hasAttribute('data-i18n')).toBe(false);
    });
});
