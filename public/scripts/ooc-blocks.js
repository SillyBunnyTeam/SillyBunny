import { parseCommonMarkFenceLine } from './auto-fix-markdown.js';

// SillyBunny: keep user-visible OOC notes readable while excluding them from prompt context.
const OOC_BLOCK_PLACEHOLDER_PREFIX = '\uE000SBOOCBLOCK';
const OOC_BLOCK_PLACEHOLDER_SUFFIX = '\uE001';

/**
 * Normalizes prompt-context retention settings.
 * -1 preserves every context message, 0 preserves the active turn, N preserves through depth N.
 * @param {number|string} value Retention setting value.
 * @returns {number} Normalized context depth.
 */
export function normalizeContextRetentionDepth(value) {
    if (value === null || value === undefined || value === '') {
        return -1;
    }

    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) {
        return -1;
    }

    return Math.max(-1, Math.floor(numericValue));
}

/**
 * Checks whether OOC or HTML tags should be retained for a prompt-context message.
 * @param {number} messageDepth Zero-based distance from the latest context message.
 * @param {number|string} retentionDepth Retention setting value.
 * @returns {boolean} True when the message should keep the relevant content.
 */
export function shouldRetainContextAtDepth(messageDepth, retentionDepth) {
    const normalizedDepth = normalizeContextRetentionDepth(retentionDepth);
    if (normalizedDepth < 0) {
        return true;
    }

    return Math.max(0, Number(messageDepth) || 0) <= normalizedDepth;
}

const OPEN_PAREN_CODE = 0x28; // '('
const CLOSE_PAREN_CODE = 0x29; // ')'
const LESS_THAN_CODE = 0x3C; // '<'
const BACKSLASH_CODE = 0x5C; // '\\'
const BACKTICK_CODE = 0x60; // '`'

const HTML_CLOSE_TAG_RE = /<\/[a-z][a-z0-9-]*\s*>/iy;
const STYLE_CLOSE_RE = /<\/style\s*>/ig;
const HTML_COMMENT_CLOSE_RE = /--!?>/g;
const HTML_BLOCK_START_RE = /^(?:<style(?:\s|>|$)|<!--)/i;

function isAsciiLetter(code) {
    return (code >= 0x41 && code <= 0x5A) || (code >= 0x61 && code <= 0x7A);
}

function isAsciiWhitespace(code) {
    return code === 0x20 || code === 0x09 || code === 0x0A || code === 0x0C || code === 0x0D;
}

function isTagNameChar(code) {
    return isAsciiLetter(code) || (code >= 0x30 && code <= 0x39) || code === 0x2D;
}

function isAttrNameStart(code) {
    return isAsciiLetter(code) || code === 0x5F || code === 0x3A;
}

function isAttrNameChar(code) {
    return isAttrNameStart(code) || (code >= 0x30 && code <= 0x39) || code === 0x2E || code === 0x2D;
}

function isUnquotedAttrValueChar(code) {
    return !isAsciiWhitespace(code)
        && code !== 0x22 && code !== 0x27 && code !== 0x3D
        && code !== 0x3C && code !== 0x3E && code !== 0x60;
}

/**
 * Scans an HTML open tag starting at `start` within the current paragraph in amortized O(n) time.
 * A tag counts as markup only with valid attributes, so a `<` in prose such as `((stop if a <b)) then c > d` does not hide a note closer.
 * @param {string} source Full text.
 * @param {number} start Index of `<`.
 * @param {{ end: number, noDoubleFrom: number, noSingleFrom: number }} state Paragraph boundary and unclosed-quote cache.
 * @returns {{ tagName: string, end: number, isSelfClosing: boolean } | null}
 */
function matchHtmlOpenTag(source, start, state) {
    const limit = state.end;
    let pos = start + 1;
    if (pos >= limit || !isAsciiLetter(source.charCodeAt(pos))) {
        return null;
    }
    pos++;
    while (pos < limit && isTagNameChar(source.charCodeAt(pos))) {
        pos++;
    }
    const tagName = source.slice(start + 1, pos).toLowerCase();

    while (pos < limit) {
        const wsStart = pos;
        while (pos < limit && isAsciiWhitespace(source.charCodeAt(pos))) {
            pos++;
        }
        const hadSpace = pos > wsStart;
        if (pos >= limit) {
            return null;
        }
        const code = source.charCodeAt(pos);
        if (code === 0x3E) {
            return { tagName, end: pos + 1, isSelfClosing: false };
        }
        if (code === 0x2F) {
            return pos + 1 < limit && source.charCodeAt(pos + 1) === 0x3E
                ? { tagName, end: pos + 2, isSelfClosing: true }
                : null;
        }
        if (!hadSpace || !isAttrNameStart(code)) {
            return null;
        }
        pos++;
        while (pos < limit && isAttrNameChar(source.charCodeAt(pos))) {
            pos++;
        }

        const afterAttr = pos;
        while (pos < limit && isAsciiWhitespace(source.charCodeAt(pos))) {
            pos++;
        }
        if (pos < limit && source.charCodeAt(pos) === 0x3D) {
            pos++;
            while (pos < limit && isAsciiWhitespace(source.charCodeAt(pos))) {
                pos++;
            }
            if (pos >= limit) {
                return null;
            }
            const valCode = source.charCodeAt(pos);
            if (valCode === 0x22) {
                if (pos + 1 >= state.noDoubleFrom) {
                    return null;
                }
                const close = source.indexOf('"', pos + 1);
                if (close === -1 || close >= limit) {
                    state.noDoubleFrom = pos + 1;
                    return null;
                }
                pos = close + 1;
            } else if (valCode === 0x27) {
                if (pos + 1 >= state.noSingleFrom) {
                    return null;
                }
                const close = source.indexOf('\'', pos + 1);
                if (close === -1 || close >= limit) {
                    state.noSingleFrom = pos + 1;
                    return null;
                }
                pos = close + 1;
            } else {
                const valStart = pos;
                while (pos < limit && isUnquotedAttrValueChar(source.charCodeAt(pos))) {
                    pos++;
                }
                if (pos === valStart) {
                    return null;
                }
            }
        } else {
            pos = afterAttr;
        }
    }

    return null;
}

/**
 * Stops at the next blank line, raw HTML block start or CommonMark fence start so inline code spans and raw HTML tags
 * cannot cross paragraphs, style blocks, comments or fences.
 * @param {string} source Full text.
 * @param {number} from Start index inside the paragraph.
 * @param {boolean} hasFenceMarks Whether `source` contains any ` ``` ` or `~~~` fence markers.
 * @returns {number} Exclusive end index of the paragraph.
 */
function findParagraphEnd(source, from, hasFenceMarks) {
    const length = source.length;
    let pos = from;
    while (pos < length) {
        const nl = source.indexOf('\n', pos);
        if (nl === -1) {
            return length;
        }
        const next = nl + 1;
        if (next < length) {
            const nextNl = source.indexOf('\n', next);
            const line = source.slice(next, nextNl === -1 ? length : nextNl);
            const parsed = parseCommonMarkFenceLine(line);
            if (parsed.remainder === '' || parsed.remainder === '\r') {
                return nl;
            }
            if (parsed.leadingColumns <= 3
                && (HTML_BLOCK_START_RE.test(parsed.remainder) || (hasFenceMarks && parsed.openFence))) {
                return nl;
            }
        }
        pos = nl + 1;
    }
    return length;
}

/**
 * Finds the matching closing backtick run for an inline code span in amortized O(n) time across the whole document.
 * @param {string} source Full text.
 * @param {number} openerEnd Index right after the opening backtick run.
 * @param {number} runLen Number of opening backticks.
 * @param {boolean} hasFenceMarks Whether `source` contains any ` ``` ` or `~~~` fence markers.
 * @param {{ paraEnd: number, scanPos: number, runsByLength: Map<number, number[]>, headsByLength: Map<number, number> }} state Monotonic scan state.
 * @returns {number} Exclusive end index after the closing backticks, or -1 if unmatched.
 */
function findInlineCodeSpanEnd(source, openerEnd, runLen, hasFenceMarks, state) {
    if (openerEnd > state.paraEnd) {
        state.runsByLength.clear();
        state.headsByLength.clear();
        state.paraEnd = findParagraphEnd(source, openerEnd, hasFenceMarks);
        state.scanPos = openerEnd;
    }

    const runs = state.runsByLength.get(runLen);
    if (runs) {
        let head = state.headsByLength.get(runLen) ?? 0;
        while (head < runs.length && runs[head] < openerEnd) {
            head++;
        }
        state.headsByLength.set(runLen, head);
        if (head < runs.length) {
            return runs[head] + runLen;
        }
    }

    let pos = Math.max(state.scanPos, openerEnd);
    while (pos < state.paraEnd) {
        const nextTick = source.indexOf('`', pos);
        if (nextTick === -1 || nextTick >= state.paraEnd) {
            state.scanPos = state.paraEnd;
            return -1;
        }
        let end = nextTick + 1;
        while (end < state.paraEnd && source.charCodeAt(end) === BACKTICK_CODE) {
            end++;
        }
        const len = end - nextTick;
        pos = end;
        state.scanPos = end;
        if (len === runLen) {
            return end;
        }
        let bucket = state.runsByLength.get(len);
        if (!bucket) {
            bucket = [];
            state.runsByLength.set(len, bucket);
        }
        bucket.push(nextTick);
    }

    return -1;
}

/**
 * Finds the end of a `</style>` closing tag using cached forward search so unclosed `<style>` tags stay O(n).
 * @param {string} source Full text.
 * @param {number} tagEnd Index right after the opening `<style...>` tag.
 * @param {{ noCloseFrom: number, nextCloseIdx: number, nextCloseEnd: number }} state Monotonic cache.
 * @returns {number} Exclusive end index after `</style>`, or -1 if unclosed.
 */
function findStyleCloseEnd(source, tagEnd, state) {
    if (tagEnd >= state.noCloseFrom) {
        return -1;
    }
    if (state.nextCloseIdx >= tagEnd) {
        return state.nextCloseEnd;
    }
    STYLE_CLOSE_RE.lastIndex = tagEnd;
    const match = STYLE_CLOSE_RE.exec(source);
    if (!match) {
        state.noCloseFrom = tagEnd;
        return -1;
    }
    state.nextCloseIdx = match.index;
    state.nextCloseEnd = STYLE_CLOSE_RE.lastIndex;
    return state.nextCloseEnd;
}

/**
 * Finds the end of an HTML comment (`-->` or `--!>`) using cached forward search so unclosed comments stay O(n).
 * @param {string} source Full text.
 * @param {number} afterOpen Index right after `<!--`.
 * @param {{ noCloseFrom: number, nextCloseIdx: number, nextCloseEnd: number }} state Monotonic cache.
 * @returns {number} Exclusive end index after the comment closer, or -1 if unclosed.
 */
function findHtmlCommentEnd(source, afterOpen, state) {
    if (afterOpen >= state.noCloseFrom) {
        return -1;
    }
    if (state.nextCloseIdx >= afterOpen) {
        return state.nextCloseEnd;
    }
    HTML_COMMENT_CLOSE_RE.lastIndex = afterOpen;
    const match = HTML_COMMENT_CLOSE_RE.exec(source);
    if (!match) {
        state.noCloseFrom = afterOpen;
        return -1;
    }
    state.nextCloseIdx = match.index;
    state.nextCloseEnd = HTML_COMMENT_CLOSE_RE.lastIndex;
    return state.nextCloseEnd;
}

/**
 * Keeps `lineDepths` aligned with source lines when the scanner jumps over multi-line skipped blocks in O(n) total time.
 * @param {string} source Full text.
 * @param {number} from Inclusive start index.
 * @param {number} to Exclusive end index.
 * @param {number} depth OOC nesting depth held across `[from, to)`.
 * @param {number[]} lineDepths Output array of depths at each line end.
 * @param {{ next: number }} newlineState Monotonic next-newline index cache.
 */
function recordNewlines(source, from, to, depth, lineDepths, newlineState) {
    const end = Math.min(to, source.length);
    let nl = newlineState.next;
    if (nl === -1 || nl >= end) {
        return;
    }
    if (nl < from) {
        nl = source.indexOf('\n', from);
    }
    while (nl !== -1 && nl < end) {
        lineDepths.push(depth);
        nl = source.indexOf('\n', nl + 1);
    }
    newlineState.next = nl;
}

/**
 * Scans forward from `afterOpenLine` to find where a CommonMark fence opened at `depth === 0` closes or its blockquote ends.
 * @param {string} source Full text.
 * @param {number} afterOpenLine Index of the first line inside the fence.
 * @param {string} fence Opening fence run (e.g. ` ``` ` or `~~~`).
 * @param {number} fenceQuoteDepth Blockquote nesting depth of the opening fence.
 * @returns {number} Exclusive end index of the fence, or -1 if unclosed at EOF.
 */
function findFenceEndDirect(source, afterOpenLine, fence, fenceQuoteDepth) {
    const length = source.length;
    const fenceChar = fence[0];
    const fenceLength = fence.length;
    let pos = afterOpenLine;
    while (pos < length) {
        const nl = source.indexOf('\n', pos);
        const lineEnd = nl === -1 ? length : nl;
        const parsed = parseCommonMarkFenceLine(source.slice(pos, lineEnd));
        if (fenceQuoteDepth > 0 && parsed.quoteDepth < fenceQuoteDepth) {
            return pos;
        }
        if (parsed.quoteDepth === fenceQuoteDepth && parsed.closeChar === fenceChar && parsed.closeLength >= fenceLength) {
            return lineEnd;
        }
        if (nl === -1) {
            break;
        }
        pos = nl + 1;
    }
    return -1;
}

/**
 * Builds a one-time O(n) line index used only when an open OOC note contains a fence opening line,
 * so repeated unclosed fences inside an open note still reject in O(1) without rescanning to EOF.
 * @param {string} source Full text.
 * @returns {{
 *   lineStarts: number[],
 *   nextQuoteDrop: number[],
 *   closersByKey: Map<string, { lineIndex: number, lineEnd: number, len: number }[]>,
 *   maxLenByKey: Map<string, number[]>,
 *   headsByKey: Map<string, number>,
 *   lineIndexByStart: Map<number, number>,
 * }}
 */
function buildFenceCloserIndex(source) {
    const length = source.length;
    /** @type {number[]} */
    const lineStarts = [];
    /** @type {number[]} */
    const quoteDepths = [];
    /** @type {Map<string, { lineIndex: number, lineEnd: number, len: number }[]>} */
    const closersByKey = new Map();
    /** @type {Map<number, number>} */
    const lineIndexByStart = new Map();

    let pos = 0;
    let lineIndex = 0;
    while (pos < length) {
        const nl = source.indexOf('\n', pos);
        const lineEnd = nl === -1 ? length : nl;
        const parsed = parseCommonMarkFenceLine(source.slice(pos, lineEnd));
        lineStarts.push(pos);
        quoteDepths.push(parsed.quoteDepth);
        lineIndexByStart.set(pos, lineIndex);
        if (parsed.closeChar) {
            const key = `${parsed.closeChar}:${parsed.quoteDepth}`;
            let bucket = closersByKey.get(key);
            if (!bucket) {
                bucket = [];
                closersByKey.set(key, bucket);
            }
            bucket.push({ lineIndex, lineEnd, len: parsed.closeLength });
        }
        lineIndex++;
        if (nl === -1) {
            break;
        }
        pos = nl + 1;
    }

    const lineCount = quoteDepths.length;
    const nextQuoteDrop = new Array(lineCount).fill(lineCount);
    /** @type {number[]} */
    const depthStack = [];
    for (let i = 0; i < lineCount; i++) {
        while (depthStack.length > 0 && quoteDepths[depthStack[depthStack.length - 1]] > quoteDepths[i]) {
            nextQuoteDrop[depthStack.pop()] = i;
        }
        depthStack.push(i);
    }

    /** @type {Map<string, number[]>} */
    const maxLenByKey = new Map();
    for (const [key, bucket] of closersByKey) {
        const maxLens = new Array(bucket.length);
        let best = 0;
        for (let i = bucket.length - 1; i >= 0; i--) {
            if (bucket[i].len > best) best = bucket[i].len;
            maxLens[i] = best;
        }
        maxLenByKey.set(key, maxLens);
    }

    return {
        lineStarts,
        nextQuoteDrop,
        closersByKey,
        maxLenByKey,
        headsByKey: new Map(),
        lineIndexByStart,
    };
}

/**
 * Resolves a fence opened inside an open OOC block (`depth > 0`) in amortized O(n) total time across the document.
 * @param {ReturnType<typeof buildFenceCloserIndex>} indexData
 * @param {number} openLineStart Start offset of the opening fence line.
 * @param {string} fence Opening fence run.
 * @param {number} fenceQuoteDepth Blockquote nesting depth of the opening fence.
 * @returns {number} Exclusive end index of the fence, or -1 if unclosed at EOF.
 */
function findFenceEndIndexed(indexData, openLineStart, fence, fenceQuoteDepth) {
    const openLineIndex = indexData.lineIndexByStart.get(openLineStart);
    if (openLineIndex === undefined) {
        return -1;
    }
    const lineCount = indexData.lineStarts.length;
    if (openLineIndex + 1 >= lineCount) {
        return -1;
    }

    const dropLine = fenceQuoteDepth > 0 ? indexData.nextQuoteDrop[openLineIndex] : lineCount;
    const key = `${fence[0]}:${fenceQuoteDepth}`;
    const bucket = indexData.closersByKey.get(key);
    if (bucket) {
        let head = indexData.headsByKey.get(key) ?? 0;
        while (head < bucket.length && bucket[head].lineIndex <= openLineIndex) {
            head++;
        }
        indexData.headsByKey.set(key, head);
        const maxLens = indexData.maxLenByKey.get(key);
        if (head < bucket.length && maxLens && maxLens[head] >= fence.length) {
            for (let i = head; i < bucket.length && bucket[i].lineIndex < dropLine; i++) {
                if (bucket[i].len >= fence.length) {
                    return bucket[i].lineEnd;
                }
            }
        }
    }

    return dropLine < lineCount ? indexData.lineStarts[dropLine] : -1;
}

/**
 * Scans `source` once in linear O(n) time, tracking OOC nesting while skipping fenced code, inline code,
 * HTML comments, `<style>` blocks and valid HTML tags.
 * @param {string} source Source text.
 * @param {((content: string, index: number) => string) | null} replacer Replacement callback, or null to inspect only.
 * @param {{ trackLineDepths?: boolean }} [options]
 * @returns {{ text: string, unclosed: boolean, unclosedRegion: boolean, lineDepths: number[] | null }}
 */
function scanOocBlocks(source, replacer, { trackLineDepths = false } = {}) {
    /** @type {number[] | null} */
    const lineDepths = trackLineDepths ? [] : null;
    const newlineState = { next: lineDepths ? source.indexOf('\n') : -1 };
    let output = '';
    let cursor = 0;
    let blockStart = -1;
    let contentStart = -1;
    let depth = 0;
    let blockIndex = 0;
    let unclosedRegion = false;
    const length = source.length;
    const lastPairStart = length - 1;
    const hasFenceMarks = source.includes('```') || source.includes('~~~');
    /** @type {ReturnType<typeof buildFenceCloserIndex> | null} */
    let fenceCloserIndex = null;
    const backtickState = {
        paraEnd: -1,
        scanPos: 0,
        runsByLength: new Map(),
        headsByLength: new Map(),
    };
    const styleState = { noCloseFrom: Infinity, nextCloseIdx: -1, nextCloseEnd: -1 };
    const commentState = { noCloseFrom: Infinity, nextCloseIdx: -1, nextCloseEnd: -1 };
    const tagParaState = { end: -1, noDoubleFrom: Infinity, noSingleFrom: Infinity };

    for (let index = 0; index < length;) {
        const prevIndex = index;

        if (hasFenceMarks && (index === 0 || source.charCodeAt(index - 1) === 0x0A)) {
            const lineNl = source.indexOf('\n', index);
            const lineEnd = lineNl === -1 ? length : lineNl;
            const parsed = parseCommonMarkFenceLine(source.slice(index, lineEnd));
            if (parsed.openFence) {
                let fenceEnd = -1;
                if (lineNl !== -1) {
                    if (depth === 0) {
                        fenceEnd = findFenceEndDirect(source, lineNl + 1, parsed.openFence, parsed.quoteDepth);
                    } else {
                        fenceCloserIndex ??= buildFenceCloserIndex(source);
                        fenceEnd = findFenceEndIndexed(fenceCloserIndex, index, parsed.openFence, parsed.quoteDepth);
                    }
                }
                if (fenceEnd !== -1) {
                    index = fenceEnd;
                    if (lineDepths) recordNewlines(source, prevIndex, index, depth, lineDepths, newlineState);
                    continue;
                }
                unclosedRegion = true;
                if (depth === 0) {
                    index = length;
                    if (lineDepths) recordNewlines(source, prevIndex, index, depth, lineDepths, newlineState);
                    continue;
                }
                // An open note goes on past a fence that nothing closes, skipping only the opening fence marks so they do not pair as inline code.
                index += parsed.openMarkerEnd;
                continue;
            }
        }

        const first = source.charCodeAt(index);

        if (first === BACKSLASH_CODE && index + 1 < length) {
            const escaped = source.charCodeAt(index + 1);
            if (escaped === BACKTICK_CODE || escaped === BACKSLASH_CODE || escaped === LESS_THAN_CODE) {
                index += 2;
                continue;
            }
        }

        if (first === BACKTICK_CODE) {
            let runEnd = index + 1;
            while (runEnd < length && source.charCodeAt(runEnd) === BACKTICK_CODE) {
                runEnd++;
            }
            const spanEnd = findInlineCodeSpanEnd(source, runEnd, runEnd - index, hasFenceMarks, backtickState);
            index = spanEnd !== -1 ? spanEnd : runEnd;
            if (lineDepths) recordNewlines(source, prevIndex, index, depth, lineDepths, newlineState);
            continue;
        }

        if (first === LESS_THAN_CODE) {
            if (source.startsWith('<!--', index)) {
                // HTML5 recognizes abrupt-closing comments (`<!-->` and `<!--->`), which end before searching for `-->`.
                if (source.charCodeAt(index + 4) === 0x3E) {
                    index += 5;
                    continue;
                }
                if (source.startsWith('->', index + 4)) {
                    index += 6;
                    continue;
                }
                const commentEnd = findHtmlCommentEnd(source, index + 4, commentState);
                if (commentEnd !== -1) {
                    index = commentEnd;
                    if (lineDepths) recordNewlines(source, prevIndex, index, depth, lineDepths, newlineState);
                    continue;
                }
                unclosedRegion = true;
                if (depth === 0) {
                    index = length;
                    if (lineDepths) recordNewlines(source, prevIndex, index, depth, lineDepths, newlineState);
                    continue;
                }
                index += 4;
                continue;
            }

            if (index > tagParaState.end) {
                tagParaState.end = findParagraphEnd(source, index, hasFenceMarks);
                tagParaState.noDoubleFrom = Infinity;
                tagParaState.noSingleFrom = Infinity;
            }

            const openTag = matchHtmlOpenTag(source, index, tagParaState);
            if (openTag) {
                if (openTag.tagName === 'style' && !openTag.isSelfClosing) {
                    const styleEnd = findStyleCloseEnd(source, openTag.end, styleState);
                    if (styleEnd !== -1) {
                        index = styleEnd;
                    } else {
                        unclosedRegion = true;
                        if (depth === 0) {
                            // Treat an unclosed `<style>` outside an open note like an unclosed fence so CSS does not flash as OOC mid-stream.
                            index = length;
                        } else {
                            index = openTag.end;
                        }
                    }
                } else {
                    index = openTag.end;
                }
                if (lineDepths) recordNewlines(source, prevIndex, index, depth, lineDepths, newlineState);
                continue;
            }

            HTML_CLOSE_TAG_RE.lastIndex = index;
            if (HTML_CLOSE_TAG_RE.test(source) && HTML_CLOSE_TAG_RE.lastIndex <= tagParaState.end) {
                index = HTML_CLOSE_TAG_RE.lastIndex;
                if (lineDepths) recordNewlines(source, prevIndex, index, depth, lineDepths, newlineState);
                continue;
            }
        }

        if (index < lastPairStart) {
            if (first === OPEN_PAREN_CODE && source.charCodeAt(index + 1) === OPEN_PAREN_CODE) {
                if (depth === 0) {
                    if (replacer) output += source.slice(cursor, index);
                    blockStart = index;
                    contentStart = index + 2;
                }
                depth++;
                index += 2;
                continue;
            }

            if (depth > 0 && first === CLOSE_PAREN_CODE && source.charCodeAt(index + 1) === CLOSE_PAREN_CODE) {
                depth--;

                if (depth === 0) {
                    if (replacer) output += replacer(source.slice(contentStart, index), blockIndex);
                    blockIndex++;
                    index += 2;
                    cursor = index;
                    blockStart = -1;
                    contentStart = -1;
                    continue;
                }

                index += 2;
                continue;
            }
        }

        if (lineDepths && first === 0x0A) {
            lineDepths.push(depth);
            newlineState.next = source.indexOf('\n', index + 1);
        }
        index++;
    }

    if (lineDepths) {
        lineDepths.push(depth);
    }

    if (!replacer) {
        return { text: source, unclosed: depth > 0, unclosedRegion, lineDepths };
    }

    if (depth > 0 && blockStart !== -1) {
        return { text: output + source.slice(blockStart), unclosed: true, unclosedRegion, lineDepths };
    }

    return { text: output + source.slice(cursor), unclosed: false, unclosedRegion, lineDepths };
}

/**
 * Replaces balanced OOC blocks with the supplied replacement. Style blocks, comments, tags and Markdown code neither start nor end one.
 * @param {string} value Source text.
 * @param {(content: string, index: number) => string} replacer Replacement callback.
 * @returns {string} Text with balanced OOC blocks replaced.
 */
function replaceBalancedOocBlocks(value, replacer) {
    const source = String(value ?? '');
    if (!source.includes('((')) {
        return source;
    }
    return scanOocBlocks(source, replacer).text;
}

/**
 * Reports whether `value` leaves an OOC `((` block unclosed after skipping code, comments, style blocks and HTML tags.
 * When `includeSkippedRegions` is true, also returns true if an unclosed `<style>`, HTML comment or fence appears
 * (either at top level or inside a closed OOC block) where a later block could close or extend it.
 * @param {string} value Source text.
 * @param {{ includeSkippedRegions?: boolean }} [options]
 * @returns {boolean}
 */
export function hasUnclosedOocBlock(value, { includeSkippedRegions = false } = {}) {
    const source = String(value ?? '');
    if (includeSkippedRegions) {
        if (!source.includes('((') && !source.includes('<') && !source.includes('```') && !source.includes('~~~')) {
            return false;
        }
        const result = scanOocBlocks(source, null);
        return result.unclosed || result.unclosedRegion;
    }
    if (!source.includes('((')) {
        return false;
    }
    return scanOocBlocks(source, null).unclosed;
}

/**
 * Computes the OOC nesting depth at the end of each line in `value` using the same markup and code skip rules as extraction.
 * @param {string} value Source text.
 * @returns {number[]} Depth at the end of each `\n`-delimited line.
 */
export function getOocLineDepths(value) {
    const source = String(value ?? '');
    return scanOocBlocks(source, null, { trackLineDepths: true }).lineDepths ?? [];
}

/**
 * Escapes text for safe HTML rendering.
 * @param {string} value Source text.
 * @returns {string} Escaped text.
 */
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Removes user-visible out-of-character blocks from text before prompt assembly.
 * @param {string} text Source text.
 * @param {boolean} [preserve=false] Whether to keep OOC blocks in this context message.
 * @returns {string} Text without balanced ((...)) blocks.
 */
export function stripOocBlocksFromContext(text, preserve = false) {
    if (preserve) {
        return String(text ?? '');
    }

    return replaceBalancedOocBlocks(text, () => '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Strips raw HTML tags from older prompt-context messages.
 * @param {string} text Source text.
 * @param {boolean} [preserve=false] Whether to keep HTML tags in this context message.
 * @returns {string} Text with HTML tags removed unless preserved.
 */
export function stripHtmlTagsFromContext(text, preserve = false) {
    const source = String(text ?? '');
    if (preserve) {
        return source;
    }

    return source
        .replace(/<\/?[a-z][a-z0-9:-]*(?:\s[^>]*)?>/gi, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Replaces raw OOC blocks with placeholders so markdown and quote formatting ignore their contents.
 * @param {string} text Source text.
 * @param {string[]} blocks Mutable list of extracted OOC block contents.
 * @returns {string} Text with placeholders replacing balanced OOC blocks.
 */
export function extractOocBlocksForDisplay(text, blocks) {
    return replaceBalancedOocBlocks(text, (content) => {
        const index = blocks.push(content) - 1;
        return `${OOC_BLOCK_PLACEHOLDER_PREFIX}${index}${OOC_BLOCK_PLACEHOLDER_SUFFIX}`;
    });
}

/**
 * Restores extracted OOC blocks as collapsible, sanitized chat UI sections.
 * @param {string} html Message HTML.
 * @param {string[]} blocks Extracted OOC block contents.
 * @returns {string} Message HTML with OOC placeholders restored.
 */
export function restoreOocBlocksForDisplay(html, blocks) {
    if (!Array.isArray(blocks) || !blocks.length) {
        return html;
    }

    let result = html;
    blocks.forEach((content, index) => {
        const placeholder = `${OOC_BLOCK_PLACEHOLDER_PREFIX}${index}${OOC_BLOCK_PLACEHOLDER_SUFFIX}`;
        result = result.replaceAll(placeholder, renderOocBlock(content));
    });
    return result;
}

/**
 * Renders a single OOC block as a collapsed details box.
 * @param {string} content OOC content.
 * @returns {string} HTML string.
 */
export function renderOocBlock(content) {
    const normalizedContent = String(content ?? '').trim().replace(/\r\n?/g, '\n') || '(empty)';
    const safeContent = escapeHtml(normalizedContent).replace(/\n/g, '<br />');
    return `<details class="ooc_block"><summary><span class="ooc_label">Out-Of-Character</span></summary><div class="ooc_content">${safeContent}</div></details>`;
}

/**
 * Checks whether a prompt message still carries text or non-text payload after OOC text is removed.
 * @param {string} text Message text.
 * @param {unknown[]} payloads Candidate payload arrays.
 * @returns {boolean} True if the prompt item should remain in context.
 */
export function hasTextOrArrayPayload(text, payloads = []) {
    return String(text ?? '').trim().length > 0
        || payloads.some(payload => Array.isArray(payload) && payload.length > 0);
}

/**
 * Checks whether a prompt message still carries payload after OOC text is removed.
 * @param {object} chatItem Message history item.
 * @param {boolean} [includeReasoning=false] Whether reasoning can retain the message.
 * @returns {boolean} True if the prompt item should remain in context.
 */
export function hasPromptPayload(chatItem, includeReasoning = false) {
    return hasTextOrArrayPayload(chatItem?.mes, [
        chatItem?.extra?.media,
        chatItem?.extra?.files,
        chatItem?.extra?.tool_invocations,
    ]) || (includeReasoning && String(chatItem?.extra?.reasoning ?? '').trim().length > 0);
}
