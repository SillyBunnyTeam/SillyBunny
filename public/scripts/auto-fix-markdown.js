const HORIZONTAL_WHITESPACE = /[\t \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/;
const WHITESPACE = /\s/;
const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const FENCE_OPENING = /^[ \t]*(`{3,}|~{3,})([\s\S]*)$/;
// CommonMark fenced code blocks allow 0 to 3 leading columns, checked separately from the stripped remainder.
const COMMONMARK_FENCE_OPENING = /^(`{3,}|~{3,})([\s\S]*)$/;
const COMMONMARK_FENCE_CLOSING = /^(`{3,}|~{3,})[ \t]*\r?$/;
const QUOTE_PREFIX = /^[ \t]*(?:>[ \t]*)+/;
const MARKS_ONLY_LINE = /^[\s*_-]*$/;
const BULLET_MARKER = /^(\s*)\*\s/;
const MARK_ESCAPES = new Set(['\\', '*', '_']);

/**
 * @param {string} line
 * @returns {{ start: number, end: number }[]} Inline code spans in order, each from its opening backticks to the end of its closing backticks.
 */
function findCodeSpans(line) {
    if (!line.includes('`')) {
        return [];
    }

    const runs = [];
    for (let index = 0; index < line.length;) {
        if (line[index] !== '`') {
            index++;
            continue;
        }
        let end = index + 1;
        while (line[end] === '`') {
            end++;
        }
        runs.push({ start: index, end });
        index = end;
    }

    const closers = new Array(runs.length);
    const nextRunByLength = new Map();
    for (let run = runs.length - 1; run >= 0; run--) {
        const length = runs[run].end - runs[run].start;
        closers[run] = nextRunByLength.get(length);
        nextRunByLength.set(length, run);
    }

    const spans = [];
    for (let run = 0; run < runs.length;) {
        const closer = closers[run];
        if (closer === undefined) {
            run++;
            continue;
        }
        spans.push({ start: runs[run].start, end: runs[closer].end });
        run = closer + 1;
    }
    return spans;
}

function isWordCharacter(char) {
    return char !== undefined && WORD_CHARACTER.test(char);
}

function fixEmphasisSpacing(line) {
    if (!line.includes('*') && !line.includes('_')) {
        return line;
    }

    const codeSpans = findCodeSpans(line);
    const openers = [];
    const topOpenerByKey = new Map();
    let removed = null;
    let span = 0;

    for (let index = 0; index < line.length;) {
        if (span < codeSpans.length && index >= codeSpans[span].start) {
            index = codeSpans[span].end;
            span++;
            continue;
        }

        const char = line[index];
        if (char === '\\' && MARK_ESCAPES.has(line[index + 1])) {
            index += 2;
            continue;
        }
        if (char !== '*' && char !== '_') {
            index++;
            continue;
        }

        const start = index;
        while (line[index] === char) {
            index++;
        }
        const before = line[start - 1];
        const after = line[index];
        if (char === '_' && isWordCharacter(before) && isWordCharacter(after)) {
            continue;
        }
        // Three or more underscores are a blank to fill in, as in "Name: ___ Age: ___", not emphasis.
        if (char === '_' && index - start >= 3) {
            continue;
        }

        const canOpen = after !== undefined && !WHITESPACE.test(after);
        const canClose = before !== undefined && !WHITESPACE.test(before);
        // A run with whitespace on both sides is a broken mark. It closes the nearest opener, as in "*text *", or opens, as in "* text*".
        const floating = !canOpen && !canClose;
        // A run after whitespace and directly before punctuation or a quote is a broken closing mark, as in `*text *"speech"`. Before a letter or a digit it opens a nested pair, as in `*a *b* c*`.
        const closesBeforePunctuation = canOpen && before !== undefined && !canClose && !isWordCharacter(after);
        const key = char + (index - start);

        if (canClose || floating || closesBeforePunctuation) {
            const top = topOpenerByKey.get(key);
            if (top !== undefined && openers[top].contentStart < start) {
                const opener = openers[top];
                let from = opener.end;
                let to = start;
                while (HORIZONTAL_WHITESPACE.test(line[from])) {
                    from++;
                }
                while (HORIZONTAL_WHITESPACE.test(line[to - 1])) {
                    to--;
                }
                if (from > opener.end || to < start) {
                    removed ??= new Uint8Array(line.length);
                    removed.fill(1, opener.end, from);
                    removed.fill(1, to, start);
                }
                for (let dropped = openers.length - 1; dropped >= top; dropped--) {
                    const { key: droppedKey, below } = openers[dropped];
                    if (below === undefined) {
                        topOpenerByKey.delete(droppedKey);
                    } else {
                        topOpenerByKey.set(droppedKey, below);
                    }
                }
                openers.length = top;
                continue;
            }
        }

        if (canOpen || floating) {
            let contentStart = index;
            while (contentStart < line.length && WHITESPACE.test(line[contentStart])) {
                contentStart++;
            }
            openers.push({ key, end: index, contentStart, below: topOpenerByKey.get(key) });
            topOpenerByKey.set(key, openers.length - 1);
        }
    }

    if (!removed) {
        return line;
    }

    let fixed = '';
    let keptFrom = 0;
    for (let index = 0; index < line.length; index++) {
        if (removed[index]) {
            fixed += line.slice(keptFrom, index);
            keptFrom = index + 1;
        }
    }
    return fixed + line.slice(keptFrom);
}

function closeUnpairedMarks(line) {
    if (!line.includes('*') && !line.includes('"')) {
        return line;
    }

    const codeSpans = findCodeSpans(line);
    const bullet = BULLET_MARKER.exec(line);
    const bulletIndex = bullet ? bullet[1].length : -1;
    let stars = 0;
    let quotes = 0;
    let span = 0;

    for (let index = 0; index < line.length;) {
        if (span < codeSpans.length && index >= codeSpans[span].start) {
            index = codeSpans[span].end;
            span++;
            continue;
        }
        if (line[index] === '\\' && MARK_ESCAPES.has(line[index + 1])) {
            index += 2;
            continue;
        }
        if (line[index] === '*' && index !== bulletIndex) {
            stars++;
        } else if (line[index] === '"') {
            quotes++;
        }
        index++;
    }

    // Both checks start from the unchanged line, so a line with an odd count of both marks only gets the quote, as upstream does.
    let fixed = line;
    if (stars % 2 !== 0) {
        fixed = line.trimEnd() + '*';
    }
    if (quotes % 2 !== 0) {
        fixed = line.trimEnd() + '"';
    }
    return fixed;
}

function getFenceOpening(line, pattern = FENCE_OPENING) {
    const match = pattern.exec(line);
    if (!match || (match[1][0] === '`' && match[2].includes('`'))) {
        return '';
    }
    return match[1];
}

function closesFence(line, fence, commonmark = false) {
    if (commonmark) {
        const match = COMMONMARK_FENCE_CLOSING.exec(line);
        return Boolean(match && match[1][0] === fence[0] && match[1].length >= fence.length);
    }
    const marks = line.trim();
    return marks.length >= fence.length && marks === fence[0].repeat(marks.length);
}

function countQuoteMarkers(prefix) {
    let count = 0;
    for (let index = 0; index < prefix.length; index++) {
        if (prefix.charCodeAt(index) === 0x3E) count++;
    }
    return count;
}

/**
 * Strips CommonMark blockquote markers (`>` with 0 to 3 leading columns and at most 1 optional space after `>`)
 * while tracking 4-column tab stops so 4-column indented lines cannot open or close fences.
 * @param {string} line
 * @returns {{ quoteDepth: number, remainder: string, leadingColumns: number, contentStart: number }}
 */
function parseCommonMarkQuotePrefix(line) {
    let index = 0;
    let column = 0;
    let quoteDepth = 0;
    let virtualSpaces = 0;

    while (index < line.length) {
        let scan = index;
        let scanCol = column;
        let indent = virtualSpaces;
        while (scan < line.length && indent < 4) {
            const code = line.charCodeAt(scan);
            if (code === 0x20) {
                indent++;
                scanCol++;
                scan++;
            } else if (code === 0x09) {
                const width = 4 - (scanCol % 4);
                indent += width;
                scanCol += width;
                scan++;
            } else {
                break;
            }
        }
        if (indent >= 4 || scan >= line.length || line.charCodeAt(scan) !== 0x3E) {
            break;
        }
        quoteDepth++;
        index = scan + 1;
        column = scanCol + 1;
        virtualSpaces = 0;

        if (index < line.length) {
            const after = line.charCodeAt(index);
            if (after === 0x20) {
                index++;
                column++;
            } else if (after === 0x09) {
                // CommonMark consumes 1 column of a tab right after `>` as the optional space, leaving the rest as indent.
                const width = 4 - (column % 4);
                index++;
                column += width;
                virtualSpaces = width - 1;
            }
        }
    }

    let leadingColumns = virtualSpaces;
    let contentCol = column;
    let contentStart = index;
    while (contentStart < line.length) {
        const code = line.charCodeAt(contentStart);
        if (code === 0x20) {
            leadingColumns++;
            contentCol++;
            contentStart++;
        } else if (code === 0x09) {
            const width = 4 - (contentCol % 4);
            leadingColumns += width;
            contentCol += width;
            contentStart++;
        } else {
            break;
        }
    }

    return {
        quoteDepth,
        remainder: line.slice(contentStart),
        leadingColumns,
        contentStart,
    };
}

/**
 * Classifies one Markdown line under CommonMark blockquote and fence rules (0 to 3 leading columns, 4-column tab stops).
 * @param {string} line Single line without `\n`.
 * @returns {{ quoteDepth: number, leadingColumns: number, remainder: string, openFence: string, openMarkerEnd: number, closeChar: string, closeLength: number }}
 */
export function parseCommonMarkFenceLine(line) {
    const { quoteDepth, remainder, leadingColumns, contentStart } = parseCommonMarkQuotePrefix(line);
    if (leadingColumns > 3) {
        return { quoteDepth, leadingColumns, remainder, openFence: '', openMarkerEnd: 0, closeChar: '', closeLength: 0 };
    }
    const openFence = getFenceOpening(remainder, COMMONMARK_FENCE_OPENING);
    const closeMatch = COMMONMARK_FENCE_CLOSING.exec(remainder);
    return {
        quoteDepth,
        leadingColumns,
        remainder,
        openFence,
        openMarkerEnd: openFence ? contentStart + openFence.length : 0,
        closeChar: closeMatch ? closeMatch[1][0] : '',
        closeLength: closeMatch ? closeMatch[1].length : 0,
    };
}

/**
 * @param {{ commonmark?: boolean }} [options]
 * @returns {(line: string) => 'opened' | 'inside' | 'closed' | ''} Tells, for each line of a text in order, its place in a fenced code block. An empty string is a line outside one.
 */
function createFenceReader({ commonmark = false } = {}) {
    let fence = '';
    let fenceQuoteDepth = 0;

    return (line) => {
        let quoteDepth;
        let remainder;
        let indentAllowed;
        if (commonmark) {
            const parsed = parseCommonMarkQuotePrefix(line);
            quoteDepth = parsed.quoteDepth;
            remainder = parsed.remainder;
            indentAllowed = parsed.leadingColumns <= 3;
        } else {
            const quote = QUOTE_PREFIX.exec(line);
            const quoteLength = quote ? quote[0].length : 0;
            quoteDepth = quote ? countQuoteMarkers(quote[0]) : 0;
            remainder = line.slice(quoteLength);
            indentAllowed = true;
        }

        if (fence) {
            // A fence in a quote ends when the quote depth drops, so shallower lines are prose again.
            if (fenceQuoteDepth === 0 || quoteDepth >= fenceQuoteDepth) {
                if (quoteDepth === fenceQuoteDepth && indentAllowed && closesFence(remainder, fence, commonmark)) {
                    fence = '';
                    fenceQuoteDepth = 0;
                    return 'closed';
                }
                return 'inside';
            }
            fence = '';
            fenceQuoteDepth = 0;
        }

        fence = indentAllowed ? getFenceOpening(remainder, commonmark ? COMMONMARK_FENCE_OPENING : FENCE_OPENING) : '';
        fenceQuoteDepth = fence ? quoteDepth : 0;
        return fence ? 'opened' : '';
    };
}

/**
 * @param {string} text Markdown text.
 * @returns {{ start: number, end: number }[]} Fenced code blocks in order. The end of a fence that nothing closes is `Infinity`.
 */
export function findFencedCodeRanges(text) {
    const readFence = createFenceReader({ commonmark: true });
    const ranges = [];
    let openFence = null;
    let lineStart = 0;

    while (lineStart < text.length) {
        const nl = text.indexOf('\n', lineStart);
        const lineEnd = nl === -1 ? text.length : nl;
        const line = text.slice(lineStart, lineEnd);
        const place = readFence(line);
        if (openFence && place !== 'inside') {
            openFence.end = place === 'closed' ? lineEnd : lineStart;
            openFence = null;
        }
        if (place === 'opened') {
            openFence = { start: lineStart, end: Infinity };
            ranges.push(openFence);
        }
        if (nl === -1) {
            break;
        }
        lineStart = nl + 1;
    }
    return ranges;
}

/**
 * Fixes the spacing of Markdown emphasis and, for display, closes unpaired `*` and `"` marks.
 * The spacing fix pairs whole `*` and `_` runs on one line and only deletes the horizontal whitespace
 * directly inside a pair, so unpaired runs such as list markers stay as they are.
 * Fenced code, also inside a quote, inline code, escaped marks, runs of three or more `_` and lines made only of `*`, `_`, `-` and whitespace stay unchanged.
 * @param {string} text Markdown text.
 * @param {boolean} forDisplay Whether the text is only displayed. Stored text gets the spacing fix only.
 * @returns {string} The fixed text.
 */
export function autoFixMarkdown(text, forDisplay) {
    const lines = text.split('\n');
    const readFence = createFenceReader();

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (readFence(line) || MARKS_ONLY_LINE.test(line)) {
            continue;
        }

        const spaced = fixEmphasisSpacing(line);
        // Stored text keeps its unpaired marks, because Continue appends to the stored message.
        lines[index] = forDisplay ? closeUnpairedMarks(spaced) : spaced;
    }

    return lines.join('\n');
}
