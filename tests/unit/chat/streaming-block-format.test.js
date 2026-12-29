/* global globalThis */
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { createMessageFormatPipeline } from '../../support/util/message-format-pipeline.js';
import { loadBlockFormatterModule, loadStreamFadeInModule } from '../../support/util/block-formatter-module.js';

jest.setTimeout(120000);

const {
    createIncrementalBlockFormatter,
    hasCrossBlockTextHazard,
    isHtmlSelfContained,
    splitStreamingBlocks,
} = loadBlockFormatterModule();

/**
 * Streams `document` through the incremental formatter and through the whole-message format, the way
 * `onProgressStreaming` does at each tick, and lists the ticks where what the user sees differs.
 * @param {Awaited<ReturnType<typeof createMessageFormatPipeline>>} pipeline
 * @param {string} document Final message text
 * @param {{ step?: number }} [options] Characters added per tick
 * @returns {{ ticks: number, differing: { end: number, whole: string, incremental: string }[], reusedTicks: number }}
 */
function compareEveryTick(pipeline, document, { step = 2 } = {}) {
    let formatCalls = [];
    const formatter = createIncrementalBlockFormatter(
        (block, hooks) => { formatCalls.push(block); return pipeline.format(block, hooks); },
        { getSignature: pipeline.getSignature },
    );
    const differing = [];
    let ticks = 0;
    let reusedTicks = 0;
    for (let end = step; end < document.length + step; end += step) {
        const markdown = pipeline.balance(document.slice(0, Math.min(end, document.length)));
        formatCalls = [];
        const incremental = formatter.format(markdown, { isFinal: false });
        const whole = pipeline.format(markdown);
        ticks++;
        if (!(formatCalls.length === 1 && formatCalls[0] === markdown)) reusedTicks++;
        if (pipeline.normalize(incremental) !== pipeline.normalize(whole)) {
            differing.push({ end, whole: pipeline.normalize(whole), incremental: pipeline.normalize(incremental) });
        }
    }
    return { ticks, differing, reusedTicks };
}

const STREAMS = {
    'ordinary roleplay with lists, quotes, a fence and a table': [
        'The tavern was quiet. *She wiped the bar slowly.*', '',
        '"You came back," she said. "I didn\'t think you would."', '',
        '1. First', '', '2. Second', '', '3. Third', '',
        '> A quote that continues', '>', '> in the same quote.', '',
        '* one', '* two', '',
        'A paragraph with a `code span` and **bold**.', '',
        '```js', 'const a = 1;', '', 'const b = 2;', '```', '',
        '| a | b |', '|---|---|', '| 1 | 2 |', '',
        'Final paragraph with "dialogue" and *emphasis*.',
    ].join('\n'),
    'bold element that spans paragraphs': '<b>bold start\n\nmiddle\n\nend</b>\n\nafter\n\nlast',
    'span element that spans paragraphs': '<span style="color:red">red\n\nstill red?</span>\n\nafter\n\nlast',
    'unclosed formatting element': 'one <i>italic\n\ntwo\n\nthree\n\nfour',
    'misnested formatting elements': '<b>a <i>b</b> c</i>\n\nnext\n\nlast',
    'div card with paragraphs inside': '<div class="card">\n\ninside\n\nmore inside\n\n</div>\n\nafter\n\nlast',
    'html comment that spans paragraphs': 'before\n\n<!-- a\n\nb -->\n\nafter\n\nlast',
    'html comment ended with --!>': 'before\n\n<!-- a\n\nb --!>\n\nafter\n\nlast',
    'html comment before a list item': '<!-- note --> * one\n\n* two\n\nend',
    'arrow text with a dash run': 'a <--> b\n\nc --> d\n\ne <-- f\n\nlast',
    'numbered list whose next item has just started': '1. First\n\n2. Second\n\n3. Third\n\nAfter the list.',
    'loose list that starts after a line of text': 'Intro line\n- a\n\n- b\n\n  continued\n\nEnd',
    'tab-indented continuation of a list': '- item\n\n\tcontinued\n\nEnd\n\nLast',
    'indented code after a horizontal rule': '---\n    code one\n\n    code two\n\nafter\n\nlast',
    'line with only a no-break space': 'one\n\n \n\ntwo\n\nthree\n\nfour',
    'indented fence inside a list item': '1. a\n2. b\n\n   ```\n\n\nafter\n\n    code\n\n```\n\nold\n\nlast',
    'unclosed fence': 'intro\n\n```\ncode\n\nmore code\n\nand more\n\nlast',
    'tilde fence with blank lines': 'intro\n\n~~~\ncode\n\nmore\n~~~\n\nlast\n\nlast two',
    'out-of-character block over paragraphs': 'intro\n\n((ooc one\n\nooc two))\n\nafter\n\nlast',
    'out-of-character block after multiple consecutive blank lines': 'Intro.\n\n\n\n((ooc one\n\nooc two))\n\nAfter.\n\nTail',
    'escaped comment after multiple blank lines and an OOC block': 'Intro.\n\n\n\n((open\nclose))\n\\<!-- a >\n\n((real note))\n\nPara 3.\n\nTail.',
    'multiline attribute holding double parentheses altered by auto-fix': 'Hi <img alt="a ((b\nc">\n\nParagraph with )) here.\n\nPara 3.\n\nTail.',
    'unclosed single-quoted attribute across blank lines with double parentheses': '<img alt=\'a > b\n\nc ((d\'>\n\ne))\n\nPara 3.\n\nTail.',
    'unclosed span attribute across blank lines with double parentheses': '<span title=\'a > b\n\nc ((d\'>\n\ne))</span>\n\nPara 3.\n\nTail.',
    'HTML tag interrupted by a fenced code block with an unclosed comment in its info string': '<a title=\'\n```\'> <!-- a >\n```\n\nParagraph two ((note))\n',
    'indented code holding a quoted unclosed style tag before an OOC note': '    a "<style>"\n\nParagraph two ((note))\n',
    'OOC block closed early by auto-fix exposing a bare less-than sign': '((note <img alt="a ))\nb"> < ))\n\n"quoted" middle\n\nx > y\n\nPara 3.\n\nTail.',
    'OOC block whose auto-fix exposes an unclosed HTML comment closed in a later block': '((note <img alt="a <!--\nx"> ))\n\nMiddle.\n\n-->\n\nTail.',
    'OOC block whose auto-fix exposes an unclosed style tag closed in a later block': '((note <img alt="a <style>\nx"> ))\n\nMiddle.\n\n</style>\n\nTail.',
    'HTML tag with an unpaired backtick inside a quoted attribute and double parentheses': '<div title="it`s" style="width:calc((1px))">hi</div>\n\n"quoted"\n\nend ` here\n\nTail.',
    'HTML comment holding a CommonMark fence closed only by a 4-space delimiter': '<!--\n~~~\n    ~~~\n-->\n\nParagraph one.\n\n~~~js\nitems.map((x) => f(g(x)));\n\nmore();\n~~~\n\nTail.',
    'style block holding a fence opener before a real fenced code block': '<style>\n/*\n```a b\n    ```\n*/\n.a { color: red; }\n</style>\n\nParagraph one.\n\n```js\nitems.map((x) => f(g(x)));\n\nmore();\n```\n\nTail.',
    'style element with double parentheses in its CSS': 'intro\n\n<style>.a{width:calc((1px + 2px) * 3);margin:var(--b,var(--c));}</style>\n\nmiddle ((note)) text\n\nafter\n\nlast',
    'out-of-character block whose markup holds double parentheses': 'intro\n\n((ooc <span style="color:var(--a,var(--b))">one</span>\n\nooc two))\n\nafter\n\nlast',
    'code with double parentheses': 'intro `a((b))`\n\n```js\nitems.map((x) => f(g(x)));\n\nfoo((a) => b);\n```\n\nmiddle ((note)) text\n\nafter\n\nlast',
    'out-of-character block whose code holds double parentheses': 'intro\n\n((ooc `f(g(x))` one\n\n```\nf(g(x))\n\nmore\n```\n\nooc two))\n\nafter\n\nlast',
    'code with double parentheses that the reply does not close': 'intro ((note))\n\n```js\nitems.map((x) => f(g(x)));\n\nitems.map((y) => f(g(y)));',
    'reference link': 'See [a][1].\n\nmiddle\n\n[1]: https://example.com\n\nlast',
    'backtick that pairs with the fence closer added for the stream': 'Start "quoted" ``` text\n\nMiddle "quoted"\n\nEnd "quoted"\n\nLast "quoted"',
    'tilde run that pairs with the closer added for the stream': 'Start "quoted" ~~~ text\n\nMiddle "quoted"\n\nEnd "quoted"\n\nLast "quoted"',
    'angle bracket that pairs with a later one': 'a < b\n\n"quoted" middle\n\nx > y\n\n"again" last\n\nend',
    'code span whose run reaches a later code block': 'See `code` and <b>tags</b> &amp;amp; more\n\nMiddle &amp;amp; text\n\n```\nfence\n```\n\nEnd',
    'code runs that start in a settled block and end in the tail': '- one\n\n* `a` item here\n\n`b` </template> text\n\n&amp night &gt night &lt warm\n\n    code',
    'ampersands that are not followed by a character reference': 'Use `a` and R&D, AT&T and Q&A.\n\nMiddle & text\n\nLater `b` & more\n\nEnd',
    'raw html block with attributes on two lines': '<div\n  class="x">\n\ninside\n\n</div>\n\nafter\n\nlast',
    'table and entities': '| a | b |\n|---|---|\n| &amp; | &lt; |\n\n&amp;amp; &lt;b&gt;\n\nlast\n\nlast two',
    'card script in a later paragraph': 'one\n\ntwo\n\n<script>alert(1)</script>\n\nthree\n\nfour',
    'noscript element at the start of a block': 'Intro paragraph.\n\n<noscript><p>secret text</p></noscript>\n\nafter one.\n\nafter two.\n\nend.',
    'noscript element holding only text': 'Intro paragraph.\n\n<noscript>plain secret</noscript>\n\nafter one.\n\nafter two.\n\nend.',
    'frameset element at the start of a block': 'Intro paragraph.\n\n<frameset><frame></frameset>\n\nafter one.\n\nafter two.\n\nend.',
    'style element with attributes at the start of a block': 'Intro paragraph.\n\n<style class="a">.a { color: red }</style>\n\nafter one.\n\nafter two.\n\nend.',
    'style element with a space before the bracket': 'Intro paragraph.\n\n<style >.a { color: red }</style>\n\nafter one.\n\nafter two.\n\nend.',
    'style element without content': 'Intro paragraph.\n\n<style></style>\n\nafter one.\n\nafter two.\n\nend.',
    'style element with content in several paragraphs': 'Intro paragraph.\n\n<style>\n.a { color: red }\n\n.b { color: blue }\n</style>\n\nafter one.\n\nafter two.\n\nend.',
    'table element at the start of a block': 'Intro paragraph.\n\n<table><tr><td>cell</td></tr></table>\n\nafter one.\n\nafter two.\n\nend.',
    'cjk and emoji': '你好。「引用」\n\n😀 family 👨‍👩‍👧 text\n\n“curly” «guillemets»\n\nlast',
};

describe('the incremental block formatter shows what the whole-message format shows', () => {
    let pipeline;

    beforeAll(async () => {
        pipeline = await createMessageFormatPipeline();
    });

    afterAll(() => pipeline.cleanup());

    test.each(Object.entries(STREAMS))('%s', (_name, document) => {
        const { differing } = compareEveryTick(pipeline, document);
        expect(differing).toEqual([]);
    });

    test('keeps reusing settled blocks for an ordinary reply', () => {
        const { ticks, reusedTicks, differing } = compareEveryTick(pipeline, STREAMS['ordinary roleplay with lists, quotes, a fence and a table']);
        expect(differing).toEqual([]);
        expect(reusedTicks / ticks).toBeGreaterThan(0.5);
    });

    test.each([
        ['a closed style block with double parentheses', '<style>.a{width:calc((1px + 2px) * 3);}</style>\n\nParagraph one.\n\nParagraph two.\n\nParagraph three.\n\nTail'],
        ['code spans and fences with double parentheses', 'Use `items.map((x) => f(g(x)))` here.\n\n```js\nitems.map((x) => f(g(x)));\n```\n\nParagraph one.\n\nParagraph two.\n\nTail'],
    ])('keeps reusing settled blocks after %s', (_name, document) => {
        const { ticks, reusedTicks, differing } = compareEveryTick(pipeline, document, { step: 4 });
        expect(differing).toEqual([]);
        expect(reusedTicks / ticks).toBeGreaterThan(0.3);
    });

    test('keeps parity when auto_fix_generated_markdown is off and a double-quoted attribute crosses blank lines', async () => {
        const noAutoFixPipeline = await createMessageFormatPipeline({ powerUser: { auto_fix_generated_markdown: false } });
        try {
            const document = '<img title="x" alt="a > b\n\nc ((d">\n\ne))\n\nPara 3.\n\nTail.';
            expect(compareEveryTick(noAutoFixPipeline, document).differing).toEqual([]);
        } finally {
            noAutoFixPipeline.cleanup();
        }
    });

    test('formats the whole message when an ampersand starts a character reference and a settled block holds code', () => {
        const formatCalls = [];
        const formatter = createIncrementalBlockFormatter(
            (block, hooks) => { formatCalls.push(block); return pipeline.format(block, hooks); },
            { getSignature: pipeline.getSignature },
        );
        const withCode = 'Use `a` here.\n\nMiddle &lt text\n\nLast paragraph, still going';
        formatter.format(withCode, { isFinal: false });
        expect(formatCalls.at(-1)).toBe(withCode);

        formatCalls.length = 0;
        const withoutCode = 'Use a here.\n\nMiddle &lt text\n\nLast paragraph, still going';
        formatter.format(withoutCode, { isFinal: false });
        expect(formatCalls.at(-1)).toBe('Last paragraph, still going');
    });

    test('formats the final text in one call', () => {
        const document = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.';
        const calls = [];
        const formatter = createIncrementalBlockFormatter(
            (block, hooks) => { calls.push(block); return pipeline.format(block, hooks); },
            { getSignature: pipeline.getSignature },
        );
        formatter.format(document.slice(0, -4), { isFinal: false });
        calls.length = 0;
        const html = formatter.format(document, { isFinal: true });
        expect(calls).toEqual([document]);
        expect(html).toBe(pipeline.format(document));
    });

    test.each([
        ['a hide script that matches across paragraphs', (text) => text.replace(/<thinking>[\s\S]*?<\/thinking>/g, ''), '<thinking>I should plan.\n\nStep two of the plan.</thinking>\n\nShe smiled.\n\nThe door opened.\n\nHe walked in.'],
        ['a script anchored to the start of the message', (text) => text.replace(/^Alice:\s*/, ''), 'Alice: Hello there.\n\nAlice: Second paragraph.\n\nAlice: Third.\n\nAlice: Fourth.'],
        ['a script anchored to the end of the message', (text) => text.replace(/\n*---\s*$/, ''), 'One.\n\nTwo.\n\nThree.\n\n---'],
        ['a script that joins paragraphs', (text) => text.replace(/\n\n(?=[a-z])/g, ' '), 'This sentence continues\n\nlowercase after a blank line.\n\nNext.\n\nMore.'],
    ])('formats the whole message while %s is active', (_name, script, document) => {
        pipeline.state.regexScript = script;
        pipeline.state.regexActive = true;
        try {
            expect(compareEveryTick(pipeline, document).differing).toEqual([]);
        } finally {
            pipeline.state.regexScript = (text) => text;
            pipeline.state.regexActive = false;
        }
    });

    test('moves a stream to the whole-message format when a script turns on during the stream, and back when it turns off', () => {
        const document = 'Alice: one.\n\nAlice: two.\n\nAlice: three.\n\nAlice: four.\n\nAlice: five.';
        const script = (text) => text.replace(/^Alice:\s*/, '');
        const formatter = createIncrementalBlockFormatter(
            (block, hooks) => pipeline.format(block, hooks),
            { getSignature: pipeline.getSignature },
        );
        const wholeAt = (markdown) => pipeline.normalize(pipeline.format(markdown));
        const incrementalAt = (markdown) => pipeline.normalize(formatter.format(markdown, { isFinal: false }));

        const early = document.slice(0, 40);
        const middle = document.slice(0, 60);
        const late = document;
        expect(incrementalAt(early)).toBe(wholeAt(early));
        try {
            pipeline.state.regexScript = script;
            pipeline.state.regexActive = true;
            expect(incrementalAt(middle)).toBe(wholeAt(middle));
            pipeline.state.regexScript = (text) => text;
            pipeline.state.regexActive = false;
            expect(incrementalAt(late)).toBe(wholeAt(late));
        } finally {
            pipeline.state.regexScript = (text) => text;
            pipeline.state.regexActive = false;
        }
    });

    test('formats the whole message while an extension hook, an agent script or a card script can read it', () => {
        const document = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph, still going';
        for (const [setup, teardown] of [
            [() => { pipeline.state.hooks = true; }, () => { pipeline.state.hooks = false; }],
            [() => { pipeline.state.agentScripts = [{ id: 'a' }]; }, () => { pipeline.state.agentScripts = []; }],
        ]) {
            setup();
            try {
                const calls = [];
                const formatter = createIncrementalBlockFormatter(
                    (block, hooks) => { calls.push(block); return pipeline.format(block, hooks); },
                    { getSignature: pipeline.getSignature },
                );
                formatter.format(document, { isFinal: false });
                expect(calls).toEqual([document]);
            } finally {
                teardown();
            }
        }
    });

    test('formats the whole message when the first message of a chat streams', () => {
        expect(pipeline.signature('a\n\nb', 0, 'Char', false, false)).toBeNull();
        expect(pipeline.signature('a\n\nb', 1, 'Char', false, false)).not.toBeNull();
    });

    test('formats the whole message when the reasoning marker occurs in the text, or a prompt bias is stripped', () => {
        pipeline.state.power_user.reasoning = { prefix: '<think>', suffix: '</think>' };
        try {
            expect(pipeline.getSignature('plain text')).not.toBeNull();
            expect(pipeline.getSignature('a <think> b')).toBeNull();
        } finally {
            pipeline.state.power_user.reasoning = { prefix: '', suffix: '' };
        }
        pipeline.state.power_user.show_user_prompt_bias = false;
        pipeline.state.promptBias = 'Bias:';
        try {
            expect(pipeline.getSignature('plain text')).toBeNull();
        } finally {
            pipeline.state.power_user.show_user_prompt_bias = true;
            pipeline.state.promptBias = '';
        }
    });

    test('formats the whole message when markdown_escape_strings contains macros, while keeping static escape strings cached', () => {
        const originalSubstitute = pipeline.state.substituteParams;
        let dynamicToken = '###';
        pipeline.state.substituteParams = text => String(text).replaceAll('{{getvar::esc}}', dynamicToken).replaceAll('<char>', 'Aster');
        try {
            pipeline.state.power_user.markdown_escape_strings = '###,~~~';
            expect(pipeline.getSignature('First.\n\nSecond.')).not.toBeNull();

            pipeline.state.power_user.markdown_escape_strings = '{{getvar::esc}}';
            expect(pipeline.getSignature('### Heading\n\nSecond paragraph.\n\nThird')).toBeNull();

            pipeline.state.power_user.markdown_escape_strings = '<char>';
            expect(pipeline.getSignature('Aster **bold**\n\nSecond paragraph.\n\nThird')).toBeNull();

            pipeline.state.power_user.markdown_escape_strings = '{{getvar::esc}}';
            const formatter = createIncrementalBlockFormatter(
                (block, hooks) => pipeline.format(block, hooks),
                { getSignature: pipeline.getSignature },
            );
            const firstTick = '### Heading\n\nSecond paragraph.\n\nTail one';
            expect(pipeline.normalize(formatter.format(firstTick, { isFinal: false }))).toBe(pipeline.normalize(pipeline.format(firstTick)));
            dynamicToken = 'ZZZ';
            const secondTick = '### Heading\n\nSecond paragraph.\n\nTail two';
            expect(pipeline.normalize(formatter.format(secondTick, { isFinal: false }))).toBe(pipeline.normalize(pipeline.format(secondTick)));
        } finally {
            pipeline.state.power_user.markdown_escape_strings = '';
            pipeline.state.substituteParams = originalSubstitute;
        }
    });

    test('drops formatted blocks when a setting that shapes the output changes during the stream', () => {
        const calls = [];
        const formatter = createIncrementalBlockFormatter(
            (block, hooks) => { calls.push(block); return pipeline.format(block, hooks); },
            { getSignature: pipeline.getSignature },
        );
        const markdown = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph, still going';
        formatter.format(markdown, { isFinal: false });
        calls.length = 0;
        formatter.format(`${markdown}!`, { isFinal: false });
        expect(calls).toEqual(['Third paragraph, still going!']);

        pipeline.state.power_user.encode_tags = true;
        try {
            calls.length = 0;
            formatter.format(`${markdown}!!`, { isFinal: false });
            expect(calls).toEqual(['First paragraph.\n\n', 'Second paragraph.\n\n', 'Third paragraph, still going!!']);
        } finally {
            pipeline.state.power_user.encode_tags = false;
        }
    });

    // Elements that the HTML parser treats differently at the start of a string than inside body content.
    const PARSE_START_TAGS = [
        'html', 'head', 'body', 'title', 'style', 'base', 'link', 'meta', 'noscript', 'frameset', 'frame', 'noframes',
        'template', 'textarea', 'xmp', 'plaintext', 'tr', 'td', 'th', 'caption', 'col', 'colgroup', 'thead', 'tbody',
        'tfoot', 'select', 'option', 'optgroup',
    ];
    const streamsWithTag = tag => [
        `Intro paragraph.\n\n<${tag}>inner text here</${tag}>\n\nafter one.\n\nafter two.\n\nend.`,
        `Intro paragraph.\n\n<${tag} class="a">inner <b>text</b> here\n\nafter one.\n\nafter two.\n\nend.`,
        `Intro paragraph.\n\n<div><${tag}>nested</${tag}></div>\n\nafter one.\n\nafter two.\n\nend.`,
        `Intro paragraph.\n\nsome text <${tag}>inner text here</${tag}> more text\n\nafter one.\n\nafter two.\n\nend.`,
        `Intro paragraph.\n\n- <${tag}>item</${tag}>\n\n- second\n\nafter one.\n\nend.`,
    ];

    test.each(PARSE_START_TAGS)('<%s> at the start of a block and inside one', (tag) => {
        const differing = streamsWithTag(tag)
            .map(document => ({ document, differing: compareEveryTick(pipeline, document).differing }))
            .filter(result => result.differing.length > 0);
        expect(differing).toEqual([]);
    });

    test('formats the whole message while the text holds a noscript, frameset or unencoded style element', () => {
        expect(pipeline.getSignature('a\n\n<noscript>x</noscript>')).toBeNull();
        expect(pipeline.getSignature('a\n\n<FRAMESET cols="1">')).toBeNull();
        expect(pipeline.getSignature('a\n\n< noscript >x')).toBeNull();
        expect(pipeline.getSignature('a\n\n<style class="a">.a{}</style>')).toBeNull();
        expect(pipeline.getSignature('a\n\n<style\n>.a{}</style>')).toBeNull();
        expect(pipeline.getSignature('a\n\n<style></style>')).toBeNull();
        expect(pipeline.getSignature('a\n\n<style>.a{}</style>')).not.toBeNull();
        expect(pipeline.getSignature('a\n\n<table><tr><td>x</td></tr></table>')).not.toBeNull();
        expect(pipeline.getSignature('a\n\nplain text about a noscript tag')).not.toBeNull();
    });

    test('formats a settled block again when the external media policy changes during the stream', () => {
        const markdown = 'Intro.\n\n![pic](https://example.com/a.png)\n\nPara three.\n\nPara four';
        const formatter = createIncrementalBlockFormatter(
            (block, hooks) => pipeline.format(block, hooks),
            { getSignature: pipeline.getSignature },
        );
        const tick = (text) => {
            const incremental = pipeline.normalize(formatter.format(text, { isFinal: false }));
            const whole = pipeline.normalize(pipeline.format(text));
            return { incremental, whole };
        };

        try {
            pipeline.state.externalMediaAllowed = true;
            const allowed = tick(markdown);
            expect(allowed.whole).toContain('<img');
            expect(allowed.incremental).toBe(allowed.whole);

            pipeline.state.externalMediaAllowed = false;
            const forbidden = tick(`${markdown} more`);
            expect(forbidden.whole).not.toContain('<img');
            expect(forbidden.incremental).toBe(forbidden.whole);

            pipeline.state.externalMediaAllowed = true;
            const allowedAgain = tick(`${markdown} more text`);
            expect(allowedAgain.whole).toContain('<img');
            expect(allowedAgain.incremental).toBe(allowedAgain.whole);
        } finally {
            pipeline.state.externalMediaAllowed = false;
        }
    });

    test('uses the whole-message format for every stream with the Showdown engine', async () => {
        const showdownPipeline = await createMessageFormatPipeline({ engine: 'showdown' });
        try {
            expect(showdownPipeline.getSignature('a\n\nb\n\nc')).toBeNull();
            expect(compareEveryTick(showdownPipeline, '- \n\n*old quietly l\n\n- item\n\nlast').differing).toEqual([]);
        } finally {
            showdownPipeline.cleanup();
        }
    });
});

describe('the incremental block formatter with the "encode tags" setting on', () => {
    let pipeline;

    beforeAll(async () => {
        pipeline = await createMessageFormatPipeline({ powerUser: { encode_tags: true } });
    });

    afterAll(() => pipeline.cleanup());

    test.each([
        ['one space', ' '],
        ['three spaces', '   '],
        ['a tab', '\t'],
        ['a no-break space', ' '],
        ['a space after a line of spaces', '  \n  '],
    ])('a block that starts with %s and then a quote marker', (_name, indent) => {
        const document = `First paragraph here.\n\n${indent}> quoted line\n\nThird paragraph.\n\nFourth.`;
        expect(compareEveryTick(pipeline, document).differing).toEqual([]);
    });

    test.each([
        ['a quote marker with indentation in the last block', 'First.\n\nSecond.\n\n  > quoted line that is still going'],
        ['a quote marker with indentation at the start of the message', '  > quoted\n\nSecond.\n\nThird.\n\nFourth.'],
        ['an indented quote marker after a line of text in the same block', 'First.\n\nLine one\n  > quoted\n\nThird.\n\nFourth.'],
        ['an indented quote marker in a list item', '- item\n\n  > quoted\n\n- item two\n\nEnd.'],
        ['a closing angle bracket in the middle of a line', 'First.\n\na > b and c\n\nThird > fourth.\n\nFifth.'],
        ['a quote marker in the first column', 'First.\n\n> quoted line\n>\n> more\n\nThird.\n\nFourth.'],
    ])('%s', (_name, document) => {
        expect(compareEveryTick(pipeline, document).differing).toEqual([]);
    });

    test('formats the whole message while a line starts with indentation and a quote marker', () => {
        expect(pipeline.getSignature('First.\n\n  > quoted\n\nThird.')).toBeNull();
        expect(pipeline.getSignature('First.\n\n\t> quoted')).toBeNull();
        expect(pipeline.getSignature('First.\n\n > quoted')).toBeNull();
        expect(pipeline.getSignature('First.\n\n> quoted\n\nThird. a > b')).not.toBeNull();
    });

    test('keeps reusing settled blocks for a reply without an indented quote marker', () => {
        const document = 'The tavern was quiet.\n\n> a quote\n> that continues\n\n"You came back," she said.\n\nFinal paragraph with a > sign.\n\nEnd of the reply.';
        const { ticks, reusedTicks, differing } = compareEveryTick(pipeline, document);
        expect(differing).toEqual([]);
        expect(reusedTicks / ticks).toBeGreaterThan(0.5);
    });

    test('keeps parity when a quoted unclosed style tag appears before an OOC note', () => {
        const document = 'She said "<style>"\n\nParagraph two ((note))\n\nTail.';
        expect(compareEveryTick(pipeline, document).differing).toEqual([]);
        expect(compareEveryTick(pipeline, '((note <img alt="a <!--\nx"> ))\n\nMiddle.\n\n-->\n\nTail.').differing).toEqual([]);
        expect(compareEveryTick(pipeline, '((note <img alt="a <style>\nx"> ))\n\nMiddle.\n\n</style>\n\nTail.').differing).toEqual([]);
        expect(compareEveryTick(pipeline, '<style>.a{width:calc((1px));content:\'`\';}</style>\n\n"quoted"\n\nend ` here\n\nTail.').differing).toEqual([]);
        expect(compareEveryTick(pipeline, '<!--\n~~~\n    ~~~\n-->\n\nParagraph one.\n\n~~~js\nitems.map((x) => f(g(x)));\n\nmore();\n~~~\n\nTail.').differing).toEqual([]);
        expect(compareEveryTick(pipeline, '<style>\n/*\n```a b\n    ```\n*/\n.a { color: red; }\n</style>\n\nParagraph one.\n\n```js\nitems.map((x) => f(g(x)));\n\nmore();\n```\n\nTail.').differing).toEqual([]);
    });
});

describe('the final render of a streamed message equals a render of the stored message', () => {
    let pipeline;
    let fadeIn;
    // morphdom reads these two from the global scope.
    const savedGlobals = { HTMLElement: globalThis.HTMLElement, document: globalThis.document };

    beforeAll(async () => {
        pipeline = await createMessageFormatPipeline();
        fadeIn = loadStreamFadeInModule(pipeline.window, pipeline.morphdom);
        globalThis.HTMLElement = pipeline.window.HTMLElement;
        globalThis.document = pipeline.window.document;
    });

    afterAll(() => {
        for (const [key, value] of Object.entries(savedGlobals)) {
            if (value === undefined) delete globalThis[key];
            else globalThis[key] = value;
        }
        pipeline.cleanup();
    });

    /** Streams `document` into a `.mes_text` element as `onProgressStreaming` does, and returns the element. */
    function streamIntoElement(document, { step = 11 } = {}) {
        const element = pipeline.window.document.createElement('div');
        element.className = 'mes_text';
        pipeline.window.document.body.appendChild(element);
        const formatter = fadeIn.createIncrementalBlockFormatter(
            (block, hooks) => pipeline.format(block, hooks),
            { getSignature: pipeline.getSignature },
        );
        for (let end = step; end < document.length; end += step) {
            const markdown = pipeline.balance(document.slice(0, end));
            fadeIn.applyStreamFadeIn(element, formatter.format(markdown, { isFinal: false }), { isFinal: false });
        }
        fadeIn.applyStreamFadeIn(element, formatter.format(document, { isFinal: true }), { isFinal: true });
        return element;
    }

    function renderStored(document) {
        const element = pipeline.window.document.createElement('div');
        element.className = 'mes_text';
        element.innerHTML = pipeline.format(document);
        return element;
    }

    beforeAll(() => jest.useFakeTimers());
    afterAll(() => {
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
    });

    test.each(Object.entries(STREAMS))('%s', (_name, document) => {
        const streamed = streamIntoElement(document);
        const stored = renderStored(document);
        expect(streamed.querySelectorAll('.text_segment')).toHaveLength(0);
        expect(streamed.innerHTML).toBe(stored.innerHTML);
        expect(streamed.isEqualNode(stored)).toBe(true);
    });
});

describe('sanitising stays the same during a stream', () => {
    const PAYLOADS = [
        '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>',
        '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;/mglyph&gt;&lt;img&Tab;src=1&Tab;onerror=alert(1)&gt;">',
        '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
        '<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">',
        '<svg><style><img src=x onerror=alert(1)></style></svg>',
        '<select><template><style></style><img src=x onerror=alert(1)></template></select>',
        '<table><td><a><table></a><tr><td><a><img src=x onerror=alert(1)></a>',
        '<iframe srcdoc="<img src=x onerror=alert(1)>"></iframe>',
        '<a href="jav&#x09;ascript:alert(1)">x</a>',
        '<a href="&#106;avascript:alert(1)">x</a>',
        '<img src=x onerror=alert(1)//',
        '<details open ontoggle=alert(1)>x</details>',
        '<custom-style>%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E</custom-style>',
        '<style>.a{background:url(javascript:alert(1))}</style>',
        '<button class="menu_button" onclick="alert(1)">x</button>',
        '<!--<img src=x onerror=alert(1)>--><b>x</b>',
        '<script>alert(1)</script>',
        '[trap](javascript:alert(3))',
        '((ooc <img src=x onerror=alert(1)>\n\nmore))',
    ];
    const UNSAFE_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'form', 'base', 'meta', 'link', 'frame', 'frameset', 'applet', 'xmp', 'plaintext']);

    function violations(window, html) {
        const found = [];
        const root = window.document.createElement('div');
        root.innerHTML = html;
        for (const element of root.querySelectorAll('*')) {
            if (UNSAFE_TAGS.has(element.localName)) found.push(`tag:${element.localName}`);
            for (const { name, value } of element.attributes) {
                if (/^on/i.test(name)) found.push(`attr:${element.localName}[${name}]`);
                if (/^(href|src|xlink:href|action|formaction|data|srcdoc)$/i.test(name) && /^\s*(javascript|vbscript|data:text\/html)/i.test(value)) {
                    found.push(`url:${element.localName}[${name}]`);
                }
            }
        }
        return found;
    }

    test('no tick of a stream shows markup that the whole-message format of the same text lacks', async () => {
        const pipeline = await createMessageFormatPipeline();
        try {
            const unsafeOnlyInIncremental = [];
            for (const payload of PAYLOADS) {
                const document = `intro paragraph\n\n${payload}\n\nmiddle paragraph\n\n${payload}\n\nlast paragraph here`;
                const formatter = createIncrementalBlockFormatter(
                    (block, hooks) => pipeline.format(block, hooks),
                    { getSignature: pipeline.getSignature },
                );
                for (let end = 3; end <= document.length; end += 3) {
                    const markdown = pipeline.balance(document.slice(0, end));
                    const whole = new Set(violations(pipeline.window, pipeline.format(markdown)));
                    const extra = violations(pipeline.window, formatter.format(markdown, { isFinal: false })).filter(found => !whole.has(found));
                    if (extra.length > 0) unsafeOnlyInIncremental.push({ payload, end, extra });
                }
            }
            expect(unsafeOnlyInIncremental).toEqual([]);
        } finally {
            pipeline.cleanup();
        }
    });
});

describe('settled blocks are formatted once however long the reply is', () => {
    test.each([300, 1000])('a reply of %i paragraphs', (paragraphCount) => {
        // A call that passes hooks formats a settled block; the tail is formatted without hooks.
        const callsByBlock = new Map();
        const formatter = createIncrementalBlockFormatter((block, hooks) => {
            if (hooks) callsByBlock.set(block, (callsByBlock.get(block) ?? 0) + 1);
            const html = `<p>${block.trim()}</p>`;
            hooks?.onConvertedHtml?.(html);
            return html;
        });
        const paragraphs = Array.from({ length: paragraphCount }, (_, index) => `Paragraph ${index}: she turned toward the window.`);
        const document = paragraphs.join('\n\n');
        const streamedFrom = document.indexOf(`Paragraph ${paragraphCount - 20}:`);
        for (let end = streamedFrom; end <= document.length; end += 7) {
            formatter.format(document.slice(0, end), { isFinal: false });
        }

        expect(callsByBlock.size).toBeGreaterThanOrEqual(paragraphCount - 21);
        expect([...callsByBlock].filter(([, calls]) => calls > 1)).toEqual([]);
    });

    test('drops the formatted blocks on reset', () => {
        const formatCalls = [];
        const formatter = createIncrementalBlockFormatter((block, hooks) => {
            formatCalls.push(block);
            hooks?.onConvertedHtml?.(`<p>${block}</p>`);
            return `<p>${block}</p>`;
        });
        const markdown = 'One.\n\nTwo.\n\nThree, still going';
        formatter.format(markdown, { isFinal: false });
        formatter.reset();
        formatCalls.length = 0;
        formatter.format(markdown, { isFinal: false });
        expect(formatCalls).toEqual(['One.\n\n', 'Two.\n\n', 'Three, still going']);
    });
});

describe('splitStreamingBlocks', () => {
    test('does not throw on a dash run that closes no comment', () => {
        for (const text of ['a <--> b\n\nc', 'x < y --> z\n\nw', '<-- left\n\nright -->\n\nend']) {
            expect(() => splitStreamingBlocks(text)).not.toThrow();
            const { prefix, tail } = splitStreamingBlocks(text);
            expect(prefix + tail).toBe(text);
        }
    });

    test('keeps a list together while the marker of its next item has no text yet', () => {
        const { prefixBlocks } = splitStreamingBlocks('1. First\n\n2.');
        expect(prefixBlocks).toEqual([]);
        expect(splitStreamingBlocks('Intro\n- a\n\n- b\n\nEnd').prefixBlocks).toEqual(['Intro\n- a\n\n- b\n\n']);
    });

    test('treats a line of no-break spaces as text, not as a blank line', () => {
        expect(splitStreamingBlocks('one\n \ntwo\n\nthree\n\nfour').prefixBlocks[0]).toBe('one\n \ntwo\n\n');
    });

    test('keeps OOC line depths aligned after multiple consecutive blank lines', () => {
        expect(splitStreamingBlocks('Intro.\n\n\n\n((ooc one\n\nooc two))\n\nAfter.\n\nTail').prefixBlocks).toEqual([
            'Intro.\n\n\n\n',
            '((ooc one\n\nooc two))\n\n',
            'After.\n\n',
        ]);
    });
});

describe('what makes a block unsafe to format on its own', () => {
    test.each([
        ['a paragraph', '<p>text</p>', true],
        ['void elements and a comment', '<p>a<br>b<img src="x"><!-- c --></p>', true],
        ['an element that stays open', '<div class="card">', false],
        ['a stray end tag', 'text</b>', false],
        ['end tags in the wrong order', '<b><i>x</b></i>', false],
        ['a start tag that relies on an implied end tag', '<p>one<p>two</p>', false],
        ['a comment that is not closed', '<p>a</p><!-- b', false],
        ['a comment closed with --!>', '<p>a</p><!-- c --!>', true],
        ['a tag that is not closed', '<p>a</p><a href="x', false],
        ['a declaration', '<!DOCTYPE html><p>a</p>', false],
        ['an svg element', '<svg><path d="M0"/></svg>', false],
        ['a div with a self-closing slash, which the parser ignores', '<div/>', false],
        ['a raw text element that closes', '<style>.a > b { color: red }</style><p>a</p>', true],
        ['a raw text element that stays open', '<style>.a { color: red }', false],
        ['an attribute value with a greater-than sign', '<a title="a>b">x</a>', true],
    ])('isHtmlSelfContained: %s', (_name, html, expected) => {
        expect(isHtmlSelfContained(html)).toBe(expected);
    });

    test.each([
        ['plain prose', 'She said "hello" and left.', false],
        ['a backtick without a partner', 'it`s odd', true],
        ['paired backticks', 'use `a` and `b`', false],
        ['a run of two backticks that the pattern pairs as one', 'a `` b', true],
        ['a tilde fence without a closer', '~~~\ncode', true],
        ['a closed tilde fence', '~~~\ncode\n~~~', false],
        ['a less-than sign without a greater-than sign', 'a < b', true],
        ['a tag', 'a <b>b</b>', false],
        ['a style element that is not closed', '<style>.a{}', true],
        ['a quoted unclosed style tag', 'She said "<style>"', true],
        ['a closed style element with double parentheses', '<style>.a{width:calc((1px + 2px) * 3);}</style>', false],
        ['a closed style element with double parentheses and an unpaired backtick', '<style>.a{width:calc((1px));content:\'`\';}</style>', true],
        ['an inline code span with double parentheses', 'Use `items.map((x) => f(g(x)))` here', false],
        ['a fenced code block with double parentheses', '```js\nitems.map((x) => f(g(x)));\n```', false],
        ['an unclosed out-of-character block', '((unclosed note', true],
        ['a multiline attribute whose auto-fix leaves an out-of-character block open', 'Hi <img alt="a ((b\nc">', true],
        ['an out-of-character block whose auto-fix exposes a bare less-than sign', '((note <img alt="a ))\nb"> < ))', true],
        ['a closed out-of-character block holding an unclosed HTML comment', '((note <!-- x ))', true],
        ['a closed out-of-character block holding an unclosed style tag', '((note <style> x ))', true],
        ['a closed out-of-character block holding an unclosed CommonMark fence', '((note\n```\n    ```\nx ))', true],
        ['an HTML tag holding an unpaired backtick inside a quoted attribute', '<div title="it`s" style="width:calc((1px))">hi</div>', true],
        ['a closed HTML comment holding an unclosed CommonMark fence', '<!--\n~~~\n    ~~~\n-->', true],
        ['a closed style block holding an unclosed CommonMark fence', '<style>\n/*\n```a b\n    ```\n*/\n</style>', true],
        ['an out-of-character block that markup with double parentheses keeps open', '((see <i title="f(g(x))">this</i>', true],
        ['a fence inside an out-of-character block, which is hidden from the scan', '((see ```))', false],
    ])('hasCrossBlockTextHazard: %s', (_name, block, expected) => {
        expect(hasCrossBlockTextHazard(block)).toBe(expected);
    });
});

describe('hasApplicableRegexScripts', () => {
    test('answers as getRegexedString filters: placement, mode, disabled scripts, depth and edit', async () => {
        const extension_settings = { disabledExtensions: [], regex: [], character_allowed_regex: [], preset_allowed_regex: {} };
        await jest.unstable_mockModule('../../../public/script.js', () => ({
            characters: [], saveSettingsDebounced: jest.fn(), substituteParams: v => v, substituteParamsExtended: v => v, this_chid: undefined,
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings, writeExtensionField: jest.fn(async () => {}) }));
        await jest.unstable_mockModule('../../../public/scripts/preset-manager.js', () => ({ getPresetManager: () => null }));
        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ regexFromString: jest.fn(value => new RegExp(value.replace(/^\/|\/[a-z]*$/g, ''), 'g')) }));
        await jest.unstable_mockModule('../../../public/lib.js', () => ({ lodash: { set: jest.fn() } }));
        const engine = await import('../../../public/scripts/extensions/regex/engine.js');
        const { AI_OUTPUT, USER_INPUT } = engine.regex_placement;
        const script = {
            id: 's', scriptName: 'S', findRegex: '/cat/g', replaceString: 'dog', trimStrings: [], placement: [AI_OUTPUT],
            disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false, substituteRegex: 0, minDepth: 1, maxDepth: 3,
        };
        extension_settings.regex.push(script);
        engine.invalidateRegexScriptsCache();

        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: true, depth: 2 })).toBe(true);
        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: true })).toBe(true);
        expect(engine.hasApplicableRegexScripts(USER_INPUT, { isMarkdown: true, depth: 2 })).toBe(false);
        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: false, depth: 2 })).toBe(false);
        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: true, depth: 0 })).toBe(false);
        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: true, depth: 4 })).toBe(false);
        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: true, depth: 2, isEdit: true })).toBe(false);

        script.disabled = true;
        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: true, depth: 2 })).toBe(false);
        script.disabled = false;
        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: true, depth: 2 })).toBe(true);

        extension_settings.disabledExtensions.push('regex');
        expect(engine.hasApplicableRegexScripts(AI_OUTPUT, { isMarkdown: true, depth: 2 })).toBe(false);
    });
});
