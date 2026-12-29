/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

jest.unstable_mockModule('../../../public/script.js', () => ({ displayVersion: 'SillyBunny 0.0.0' }));
jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings: {}, extensionNames: [] }));
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
// The window shell is not under test; mocking it keeps its dependency tree out of this contract.
jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/dialog.js', () => ({ openDialog: jest.fn() }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-window-styles.js', () => ({ ensureWindowStyles: jest.fn() }));
jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ copyText: jest.fn(), download: jest.fn() }));

const { renderReleaseNotes } = await import('../../../public/scripts/sillybunny-about.js');
const { parseReleaseNotes } = await import('../../../public/scripts/sillybunny-release-notes.js');
const { WHATS_NEW } = await import('../../../public/scripts/sillybunny-whats-new.js');

/** @param {string} markdown */
function render(markdown) {
    const host = document.createElement('div');
    host.append(...renderReleaseNotes(markdown));
    return host;
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('the release notes page', () => {
    test('renders a paragraph as a p, a heading as an h4 and a list as a ul', () => {
        const host = render('Intro text.\n\n### Fixed\n- One\n- Two');

        expect([...host.children].map(child => child.tagName)).toEqual(['P', 'H4', 'UL']);
        expect(host.querySelector('p').textContent).toBe('Intro text.');
        expect(host.querySelector('h4').textContent).toBe('Fixed');
        expect([...host.querySelectorAll('li')].map(item => item.textContent)).toEqual(['One', 'Two']);
    });

    test('nests a child list inside the item it belongs to', () => {
        const host = render('- Parent\n  - Child one\n  - Child two\n- Sibling');

        const items = host.querySelector('ul').children;
        expect(items).toHaveLength(2);
        expect(items[0].querySelector(':scope > ul').children).toHaveLength(2);
        expect(items[0].firstChild.textContent).toBe('Parent');
        expect(items[1].querySelector('ul')).toBeNull();
    });

    test('renders bold, emphasis and inline code as strong, em and code', () => {
        const host = render('A **bold** and *slanted* word with `code`.');

        expect(host.querySelector('strong').textContent).toBe('bold');
        expect(host.querySelector('em').textContent).toBe('slanted');
        expect(host.querySelector('code').textContent).toBe('code');
        expect(host.querySelector('p').textContent).toBe('A bold and slanted word with code.');
    });

    test('renders a new line inside a paragraph as a br, so a bold lead line stays above its text', () => {
        const host = render('**Highlights: Chat Archives**\nChat Archives is a feature that is new.');

        expect(host.children).toHaveLength(1);
        const paragraph = host.querySelector('p');
        expect([...paragraph.childNodes].map(node => node.nodeName)).toEqual(['STRONG', 'BR', '#text']);
        expect(paragraph.querySelector('strong').textContent).toBe('Highlights: Chat Archives');
        expect(paragraph.lastChild.textContent).toBe('Chat Archives is a feature that is new.');
    });

    test('nests inline marks, such as code inside bold', () => {
        const host = render('**Use `npm ci` here**');

        expect(host.querySelector('strong > code').textContent).toBe('npm ci');
    });

    test('opens a link in a new tab without handing over the opener', () => {
        const host = render('See [the issue](https://example.com/issues/1) now.');

        const link = host.querySelector('a');
        expect(link.getAttribute('href')).toBe('https://example.com/issues/1');
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
        expect(link.textContent).toBe('the issue');
    });

    test('shows markup-like text as text, never as elements', () => {
        const host = render('Write \\<b>bold\\</b> and a `<script>` tag.');

        expect(host.querySelector('b')).toBeNull();
        expect(host.querySelector('script')).toBeNull();
        expect(host.querySelector('p').textContent).toBe('Write <b>bold</b> and a <script> tag.');
    });

    test('falls back to plain paragraphs and warns when the notes are outside the subset', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        const host = render('First paragraph.\n\n| a | b |\n| - | - |\n\nLast paragraph.');

        expect([...host.children].map(child => child.tagName)).toEqual(['P', 'P', 'P']);
        expect(host.children[0].textContent).toBe('First paragraph.');
        expect(host.children[2].textContent).toBe('Last paragraph.');
        expect(host.querySelector('table')).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
    });

    test('falls back to plain paragraphs on CRLF input too when outside the subset', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        const host = render('First paragraph.\r\n\r\n| a | b |\r\n| - | - |\r\n\r\nLast paragraph.');

        expect([...host.children].map(child => child.tagName)).toEqual(['P', 'P', 'P']);
        expect(host.children[0].textContent).toBe('First paragraph.');
        expect(host.children[2].textContent).toBe('Last paragraph.');
        expect(warn).toHaveBeenCalledTimes(1);
    });

    test('renders every block of the generated module without leaking raw markdown markers', () => {
        const blocks = parseReleaseNotes(WHATS_NEW.notes);
        const host = render(WHATS_NEW.notes);
        const expectedTags = blocks.map(block => (block.type === 'heading' ? 'H4' : block.type === 'list' ? 'UL' : 'P'));
        // Inline code keeps its text as written, so a literal marker quoted in code is not a leak.
        const textOutsideCode = host.cloneNode(true);
        textOutsideCode.querySelectorAll('code').forEach(code => code.remove());

        expect(blocks.length).toBeGreaterThan(0);
        expect([...host.children].map(child => child.tagName)).toEqual(expectedTags);
        expect(textOutsideCode.textContent).not.toContain('###');
        expect(textOutsideCode.textContent).not.toContain('**');
    });
});
