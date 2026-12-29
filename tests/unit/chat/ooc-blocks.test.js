import { describe, test, expect } from '@jest/globals';

import { findFencedCodeRanges } from '../../../public/scripts/auto-fix-markdown.js';
import {
    extractOocBlocksForDisplay,
    getOocLineDepths,
    hasPromptPayload,
    hasTextOrArrayPayload,
    hasUnclosedOocBlock,
    normalizeContextRetentionDepth,
    renderOocBlock,
    restoreOocBlocksForDisplay,
    shouldRetainContextAtDepth,
    stripHtmlTagsFromContext,
    stripOocBlocksFromContext,
} from '../../../public/scripts/ooc-blocks.js';
import { createMessageFormatPipeline } from '../../support/util/message-format-pipeline.js';

describe('OOC block handling', () => {
    test('strips OOC when prompt-context retention is disabled', () => {
        expect(stripOocBlocksFromContext('Visible ((do not prompt this)) text')).toBe('Visible text');
    });

    test('removes nested OOC blocks as one prompt-context unit', () => {
        expect(stripOocBlocksFromContext('Visible ((outer ((inner)) done)) text')).toBe('Visible text');
    });

    test('keeps unclosed OOC text intact instead of swallowing the rest of the prompt', () => {
        expect(stripOocBlocksFromContext('Visible ((unfinished note')).toBe('Visible ((unfinished note');
    });

    test('can preserve OOC blocks for recent context messages', () => {
        expect(stripOocBlocksFromContext('Visible ((keep this)) text', true)).toBe('Visible ((keep this)) text');
    });

    test('strips or preserves HTML tags for prompt context', () => {
        expect(stripHtmlTagsFromContext('Visible <strong>tagged</strong> text')).toBe('Visible tagged text');
        expect(stripHtmlTagsFromContext('Visible <strong>tagged</strong> text', true)).toBe('Visible <strong>tagged</strong> text');
    });

    test('extracts and restores OOC display blocks in source order', () => {
        const blocks = [];
        const extracted = extractOocBlocksForDisplay('A ((first)) B ((second)) C', blocks);
        const restored = restoreOocBlocksForDisplay(extracted, blocks);

        expect(blocks).toEqual(['first', 'second']);
        expect(restored).toContain('A <details class="ooc_block">');
        expect(restored).toContain('<div class="ooc_content">first</div>');
        expect(restored).toContain(' B <details class="ooc_block">');
        expect(restored).toContain('<div class="ooc_content">second</div>');
        expect(restored).toContain(' C');
    });

    test('escapes OOC display content before final sanitization', () => {
        const rendered = renderOocBlock('<img src=x onerror=alert(1)> & "quote"');

        expect(rendered).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(rendered).toContain('&amp;');
        expect(rendered).toContain('&quot;quote&quot;');
        expect(rendered).not.toContain('<img src=x');
    });

    test('renders empty OOC content with a stable placeholder label', () => {
        expect(renderOocBlock('   ')).toContain('<div class="ooc_content">(empty)</div>');
    });

    test('keeps media-only and tool-only prompt messages after OOC text stripping', () => {
        expect(hasTextOrArrayPayload('', [[{ url: 'image.png' }]])).toBe(true);
        expect(hasTextOrArrayPayload('', [[], [{ id: 'tool-call' }]])).toBe(true);
        expect(hasTextOrArrayPayload(stripOocBlocksFromContext('((note only))'), [])).toBe(false);
        expect(hasTextOrArrayPayload('', [[], undefined])).toBe(false);
    });

    test('keeps reasoning-only prompt messages only for continuation', () => {
        const message = { mes: '', extra: { reasoning: 'partial reasoning' } };

        expect(hasPromptPayload(message)).toBe(false);
        expect(hasPromptPayload(message, true)).toBe(true);
        expect(hasPromptPayload({ mes: '', extra: { reasoning: '   ' } }, true)).toBe(false);
    });

    test('keeps non-text prompt payloads without continuation reasoning', () => {
        expect(hasPromptPayload({ mes: '', extra: { media: [{ url: 'image.png' }] } })).toBe(true);
        expect(hasPromptPayload({ mes: '', extra: { files: [{ name: 'file.txt' }] } })).toBe(true);
        expect(hasPromptPayload({ mes: '', extra: { tool_invocations: [{ id: 'tool-call' }] } })).toBe(true);
        expect(hasPromptPayload({ mes: '' })).toBe(false);
    });

    test('normalizes context retention depth with -1 as preserve-all default', () => {
        expect(normalizeContextRetentionDepth(undefined)).toBe(-1);
        expect(normalizeContextRetentionDepth('')).toBe(-1);
        expect(normalizeContextRetentionDepth(-5)).toBe(-1);
        expect(normalizeContextRetentionDepth(2.9)).toBe(2);
    });

    test('retains context content according to -1, active-turn, and max-depth settings', () => {
        expect(shouldRetainContextAtDepth(50, -1)).toBe(true);
        expect(shouldRetainContextAtDepth(0, 0)).toBe(true);
        expect(shouldRetainContextAtDepth(1, 0)).toBe(false);
        expect(shouldRetainContextAtDepth(0, 2)).toBe(true);
        expect(shouldRetainContextAtDepth(1, 2)).toBe(true);
        expect(shouldRetainContextAtDepth(2, 2)).toBe(true);
        expect(shouldRetainContextAtDepth(3, 2)).toBe(false);
    });

    test('keeps OOC and HTML for the active turn when context depth is zero', () => {
        expect(stripOocBlocksFromContext('Visible ((active turn note)) text', shouldRetainContextAtDepth(0, 0)))
            .toBe('Visible ((active turn note)) text');
        expect(stripOocBlocksFromContext('Visible ((older note)) text', shouldRetainContextAtDepth(1, 0)))
            .toBe('Visible text');
        expect(stripHtmlTagsFromContext('Visible <em>active turn tag</em> text', shouldRetainContextAtDepth(0, 0)))
            .toBe('Visible <em>active turn tag</em> text');
        expect(stripHtmlTagsFromContext('Visible <em>older tag</em> text', shouldRetainContextAtDepth(1, 0)))
            .toBe('Visible older tag text');
    });
});

describe('double parentheses in markup', () => {
    test.each([
        ['a calculation in a style block', '<style>.a{width:calc((var(--raw) - 50) * 2);margin:var(--b,var(--c));}</style>'],
        ['a condition in a style block', '<style>\n@supports not ((anchor-name:--a) and (anchor-scope:all)){.a{color:var(--b,var(--c));}}\n</style>'],
        ['a style block with attributes and capitals', '<STYLE type="text/css">.a{width:calc((1px + var(--b)) * 2);}</STYLE>'],
        ['a style attribute', '<div class="a" style="width:calc((1px + var(--b)) * 2)">text</div>'],
        ['an attribute that holds an angle bracket', '<div title="a > b" style=\'width:calc((1px + var(--b)) * 2)\'>text</div>'],
    ])('are not a note: %s', (_name, markup) => {
        const blocks = [];
        expect(extractOocBlocksForDisplay(`Before ((note)) ${markup} after`, blocks)).toContain(`${markup} after`);
        expect(blocks).toEqual(['note']);
        expect(stripOocBlocksFromContext(`Before ((note)) ${markup} after`)).toBe(`Before ${markup} after`);
    });

    test('do not end a note', () => {
        const note = 'see <span style="color:var(--a,var(--b))">this</span> first';
        const blocks = [];
        extractOocBlocksForDisplay(`A ((${note})) B`, blocks);
        expect(blocks).toEqual([note]);
    });

    test('are not reached by an unclosed note before the markup', () => {
        const text = 'A ((unfinished <style>.a{color:var(--a,var(--b));}</style> B';
        expect(extractOocBlocksForDisplay(text, [])).toBe(text);
    });

    test('still end a note after an angle bracket in prose', () => {
        const blocks = [];
        expect(extractOocBlocksForDisplay('((stop if a <b)) then c > d', blocks)).toMatch(/ then c > d$/);
        expect(blocks).toEqual(['stop if a <b']);
    });

    test.each([
        ['a hyphenated custom element starting with style', '<style-card>Hello ((real note))</style-card> <style>.a{}</style>', 'real note'],
        ['a self-closing style tag', '<style/>Hello ((real note)) <style>.a{}</style>', 'real note'],
        ['an HTML comment closed with -->', 'Before <!-- ((commented out)) --> ((real note))', 'real note'],
        ['an HTML comment closed with --!>', 'Before <!-- ((commented out)) --!> ((real note))', 'real note'],
        ['an abrupt HTML5 comment <!-->', '<!--> ((real note))', 'real note'],
        ['an abrupt HTML5 comment <!--->', '<!---> ((real note))', 'real note'],
        ['a backslash-escaped style tag', '\\<style> ((real note))', 'real note'],
        ['a backslash-escaped HTML comment', '\\<!-- ((real note))', 'real note'],
    ])('still extract a real note alongside %s', (_name, text, note) => {
        const blocks = [];
        extractOocBlocksForDisplay(text, blocks);
        expect(blocks).toEqual([note]);
    });

    test.each([
        ['an unclosed style block mid-stream', '<style>.a{width:calc((1px + 2px));'],
        ['an unclosed HTML comment mid-stream', 'Before <!-- ((not a note))'],
    ])('do not flash as a note inside %s', (_name, text) => {
        const blocks = [];
        expect(extractOocBlocksForDisplay(text, blocks)).toBe(text);
        expect(blocks).toEqual([]);
        expect(hasUnclosedOocBlock(text)).toBe(false);
    });

    test('stay linear on repeated unclosed style tags, custom style elements, and comments', () => {
        const unclosedStyles = `${'<style>'.repeat(20_000)} ((a))`;
        const styleBlocks = [];
        expect(extractOocBlocksForDisplay(unclosedStyles, styleBlocks)).toBe(unclosedStyles);
        expect(styleBlocks).toEqual([]);

        const customElements = `${'<style-card>'.repeat(20_000)} ((a))`;
        const customBlocks = [];
        extractOocBlocksForDisplay(customElements, customBlocks);
        expect(customBlocks).toEqual(['a']);

        const unclosedComments = `${'<!--'.repeat(20_000)} ((a))`;
        const commentBlocks = [];
        expect(extractOocBlocksForDisplay(unclosedComments, commentBlocks)).toBe(unclosedComments);
        expect(commentBlocks).toEqual([]);

        const closedComments = `${'<!-- x --> '.repeat(20_000)}((a))`;
        const closedCommentBlocks = [];
        extractOocBlocksForDisplay(closedComments, closedCommentBlocks);
        expect(closedCommentBlocks).toEqual(['a']);

        const closedBangComments = `${'<!-- x --!> '.repeat(20_000)}((a))`;
        const closedBangBlocks = [];
        extractOocBlocksForDisplay(closedBangComments, closedBangBlocks);
        expect(closedBangBlocks).toEqual(['a']);

        expect(getOocLineDepths(customElements)).toEqual([0]);
        expect(getOocLineDepths(closedComments)).toEqual([0]);
        expect(getOocLineDepths(`${'<style></style>'.repeat(20_000)} ((a))`)).toEqual([0]);
    });

    test.each(['markdown-it', 'showdown'])('leave the style blocks of a message whole with %s', async (engine) => {
        const pipeline = await createMessageFormatPipeline({ engine });
        try {
            const html = pipeline.format([
                '<style>.a{--now:calc((var(--raw) - 50) * 2);}',
                '.a{--by:calc(var(--now) - var(--prev));}',
                '@supports not ((anchor-name:--a) and (anchor-scope:all)){.b{color:red;}}</style>',
                '<div class="a">Card</div>',
                '',
                'Story ((a note)) text',
            ].join('\n'));

            expect(html).not.toContain('CSS ERROR');
            expect(html).toContain('calc((var(--raw) - 50) * 2)');
            expect(html).toContain('@supports not ((anchor-name:--a) and (anchor-scope:all))');
            expect(html.match(/<details/g)).toHaveLength(1);
        } finally {
            pipeline.cleanup();
        }
    });
});

describe('double parentheses in code', () => {
    test.each([
        ['an inline code span', 'call `items.map((x) => f(g(x)))` here'],
        ['a code span with two backticks', 'call ``a ` ((b)) c`` here'],
        ['a backtick fence', 'code:\n```js\nitems.map((x) => f(g(x)));\n```\ndone'],
        ['a tilde fence', 'code:\n~~~\nif ((a) && (f(b))) {}\n~~~\ndone'],
        ['a fence in a quote', '> ```js\n> items.map((x) => f(g(x)));\n> ```\ndone'],
        ['a fence that the reply does not close', 'code:\n```js\nitems.map((x) => f(g(x)));\nmore'],
    ])('are not a note: %s', (_name, code) => {
        const blocks = [];
        expect(extractOocBlocksForDisplay(`((note))\n${code}`, blocks).endsWith(code)).toBe(true);
        expect(blocks).toEqual(['note']);
        expect(stripOocBlocksFromContext(`((note))\n${code}`)).toBe(code);
    });

    test.each([
        ['an inline code span', 'use `f(g(x))` here'],
        ['a fence', 'use\n```\nf(g(x))\n```\nhere'],
    ])('do not end a note that holds %s', (_name, note) => {
        const blocks = [];
        extractOocBlocksForDisplay(`A ((${note})) B`, blocks);
        expect(blocks).toEqual([note]);
    });

    test.each([
        ['a lone backtick', 'it`s ((note)) text', 'note'],
        ['a fence inside the note that nothing closes', '((note\n```\ncode)) text', 'note\n```\ncode'],
        ['a quote whose fence ends with the quote', '> ```\n> code\n((note)) text', 'note'],
        ['a nested quote whose inner fence ends when quote depth drops', '> > ```\n> ((note)) text', 'note'],
        ['a 4-space indented fence line', '    ```\n((note)) text', 'note'],
        ['a 4-space indented backtick line inside a fenced code block', '```markdown\n    ```\nitems.map((x) => f(g(x)));\n```\n\n((note))', 'note'],
        ['a 4-space indented backtick line inside a quoted fenced code block', '> ```markdown\n>     ```\n> items.map((x) => f(g(x)));\n> ```\n\n((note))', 'note'],
        ['a 4-space indented code line inside a blockquote', '>     ```\n> ((note)) text', 'note'],
        ['a 4-space indented blockquote marker', '    > ```\n> ((note)) text', 'note'],
    ])('do not hide a note after %s', (_name, text, note) => {
        const blocks = [];
        extractOocBlocksForDisplay(text, blocks);
        expect(blocks).toEqual([note]);
    });

    test('honours CommonMark tab stops for quoted fences', () => {
        const blocks = [];
        const tabFence = '>\t```\n> items.map((x) => f(g(x)));\n>\t```\n((real))';
        expect(extractOocBlocksForDisplay(tabFence, blocks)).toContain('items.map((x) => f(g(x)));');
        expect(blocks).toEqual(['real']);
    });

    test('keeps a lone backtick before a style block from pairing with a backtick inside CSS', () => {
        for (const text of [
            'a `\n<style>\n.x { content: "`"; width: calc((1px + 2px)); }\n</style>\n((real))',
            'a `\n> <style>\n> .x { content: "`"; width: calc((1px + 2px)); }\n> </style>\n((real))',
            'a `\n>\t<style>\n> .x { content: "`"; width: calc((1px + 2px)); }\n> </style>\n((real))',
        ]) {
            const blocks = [];
            const extracted = extractOocBlocksForDisplay(text, blocks);
            expect(blocks).toEqual(['real']);
            expect(extracted).toContain('width: calc((1px + 2px));');
        }

        const tabCommentBlocks = [];
        extractOocBlocksForDisplay('a `\n>\t<!--\n> ` ((not a note))\n> -->\n((real))', tabCommentBlocks);
        expect(tabCommentBlocks).toEqual(['real']);

        const quoteBlankBlocks = [];
        extractOocBlocksForDisplay('> a `\n>\n> ((real)) `', quoteBlankBlocks);
        expect(quoteBlankBlocks).toEqual(['real']);

        const deepQuoteBlocks = [];
        extractOocBlocksForDisplay(`a \`\n${'> '.repeat(50)}x ((real))`, deepQuoteBlocks);
        expect(deepQuoteBlocks).toEqual(['real']);
    });

    test.each([
        ['a fenced code block', '<a title=\'\n```\'>\nconst x = ((a));\n```\n'],
        ['an HTML comment block', '<a title=\'\n<!-- \'> ((a)) -->\n'],
    ])('stops raw HTML tag scans before %s', (_name, text) => {
        const blocks = [];
        expect(extractOocBlocksForDisplay(text, blocks)).toBe(text);
        expect(blocks).toEqual([]);
    });

    test.each([
        ['a style block', '<style>\n/*\n```a b\n*/\n.a { color: red; }\n</style>\n\nParagraph one.\n\n```js\nitems.map((x) => f(g(x)));\n\nmore();\n```\n\n((real))'],
        ['an HTML comment', '<!--\n```\n    ```\n-->\n\nParagraph one.\n\n```js\nitems.map((x) => f(g(x)));\n\nmore();\n```\n\n((real))'],
    ])('does not let a fence marker inside %s corrupt a later fenced code block', (_name, text) => {
        const blocks = [];
        const extracted = extractOocBlocksForDisplay(text, blocks);
        expect(blocks).toEqual(['real']);
        expect(extracted).toContain('items.map((x) => f(g(x)));');
    });

    test('stays linear on repeated unclosed fences and quoted fences inside an open OOC block', () => {
        const unclosed = `(( ${'\n```info'.repeat(5_000)}\nend))`;
        const unclosedBlocks = [];
        extractOocBlocksForDisplay(unclosed, unclosedBlocks);
        expect(unclosedBlocks).toHaveLength(1);

        const quoted = `((\n${'> ````a\nx\n'.repeat(8_000)}${'> ```\n'.repeat(8_000)}> \`\`\`\`\n))`;
        const quotedBlocks = [];
        extractOocBlocksForDisplay(quoted, quotedBlocks);
        expect(quotedBlocks).toHaveLength(1);
    });

    test('keeps unclosed quoted fences unclosed when the text ends with a trailing newline', () => {
        expect(findFencedCodeRanges('> ```\n> code')).toEqual([{ start: 0, end: Infinity }]);
        expect(findFencedCodeRanges('> ```\n> code\n')).toEqual([{ start: 0, end: Infinity }]);

        const withTrailingNewline = '((note\n> ```\n> a ))\n';
        const blocks = [];
        extractOocBlocksForDisplay(withTrailingNewline, blocks);
        expect(blocks).toEqual(['note\n> ```\n> a ']);
        expect(hasUnclosedOocBlock(withTrailingNewline)).toBe(false);
        expect(hasUnclosedOocBlock(withTrailingNewline, { includeSkippedRegions: true })).toBe(true);
    });

    test.each([
        ['a backtick inside an HTML attribute', '<div title="it`s">hi</div> `items.map((x) => f(g(x)))` ((real))'],
        ['a backtick inside a style block', '<style>.a{content:"`";}</style> `items.map((x) => f(g(x)))` ((real))'],
        ['an escaped backtick in prose', '\\` not code `items.map((x) => f(g(x)))` ((real))'],
        ['an escaped backslash before inline code', '\\\\`items.map((x) => f(g(x)))` ((real))'],
        ['a multiline inline code span in one paragraph', 'call `items.map(\n(x) => f(g(x)))` ((real))'],
    ])('keep inline code paired after %s', (_name, text) => {
        const blocks = [];
        const extracted = extractOocBlocksForDisplay(text, blocks);
        expect(blocks).toEqual(['real']);
        expect(extracted).toContain('items.map(');
    });

    test('reports unclosed OOC state and line depths without counting markup or code', () => {
        expect(hasUnclosedOocBlock('<style>.a{width:calc((1px + 2px));}</style>')).toBe(false);
        expect(hasUnclosedOocBlock('Use `items.map((x) => f(g(x)))` here')).toBe(false);
        expect(hasUnclosedOocBlock('((open note')).toBe(true);
        expect(hasUnclosedOocBlock('((note <!-- x ))')).toBe(false);
        expect(hasUnclosedOocBlock('((note <!-- x ))', { includeSkippedRegions: true })).toBe(true);
        expect(hasUnclosedOocBlock('((note <style> x ))', { includeSkippedRegions: true })).toBe(true);
        expect(hasUnclosedOocBlock('((note\n```\n    ```\nx ))', { includeSkippedRegions: true })).toBe(true);
        expect(getOocLineDepths('<style>.a{width:calc((1px));}</style>\n((open\nstill open))\nplain')).toEqual([0, 1, 0, 0]);
    });

    test.each(['markdown-it', 'showdown'])('leave the code of a message whole with %s', async (engine) => {
        const pipeline = await createMessageFormatPipeline({ engine });
        try {
            const html = pipeline.format('Use `map((x) => f(g(x)))` or:\n\n```js\nitems.map((x) => f(g(x)));\n```\n\nStory ((a note)) text');
            const page = pipeline.window.document.createElement('div');
            page.innerHTML = html;

            expect([...page.querySelectorAll('code')].map(code => code.textContent.trim())).toEqual(['map((x) => f(g(x)))', 'items.map((x) => f(g(x)));']);
            expect(page.querySelectorAll('details')).toHaveLength(1);
        } finally {
            pipeline.cleanup();
        }
    });
});
