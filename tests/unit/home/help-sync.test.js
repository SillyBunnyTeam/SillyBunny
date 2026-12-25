/* eslint-disable playwright/no-standalone-expect -- Jest contracts for pure functions. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { HELP_MODEL, HELP_TOPIC_TYPES } from '../../../public/scripts/sillybunny-help/help-model.js';
import {
    FIXED_HEADINGS,
    buildHelpFiles,
    checkHelp,
    checkRepository,
    collectTextUnits,
    countWords,
    findTextProblems,
    measureText,
    parseSections,
    parseSource,
    readRepository,
    readSections,
    readTopicSource,
    renderCopyModule,
    renderTopic,
    reportDocument,
    run,
    scaffoldMissing,
    scaffoldSource,
    slotName,
} from '../../../scripts/help-sync.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const source = (body, description = 'A topic.') => `---\ndescription: ${description}\n---\n\n${body}\n`;
const read = (body, type = 'reference') => readTopicSource({ id: 'sample', type, text: source(body) });
const messages = result => result.problems.map(problem => problem.message);
const html = (body, type = 'reference') => {
    const result = read(body, type);
    expect(result.problems).toEqual([]);
    return renderTopic(result.document, 'sample').trimEnd().split('\n');
};
const PLACEHOLDER_LINE = slot => `<p data-sb-copy-placeholder="true" data-sb-copy-slot="${slot}">TODO(copy)</p>`;

describe('help-sync: the allowed Markdown', () => {
    test('writes a paragraph and escapes the characters of HTML', () => {
        expect(html('Use A & B \\<now\\>.')).toEqual(['<p>Use A &amp; B &lt;now&gt;.</p>']);
    });

    test('writes a ## heading as h4', () => {
        expect(html('First.\n\n## Anything\n\nSecond.')).toEqual(['<p>First.</p>', '<h4>Anything</h4>', '<p>Second.</p>']);
    });

    test('writes bold, code and a key', () => {
        expect(html('Press <kbd>Ctrl</kbd> and open **Backend ▸ Connections**, then type `/help`.')).toEqual([
            '<p>Press <kbd>Ctrl</kbd> and open <strong>Backend ▸ Connections</strong>, then type <code>/help</code>.</p>',
        ]);
    });

    test('writes a link whose address starts with https://', () => {
        expect(html('Read [the guide](https://docs.example.com/a?b=1&c=2).')).toEqual([
            '<p>Read <a href="https://docs.example.com/a?b=1&amp;c=2">the guide</a>.</p>',
        ]);
    });

    test('writes emphasis as em', () => {
        expect(html('A *Character Card* holds it.')).toEqual(['<p>A <em>Character Card</em> holds it.</p>']);
    });

    test('joins the lines of a paragraph with a space', () => {
        expect(html('One\ntwo.')).toEqual(['<p>One two.</p>']);
    });

    test('writes a numbered list under Steps with the class of the steps, and any other numbered list without it', () => {
        const task = html('Intro.\n\n## Steps\n\n1. One.\n2. Two.\n\n## Troubleshooting\n\n1. Retry.', 'task');
        expect(task).toEqual([
            '<p>Intro.</p>', '<h4>Steps</h4>', '<ol class="sbHelpSteps">', '<li>One.</li>', '<li>Two.</li>', '</ol>',
            '<h4>Troubleshooting</h4>', '<ol>', '<li>Retry.</li>', '</ol>',
        ]);
    });

    test('writes a bulleted list', () => {
        expect(html('Intro.\n\n## List\n\n- One.\n- Two.')).toEqual(['<p>Intro.</p>', '<h4>List</h4>', '<ul>', '<li>One.</li>', '<li>Two.</li>', '</ul>']);
    });

    test('allows one nested level of a list and writes it inside the item', () => {
        expect(html('Intro.\n\n## List\n\n- One.\n  1. Inner.\n  2. Inner two.\n- Two.')).toEqual([
            '<p>Intro.</p>', '<h4>List</h4>', '<ul>', '<li>One.<ol><li>Inner.</li><li>Inner two.</li></ol></li>', '<li>Two.</li>', '</ul>',
        ]);
    });

    test('writes a note as a box with the role of a note', () => {
        expect(html('Intro.\n\n## Part\n\n> **Note:** This **matters**.')).toEqual([
            '<p>Intro.</p>', '<h4>Part</h4>',
            '<div class="sbHelpNote" role="note"><p><strong>Note:</strong> This <strong>matters</strong>.</p></div>',
        ]);
    });

    test('writes a table in a box of its own', () => {
        expect(html('Intro.\n\n## Table\n\n| Key | Action |\n|---|---|\n| <kbd>F1</kbd> | Open **Help** |\n| `a` | Two |')).toEqual([
            '<p>Intro.</p>', '<h4>Table</h4>',
            '<div class="sbHelpTable" tabindex="0" role="region" aria-label="Table"><table>',
            '<thead><tr><th>Key</th><th>Action</th></tr></thead>',
            '<tbody>',
            '<tr><td><kbd>F1</kbd></td><td>Open <strong>Help</strong></td></tr>',
            '<tr><td><code>a</code></td><td>Two</td></tr>',
            '</tbody>',
            '</table></div>',
        ]);
    });
});

describe('help-sync: the refused Markdown', () => {
    const refused = [
        ['an image', 'Intro.\n\n## Part\n\n![alt](https://example.com/a.png)', /image/i],
        ['an HTML block', 'Intro.\n\n## Part\n\n<div>Text</div>', /HTML/],
        ['an HTML comment', 'Intro.\n\n## Part\n\n<!-- a draft -->', /HTML/],
        ['inline HTML other than a key', 'A <b>word</b> here.', /HTML/],
        ['a # heading', '# Title\n\nText.', /heading/],
        ['a ### heading', 'Intro.\n\n### Deep\n\nText.', /heading/],
        ['an underlined heading', 'Intro.\n\nPart\n----\n\nText.', /heading/],
        ['a link to http://', 'A [link](http://example.com).', /https:\/\//],
        ['a link to a page', 'A [link](/topic/other).', /https:\/\//],
        ['a link to mailto:', 'A [link](mailto:a@example.com).', /https:\/\//],
        ['a link with a title', 'A [link](https://example.com "Title").', /title/],
        ['a horizontal rule', 'Intro.\n\n## Part\n\n---\n\nText.', /horizontal rule/],
        ['a fenced code block', 'Intro.\n\n## Part\n\n```\ncode\n```', /code block/],
        ['an indented code block', 'Intro.\n\n## Part\n\n    code', /code block/],
        ['strikethrough', 'A ~~word~~ here.', /Strikethrough/],
        ['a forced line break', 'One\\\ntwo.', /line break/],
        ['a block quote that is not a note', 'Intro.\n\n## Part\n\n> Just a quote.', /\*\*Note:\*\*/],
        ['a list in a note', 'Intro.\n\n## Part\n\n> **Note:** Text.\n>\n> - Item', /paragraphs only/],
        ['a note with no text', 'Intro.\n\n## Part\n\n> **Note:**', /no text/],
        ['a nested list of a second level', 'Intro.\n\n## List\n\n- One\n  - Two\n    - Three', /one nested level/],
        ['two paragraphs in a list item', 'Intro.\n\n## List\n\n- One\n\n  More text', /one paragraph/],
        ['a code block in a list item', 'Intro.\n\n## List\n\n- One\n\n  ```\n  x\n  ```', /one paragraph/],
        ['a numbered list that starts at 3', 'Intro.\n\n## List\n\n3. Three.', /start at 1/],
        ['bold in a heading', 'Intro.\n\n## A **bold** heading\n\nText.', /plain text/],
        ['bold in a key', 'Press <kbd>**Ctrl**</kbd>.', /plain text/],
        ['a key that is not closed', 'Press <kbd>Ctrl.', /not closed/],
        ['an aligned table column', 'Intro.\n\n## Table\n\n| A |\n|:-:|\n| B |', /alignment/],
    ];

    test.each(refused)('refuses %s', (name, body, pattern) => {
        const found = messages(read(body));
        expect(found.length).toBeGreaterThan(0);
        expect(found.join('\n')).toMatch(pattern);
    });

    test('gives the line of the file, counted from the first line of the front matter', () => {
        const { problems } = read('Intro.\n\n## Part\n\n![alt](https://example.com/a.png)');
        expect(problems[0]).toEqual({ file: 'docs/help/sample.md', line: 9, message: 'An image is not allowed.' });
    });

    test('keeps going after a refusal, so one run lists every problem', () => {
        expect(read('Intro.\n\n## Part\n\n![a](https://example.com/a.png)\n\n---\n\n```\nx\n```').problems).toHaveLength(3);
    });

    test('refuses front matter that is missing, is not YAML or holds another key', () => {
        expect(parseSource('Text.\n', 'a.md').problems[0].message).toMatch(/front matter/);
        expect(parseSource('---\ndescription: a: b\n---\n\nText.\n', 'a.md').problems[0].message).toMatch(/YAML/);
        expect(parseSource('---\ndescription: A.\ntitle: T\n---\n\nText.\n', 'a.md').problems[0].message).toMatch(/"title"/);
        expect(parseSource('---\n---\n\nText.\n', 'a.md').problems[0].message).toMatch(/no description/);
        expect(parseSource('---\ndescription: 12\n---\n\nText.\n', 'a.md').problems[0].message).toMatch(/must be text/);
    });

    test('refuses a first part that is not one paragraph', () => {
        expect(messages(read('## Part\n\nText.'))[0]).toMatch(/starts with one paragraph/);
        expect(messages(read('One.\n\nTwo.'))[0]).toMatch(/starts with one paragraph/);
        expect(messages(read('- One\n- Two'))[0]).toMatch(/starts with one paragraph/);
    });

    test('refuses a heading with no content', () => {
        expect(messages(read('Intro.\n\n## Empty\n\n## Next\n\nText.'))).toEqual(['The heading "Empty" has no content. Delete the heading, or write under it.']);
    });
});

describe('help-sync: headings by type', () => {
    test('takes the fixed headings of each type', () => {
        expect(FIXED_HEADINGS).toEqual({
            task: ['Before You Start', 'Steps', 'Troubleshooting'],
            concept: ['How It Works', 'Where to Find It'],
            problem: ['Possible Causes', 'Troubleshooting Steps'],
            reference: null,
        });
        expect(Object.keys(FIXED_HEADINGS)).toEqual(HELP_TOPIC_TYPES);
    });

    test.each([
        ['task', 'Before You Start'],
        ['task', 'Troubleshooting'],
        ['concept', 'Where to Find It'],
        ['problem', 'Troubleshooting Steps'],
    ])('accepts a %s topic that keeps only %s', (type, heading) => {
        expect(read(`Intro.\n\n## ${heading}\n\nText.`, type).problems).toEqual([]);
    });

    test.each([
        ['task', 'How It Works'],
        ['task', 'steps'],
        ['concept', 'Steps'],
        ['problem', 'Before You Start'],
    ])('refuses the heading %s / %s', (type, heading) => {
        expect(messages(read(`Intro.\n\n## ${heading}\n\nText.`, type))[0]).toMatch(/is not a heading of a/);
    });

    test('refuses headings out of order and repeated headings', () => {
        const outOfOrder = read('Intro.\n\n## Steps\n\nText.\n\n## Before You Start\n\nText.', 'task');
        expect(messages(outOfOrder)).toEqual(['"Before You Start" is out of order. The order is: Before You Start, Steps, Troubleshooting.']);
        const repeated = read('Intro.\n\n## Steps\n\nText.\n\n## Steps\n\nText.', 'task');
        expect(messages(repeated)[0]).toMatch(/is repeated/);
    });

    test('takes any heading in a reference topic, but not the same heading twice', () => {
        expect(read('Intro.\n\n## Shortcuts\n\nText.\n\n## Other\n\nText.', 'reference').problems).toEqual([]);
        expect(messages(read('Intro.\n\n## Keys\n\nText.\n\n## keys!\n\nText.', 'reference'))[0]).toMatch(/is repeated/);
    });
});

describe('help-sync: the placeholder', () => {
    test('writes an unwritten part as one marked line with the slot of the part', () => {
        const lines = html('TODO(copy)\n\n## Before You Start\n\nTODO(copy)\n\n## Steps\n\n1. TODO(copy)\n\n## Troubleshooting\n\nTODO(copy)', 'task');
        expect(lines).toEqual([
            PLACEHOLDER_LINE('HELP-TOPIC-sample'),
            '<h4>Before You Start</h4>', PLACEHOLDER_LINE('HELP-TOPIC-sample-BEFORE-YOU-START'),
            '<h4>Steps</h4>', PLACEHOLDER_LINE('HELP-TOPIC-sample-STEPS'),
            '<h4>Troubleshooting</h4>', PLACEHOLDER_LINE('HELP-TOPIC-sample-TROUBLESHOOTING'),
        ]);
    });

    test('names the slots of the other types', () => {
        expect(slotName('x', null)).toBe('HELP-TOPIC-x');
        expect(slotName('x', 'How It Works')).toBe('HELP-TOPIC-x-HOW-IT-WORKS');
        expect(slotName('x', 'Where to Find It')).toBe('HELP-TOPIC-x-WHERE-TO-FIND-IT');
        expect(slotName('x', 'Possible Causes')).toBe('HELP-TOPIC-x-POSSIBLE-CAUSES');
        expect(slotName('x', 'Troubleshooting Steps')).toBe('HELP-TOPIC-x-TROUBLESHOOTING-STEPS');
        expect(slotName('x', 'Built-in Keys & More')).toBe('HELP-TOPIC-x-BUILT-IN-KEYS-MORE');
    });

    test('writes a bulleted list of one placeholder item as a placeholder too', () => {
        expect(html('Intro.\n\n## Part\n\n- TODO(copy)')[2]).toBe(PLACEHOLDER_LINE('HELP-TOPIC-sample-PART'));
    });

    test('marks a written part with nothing', () => {
        expect(html('Written.').join('\n')).not.toMatch(/data-sb-copy|TODO\(copy\)/);
    });

    test.each([
        ['a paragraph with other words', 'Intro.\n\n## Part\n\nSee TODO(copy) later.'],
        ['a paragraph and a placeholder paragraph', 'Intro.\n\n## Part\n\nWritten.\n\nTODO(copy)'],
        ['a list with a placeholder item and a written item', 'Intro.\n\n## Part\n\n1. Written.\n2. TODO(copy)'],
        ['a list with two placeholder items', 'Intro.\n\n## Part\n\n1. TODO(copy)\n2. TODO(copy)'],
        ['a note', 'Intro.\n\n## Part\n\n> **Note:** TODO(copy)'],
        ['a placeholder in typed text', 'Intro.\n\n## Part\n\nType `TODO(copy)` now.'],
        ['the first paragraph', 'Words and TODO(copy)'],
    ])('refuses a part that mixes written text with the placeholder: %s', (name, body) => {
        expect(messages(read(body)).join('\n')).toMatch(/mixes written text with TODO\(copy\)/);
    });

    test('refuses a description that mixes written text with the placeholder', () => {
        const result = readTopicSource({ id: 'sample', type: 'reference', text: source('Intro.', 'Words TODO(copy)') });
        expect(messages(result)[0]).toMatch(/description mixes/);
    });
});

describe('help-sync: the rules of the text', () => {
    test('refuses three periods in a row', () => {
        expect(messages(read('Wait...'))[0]).toMatch(/three periods/);
        expect(messages(read('Intro.\n\n## Part\n\n- Wait... then go.'))[0]).toMatch(/three periods/);
        expect(messages(readTopicSource({ id: 's', type: 'reference', text: source('Intro.', 'Wait...') }))[0]).toMatch(/three periods/);
    });

    test.each(['e.g.', 'i.e.', 'etc.', 'vs.', 'E.G.'])('refuses the Latin abbreviation %s', (abbreviation) => {
        expect(messages(read(`Use a key (${abbreviation} a letter).`))[0]).toContain(`"${abbreviation}"`);
    });

    test('refuses them in a description, in a note, in a table and in bold', () => {
        expect(messages(readTopicSource({ id: 's', type: 'reference', text: source('Intro.', 'Many things etc. here') }))[0]).toMatch(/etc\./);
        expect(messages(read('Intro.\n\n## Part\n\n> **Note:** Use it vs. that.'))[0]).toMatch(/vs\./);
        expect(messages(read('Intro.\n\n## Table\n\n| A |\n|---|\n| e.g. B |'))[0]).toMatch(/e\.g\./);
        expect(messages(read('Intro with **etc.** here.'))[0]).toMatch(/etc\./);
    });

    test('lets text that the user types hold three periods', () => {
        expect(read('Type `a...b` and `i.e.` to see it.').problems).toEqual([]);
    });

    test('does not read an abbreviation inside a longer word', () => {
        expect(findTextProblems('The fetch. Revs. Devs.')).toEqual([]);
        expect(findTextProblems('Wait... now')).toHaveLength(1);
    });

    test('refuses template syntax that the Help window would run', () => {
        expect(messages(read('Say {{name}} now.'))).toEqual([]);
        expect(html('Say {{name}} and `{{char}}` now.')).toEqual(['<p>Say &#123;&#123;name&#125;&#125; and <code>&#123;&#123;char&#125;&#125;</code> now.</p>']);
        expect(messages(read('Set onclick=run now.'))[0]).toMatch(/template syntax/);
    });
});

describe('help-sync: word counting (ASD-STE100 section 8)', () => {
    test('counts the words of a sentence', () => {
        expect(countWords('Open the menu.')).toBe(3);
    });

    test('counts text in parentheses as one word, and as a sentence of its own', () => {
        const sentences = measureText('Make sure that the EMER pushbutton switch is released (the EMER legend is off).');
        expect(sentences.map(sentence => sentence.words)).toEqual([10, 5]);
        expect(sentences[1].text).toBe('the EMER legend is off');
    });

    test('counts nested parentheses as one word of the outer sentence', () => {
        expect(measureText('Use it (see the (long) list now) today.').map(sentence => sentence.words)).toEqual([4, 1, 5]);
    });

    test('counts a hyphenated word as one word', () => {
        expect(countWords('The spar box has twenty-one ribs.')).toBe(6);
        expect(countWords('A built-in, per-model setting.')).toBe(4);
    });

    test('counts a quotation, an interface label, typed text and a key as one word each', () => {
        expect(countWords('Say "open the big door" now.')).toBe(3);
        const { document } = read('Open **Backend ▸ Connections** and type `a long command` with <kbd>Ctrl</kbd> held.');
        expect(measureText(collectTextUnits(document)[0].text).map(sentence => sentence.words)).toEqual([8]);
    });

    test('does not count a symbol alone', () => {
        expect(countWords('Open ▸ Connections now.')).toBe(3);
    });

    test('splits sentences at a full stop, and not inside a number', () => {
        expect(measureText('Go to v2.0 now. Then stop.').map(sentence => sentence.words)).toEqual([4, 2]);
    });
});

describe('help-sync: the report', () => {
    const words = count => Array.from({ length: count }, (value, index) => `word${index}`).join(' ');
    const report = body => reportDocument(read(body, 'task').document, 'docs/help/sample.md').map(finding => `${finding.line}: ${finding.message}`);

    test('reports a sentence of 21 words in Steps, and not one of 20', () => {
        expect(report(`Intro.\n\n## Steps\n\n1. ${words(20)}.`)).toEqual([]);
        expect(report(`Intro.\n\n## Steps\n\n1. ${words(21)}.`)[0]).toMatch(/^9: 21 words in a sentence, over the limit of 20 in Steps/);
    });

    test('allows 25 words outside Steps, and reports 26', () => {
        expect(report(`${words(25)}.`)).toEqual([]);
        expect(report(`${words(26)}.`)[0]).toMatch(/26 words in a sentence, over the limit of 25 here/);
    });

    test('allows 25 words in a note inside Steps, and reports 26', () => {
        expect(report(`Intro.\n\n## Steps\n\n1. Do it.\n\n> **Note:** ${words(25)}.`)).toEqual([]);
        expect(report(`Intro.\n\n## Steps\n\n1. Do it.\n\n> **Note:** ${words(26)}.`)[0]).toMatch(/26 words.*limit of 25/);
    });

    test('counts the words in parentheses as one in the outer sentence', () => {
        expect(report(`Intro.\n\n## Steps\n\n1. ${words(15)} (${words(30)}).`)).toEqual([expect.stringMatching(/30 words/)]);
    });

    test('reports a paragraph of seven sentences, and not one of six', () => {
        expect(report('One. Two. Three. Four. Five. Six.')).toEqual([]);
        expect(report('One. Two. Three. Four. Five. Six. Seven.')[0]).toMatch(/more than 6 sentences/);
    });

    test('accepts a semicolon', () => {
        expect(report('One; two.')).toEqual([]);
    });

    test('skips an unwritten part', () => {
        expect(report('TODO(copy)\n\n## Steps\n\n1. TODO(copy)')).toEqual([]);
    });
});

describe('help-sync: sections', () => {
    const model = [{ id: 'one', topics: [] }, { id: 'two', topics: [] }];

    test('reads one line under each section heading', () => {
        expect(parseSections('## one\n\nFirst.\n\n## two\nSecond.\n').entries).toEqual([
            { id: 'one', text: 'First.', line: 3 },
            { id: 'two', text: 'Second.', line: 6 },
        ]);
    });

    test('accepts the sections of the model in its order', () => {
        expect(readSections('## one\n\nFirst.\n\n## two\n\nTODO(copy)\n', model).problems).toEqual([]);
    });

    test('refuses a missing section, an unknown section, a wrong order and a missing file', () => {
        expect(readSections('## one\n\nFirst.\n', model).problems[0].message).toMatch(/"two" has no heading/);
        expect(readSections('## one\n\nA.\n\n## two\n\nB.\n\n## three\n\nC.\n', model).problems[0].message).toMatch(/"three" is not a section/);
        expect(readSections('## two\n\nB.\n\n## one\n\nA.\n', model).problems[0].message).toMatch(/not in the order/);
        expect(readSections(null, model).problems[0].message).toMatch(/does not exist/);
    });

    test('refuses a section with no line or with two lines, and the text rules', () => {
        expect(readSections('## one\n\n## two\n\nB.\n', model).problems[0].message).toMatch(/needs one line/);
        expect(readSections('## one\n\nA.\nB.\n\n## two\n\nC.\n', model).problems[0].message).toMatch(/not 2/);
        expect(readSections('## one\n\nA etc.\n\n## two\n\nTODO(copy) and words\n', model).problems.map(problem => problem.message).join('\n')).toMatch(/etc\.[\s\S]*mixes/);
    });
});

describe('help-sync: the generated files', () => {
    const model = [
        { id: 'sec', topics: [{ id: 'one', type: 'task', seeAlso: [], target: null }, { id: 'two', type: 'reference', seeAlso: [], target: null }] },
    ];
    const sectionsSource = '## sec\n\nA section\'s line.\n';
    const sources = () => new Map([
        ['one', source('TODO(copy)\n\n## Steps\n\n1. TODO(copy)', 'Description of one.')],
        ['two', source('Written.', 'TODO(copy)')],
    ]);

    test('builds one template for each topic and a copy module', () => {
        const { files, problems } = buildHelpFiles({ model, sources: sources(), sectionsSource });
        expect(problems).toEqual([]);
        expect([...files.keys()]).toEqual([
            'public/scripts/templates/help/one.html',
            'public/scripts/templates/help/two.html',
            'public/scripts/sillybunny-help/help-copy.generated.js',
        ]);
        expect(files.get('public/scripts/templates/help/two.html')).toBe('<p>Written.</p>\n');
    });

    test('writes the copy module with one entry on each line and a header that holds no placeholder', () => {
        const text = renderCopyModule({ topics: [['one', 'Description of one.'], ['two', 'TODO(copy)'], ['it', 'It\'s a \\ test']], sections: [['sec', 'TODO(copy)']] });
        const [header] = text.split('\nexport');
        expect(header).toMatch(/Generated by scripts\/help-sync\.js from docs\/help\/\. Do not edit/);
        expect(header).not.toContain('TODO(copy)');
        expect(text).toContain('\n    \'one\': { text: \'Description of one.\', written: true },\n');
        expect(text).toContain('\n    \'two\': { text: \'TODO(copy)\', written: false },\n');
        expect(text).toContain('\n    \'it\': { text: \'It\\\'s a \\\\ test\', written: true },\n');
        expect(text).toContain('export const HELP_SECTION_DESCRIPTIONS = Object.freeze({\n    \'sec\': { text: \'TODO(copy)\', written: false },\n});');
    });

    test('writes a copy module that works as a module', async () => {
        const { files } = buildHelpFiles({ model, sources: sources(), sectionsSource });
        const copy = await import(`data:text/javascript,${encodeURIComponent(files.get('public/scripts/sillybunny-help/help-copy.generated.js'))}`);
        expect(copy.HELP_TOPIC_DESCRIPTIONS).toEqual({
            'one': { text: 'Description of one.', written: true },
            'two': { text: 'TODO(copy)', written: false },
        });
        expect(copy.HELP_SECTION_DESCRIPTIONS).toEqual({ sec: { text: 'A section\'s line.', written: true } });
        expect(Object.isFrozen(copy.HELP_TOPIC_DESCRIPTIONS)).toBe(true);
    });

    test('lists a topic without a source and a source without a topic, and writes no copy module', () => {
        const withExtra = sources();
        withExtra.delete('two');
        withExtra.set('three', source('Text.'));
        const { files, problems } = buildHelpFiles({ model, sources: withExtra, sectionsSource });
        expect(problems.map(problem => `${problem.file}: ${problem.message}`)).toEqual([
            'docs/help/two.md: The topic "two" has no source file. Run npm run help:scaffold.',
            'docs/help/three.md: "three" is not a topic of the Help model. Delete the file, or add the topic to help-model.js.',
        ]);
        expect(files.has('public/scripts/sillybunny-help/help-copy.generated.js')).toBe(false);
    });

    describe('the rule for group headings', () => {
        const many = count => Array.from({ length: count }, (_, index) => ({ id: `t${index}`, type: 'reference', seeAlso: [], target: null }));
        const problemsOf = section => {
            const withSources = new Map(section.topics.map(item => [item.id, source('Written.')]));
            const text = `## ${section.id}\n\nA line.\n`;
            return buildHelpFiles({ model: [section], sources: withSources, sectionsSource: text }).problems.map(problem => problem.message);
        };
        const pairs = list => Array.from({ length: list.length / 2 }, (_, index) => ({ key: `g${index}`, topics: list.slice(index * 2, index * 2 + 2).map(item => item.id) }));

        test('finds a section of more than seven topics without groups', () => {
            expect(problemsOf({ id: 'big', groups: null, topics: many(8) })).toEqual(['The section "big" has 8 topics, so it needs group headings (more than 7).']);
        });

        test('accepts seven topics in one list and eight topics in groups of two', () => {
            expect(problemsOf({ id: 'edge', groups: null, topics: many(7) })).toEqual([]);
            const eight = many(8);
            expect(problemsOf({ id: 'big', groups: pairs(eight), topics: eight })).toEqual([]);
        });

        test('finds groups in a section of seven topics or fewer', () => {
            const six = many(6);
            expect(problemsOf({ id: 'small', groups: pairs(six), topics: six })).toEqual(['The section "small" has 6 topics, so it shows one list with no group headings (7 or fewer). Remove its groups.']);
        });

        test('finds a group of one topic', () => {
            const nine = many(9);
            const groups = [...pairs(nine.slice(0, 8)), { key: 'lonely', topics: ['t8'] }];
            expect(problemsOf({ id: 'big', groups, topics: nine })).toEqual(['The group "lonely" of the section "big" has one topic. A group holds at least 2.']);
        });

        test('finds a topic in no group and a topic in two groups', () => {
            const eight = many(8);
            const groups = pairs(eight);
            groups[3].topics = ['t6'];
            groups[1].topics.push('t0');
            expect(problemsOf({ id: 'big', groups, topics: eight })).toEqual([
                'The group "g3" of the section "big" has one topic. A group holds at least 2.',
                'The topic "t7" is in no group of the section "big".',
                'The topic "t0" is in more than one group of the section "big".',
            ]);
        });

        test('names the model file, so a problem is easy to find', () => {
            const { problems } = buildHelpFiles({ model: [{ id: 'big', groups: null, topics: many(8) }], sources: new Map(many(8).map(item => [item.id, source('Written.')])), sectionsSource: '## big\n\nA line.\n' });
            expect(problems.map(problem => problem.file)).toEqual(['public/scripts/sillybunny-help/help-model.js']);
        });
    });

    describe('checkHelp', () => {
        const disk = () => {
            const { files } = buildHelpFiles({ model, sources: sources(), sectionsSource });
            return {
                templates: new Map([['one.html', files.get('public/scripts/templates/help/one.html')], ['two.html', files.get('public/scripts/templates/help/two.html')]]),
                copyModule: files.get('public/scripts/sillybunny-help/help-copy.generated.js'),
            };
        };

        test('finds nothing when the files are in step', () => {
            expect(checkHelp({ model, sources: sources(), sectionsSource, disk: disk() })).toEqual([]);
        });

        test('names the first line of a template that is stale', () => {
            const stale = disk();
            stale.templates.set('one.html', stale.templates.get('one.html').replace('<h4>Steps</h4>', '<h4>Step</h4>'));
            expect(checkHelp({ model, sources: sources(), sectionsSource, disk: stale })).toEqual([
                { file: 'public/scripts/templates/help/one.html', line: 2, message: 'The generated file differs from the output of the sources. Run npm run help:sync.' },
            ]);
        });

        test('finds a stale copy module, a missing template and a missing copy module', () => {
            const stale = disk();
            stale.copyModule = stale.copyModule.replace('written: true', 'written: false');
            stale.templates.delete('two.html');
            expect(checkHelp({ model, sources: sources(), sectionsSource, disk: stale }).map(problem => `${problem.file}:${problem.line}`)).toEqual([
                'public/scripts/templates/help/two.html:1',
                'public/scripts/sillybunny-help/help-copy.generated.js:5',
            ]);
            expect(checkHelp({ model, sources: sources(), sectionsSource, disk: { ...stale, copyModule: null } }).map(problem => problem.message)).toContain('The generated file does not exist. Run npm run help:sync.');
        });

        test('finds a template that no topic owns', () => {
            const extra = disk();
            extra.templates.set('old.html', '<p>x</p>\n');
            expect(checkHelp({ model, sources: sources(), sectionsSource, disk: extra })).toEqual([
                { file: 'public/scripts/templates/help/old.html', line: 1, message: 'No topic of the Help model owns this template. Run npm run help:sync, which deletes it.' },
            ]);
        });

        test('finds a missing model section in SECTIONS.md', () => {
            expect(checkHelp({ model, sources: sources(), sectionsSource: '## other\n\nText.\n', disk: disk() }).map(problem => problem.message)).toEqual([
                'The section "sec" has no heading. Run npm run help:scaffold.',
                '"other" is not a section of the Help model.',
            ]);
        });
    });

    describe('scaffold', () => {
        test.each([
            ['task', '---\ndescription: TODO(copy)\n---\n\nTODO(copy)\n\n## Before You Start\n\nTODO(copy)\n\n## Steps\n\n1. TODO(copy)\n\n## Troubleshooting\n\nTODO(copy)\n'],
            ['concept', '---\ndescription: TODO(copy)\n---\n\nTODO(copy)\n\n## How It Works\n\nTODO(copy)\n\n## Where to Find It\n\nTODO(copy)\n'],
            ['problem', '---\ndescription: TODO(copy)\n---\n\nTODO(copy)\n\n## Possible Causes\n\nTODO(copy)\n\n## Troubleshooting Steps\n\nTODO(copy)\n'],
            ['reference', '---\ndescription: TODO(copy)\n---\n\nTODO(copy)\n'],
        ])('writes the skeleton of a %s topic, which passes the check', (type, expected) => {
            expect(scaffoldSource(type)).toBe(expected);
            expect(readTopicSource({ id: 'x', type, text: expected }).problems).toEqual([]);
        });

        test('writes only what is missing, and leaves a source that exists alone', () => {
            const { files } = scaffoldMissing({ model, sources: new Map([['one', 'WRITTEN']]), sectionsSource: null });
            expect([...files.keys()]).toEqual(['docs/help/two.md', 'docs/help/SECTIONS.md']);
            expect(files.get('docs/help/SECTIONS.md')).toBe('## sec\n\nTODO(copy)\n');
        });

        test('adds a missing section in the order of the model and keeps the lines that exist', () => {
            const two = [{ id: 'a', topics: [] }, { id: 'b', topics: [] }, { id: 'c', topics: [] }];
            const { files } = scaffoldMissing({ model: two, sources: new Map(), sectionsSource: '## a\n\nLine A.\n\n## c\n\nLine C.\n' });
            expect(files.get('docs/help/SECTIONS.md')).toBe('## a\n\nLine A.\n\n## b\n\nTODO(copy)\n\n## c\n\nLine C.\n');
            expect(scaffoldMissing({ model: two, sources: new Map(), sectionsSource: '## a\n\nA.\n\n## b\n\nB.\n\n## c\n\nC.\n' }).files.has('docs/help/SECTIONS.md')).toBe(false);
        });
    });
});

describe('help-sync: the files of the repository', () => {
    test('are in step: every topic has a source and a template, and nothing is stale', () => {
        expect(checkRepository({ repoRoot })).toEqual([]);
    });

    test('reads a source and a template for each topic of the model', () => {
        const { model, sources, disk } = readRepository({ repoRoot });
        const ids = model.flatMap(section => section.topics.map(topic => topic.id)).sort();
        expect([...sources.keys()].sort()).toEqual(ids);
        expect([...disk.templates.keys()].sort()).toEqual(ids.map(id => `${id}.html`));
        expect(model).toBe(HELP_MODEL);
    });

    describe('in a folder', () => {
        let directory;
        let errors;
        let logs;
        const model = [{ id: 'sec', topics: [{ id: 'one', type: 'task', seeAlso: [], target: null }] }];

        beforeEach(() => {
            directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-help-sync-'));
            errors = jest.spyOn(console, 'error').mockImplementation(() => {});
            logs = jest.spyOn(console, 'log').mockImplementation(() => {});
        });

        afterEach(() => {
            fs.rmSync(directory, { recursive: true, force: true });
            jest.restoreAllMocks();
        });

        const exec = (...argv) => run(argv, { repoRoot: directory, model });
        const readFile = file => fs.readFileSync(path.join(directory, file), 'utf8');

        test('scaffolds, syncs and checks, and never overwrites a source', () => {
            expect(exec('--check')).toBe(1);
            expect(exec('--scaffold')).toBe(0);
            expect(exec('--check')).toBe(1);
            expect(exec()).toBe(0);
            expect(exec('--check')).toBe(0);
            expect(readFile('public/scripts/templates/help/one.html')).toContain('HELP-TOPIC-one-STEPS');

            fs.writeFileSync(path.join(directory, 'docs/help/one.md'), source('Written.\n\n## Steps\n\n1. Go.', 'One.'));
            expect(exec('--scaffold')).toBe(0);
            expect(readFile('docs/help/one.md')).toContain('1. Go.');
            expect(exec('--check')).toBe(1);
            expect(exec()).toBe(0);
            expect(readFile('public/scripts/templates/help/one.html')).toBe('<p>Written.</p>\n<h4>Steps</h4>\n<ol class="sbHelpSteps">\n<li>Go.</li>\n</ol>\n');
            expect(exec('--check')).toBe(0);
        });

        test('writes nothing while a source has a problem, and prints file:line', () => {
            exec('--scaffold');
            fs.writeFileSync(path.join(directory, 'docs/help/one.md'), source('Written...'));
            expect(exec()).toBe(1);
            expect(fs.existsSync(path.join(directory, 'public/scripts/templates/help/one.html'))).toBe(false);
            expect(errors.mock.calls.flat().join('\n')).toMatch(/^docs\/help\/one\.md:5: A text holds three periods/m);
        });

        test('deletes a template that no topic owns', () => {
            exec('--scaffold');
            fs.mkdirSync(path.join(directory, 'public/scripts/templates/help'), { recursive: true });
            fs.writeFileSync(path.join(directory, 'public/scripts/templates/help/old.html'), '<p>x</p>\n');
            expect(exec('--check')).toBe(1);
            expect(exec()).toBe(0);
            expect(fs.existsSync(path.join(directory, 'public/scripts/templates/help/old.html'))).toBe(false);
        });

        test('reports and exits 0 whatever it finds', () => {
            exec('--scaffold');
            fs.writeFileSync(path.join(directory, 'docs/help/one.md'), source(`${'word '.repeat(30)}now; and more.`));
            expect(exec('--report')).toBe(0);
            expect(logs.mock.calls.flat().join('\n')).toMatch(/docs\/help\/one\.md:5: 33 words/);
        });

        test('refuses an unknown option', () => {
            expect(exec('--bogus')).toBe(1);
            expect(exec('--check', '--report')).toBe(1);
        });
    });
});

describe('help-sync: scaffold of the real model', () => {
    test('has a skeleton that passes for each type of the model', () => {
        for (const type of HELP_TOPIC_TYPES) {
            expect(readTopicSource({ id: 'x', type, text: scaffoldSource(type) }).problems).toEqual([]);
        }
    });
});
