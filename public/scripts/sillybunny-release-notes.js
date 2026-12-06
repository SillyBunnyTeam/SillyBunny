// Pure parser for the release notes subset. It has no DOM, no Node API and no import, because the
// Node.js release script and the browser page must apply the same rules to the same text.

/** Thrown for any text outside the subset. `line` is 1-based within the text that was parsed. */
export class ReleaseNotesError extends Error {
    /**
     * @param {string} message
     * @param {number} line
     */
    constructor(message, line) {
        super(message);
        this.name = 'ReleaseNotesError';
        this.line = line;
    }
}

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const ALPHANUMERIC = /[A-Za-z0-9]/;
const WHITESPACE = /\s/;
const CHARACTER_REFERENCE = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/;
const CHARACTER_REFERENCE_IN_TEXT = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/;
const HTML_START = /^<[A-Za-z/!?]/;
const TABLE_DELIMITER_ROW = /^(?:(?::-+:?|-+:)|:?-{1,}:?[ \t]*\|(?:[ \t]*:?-{1,}:?[ \t]*\|)*[ \t]*(?::?-{1,}:?)?)$/;
const CHANGELOG_SECTION_HEADING = /^## v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?::[ \t]*(.*))?$/;

/**
 * @param {string} message
 * @param {number} line
 * @returns {never}
 */
function fail(message, line) {
    throw new ReleaseNotesError(message, line);
}

/**
 * @param {string} source The inline text of one line.
 * @param {number} line 1-based line number in the parsed text.
 * @returns {object[]} Inline nodes.
 */
function parseInlines(source, line) {
    /**
     * Parses `source[start, end)` until `terminator` closes it, or until `end` when there is none.
     * Returns `pos: -1` when `terminator` is never closed before `end`.
     * @param {number} start
     * @param {number} end
     * @param {string|null} terminator
     * @param {boolean} inLink
     * @returns {{ nodes: object[], pos: number }}
     */
    function parseRange(start, end, terminator, inLink) {
        const nodes = [];
        let buffer = '';
        let pos = start;

        const flush = () => {
            if (buffer) {
                nodes.push({ type: 'text', text: buffer });
                buffer = '';
            }
        };

        while (pos < end) {
            const char = source[pos];

            // Do not close single-* emphasis on an intraword ** that opens nested strong markup (e.g. *a**b**c*).
            const opensStrong = terminator === '*'
                && pos + 2 < end
                && source[pos + 1] === '*'
                && source[pos + 2] !== '*'
                && !WHITESPACE.test(source[pos + 2])
                && (!ASCII_PUNCTUATION.test(source[pos + 2]) || ASCII_PUNCTUATION.test(source[pos - 1]));
            if (terminator && !opensStrong && source.startsWith(terminator, pos) && pos > start && !WHITESPACE.test(source[pos - 1])) {
                flush();
                return { nodes, pos: pos + terminator.length };
            }

            if (char === '\\') {
                const next = source[pos + 1];
                if (pos + 1 < end && ASCII_PUNCTUATION.test(next)) {
                    buffer += next;
                    pos += 2;
                } else {
                    buffer += char;
                    pos += 1;
                }
                continue;
            }

            if (char === '`') {
                let runEnd = pos;
                while (runEnd < end && source[runEnd] === '`') runEnd++;
                const runLength = runEnd - pos;
                let search = runEnd;
                let closeAt = -1;
                while (search < end) {
                    if (source[search] !== '`') {
                        search++;
                        continue;
                    }
                    let closeEnd = search;
                    while (closeEnd < end && source[closeEnd] === '`') closeEnd++;
                    if (closeEnd - search === runLength) {
                        closeAt = search;
                        break;
                    }
                    search = closeEnd;
                }
                if (closeAt < 0) fail('Unclosed `. Close the code span or write \\` for a literal backtick.', line);
                let content = source.slice(runEnd, closeAt);
                if (content.length > 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '') {
                    content = content.slice(1, -1);
                }
                flush();
                nodes.push({ type: 'code', text: content });
                pos = closeAt + runLength;
                continue;
            }

            if (char === '*') {
                let runEnd = pos;
                while (runEnd < end && source[runEnd] === '*') runEnd++;
                const runLength = runEnd - pos;
                const markerLength = runLength >= 2 ? 2 : 1;
                if (runEnd >= end || WHITESPACE.test(source[runEnd])) {
                    buffer += source.slice(pos, runEnd);
                    pos = runEnd;
                    continue;
                }
                const marker = '*'.repeat(markerLength);
                const inner = parseRange(pos + markerLength, end, marker, inLink);
                if (inner.pos < 0) fail(`Unclosed ${marker}. Close it or write \\* for a literal asterisk.`, line);
                if (inner.nodes.length === 0) fail(`Empty ${marker} markup.`, line);
                flush();
                nodes.push({ type: markerLength === 2 ? 'strong' : 'emphasis', children: inner.nodes });
                pos = inner.pos;
                continue;
            }

            if (char === '_' && !(pos > start && ALPHANUMERIC.test(source[pos - 1])) && pos + 1 < end && !WHITESPACE.test(source[pos + 1])) {
                fail('Underscore emphasis is not supported. Use * for emphasis, **bold** for strong, or write \\_.', line);
            }

            if (char === '~' && source[pos + 1] === '~') {
                fail('~~ makes strikethrough on GitHub and Discord but not on the page. Write \\~ for a literal tilde.', line);
            }

            if (char === '!' && source[pos + 1] === '[') {
                fail('Images are not allowed.', line);
            }

            if (char === '<' && HTML_START.test(source.slice(pos, pos + 2))) {
                fail('Raw HTML is not allowed. Write \\< for a literal less-than sign.', line);
            }

            if (char === '&' && CHARACTER_REFERENCE.test(source.slice(pos))) {
                fail('Character references such as &amp; are not allowed. Write the character itself.', line);
            }

            if (char === '[') {
                if (inLink) fail('Links cannot contain links.', line);
                let depth = 0;
                let closeBracket = -1;
                for (let index = pos; index < end; index++) {
                    if (source[index] === '\\') {
                        index++;
                    } else if (source[index] === '[') {
                        depth++;
                    } else if (source[index] === ']' && --depth === 0) {
                        closeBracket = index;
                        break;
                    }
                }
                if (closeBracket < 0) fail('Unclosed [. Close the link or write \\[ for a literal bracket.', line);
                if (source[closeBracket + 1] !== '(') fail('Brackets that do not start a link are not allowed. Write \\[ for a literal bracket.', line);

                let parenDepth = 0;
                let closeParen = -1;
                for (let index = closeBracket + 1; index < end; index++) {
                    const addressChar = source[index];
                    const addressCode = addressChar.codePointAt(0);
                    if (WHITESPACE.test(addressChar)) fail('A link address cannot contain whitespace or a title.', line);
                    if (addressCode < 0x20 || addressCode === 0x7f) fail('A link address cannot contain control characters.', line);
                    if (addressChar === '\\') fail('A link address cannot contain a backslash. GitHub reads it as an escape and the page does not.', line);
                    if (addressChar === '(') {
                        parenDepth++;
                    } else if (addressChar === ')' && --parenDepth === 0) {
                        closeParen = index;
                        break;
                    }
                }
                if (closeParen < 0) fail('Unclosed link address. Close it with ).', line);

                const href = source.slice(closeBracket + 2, closeParen);
                if (CHARACTER_REFERENCE_IN_TEXT.test(href)) {
                    fail('A link address cannot contain character references such as &amp;. GitHub decodes them and the page does not.', line);
                }
                let parsedUrl = null;
                try {
                    parsedUrl = new URL(href);
                } catch {
                    parsedUrl = null;
                }
                if (!href.startsWith('https://') || !parsedUrl || parsedUrl.protocol !== 'https:' || !parsedUrl.hostname) {
                    fail('Only valid https: links are allowed.', line);
                }
                const children = parseRange(pos + 1, closeBracket, null, true).nodes;
                if (children.length === 0) fail('A link needs text.', line);
                flush();
                nodes.push({ type: 'link', href, children });
                pos = closeParen + 1;
                continue;
            }

            buffer += char;
            pos += 1;
        }

        if (terminator) return { nodes, pos: -1 };
        flush();
        return { nodes, pos };
    }

    return parseRange(0, source.length, null, false).nodes;
}

/**
 * @param {string} trimmed A line without its indentation.
 * @param {number} line
 */
function refuseUnsupportedBlock(trimmed, line) {
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) fail('Code fences are not allowed.', line);
    if (trimmed.startsWith('|') || TABLE_DELIMITER_ROW.test(trimmed)) fail('Tables are not allowed.', line);
    if (trimmed.startsWith('>')) fail('Block quotes are not allowed.', line);
    if (/^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(trimmed)) fail('Horizontal rules are not allowed.', line);
    // On GitHub a line of only - or = makes the line above it a heading, so no count of either is allowed.
    if (/^[-=]+$/.test(trimmed)) fail('A line of only - or = turns the line above it into a heading on GitHub. Use ### for headings, and write text on this line or remove it.', line);
    if (/^\d{1,9}[.)](?:\s|$)/.test(trimmed)) fail('Numbered lists are not allowed. Use - for list items.', line);
    if (/^[*+](?:\s|$)/.test(trimmed)) fail('Only - list items are allowed.', line);
    if (/^!\[/.test(trimmed)) fail('Images are not allowed.', line);
    if (/^<[A-Za-z/!?]/.test(trimmed)) fail('Raw HTML is not allowed. Write \\< for a literal less-than sign.', line);
    const heading = /^(#+)(?:\s|$)/.exec(trimmed);
    if (heading && heading[1].length !== 3) fail(`Only ### headings are allowed, not a level ${heading[1].length} heading.`, line);
}

/**
 * @param {string} markdown
 * @returns {object[]} Blocks: `heading` and `paragraph` (each with `inlines`), and `list` (with `items: { inlines, children }[]`).
 * Inline nodes have type `text`, `code`, `strong`, `emphasis`, `link`, or `break` (the newline between two lines of one paragraph).
 * @throws {ReleaseNotesError} For any text outside the subset.
 */
export function parseReleaseNotes(markdown) {
    const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let paragraph = [];
    let list = null;
    let lastParent = null;

    // GitHub release bodies and Discord both show a new line inside a paragraph as a line break, so each line is
    // parsed alone: a mark cannot span two lines, and a `break` node stands between them.
    const flushParagraph = () => {
        if (paragraph.length === 0) return;
        const inlines = [];
        for (const entry of paragraph) {
            if (inlines.length > 0) inlines.push({ type: 'break' });
            inlines.push(...parseInlines(entry.text, entry.line));
        }
        blocks.push({ type: 'paragraph', inlines });
        paragraph = [];
    };

    for (let index = 0; index < lines.length; index++) {
        const line = index + 1;
        const content = lines[index].trimEnd();

        if (content === '') {
            flushParagraph();
            list = null;
            lastParent = null;
            continue;
        }

        const trimmed = content.trimStart();
        refuseUnsupportedBlock(trimmed, line);

        const trailingBackslashes = /\\*$/.exec(content)[0].length;
        if (trailingBackslashes % 2 === 1) fail('A backslash at the end of a line makes a line break, which is not allowed.', line);

        const indent = content.slice(0, content.length - trimmed.length);
        if (indent.includes('\t')) fail('Tab indentation is not allowed.', line);

        const heading = /^###(?:\s+(.*))?$/.exec(trimmed);
        if (heading && indent === '') {
            if (!heading[1]) fail('A heading needs text.', line);
            if (/(?:^|[ \t])#+$/.test(heading[1])) fail('A heading cannot end in closing # characters, which GitHub drops. Remove them, or write \\# for a literal hash.', line);
            flushParagraph();
            list = null;
            lastParent = null;
            blocks.push({ type: 'heading', inlines: parseInlines(heading[1], line) });
            continue;
        }

        const bullet = /^-(?:(\s+)(.*))?$/.exec(trimmed);
        if (bullet && (indent === '' || indent === '  ')) {
            if (!bullet[2]) fail('A list item needs text.', line);
            // CommonMark measures a nested item from the text after the marker, so extra spaces would turn
            // a nested item into a sibling on GitHub.
            if (bullet[1] !== ' ') fail('A list marker takes exactly one space after the -. Remove the extra spaces.', line);
            // GitHub reads the text of a list item as blocks of its own, so a marker at its start nests a list,
            // a heading or a quote inside the item, where the page shows plain text.
            refuseUnsupportedBlock(bullet[2], line);
            if (/^(?:-|#+)(?:\s|$)/.test(bullet[2])) fail('A list item cannot start with - or #, which GitHub reads as a nested list or a heading. Write \\- or \\# for the character.', line);
            const item = { inlines: parseInlines(bullet[2], line), children: [] };
            if (indent === '') {
                flushParagraph();
                if (!list) {
                    list = { type: 'list', items: [] };
                    blocks.push(list);
                }
                list.items.push(item);
                lastParent = item;
            } else {
                if (!lastParent) fail('A nested list item needs a list item directly above it.', line);
                lastParent.children.push(item);
            }
            continue;
        }

        if (bullet && indent.length > 2) fail('List nesting deeper than one level is not allowed.', line);
        if (indent !== '') fail('Indented text is not allowed. Nested list items use exactly two spaces.', line);
        if (list) fail('Text directly after a list item is not allowed. Add a blank line, or start a new list item.', line);

        paragraph.push({ text: trimmed, line });
    }

    flushParagraph();
    return blocks;
}

/**
 * @param {string} markdown The text of the changelog.
 * @returns {{ version: string, title: string, body: string, line: number, bodyLine: number }[]}
 * The sections in file order. `version` has no leading `v`. `line` is the heading line and `bodyLine` the
 * first line of `body`, both 1-based in `markdown`.
 */
export function splitChangelog(markdown) {
    const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n');
    const sections = [];
    let current = null;

    const finish = () => {
        if (!current) return;
        let first = 0;
        let last = current.lines.length;
        while (first < last && current.lines[first].trim() === '') first++;
        while (last > first && current.lines[last - 1].trim() === '') last--;
        sections.push({
            version: current.version,
            title: current.title,
            body: current.lines.slice(first, last).join('\n'),
            line: current.line,
            bodyLine: current.line + 1 + first,
        });
        current = null;
    };

    for (let index = 0; index < lines.length; index++) {
        if (!lines[index].startsWith('## ')) {
            if (current) current.lines.push(lines[index]);
            continue;
        }
        finish();
        const match = CHANGELOG_SECTION_HEADING.exec(lines[index].trimEnd());
        if (match) {
            current = { version: match[1], title: (match[2] ?? '').trim(), line: index + 1, lines: [] };
        }
    }
    finish();
    return sections;
}
