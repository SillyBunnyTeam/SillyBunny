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
const UNICODE_PUNCTUATION = /[\p{P}\p{S}]/u;
const ALPHANUMERIC = /[A-Za-z0-9]/;
const ANY_WHITESPACE = /\s/;
const COMMONMARK_WHITESPACE = /[\t\n\f\r \p{Zs}]/u;
const CHARACTER_REFERENCE = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/y;
const CHARACTER_REFERENCE_IN_TEXT = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/;
const HTML_START = /^<[A-Za-z/!?]/;
const EMAIL_AUTOLINK = /<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*>/y;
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
 * Tests a sticky (`/y`) pattern at `index` without slicing `source`.
 * @param {RegExp} pattern
 * @param {string} source
 * @param {number} index
 * @returns {boolean}
 */
function matchesAt(pattern, source, index) {
    pattern.lastIndex = index;
    return pattern.test(source);
}

/**
 * Reads the full Unicode code point ending immediately before `index` so astral symbols and punctuation
 * (such as emoji) are not split into lone UTF-16 surrogates.
 * @param {string} source
 * @param {number} index
 * @returns {string}
 */
function codePointBefore(source, index) {
    if (index <= 0) return '';
    const last = source.charCodeAt(index - 1);
    if (index >= 2 && last >= 0xdc00 && last <= 0xdfff) {
        const high = source.charCodeAt(index - 2);
        if (high >= 0xd800 && high <= 0xdbff) return source.slice(index - 2, index);
    }
    return source[index - 1];
}

/**
 * Reads the full Unicode code point starting at `index` so surrogate pairs stay intact for flanking checks.
 * @param {string} source
 * @param {number} index
 * @returns {string}
 */
function codePointAtStr(source, index) {
    if (index >= source.length) return '';
    return String.fromCodePoint(source.codePointAt(index));
}

/**
 * @param {object[]} items
 * @returns {object[]}
 */
function mergeInlineNodes(items) {
    const out = [];
    for (const item of items) {
        if (item.type === 'text' && out.length > 0 && out[out.length - 1].type === 'text') {
            out[out.length - 1].text += item.text;
        } else {
            out.push(item);
        }
    }
    return out;
}

/**
 * Matches `*` and `**` runs in linear time using CommonMark's delimiter-stack rules so emphasis and strong
 * nesting matches GitHub GFM, and rejects any unmatched opening run instead of letting it render differently.
 * @param {object[]} tokens
 * @param {number} line
 * @returns {object[]}
 */
function resolveStars(tokens, line) {
    const delims = [];
    for (const token of tokens) {
        if (token.type === 'star') delims.push(token);
    }
    const count = delims.length;
    if (count === 0) return mergeInlineNodes(tokens);

    const prev = new Int32Array(count);
    const next = new Int32Array(count);
    for (let i = 0; i < count; i++) {
        prev[i] = i - 1;
        next[i] = i + 1 < count ? i + 1 : -1;
    }
    const unlink = index => {
        const p = prev[index];
        const n = next[index];
        if (p >= 0) next[p] = n;
        if (n >= 0) prev[n] = p;
    };

    // CommonMark openers_bottom table keyed by (origLen % 3, canOpen) keeps unmatched searches O(N).
    const openersBottom = [-1, -1, -1, -1, -1, -1];

    let closerIdx = 0;
    while (closerIdx >= 0) {
        const closer = delims[closerIdx];
        const nextCloser = next[closerIdx];
        if (!closer.canClose) {
            closerIdx = nextCloser;
            continue;
        }
        const bucket = (closer.origLen % 3) * 2 + (closer.canOpen ? 1 : 0);
        while (closer.len > 0) {
            let openerIdx = prev[closerIdx];
            const bottom = openersBottom[bucket];
            let matchedIdx = -1;
            while (openerIdx > bottom) {
                const opener = delims[openerIdx];
                if (opener.canOpen && opener.len > 0) {
                    // CommonMark Rule 9/10: an intraword opener/closer pair whose combined original length is a
                    // multiple of 3 cannot match unless both lengths are multiples of 3.
                    if (!((opener.canClose || closer.canOpen) && closer.origLen % 3 !== 0 && (opener.origLen + closer.origLen) % 3 === 0)) {
                        matchedIdx = openerIdx;
                        break;
                    }
                }
                openerIdx = prev[openerIdx];
            }
            if (matchedIdx < 0) {
                openersBottom[bucket] = closerIdx - 1;
                if (!closer.canOpen) unlink(closerIdx);
                break;
            }
            const opener = delims[matchedIdx];
            const use = opener.len >= 2 && closer.len >= 2 ? 2 : 1;
            const type = use === 2 ? 'strong' : 'emphasis';
            opener.len -= use;
            closer.len -= use;
            opener.opens.push(type);
            closer.closes.push(type);
            // CommonMark discards every delimiter strictly between a matched opener and closer so it becomes literal text.
            for (let mid = next[matchedIdx]; mid >= 0 && mid !== closerIdx; mid = next[mid]) {
                delims[mid].canOpen = false;
            }
            next[matchedIdx] = closerIdx;
            prev[closerIdx] = matchedIdx;
            if (opener.len === 0) unlink(matchedIdx);
            if (closer.len === 0) unlink(closerIdx);
        }
        closerIdx = nextCloser;
    }

    for (const delim of delims) {
        if (delim.len > 0 && delim.canOpen) {
            const marker = delim.len >= 2 ? '**' : '*';
            fail(`Unclosed ${marker}. Close it or write \\* for a literal asterisk.`, line);
        }
    }

    const stack = [{ type: 'root', children: [] }];
    for (const token of tokens) {
        if (token.type !== 'star') {
            stack[stack.length - 1].children.push(token);
            continue;
        }
        for (const type of token.closes) {
            const frame = stack.pop();
            stack[stack.length - 1].children.push({ type, children: mergeInlineNodes(frame.children) });
        }
        if (token.len > 0) {
            stack[stack.length - 1].children.push({ type: 'text', text: '*'.repeat(token.len) });
        }
        for (let i = token.opens.length - 1; i >= 0; i--) {
            stack.push({ type: token.opens[i], children: [] });
        }
    }
    return mergeInlineNodes(stack[0].children);
}

/**
 * Finds the matching closing backtick run of equal length inside `source[pos, end)` per CommonMark §6.1.
 * @param {string} source
 * @param {number} pos
 * @param {number} end
 * @returns {{ runEnd: number, runLength: number, closeAt: number }|null}
 */
function findCodeSpanClose(source, pos, end) {
    let runEnd = pos;
    while (runEnd < end && source[runEnd] === '`') runEnd++;
    const runLength = runEnd - pos;
    let search = runEnd;
    while (search < end) {
        if (source[search] !== '`') {
            search++;
            continue;
        }
        let closeEnd = search;
        while (closeEnd < end && source[closeEnd] === '`') closeEnd++;
        if (closeEnd - search === runLength) {
            return { runEnd, runLength, closeAt: search };
        }
        search = closeEnd;
    }
    return null;
}

/**
 * Strips trailing ASCII spaces and tabs in O(N) without end-anchored regex backtracking, leaving non-breaking spaces intact.
 * @param {string} text
 * @returns {string}
 */
function trimTrailingAsciiSpace(text) {
    let end = text.length;
    while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
    return end === text.length ? text : text.slice(0, end);
}

/**
 * Counts consecutive trailing backslashes in O(N) without end-anchored regex backtracking.
 * @param {string} text
 * @returns {number}
 */
function countTrailingBackslashes(text) {
    let count = 0;
    for (let index = text.length - 1; index >= 0 && text[index] === '\\'; index--) count++;
    return count;
}

/**
 * @param {string} source The inline text of one line.
 * @param {number} line 1-based line number in the parsed text.
 * @returns {object[]} Inline nodes.
 */
function parseInlines(source, line) {
    /**
     * Parses `source[start, end)` into inline nodes.
     * @param {number} start
     * @param {number} end
     * @param {boolean} inLink
     * @returns {object[]}
     */
    function parseRange(start, end, inLink) {
        const tokens = [];
        let buffer = '';
        let pos = start;

        const flush = () => {
            if (buffer) {
                tokens.push({ type: 'text', text: buffer });
                buffer = '';
            }
        };

        while (pos < end) {
            const char = source[pos];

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
                const codeSpan = findCodeSpanClose(source, pos, end);
                if (!codeSpan) fail('Unclosed `. Close the code span or write \\` for a literal backtick.', line);
                let content = source.slice(codeSpan.runEnd, codeSpan.closeAt);
                if (content.length > 2 && content.startsWith(' ') && content.endsWith(' ') && content.replace(/ /g, '') !== '') {
                    content = content.slice(1, -1);
                }
                flush();
                tokens.push({ type: 'code', text: content });
                pos = codeSpan.closeAt + codeSpan.runLength;
                continue;
            }

            if (char === '*') {
                flush();
                let runEnd = pos;
                while (runEnd < end && source[runEnd] === '*') runEnd++;
                const len = runEnd - pos;
                // Inspect the full line around link brackets so CommonMark flanking matches GitHub GFM inside links.
                const before = codePointBefore(source, pos);
                const after = codePointAtStr(source, runEnd);
                const beforeSpace = !before || COMMONMARK_WHITESPACE.test(before);
                const afterSpace = !after || COMMONMARK_WHITESPACE.test(after);
                const beforePunct = Boolean(before) && UNICODE_PUNCTUATION.test(before);
                const afterPunct = Boolean(after) && UNICODE_PUNCTUATION.test(after);
                tokens.push({
                    type: 'star',
                    origLen: len,
                    len,
                    canOpen: !afterSpace && (!afterPunct || beforeSpace || beforePunct),
                    canClose: !beforeSpace && (!beforePunct || afterSpace || afterPunct),
                    opens: [],
                    closes: [],
                });
                pos = runEnd;
                continue;
            }

            if (char === '_' && !(pos > start && ALPHANUMERIC.test(source[pos - 1])) && pos + 1 < end && !COMMONMARK_WHITESPACE.test(codePointAtStr(source, pos + 1))) {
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

            if (char === '<' && matchesAt(EMAIL_AUTOLINK, source, pos)) {
                fail('Autolinks are not allowed. Write \\< for a literal less-than sign.', line);
            }

            if (char === '&' && matchesAt(CHARACTER_REFERENCE, source, pos)) {
                fail('Character references such as &amp; are not allowed. Write the character itself.', line);
            }

            if (char === '[') {
                if (inLink) fail('Links cannot contain links.', line);
                let depth = 0;
                let closeBracket = -1;
                for (let index = pos; index < end; index++) {
                    if (source[index] === '\\') {
                        index++;
                    } else if (source[index] === '`') {
                        // Code spans take precedence over link brackets (CommonMark §6.3), so `[`/`]` inside them do not alter depth.
                        const codeSpan = findCodeSpanClose(source, index, end);
                        if (!codeSpan) fail('Unclosed `. Close the code span or write \\` for a literal backtick.', line);
                        index = codeSpan.closeAt + codeSpan.runLength - 1;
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
                    if (ANY_WHITESPACE.test(addressChar)) fail('A link address cannot contain whitespace or a title.', line);
                    if (addressCode < 0x20 || addressCode === 0x7f) fail('A link address cannot contain control characters.', line);
                    if (addressChar === '\\') fail('A link address cannot contain a backslash. GitHub reads it as an escape and the page does not.', line);
                    if (addressChar === '(') {
                        parenDepth++;
                        // CommonMark caps link destination nesting at 32 inner parenthesis pairs (33 including the outer delimiter).
                        if (parenDepth > 33) fail('A link address has too many nested parentheses.', line);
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
                const children = parseRange(pos + 1, closeBracket, true);
                if (children.length === 0) fail('A link needs text.', line);
                flush();
                tokens.push({ type: 'link', href, children });
                pos = closeParen + 1;
                continue;
            }

            buffer += char;
            pos += 1;
        }

        flush();
        return resolveStars(tokens, line);
    }

    return parseRange(0, source.length, false);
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
    if (/^\d{1,9}[.)](?:[ \t]|$)/.test(trimmed)) fail('Numbered lists are not allowed. Use - for list items.', line);
    if (/^[*+](?:[ \t]|$)/.test(trimmed)) fail('Only - list items are allowed.', line);
    if (/^!\[/.test(trimmed)) fail('Images are not allowed.', line);
    if (/^<[A-Za-z/!?]/.test(trimmed)) fail('Raw HTML is not allowed. Write \\< for a literal less-than sign.', line);
    const heading = /^(#+)(?:[ \t]|$)/.exec(trimmed);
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
        const content = trimTrailingAsciiSpace(lines[index]);

        if (content === '') {
            flushParagraph();
            list = null;
            lastParent = null;
            continue;
        }

        const trimmed = content.replace(/^[ \t]+/, '');
        refuseUnsupportedBlock(trimmed, line);

        if (countTrailingBackslashes(content) % 2 === 1) fail('A backslash at the end of a line makes a line break, which is not allowed.', line);

        const indent = content.slice(0, content.length - trimmed.length);
        if (indent.includes('\t')) fail('Tab indentation is not allowed.', line);

        const heading = /^###(?:[ \t]+(.*))?$/.exec(trimmed);
        if (heading && indent === '') {
            if (!heading[1]) fail('A heading needs text.', line);
            if (/(?:^|[ \t])#+$/.test(heading[1])) fail('A heading cannot end in closing # characters, which GitHub drops. Remove them, or write \\# for a literal hash.', line);
            flushParagraph();
            list = null;
            lastParent = null;
            blocks.push({ type: 'heading', inlines: parseInlines(heading[1], line) });
            continue;
        }

        const bullet = /^-(?:([ \t]+)(.*))?$/.exec(trimmed);
        if (bullet && (indent === '' || indent === '  ')) {
            if (!bullet[2]) fail('A list item needs text.', line);
            // CommonMark measures a nested item from the text after the marker, so extra spaces would turn
            // a nested item into a sibling on GitHub.
            if (bullet[1] !== ' ') fail('A list marker takes exactly one space after the -. Remove the extra spaces.', line);
            // GitHub reads the text of a list item as blocks of its own, so a marker at its start nests a list,
            // a heading or a quote inside the item, where the page shows plain text.
            refuseUnsupportedBlock(bullet[2], line);
            if (/^(?:-|#+)(?:[ \t]|$)/.test(bullet[2])) fail('A list item cannot start with - or #, which GitHub reads as a nested list or a heading. Write \\- or \\# for the character.', line);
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
