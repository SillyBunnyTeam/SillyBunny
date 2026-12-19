import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

import { ReleaseNotesError, parseReleaseNotes, splitChangelog } from '../../../public/scripts/sillybunny-release-notes.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const text = value => ({ type: 'text', text: value });
const strong = (...children) => ({ type: 'strong', children });
const emphasis = (...children) => ({ type: 'emphasis', children });
const code = value => ({ type: 'code', text: value });
const link = (href, ...children) => ({ type: 'link', href, children });
const lineBreak = { type: 'break' };

/** @returns {ReleaseNotesError} */
function errorOf(markdown) {
    try {
        parseReleaseNotes(markdown);
    } catch (error) {
        return error;
    }
    throw new Error(`Expected a ReleaseNotesError for ${JSON.stringify(markdown)}`);
}

describe('parseReleaseNotes blocks', () => {
    test('returns no blocks for empty or blank text', () => {
        expect(parseReleaseNotes('')).toEqual([]);
        expect(parseReleaseNotes('\n  \n\n')).toEqual([]);
    });

    test('parses a paragraph, joining its lines with a line break as GitHub and Discord show it', () => {
        expect(parseReleaseNotes('First line\nsecond line   \nthird')).toEqual([
            { type: 'paragraph', inlines: [text('First line'), lineBreak, text('second line'), lineBreak, text('third')] },
        ]);
    });

    test('keeps a bold lead line apart from the text under it (the v1.8.0 pattern)', () => {
        expect(parseReleaseNotes('**Highlights: Chat Archives**\nChat Archives is a feature that is *new*.')).toEqual([
            { type: 'paragraph', inlines: [strong(text('Highlights: Chat Archives')), lineBreak, text('Chat Archives is a feature that is '), emphasis(text('new')), text('.')] },
        ]);
    });

    test('does not let an inline mark span a line break', () => {
        expect(errorOf('**open\nclose**').line).toBe(1);
        expect(errorOf('ok\n*open\nclose*').line).toBe(2);
        expect(errorOf('ok\n[open\nclose](https://example.com)').line).toBe(2);
    });

    test('separates paragraphs at blank lines', () => {
        expect(parseReleaseNotes('One\n\nTwo')).toEqual([
            { type: 'paragraph', inlines: [text('One')] },
            { type: 'paragraph', inlines: [text('Two')] },
        ]);
    });

    test('parses a level-three heading', () => {
        expect(parseReleaseNotes('### Fixed')).toEqual([{ type: 'heading', inlines: [text('Fixed')] }]);
    });

    test('lets a heading end a paragraph or a list without a blank line', () => {
        expect(parseReleaseNotes('Text\n### Head\n- item\n### Next')).toEqual([
            { type: 'paragraph', inlines: [text('Text')] },
            { type: 'heading', inlines: [text('Head')] },
            { type: 'list', items: [{ inlines: [text('item')], children: [] }] },
            { type: 'heading', inlines: [text('Next')] },
        ]);
    });

    test('parses a flat list', () => {
        expect(parseReleaseNotes('- one\n- two')).toEqual([
            { type: 'list', items: [{ inlines: [text('one')], children: [] }, { inlines: [text('two')], children: [] }] },
        ]);
    });

    test('parses one level of nesting', () => {
        expect(parseReleaseNotes('- parent\n  - child a\n  - child b\n- next')).toEqual([
            {
                type: 'list',
                items: [
                    { inlines: [text('parent')], children: [{ inlines: [text('child a')], children: [] }, { inlines: [text('child b')], children: [] }] },
                    { inlines: [text('next')], children: [] },
                ],
            },
        ]);
    });

    test('starts a new list after a blank line', () => {
        const blocks = parseReleaseNotes('- one\n\n- two');
        expect(blocks.map(block => block.type)).toEqual(['list', 'list']);
    });

    test('lets a list item follow a paragraph without a blank line', () => {
        const blocks = parseReleaseNotes('Intro\n- one');
        expect(blocks.map(block => block.type)).toEqual(['paragraph', 'list']);
    });

    test('accepts CRLF line endings', () => {
        expect(parseReleaseNotes('### A\r\n\r\ntext\r\n')).toEqual([
            { type: 'heading', inlines: [text('A')] },
            { type: 'paragraph', inlines: [text('text')] },
        ]);
    });
});

describe('parseReleaseNotes inlines', () => {
    const only = markdown => parseReleaseNotes(markdown)[0].inlines;

    test('parses strong, emphasis and code', () => {
        expect(only('a **b** c *d* e `f`')).toEqual([text('a '), strong(text('b')), text(' c '), emphasis(text('d')), text(' e '), code('f')]);
    });

    test('parses strong around text that ends in punctuation', () => {
        expect(only('**Major updates:** done')).toEqual([strong(text('Major updates:')), text(' done')]);
    });

    test('nests emphasis in strong and strong in emphasis', () => {
        expect(only('**a *b* c**')).toEqual([strong(text('a '), emphasis(text('b')), text(' c'))]);
        expect(only('*a **b** c*')).toEqual([emphasis(text('a '), strong(text('b')), text(' c'))]);
        expect(only('***both***')).toEqual([emphasis(strong(text('both')))]);
    });

    test('keeps markup characters inside a code span literal', () => {
        expect(only('`a **b** [c](d)`')).toEqual([code('a **b** [c](d)')]);
    });

    test('supports double backticks and strips one padding space', () => {
        expect(only('`` a`b ``')).toEqual([code('a`b')]);
    });

    test('parses an https link with formatted text', () => {
        expect(only('see [the **docs**](https://example.com/a?b=1)')).toEqual([
            text('see '),
            link('https://example.com/a?b=1', text('the '), strong(text('docs'))),
        ]);
    });

    test('allows balanced parentheses in a link address', () => {
        expect(only('[w](https://example.com/a_(b))')).toEqual([link('https://example.com/a_(b)', text('w'))]);
    });

    test('turns backslash escapes of punctuation into the literal character', () => {
        expect(only('\\*not\\* \\[x\\] \\`y\\` \\\\')).toEqual([text('*not* [x] `y` \\')]);
    });

    test('keeps a backslash before a letter', () => {
        expect(only('C:\\temp')).toEqual([text('C:\\temp')]);
    });

    test('keeps bare URLs, issue references and plain symbols as text', () => {
        expect(only('see https://example.com and #1018 (PR #1018) 2 * 3 < 4 & 5')).toEqual([
            text('see https://example.com and #1018 (PR #1018) 2 * 3 < 4 & 5'),
        ]);
    });

    test('keeps underscores inside words', () => {
        expect(only('snake_case_name')).toEqual([text('snake_case_name')]);
    });

    test('matches CommonMark delimiter-stack rules on nested, intraword, and punctuation-flanked asterisks', () => {
        expect(only('*a**b**c*')).toEqual([emphasis(text('a'), strong(text('b')), text('c'))]);
        expect(only('*foo**bar***')).toEqual([emphasis(text('foo'), strong(text('bar')))]);
        expect(only('***bold and italic***')).toEqual([emphasis(strong(text('bold and italic')))]);
        expect(only('**foo*bar***')).toEqual([strong(text('foo'), emphasis(text('bar')))]);
        expect(only('*** a**')).toEqual([text('*** a**')]);
        expect(only('*** a***')).toEqual([text('*** a***')]);
        expect(only('a ***')).toEqual([text('a ***')]);
        expect(only('*a**')).toEqual([emphasis(text('a')), text('*')]);
        expect(only('*a**!b*')).toEqual([emphasis(text('a')), text('*!b*')]);
        expect(only('*a**,*')).toEqual([emphasis(text('a')), text('*,*')]);
        expect(only('*a**(**b**)*')).toEqual([emphasis(text('a')), text('*('), strong(text('b')), text(')*')]);
        expect(only('**a* b**')).toEqual([emphasis(emphasis(text('a')), text(' b')), text('*')]);
        expect(only('**a****b**')).toEqual([strong(text('a****b'))]);
    });

    test('parses inlines in headings and list items', () => {
        expect(parseReleaseNotes('### The **end**')[0].inlines).toEqual([text('The '), strong(text('end'))]);
        expect(parseReleaseNotes('- `a` b')[0].items[0].inlines).toEqual([code('a'), text(' b')]);
    });
});

describe('parseReleaseNotes refusals', () => {
    test.each([
        ['# Title', 'heading level 1'],
        ['## Title', 'heading level 2'],
        ['#### Title', 'heading level 4'],
        ['###### Title', 'heading level 6'],
        ['#', 'empty level 1 heading'],
        ['###', 'empty heading'],
        ['| a | b |\n| - | - |', 'table'],
        ['Col A | Col B\n--- | ---\n1 | 2', 'pipe-less GFM table'],
        ['foo | bar\n:---|:---\n1 | 2', 'pipe-less aligned GFM table'],
        ['a |\n---|\n1 |', 'single-column trailing-pipe GFM table'],
        ['foo\n:---\nbar', 'single-column left-aligned GFM table'],
        ['foo\n---:\nbar', 'single-column right-aligned GFM table'],
        ['foo\n:---:\nbar', 'single-column center-aligned GFM table'],
        ['![alt](https://example.com/a.png)', 'image at line start'],
        ['text ![alt](https://example.com/a.png) text', 'inline image'],
        ['<div>x</div>', 'raw HTML tag'],
        ['text <br> text', 'inline raw HTML'],
        ['text </b> text', 'closing raw HTML'],
        ['<!-- note -->', 'HTML comment'],
        ['> quote', 'block quote'],
        ['```\ncode\n```', 'backtick fence'],
        ['~~~\ncode\n~~~', 'tilde fence'],
        ['1. one', 'ordered list'],
        ['2) one', 'ordered list with a parenthesis'],
        ['* item', 'star bullet'],
        ['+ item', 'plus bullet'],
        ['---', 'horizontal rule'],
        ['text\n===', 'setext heading'],
        ['- a\n    - b', 'second nesting level'],
        ['- a\n  - b\n      - c', 'third nesting level'],
        ['  - orphan', 'nested item without parent'],
        ['- a\n\n  - b', 'nested item after a blank line'],
        ['- a\n   - b', 'three-space indentation'],
        ['  indented text', 'indented text'],
        ['\ttabbed', 'tab indentation'],
        ['-', 'empty list item'],
        ['- a\ncontinued', 'text directly after a list item'],
        ['[x](http://example.com)', 'http link'],
        ['[x](mailto:a@example.com)', 'mailto link'],
        ['[x](javascript:alert(1))', 'javascript link'],
        ['[x](/relative)', 'relative link'],
        ['[x](https://example.com "title")', 'link with a title'],
        ['[](https://example.com)', 'empty link text'],
        ['[[a](https://a.example)](https://b.example)', 'nested link'],
        ['**open', 'unclosed strong'],
        ['*open', 'unclosed emphasis'],
        ['**Note:**text', 'non-right-flanking strong close before text'],
        ['foo**"bar"**baz', 'non-flanking punctuation-adjacent strong'],
        ['foo*(bar)*baz', 'non-flanking punctuation-adjacent emphasis'],
        ['`open', 'unclosed code'],
        ['[open', 'unclosed bracket'],
        ['[open](https://example.com', 'unclosed link address'],
        ['[just brackets] text', 'brackets that are not a link'],
        ['_emphasis_', 'underscore emphasis'],
        ['__strong__', 'underscore strong'],
        ['a &amp; b', 'HTML entity'],
        ['trailing backslash\\', 'hard line break by backslash'],
        ['text\n--', 'two-dash setext underline'],
        ['text\n-----', 'long dash underline'],
        ['text\n- - -', 'spaced rule'],
        ['text\n==', 'two-equals setext underline'],
        ['text\n=', 'one-equals setext underline'],
        ['text\n-', 'one-dash setext underline'],
        ['text\n--   ', 'dash underline with trailing spaces'],
        ['a ~~gone~~ b', 'strikethrough'],
        ['a ~~ b', 'unpaired double tilde'],
        ['**a ~~b~~**', 'strikethrough inside bold'],
        ['[a ~~b~~](https://example.com)', 'strikethrough inside a link'],
        ['- a ~~b~~', 'strikethrough in a list item'],
        ['### Foo ###', 'heading with closing hashes'],
        ['### Foo #', 'heading with one closing hash'],
        ['### #', 'heading of only a hash'],
        ['-   parent\n  - child', 'list marker with three spaces'],
        ['-  two spaces', 'list marker with two spaces'],
        ['-\ttabbed marker', 'list marker followed by a tab'],
        ['- a\n  -   child', 'nested list marker with three spaces'],
        ['[x](https://example.com/a\\b)', 'backslash in a link address'],
        ['[x](https://example.com/a\\)', 'backslash before the closing parenthesis'],
        ['[x](https://example.com/?a=1&amp;b=2)', 'HTML entity in a link address'],
        ['[x](https://example.com/&#x61;)', 'numeric entity in a link address'],
        ['[x](https://example.com/\u0007)', 'control character in a link address'],
        ['[x](https://:)', 'malformed https URL'],
        ['[x](https://[bad)', 'unparseable host in https URL'],
        ['[x](https://)', 'empty host in https URL'],
        ['- - x', 'list item that starts with a list marker'],
        ['- a\n  - - x', 'nested list item that starts with a list marker'],
        ['- ### x', 'list item that starts with a heading'],
        ['- # x', 'list item that starts with a level 1 heading'],
        ['- > x', 'list item that starts with a block quote'],
        ['- 1. x', 'list item that starts with a numbered list'],
        ['- * x', 'list item that starts with a * marker'],
        ['- ```', 'list item that starts with a code fence'],
        ['**New 🚀**bar', 'astral symbol before closing strong inside word'],
        ['*🚀*bar', 'astral symbol flanking emphasis before word'],
        ['foo*🚀*bar', 'astral symbol inside intraword emphasis'],
        ['[*!a**](https://example.com)', 'link-start bracket flanking rule 9/10 conflict'],
        ['[*`x`**](https://example.com)', 'link-start bracket with code span rule 9/10 conflict'],
        ['[**!****](https://example.com)', 'link-boundary multi-asterisk conflict'],
        ['<123@example.com>', 'digit email autolink'],
        ['<+a@example.com>', 'symbol email autolink'],
        [`[a](https://example.com/${'('.repeat(33)}x${')'.repeat(33)})`, 'link address with more than 32 nested parenthesis pairs'],
        ['_\uFEFFa_', 'underscore emphasis before BOM'],
        ['[a `[` b] c](https://a.example)', 'bracket inside code span in non-link text'],
        ['[a `b](https://example.com) c`', 'code span spanning past closing bracket'],
    ])('refuses %j (%s)', markdown => {
        expect(errorOf(markdown)).toBeInstanceOf(ReleaseNotesError);
    });

    test.each([
        ['text\n--', /heading/i],
        ['text\n=', /heading/i],
        ['a ~~b~~', /~~/],
        ['### Foo ###', /closing/i],
        ['-   parent', /one space/i],
        ['[x](https://example.com/a\\b)', /backslash/i],
        ['- - x', /nested list or a heading/i],
    ])('explains the refusal of %j', (markdown, message) => {
        expect(errorOf(markdown).message).toMatch(message);
    });

    test('keeps a tilde that an escape or a code span protects', () => {
        expect(parseReleaseNotes('x \\~\\~y')[0].inlines).toEqual([text('x ~~y')]);
        expect(parseReleaseNotes('`~~y~~`')[0].inlines).toEqual([code('~~y~~')]);
        expect(parseReleaseNotes('about ~20')[0].inlines).toEqual([text('about ~20')]);
    });

    test('allows non-table spaced hyphens and handles long hyphen runs without catastrophic backtracking', () => {
        expect(parseReleaseNotes('--- | -- --')[0].inlines).toEqual([text('--- | -- --')]);
        const longRun = `-|${'-'.repeat(200)}x`;
        expect(parseReleaseNotes(longRun)[0].inlines).toEqual([text(longRun)]);
    });

    test('handles astral emoji flanking, link-boundary stars, CommonMark whitespace, paren cap, and large delimiter runs in linear time', () => {
        expect(parseReleaseNotes('**Note!**🚀')[0].inlines).toEqual([strong(text('Note!')), text('🚀')]);
        expect(parseReleaseNotes('foo**🚀 New**')[0].inlines).toEqual([text('foo**🚀 New**')]);
        expect(parseReleaseNotes('[**!**](https://example.com)')[0].inlines).toEqual([link('https://example.com', strong(text('!')))]);
        expect(parseReleaseNotes('[*`x`*](https://example.com)')[0].inlines).toEqual([link('https://example.com', emphasis(code('x')))]);
        expect(parseReleaseNotes('###\u00A0Hello')).toEqual([{ type: 'paragraph', inlines: [text('###\u00A0Hello')] }]);
        expect(parseReleaseNotes('a\n\u00A0\nb')).toEqual([{ type: 'paragraph', inlines: [text('a'), { type: 'break' }, text('\u00A0'), { type: 'break' }, text('b')] }]);
        expect(parseReleaseNotes('a*\uFEFFa*')[0].inlines).toEqual([text('a'), emphasis(text('\uFEFFa'))]);
        const maxParensUrl = `https://example.com/${'('.repeat(32)}x${')'.repeat(32)}`;
        expect(parseReleaseNotes(`[a](${maxParensUrl})`)[0].inlines).toEqual([link(maxParensUrl, text('a'))]);
        const unmatchedClosers = 'a* '.repeat(10_000).trimEnd();
        expect(parseReleaseNotes(unmatchedClosers)[0].inlines).toEqual([text(unmatchedClosers)]);
        expect(errorOf('a*a**'.repeat(10_000))).toBeInstanceOf(ReleaseNotesError);
    });

    test('skips code spans when matching link brackets per CommonMark §6.3', () => {
        expect(parseReleaseNotes('[Fix `[` parsing](https://example.com)')[0].inlines).toEqual([
            link('https://example.com', text('Fix '), code('['), text(' parsing')),
        ]);
        expect(parseReleaseNotes('[Fix `]` parsing](https://example.com)')[0].inlines).toEqual([
            link('https://example.com', text('Fix '), code(']'), text(' parsing')),
        ]);
        expect(parseReleaseNotes('[a `[` b](https://a.example) c](https://b.example)')[0].inlines).toEqual([
            link('https://a.example', text('a '), code('['), text(' b')),
            text(' c](https://b.example)'),
        ]);
    });

    test('allows a heading that ends in a hash without a space and a list marker with one space', () => {
        expect(parseReleaseNotes('### C#')[0].inlines).toEqual([text('C#')]);
        expect(parseReleaseNotes('### Fixes for PR #1018')[0].inlines).toEqual([text('Fixes for PR #1018')]);
        expect(parseReleaseNotes('### Foo \\#')[0].inlines).toEqual([text('Foo #')]);
        expect(parseReleaseNotes('- one space')[0].items).toHaveLength(1);
    });

    test('allows list item text that only looks like a marker without its space, or escapes it', () => {
        expect(parseReleaseNotes('- #1018 is fixed')[0].items[0].inlines).toEqual([text('#1018 is fixed')]);
        expect(parseReleaseNotes('- -x flag')[0].items[0].inlines).toEqual([text('-x flag')]);
        expect(parseReleaseNotes('- \\- x')[0].items[0].inlines).toEqual([text('- x')]);
    });

    test('is an Error subclass with a numeric line', () => {
        const error = errorOf('ok\n\n# bad');
        expect(error).toBeInstanceOf(Error);
        expect(error.name).toBe('ReleaseNotesError');
        expect(typeof error.message).toBe('string');
        expect(error.message.length).toBeGreaterThan(0);
        expect(error.line).toBe(3);
    });

    test.each([
        ['ok\n\n# bad', 3],
        ['ok\n\n## bad', 3],
        ['ok\n\n#### bad', 3],
        ['ok\n| a |', 2],
        ['a\n\n![x](https://e.example/i.png)', 3],
        ['a\n\n<b>', 3],
        ['a\n\n> q', 3],
        ['a\n\n```', 3],
        ['a\n\n~~~', 3],
        ['a\n\n1. x', 3],
        ['a\n\n* x', 3],
        ['a\n\n+ x', 3],
        ['- a\n  - b\n    - c', 3],
        ['a\n\n[x](http://e.example)', 3],
        ['a line\nsecond **line\nthird', 2],
        ['a line\nsecond `line\nthird', 2],
        ['- ok\n- bad [x](ftp://e.example)', 2],
        ['### fine\n\npara\ntext [open\nmore', 4],
    ])('reports line %# of the offending text', (markdown, line) => {
        expect(errorOf(markdown).line).toBe(line);
    });
});

describe('splitChangelog', () => {
    const changelog = [
        '# Changelog',
        '',
        'Preamble that is ignored.',
        '',
        '## v2.0.0-rc.1: Candidate',
        '',
        '',
        'Candidate body.',
        '',
        '### Head',
        '- item',
        '',
        '## v1.8.1',
        'Hotfix text.',
        '## Unreleased notes',
        'Not a version section.',
        '## v1.8.0: Archival Performance Update',
        '',
        '- Old.',
        '',
    ].join('\n');

    test('returns the sections in file order with version, title, body and line', () => {
        expect(splitChangelog(changelog)).toEqual([
            { version: '2.0.0-rc.1', title: 'Candidate', body: 'Candidate body.\n\n### Head\n- item', line: 5, bodyLine: 8 },
            { version: '1.8.1', title: '', body: 'Hotfix text.', line: 13, bodyLine: 14 },
            { version: '1.8.0', title: 'Archival Performance Update', body: '- Old.', line: 17, bodyLine: 19 },
        ]);
    });

    test('ends a section at any "## " line and ignores text before the first section', () => {
        const sections = splitChangelog(changelog);
        expect(sections.some(section => section.body.includes('Not a version section'))).toBe(false);
        expect(sections.some(section => section.body.includes('Preamble'))).toBe(false);
    });

    test('returns an empty body for a section without text', () => {
        expect(splitChangelog('# Changelog\n\n## v3.0.0\n\n## v2.0.0\ntext')[0]).toMatchObject({ version: '3.0.0', body: '' });
    });

    test('returns no sections for a file without version headings', () => {
        expect(splitChangelog('# Changelog\n')).toEqual([]);
    });

    test('does not treat "### vX.Y.Z" or an incomplete version as a section', () => {
        expect(splitChangelog('### v1.0.0\n\n## v1.0\n\n## 1.0.0\n')).toEqual([]);
    });

    test('accepts CRLF line endings', () => {
        expect(splitChangelog('# Changelog\r\n\r\n## v1.0.0: T\r\n\r\ntext\r\n')).toEqual([
            { version: '1.0.0', title: 'T', body: 'text', line: 3, bodyLine: 5 },
        ]);
    });
});

describe('release notes of this repository', () => {
    test('the newest section of docs/CHANGELOG.md is inside the subset', () => {
        const changelog = fs.readFileSync(path.join(repoRoot, 'docs', 'CHANGELOG.md'), 'utf8');
        const [newest] = splitChangelog(changelog);
        expect(() => parseReleaseNotes(newest.body)).not.toThrow();
    });

    test('the v1.8.4 release text is inside the subset', () => {
        const v184 = [
            'This is an interim bump for security reasons while we work to release version 2.0.0 in the near future, so please expect a major update soon!',
            '',
            'We recommend you update to this version as soon as you\'re able to, to avoid security issues.',
            '',
            '### Fixed',
            '- **Major dependency security updates:**',
            '  - Updated underlying JavaScript packages for both Bun and Node.js, plus the test suite, to newer versions, resolving 150+ security advisories, including all critical ones.',
            '  - Upgraded the Git library for installing/updating extensions and plugins (`simple-git` v4) to benefit from stricter command/config safety guards.',
            '  - Removed the unused Electron package (since it never worked in SillyBunny) to eliminate its unmaintained dependency footprint and reduce the attack surface further.',
            '- Ported SillyTavern v1.19.1 security fixes into SillyBunny; check PR #1018 for more information.',
            '- Safer character card filenames on import (cleaned imported character card filenames consistently across all formats and platforms so imports always stay inside the user\'s characters folder and cannot overwrite an existing card).',
            '- Small UI fixes that also landed on `release` since v1.8.1 (narrow mobile screen clipping and chat screenshot fixes).',
            '',
            '### Added',
            '- Added CI and release tooling.',
        ].join('\n');

        const blocks = parseReleaseNotes(v184);
        expect(blocks.map(block => block.type)).toEqual(['paragraph', 'paragraph', 'heading', 'list', 'heading', 'list']);
        expect(blocks[3].items[0]).toEqual({ inlines: [strong(text('Major dependency security updates:'))], children: expect.any(Array) });
        expect(blocks[3].items[0].children).toHaveLength(3);
        expect(blocks[3].items[1].inlines).toEqual([text('Ported SillyTavern v1.19.1 security fixes into SillyBunny; check PR #1018 for more information.')]);
    });
});
