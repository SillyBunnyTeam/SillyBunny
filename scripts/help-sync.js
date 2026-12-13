#!/usr/bin/env node

/**
 * Builds the Help topic templates and the Help copy module from the Markdown sources in `docs/help/`.
 *
 *   node scripts/help-sync.js              writes the generated files
 *   node scripts/help-sync.js --check      lists every problem and exits 1 when there is one
 *   node scripts/help-sync.js --report     prints the Simplified Technical English limits that a text passes; always exits 0
 *   node scripts/help-sync.js --scaffold   writes a skeleton source for each topic that has none
 *
 * The functions that read and write no file are exported, so tests can call them with strings.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import MarkdownIt from 'markdown-it';
import { parse as parseYaml } from 'yaml';

import { HELP_MODEL, findGroupingProblems } from '../public/scripts/sillybunny-help/help-model.js';

const defaultRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PLACEHOLDER = 'TODO(copy)';
export const SOURCE_DIRECTORY = 'docs/help';
export const SECTIONS_FILE = 'SECTIONS.md';
export const MODEL_FILE = 'public/scripts/sillybunny-help/help-model.js';
export const TEMPLATE_DIRECTORY = 'public/scripts/templates/help';
export const COPY_MODULE_FILE = 'public/scripts/sillybunny-help/help-copy.generated.js';

/** The `##` headings of each topic type, in the order they must appear. A type with null takes any heading. */
export const FIXED_HEADINGS = Object.freeze({
    task: Object.freeze(['Before You Start', 'Steps', 'Troubleshooting']),
    concept: Object.freeze(['How It Works', 'Where to Find It']),
    problem: Object.freeze(['Possible Causes', 'Troubleshooting Steps']),
    reference: null,
});

/** The cap of a sentence in words, by where the sentence stands (ASD-STE100 rules 5.1, 5.5 and 6.3), and of a paragraph in sentences (6.6). */
export const LIMITS = Object.freeze({ stepSentence: 20, sentence: 25, paragraphSentences: 6 });

const STEPS_HEADING = 'Steps';

/** The generated template is run through Handlebars and DOMPurify when the Help window loads it, so none of this may reach it. */
const TEMPLATE_SYNTAX = /\{\{|<script|<style|\son\w+=/i;
const ELLIPSIS = /\.\.\./;
const LATIN_ABBREVIATION = /\b(?:e\.g\.|i\.e\.|etc\.|vs\.)/i;

/** The markup marks of word counting: an atom is text that ASD-STE100 rule 8.6 counts as one word, such as a label. */
const ATOM_START = '\u0001';
const ATOM_END = '\u0002';
const GLUE = '\u0003';
const PAREN_OPEN = '\u0004';
const PAREN_CLOSE = '\u0005';

const markdown = new MarkdownIt('default', { html: true, linkify: false, typographer: false });

/**
 * @typedef {{ file: string, line: number, message: string }} Problem
 * @typedef {{ type: 'text' | 'code', value: string } | { type: 'strong' | 'emphasis' | 'kbd', children: Inline[] } | { type: 'link', href: string, children: Inline[] }} Inline
 * @typedef {{ type: 'paragraph', line: number, inlines: Inline[] }
 *   | { type: 'list', line: number, ordered: boolean, items: { line: number, inlines: Inline[], sublist: Block | null }[] }
 *   | { type: 'note', line: number, paragraphs: Inline[][] }
 *   | { type: 'table', line: number, head: Inline[][], rows: Inline[][][] }} Block
 * @typedef {{ heading: string | null, line: number, blocks: Block[] }} Part
 * @typedef {{ description: string | null, descriptionLine: number, parts: Part[], problems: Problem[] }} HelpDocument
 */

const escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = text => escapeHtml(text).replace(/"/g, '&quot;');

/** @returns {string} The part of a slot name that a heading adds. */
export function headingSlotSuffix(heading) {
    return heading.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** @returns {string} The slot name of the first paragraph (heading null) or of the part after a heading. */
export function slotName(id, heading) {
    return heading === null ? `HELP-TOPIC-${id}` : `HELP-TOPIC-${id}-${headingSlotSuffix(heading)}`;
}

// Inline text

/**
 * @param {Inline[]} nodes
 * @param {{ code?: boolean, marks?: boolean }} [options] `code: false` leaves out typed text, which is not prose; `marks` wraps atoms for word counting.
 * @returns {string}
 */
export function inlineText(nodes, { code = true, marks = false } = {}) {
    let text = '';
    for (const node of nodes) {
        if (node.type === 'text') {
            text += node.value;
        } else if (node.type === 'code') {
            if (code) text += marks ? `${ATOM_START}${node.value}${ATOM_END}` : node.value;
        } else if (node.type === 'emphasis') {
            text += inlineText(node.children, { code, marks });
        } else if (node.type === 'strong' || node.type === 'kbd') {
            // An atom is one word as a whole, so an atom inside it needs no marks of its own.
            const inner = inlineText(node.children, { code, marks: false });
            text += marks ? `${ATOM_START}${inner}${ATOM_END}` : inner;
        } else {
            text += inlineText(node.children ?? [], { code, marks });
        }
    }
    return text;
}

// Parsing

/** Adds a text to the end of a node list, joining it to a text node that is already there. */
function pushText(children, value) {
    const last = children[children.length - 1];
    if (last?.type === 'text') {
        last.value += value;
    } else {
        children.push({ type: 'text', value });
    }
}

/**
 * @param {import('markdown-it').Token} inlineToken
 * @param {number} line
 * @param {string} file
 * @param {Problem[]} problems
 * @returns {Inline[]}
 */
function readInlines(inlineToken, line, file, problems) {
    const refuse = message => problems.push({ file, line, message });
    const root = { children: [] };
    const stack = [root];
    const top = () => stack[stack.length - 1];
    const close = () => {
        const frame = stack.pop();
        const { type, ...rest } = frame;
        top().children.push({ type, ...rest });
    };

    for (const child of inlineToken.children ?? []) {
        switch (child.type) {
            case 'text':
                // markdown-it puts an empty text token before a delimiter at the start of a paragraph.
                if (child.content !== '') pushText(top().children, child.content);
                break;
            case 'softbreak':
                pushText(top().children, ' ');
                break;
            case 'hardbreak':
                refuse('A forced line break is not allowed. Write one paragraph for each block of text.');
                pushText(top().children, ' ');
                break;
            case 'code_inline':
                top().children.push({ type: 'code', value: child.content });
                break;
            case 'strong_open':
                stack.push({ type: 'strong', children: [] });
                break;
            case 'link_open': {
                const href = child.attrGet('href') ?? '';
                if (!href.startsWith('https://')) {
                    refuse(`A link must start with https://. "${href}" does not. Another topic goes in See Also, not in the text.`);
                }
                if (child.attrGet('title') !== null) {
                    refuse('A link title is not allowed.');
                }
                stack.push({ type: 'link', href, children: [] });
                break;
            }
            case 'strong_close':
            case 'link_close':
                close();
                break;
            case 'html_inline':
                if (child.content === '<kbd>') {
                    stack.push({ type: 'kbd', children: [] });
                } else if (child.content === '</kbd>' && top().type === 'kbd') {
                    close();
                    if (top().children[top().children.length - 1].children.some(node => node.type !== 'text')) {
                        refuse('A key (<kbd>) holds plain text only.');
                    }
                } else {
                    refuse(`HTML is not allowed: "${child.content}". The only HTML is <kbd> and </kbd>, with plain text between them.`);
                }
                break;
            case 'image':
                refuse('An image is not allowed.');
                break;
            case 'em_open':
                stack.push({ type: 'emphasis', children: [] });
                break;
            case 's_open':
                refuse('Strikethrough (~~) is not allowed.');
                stack.push({ type: 'strikethrough', children: [] });
                break;
            case 'em_close':
            case 's_close':
                close();
                break;
            default:
                refuse(`The element "${child.type}" is not allowed.`);
        }
    }
    while (stack.length > 1) {
        refuse('A <kbd> is not closed.');
        close();
    }
    return root.children;
}

/** @returns {number} The index after the block that opens at `index`. */
function skipBlock(tokens, index) {
    const token = tokens[index];
    if (token.nesting !== 1) return index + 1;
    let cursor = index + 1;
    while (cursor < tokens.length && !(tokens[cursor].level === token.level && tokens[cursor].nesting === -1)) {
        cursor++;
    }
    return cursor + 1;
}

const BLOCK_REFUSALS = Object.freeze({
    fence: 'A code block is not allowed. Put text that the user types in `code` inside a sentence.',
    code_block: 'A code block is not allowed. Put text that the user types in `code` inside a sentence.',
    hr: 'A horizontal rule is not allowed.',
    html_block: 'HTML is not allowed. The only HTML is <kbd> and </kbd> inside a paragraph.',
});

const lineOf = token => (token.map ? token.map[0] + 1 : 1);

/** @returns {{ block: Block, next: number }} */
function readList(tokens, index, depth, file, problems) {
    const open = tokens[index];
    const ordered = open.type === 'ordered_list_open';
    const closeType = ordered ? 'ordered_list_close' : 'bullet_list_close';
    if (ordered && (open.attrGet('start') ?? '1') !== '1') {
        problems.push({ file, line: lineOf(open), message: 'A numbered list must start at 1.' });
    }
    const items = [];
    let cursor = index + 1;
    while (tokens[cursor].type !== closeType) {
        const itemOpen = tokens[cursor];
        const item = { line: lineOf(itemOpen), inlines: [], sublist: null, hasText: false };
        cursor++;
        while (tokens[cursor].type !== 'list_item_close') {
            const token = tokens[cursor];
            if (token.type === 'paragraph_open' && !item.hasText && !item.sublist) {
                item.inlines = readInlines(tokens[cursor + 1], item.line, file, problems);
                item.hasText = true;
                cursor += 3;
            } else if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
                if (depth >= 2) {
                    problems.push({ file, line: lineOf(token), message: 'A list may have one nested level only.' });
                    cursor = skipBlock(tokens, cursor);
                } else if (item.sublist) {
                    problems.push({ file, line: lineOf(token), message: 'A list item holds one nested list at most.' });
                    cursor = skipBlock(tokens, cursor);
                } else {
                    const result = readList(tokens, cursor, depth + 1, file, problems);
                    item.sublist = result.block;
                    cursor = result.next;
                }
            } else {
                problems.push({ file, line: lineOf(token), message: 'A list item is one paragraph, then one nested list at most.' });
                cursor = skipBlock(tokens, cursor);
            }
        }
        if (!item.hasText) {
            problems.push({ file, line: item.line, message: 'A list item has no text.' });
        }
        items.push({ line: item.line, inlines: item.inlines, sublist: item.sublist });
        cursor++;
    }
    return { block: { type: 'list', line: lineOf(open), ordered, items }, next: cursor + 1 };
}

/** @returns {{ block: Block, next: number }} */
function readNote(tokens, index, file, problems) {
    const open = tokens[index];
    const line = lineOf(open);
    const paragraphs = [];
    let cursor = index + 1;
    while (tokens[cursor].type !== 'blockquote_close' || tokens[cursor].level !== open.level) {
        const token = tokens[cursor];
        if (token.type === 'paragraph_open') {
            paragraphs.push(readInlines(tokens[cursor + 1], lineOf(token), file, problems));
            cursor += 3;
        } else {
            problems.push({ file, line: lineOf(token), message: 'A note holds paragraphs only.' });
            cursor = skipBlock(tokens, cursor);
        }
    }
    const first = paragraphs[0]?.[0];
    const isNote = first?.type === 'strong' && first.children.length === 1 && first.children[0].type === 'text' && first.children[0].value === 'Note:';
    if (!isNote) {
        problems.push({ file, line, message: 'A block quote is a note only. Its first paragraph must start with **Note:**.' });
    } else {
        paragraphs[0] = paragraphs[0].slice(1);
        if (paragraphs[0][0]?.type === 'text') {
            paragraphs[0][0] = { type: 'text', value: paragraphs[0][0].value.replace(/^\s+/, '') };
        }
        if (inlineText(paragraphs[0]).trim() === '' && paragraphs.length === 1) {
            problems.push({ file, line, message: 'A note has no text after **Note:**.' });
        }
    }
    return { block: { type: 'note', line, paragraphs }, next: cursor + 1 };
}

/** @returns {{ block: Block, next: number }} */
function readTable(tokens, index, file, problems) {
    const open = tokens[index];
    const line = lineOf(open);
    const head = [];
    const rows = [];
    let currentRow = null;
    let inHead = false;
    let cursor = index + 1;
    while (tokens[cursor].type !== 'table_close') {
        const token = tokens[cursor];
        if (token.type === 'thead_open') inHead = true;
        if (token.type === 'thead_close') inHead = false;
        if (token.type === 'tr_open') currentRow = [];
        if (token.type === 'tr_close') {
            if (inHead) head.push(...currentRow);
            else rows.push(currentRow);
        }
        if (token.type === 'th_open' || token.type === 'td_open') {
            if (token.attrGet('style')) {
                problems.push({ file, line, message: 'Column alignment in a table is not allowed.' });
            }
            currentRow.push(readInlines(tokens[cursor + 1], line, file, problems));
        }
        cursor++;
    }
    return { block: { type: 'table', line, head, rows }, next: cursor + 1 };
}

/**
 * @param {string} text The source file: front matter, then the body.
 * @param {string} file Names the file in the problems.
 * @returns {HelpDocument}
 */
export function parseSource(text, file) {
    /** @type {Problem[]} */
    const problems = [];
    const document = { description: null, descriptionLine: 1, parts: [], problems };
    const lines = text.replace(/\r\n?/g, '\n').split('\n');

    const frontMatterEnd = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
    if (frontMatterEnd < 0) {
        problems.push({ file, line: 1, message: 'The file must start with front matter: a line of ---, "description: <text>", and a line of ---.' });
        return document;
    }

    let front = null;
    try {
        front = parseYaml(lines.slice(1, frontMatterEnd).join('\n'));
    } catch (error) {
        const yamlLine = error?.linePos?.[0]?.line ?? 1;
        problems.push({ file, line: yamlLine + 1, message: `The front matter is not valid YAML: ${String(error.message).split('\n')[0]}` });
    }
    if (front !== null && (typeof front !== 'object' || Array.isArray(front))) {
        problems.push({ file, line: 2, message: 'The front matter must hold description: <text>.' });
    } else if (front) {
        for (const key of Object.keys(front)) {
            if (key !== 'description') {
                problems.push({ file, line: 2, message: `The front matter key "${key}" is not allowed. Only "description" is.` });
            }
        }
        if (typeof front.description === 'string' && front.description.trim() !== '') {
            document.description = front.description.trim();
            document.descriptionLine = lines.findIndex(line => /^description\s*:/.test(line)) + 1 || 2;
            if (document.description.includes('\n')) {
                problems.push({ file, line: document.descriptionLine, message: 'The description is one line.' });
            }
        } else if (!('description' in front) || front.description === null || front.description === '') {
            problems.push({ file, line: 2, message: 'The front matter has no description.' });
        } else {
            problems.push({ file, line: 2, message: 'The description must be text.' });
        }
    } else if (front === null && problems.length === 0) {
        problems.push({ file, line: 2, message: 'The front matter has no description.' });
    }

    // Blank lines in place of the front matter keep every line number in the tokens equal to the line in the file.
    const body = `${'\n'.repeat(frontMatterEnd + 1)}${lines.slice(frontMatterEnd + 1).join('\n')}`;
    const tokens = markdown.parse(body, {});
    let part = { heading: null, line: frontMatterEnd + 2, blocks: [] };
    document.parts.push(part);

    let index = 0;
    while (index < tokens.length) {
        const token = tokens[index];
        const line = lineOf(token);
        if (token.type === 'heading_open') {
            const inlineToken = tokens[index + 1];
            if (token.tag !== 'h2' || token.markup !== '##') {
                problems.push({ file, line, message: 'A heading is written with ## only. # and ### or deeper, and underlined headings, are not allowed.' });
            }
            const heading = inlineText(readInlines(inlineToken, line, file, problems)).trim();
            if ((inlineToken.children ?? []).some(child => child.type !== 'text')) {
                problems.push({ file, line, message: 'A heading holds plain text only.' });
            }
            part = { heading, line, blocks: [] };
            document.parts.push(part);
            index += 3;
        } else if (token.type === 'paragraph_open') {
            part.blocks.push({ type: 'paragraph', line, inlines: readInlines(tokens[index + 1], line, file, problems) });
            index += 3;
        } else if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
            const result = readList(tokens, index, 1, file, problems);
            part.blocks.push(result.block);
            index = result.next;
        } else if (token.type === 'blockquote_open') {
            const result = readNote(tokens, index, file, problems);
            part.blocks.push(result.block);
            index = result.next;
        } else if (token.type === 'table_open') {
            const result = readTable(tokens, index, file, problems);
            part.blocks.push(result.block);
            index = result.next;
        } else {
            problems.push({ file, line, message: BLOCK_REFUSALS[token.type] ?? `The element "${token.type}" is not allowed.` });
            index = skipBlock(tokens, index);
        }
    }
    return document;
}

// Text rules

/** @returns {string[]} The rule that a written prose text breaks, as messages. */
export function findTextProblems(text) {
    const messages = [];
    if (ELLIPSIS.test(text)) messages.push('A text holds three periods in a row. Rewrite the sentence.');
    const abbreviation = LATIN_ABBREVIATION.exec(text);
    if (abbreviation) messages.push(`A text holds the Latin abbreviation "${abbreviation[0]}". Write the words, for example "for example".`);
    return messages;
}

/** A placeholder text is the whole text. */
const isPlaceholderText = text => text.trim() === PLACEHOLDER;

/**
 * @param {Part} part
 * @returns {'unwritten' | 'written' | 'empty'} Unwritten is one paragraph, or one list with one item, of the placeholder and nothing else.
 */
export function partState(part) {
    if (part.blocks.length === 0) return 'empty';
    if (part.blocks.length > 1) return 'written';
    const [block] = part.blocks;
    if (block.type === 'paragraph' && isPlaceholderText(inlineText(block.inlines))) return 'unwritten';
    if (block.type === 'list' && block.items.length === 1 && !block.items[0].sublist && isPlaceholderText(inlineText(block.items[0].inlines))) return 'unwritten';
    return 'written';
}

/** @returns {{ line: number, text: string, kind: 'paragraph' | 'note' | 'item' | 'cell' }[]} The text units of a block; `options` go to `inlineText`. */
function blockUnits(block, options) {
    if (block.type === 'paragraph') {
        return [{ line: block.line, text: inlineText(block.inlines, options), kind: 'paragraph' }];
    }
    if (block.type === 'note') {
        return block.paragraphs.map(inlines => ({ line: block.line, text: inlineText(inlines, options), kind: 'note' }));
    }
    if (block.type === 'list') {
        return block.items.flatMap(item => [
            { line: item.line, text: inlineText(item.inlines, options), kind: 'item' },
            ...(item.sublist ? blockUnits(item.sublist, options) : []),
        ]);
    }
    return [...block.head, ...block.rows.flat()].map(cell => ({ line: block.line, text: inlineText(cell, options), kind: 'cell' }));
}

/** @returns {{ line: number, text: string, kind: string, inSteps: boolean }[]} Every text unit of the written parts. */
export function collectTextUnits(document) {
    const units = [];
    for (const part of document.parts) {
        if (partState(part) !== 'written') continue;
        for (const block of part.blocks) {
            for (const unit of blockUnits(block, { marks: true })) {
                units.push({ ...unit, inSteps: part.heading === STEPS_HEADING });
            }
        }
    }
    return units;
}

const stripMarks = text => text.replace(new RegExp(`[${ATOM_START}${ATOM_END}]`, 'g'), '');

function renderBlock(block, { steps }) {
    switch (block.type) {
        case 'paragraph':
            return [`<p>${renderInlines(block.inlines)}</p>`];
        case 'list': {
            const tag = block.ordered ? 'ol' : 'ul';
            const className = block.ordered && steps ? ' class="sbHelpSteps"' : '';
            return [`<${tag}${className}>`, ...block.items.map(renderItem), `</${tag}>`];
        }
        case 'note': {
            const [first, ...others] = block.paragraphs;
            const paragraphs = [`<p><strong>Note:</strong> ${renderInlines(first)}</p>`, ...others.map(inlines => `<p>${renderInlines(inlines)}</p>`)];
            return [`<div class="sbHelpNote" role="note">${paragraphs.join('')}</div>`];
        }
        case 'table': {
            const cells = (tag, row) => `<tr>${row.map(cell => `<${tag}>${renderInlines(cell)}</${tag}>`).join('')}</tr>`;
            const lines = ['<div class="sbHelpTable" tabindex="0" role="region" aria-label="Table"><table>', `<thead>${cells('th', block.head)}</thead>`];
            if (block.rows.length > 0) {
                lines.push('<tbody>', ...block.rows.map(row => cells('td', row)), '</tbody>');
            }
            lines.push('</table></div>');
            return lines;
        }
        default:
            return [];
    }
}

function renderItem(item) {
    const nested = item.sublist ? renderBlock(item.sublist, { steps: false }).join('') : '';
    return `<li>${renderInlines(item.inlines)}${nested}</li>`;
}

function renderInlines(nodes) {
    return nodes.map((node) => {
        switch (node.type) {
            case 'text': return escapeHtml(node.value);
            case 'code': return `<code>${escapeHtml(node.value)}</code>`;
            case 'strong': return `<strong>${renderInlines(node.children)}</strong>`;
            case 'emphasis': return `<em>${renderInlines(node.children)}</em>`;
            case 'kbd': return `<kbd>${renderInlines(node.children)}</kbd>`;
            case 'link': return `<a href="${escapeAttribute(node.href)}">${renderInlines(node.children)}</a>`;
            default: return renderInlines(node.children ?? []);
        }
    }).join('');
}

/**
 * @param {HelpDocument} document A document without problems.
 * @param {string} id The topic id, which names the slots of the unwritten parts.
 * @returns {string} The template: one block for each line, and each unwritten part as one placeholder line.
 */
export function renderTopic(document, id) {
    const lines = [];
    for (const part of document.parts) {
        if (part.heading !== null) lines.push(`<h4>${escapeHtml(part.heading)}</h4>`);
        if (partState(part) === 'unwritten') {
            lines.push(`<p data-sb-copy-placeholder="true" data-sb-copy-slot="${slotName(id, part.heading)}">${PLACEHOLDER}</p>`);
        } else {
            for (const block of part.blocks) lines.push(...renderBlock(block, { steps: part.heading === STEPS_HEADING }));
        }
    }
    return `${lines.join('\n')}\n`;
}

// Checks

/**
 * @param {HelpDocument} document
 * @param {{ type: import('../public/scripts/sillybunny-help/help-model.js').HelpTopicType, file: string }} options
 * @returns {Problem[]} The problems of the document that parsing does not find: headings, the placeholder, and the text rules.
 */
export function checkDocument(document, { type, file }) {
    const problems = [];
    const add = (line, message) => problems.push({ file, line, message });
    const fixed = FIXED_HEADINGS[type];

    if (document.description !== null) {
        if (document.description !== PLACEHOLDER && document.description.includes(PLACEHOLDER)) {
            add(document.descriptionLine, `The description mixes written text with ${PLACEHOLDER}. Write all of it, or only ${PLACEHOLDER}.`);
        }
        for (const message of findTextProblems(document.description)) add(document.descriptionLine, message);
    }

    if (document.parts.length === 0) return problems;
    const [intro, ...sections] = document.parts;
    if (intro.blocks.length !== 1 || intro.blocks[0].type !== 'paragraph') {
        add(intro.blocks[0]?.line ?? intro.line, 'A topic starts with one paragraph that has no heading. Nothing else may come before the first ## heading.');
    }

    let lastIndex = -1;
    const seen = new Set();
    for (const part of sections) {
        const heading = part.heading;
        if (heading === '' || headingSlotSuffix(heading) === '') {
            add(part.line, 'A heading needs at least one letter or digit.');
        } else if (fixed) {
            const index = fixed.indexOf(heading);
            if (index < 0) {
                add(part.line, `"${heading}" is not a heading of a ${type} topic. The headings are: ${fixed.join(', ')}.`);
            } else if (index <= lastIndex) {
                add(part.line, `"${heading}" is ${seen.has(heading) ? 'repeated' : 'out of order'}. The order is: ${fixed.join(', ')}.`);
            } else {
                lastIndex = index;
            }
        } else if (seen.has(headingSlotSuffix(heading))) {
            add(part.line, `The heading "${heading}" is repeated, so two slots would have one name.`);
        }
        seen.add(fixed ? heading : headingSlotSuffix(heading));
        if (part.blocks.length === 0) {
            add(part.line, `The heading "${heading}" has no content. Delete the heading, or write under it.`);
        }
    }

    for (const part of document.parts) {
        const state = partState(part);
        const where = part.heading === null ? 'The first paragraph' : `The part "${part.heading}"`;
        if (state === 'written') {
            for (const block of part.blocks) {
                if (blockUnits(block, {}).some(unit => unit.text.includes(PLACEHOLDER))) {
                    add(block.line, `${where} mixes written text with ${PLACEHOLDER}. Write all of it, or only ${PLACEHOLDER}.`);
                }
                for (const unit of blockUnits(block, { code: false })) {
                    for (const message of findTextProblems(unit.text)) add(unit.line, message);
                }
                if (renderBlock(block, { steps: part.heading === STEPS_HEADING }).some(line => TEMPLATE_SYNTAX.test(line))) {
                    add(block.line, 'The text would put template syntax ({{, <script, <style or an on...= attribute) into the template. Reword it.');
                }
            }
        }
    }
    return problems.sort((a, b) => a.line - b.line);
}

/**
 * @param {{ id: string, type: import('../public/scripts/sillybunny-help/help-model.js').HelpTopicType, text: string }} topic
 * @returns {{ document: HelpDocument, problems: Problem[] }} The parsed source and every problem that it has, by line.
 */
export function readTopicSource({ id, type, text }) {
    const file = `${SOURCE_DIRECTORY}/${id}.md`;
    const document = parseSource(text, file);
    const problems = [...document.problems, ...checkDocument(document, { type, file })];
    return { document, problems: problems.sort((a, b) => a.line - b.line) };
}

// Sections

/**
 * @param {string} text The text of `SECTIONS.md`.
 * @param {string} [file]
 * @returns {{ entries: { id: string, text: string, line: number }[], problems: Problem[] }}
 */
export function parseSections(text, file = `${SOURCE_DIRECTORY}/${SECTIONS_FILE}`) {
    const problems = [];
    const entries = [];
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let current = null;
    const finish = () => {
        if (!current) return;
        if (current.lines.length !== 1) {
            problems.push({ file, line: current.line, message: `The section "${current.id}" needs one line of description under its heading${current.lines.length === 0 ? '' : `, not ${current.lines.length}`}.` });
        }
        entries.push({ id: current.id, text: (current.lines[0]?.text ?? '').trim(), line: current.lines[0]?.line ?? current.line });
    };
    lines.forEach((raw, index) => {
        const line = index + 1;
        const heading = /^## +(\S.*?) *$/.exec(raw);
        if (heading) {
            finish();
            current = { id: heading[1], line, lines: [] };
        } else if (raw.trim() === '') {
            return;
        } else if (/^#/.test(raw)) {
            problems.push({ file, line, message: 'A section heading is ## <section-id>.' });
        } else if (current) {
            current.lines.push({ text: raw, line });
        } else {
            problems.push({ file, line, message: 'The file holds ## <section-id> headings, each with one line under it. Nothing comes before the first heading.' });
        }
    });
    finish();
    return { entries, problems };
}

/**
 * @param {string | null} text
 * @param {import('../public/scripts/sillybunny-help/help-model.js').HelpModelSection[]} model
 * @returns {{ entries: { id: string, text: string, line: number }[], problems: Problem[] }}
 */
export function readSections(text, model) {
    const file = `${SOURCE_DIRECTORY}/${SECTIONS_FILE}`;
    if (text === null) {
        return { entries: [], problems: [{ file, line: 1, message: 'The file does not exist. Run npm run help:scaffold.' }] };
    }
    const { entries, problems } = parseSections(text, file);
    const modelIds = model.map(section => section.id);
    const seen = new Set();
    for (const entry of entries) {
        if (!modelIds.includes(entry.id)) {
            problems.push({ file, line: entry.line, message: `"${entry.id}" is not a section of the Help model.` });
        } else if (seen.has(entry.id)) {
            problems.push({ file, line: entry.line, message: `The section "${entry.id}" is listed twice.` });
        }
        seen.add(entry.id);
        if (entry.text !== PLACEHOLDER && entry.text.includes(PLACEHOLDER)) {
            problems.push({ file, line: entry.line, message: `The description mixes written text with ${PLACEHOLDER}. Write all of it, or only ${PLACEHOLDER}.` });
        }
        for (const message of findTextProblems(entry.text)) problems.push({ file, line: entry.line, message });
    }
    for (const id of modelIds) {
        if (!seen.has(id)) problems.push({ file, line: 1, message: `The section "${id}" has no heading. Run npm run help:scaffold.` });
    }
    const known = entries.map(entry => entry.id).filter(id => modelIds.includes(id));
    if (known.length === modelIds.length && known.some((id, index) => id !== modelIds[index])) {
        problems.push({ file, line: 1, message: `The sections are not in the order of the model: ${modelIds.join(', ')}.` });
    }
    return { entries, problems: problems.sort((a, b) => a.line - b.line) };
}

// The generated files

const quote = text => `'${text.replace(/\\/g, '\\\\').replace(/'/g, '\\\'').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}'`;

/**
 * @param {{ topics: [string, string][], sections: [string, string][] }} descriptions Pairs of id and description, in model order.
 * @returns {string}
 */
export function renderCopyModule({ topics, sections }) {
    const entries = list => list.map(([id, text]) => `    ${quote(id)}: { text: ${quote(text)}, written: ${text !== PLACEHOLDER} },`).join('\n');
    return [
        '// Generated by scripts/help-sync.js from docs/help/. Do not edit this file: edit the Markdown sources and run npm run help:sync.',
        '// An entry that is not written holds the placeholder text, so the page that shows it can mark it.',
        '',
        'export const HELP_TOPIC_DESCRIPTIONS = Object.freeze({',
        entries(topics),
        '});',
        '',
        'export const HELP_SECTION_DESCRIPTIONS = Object.freeze({',
        entries(sections),
        '});',
        '',
    ].join('\n');
}

/**
 * @typedef {object} HelpInputs
 * @property {import('../public/scripts/sillybunny-help/help-model.js').HelpModelSection[]} model
 * @property {Map<string, string>} sources Text of each `docs/help/<id>.md`, by topic id.
 * @property {string | null} sectionsSource Text of `docs/help/SECTIONS.md`, or null when the file is missing.
 */

/**
 * @param {HelpInputs} inputs
 * @returns {{ files: Map<string, string>, problems: Problem[], documents: Map<string, HelpDocument> }}
 *   `files` maps a path relative to the repository to the text that sync writes there. A topic with a problem has no template,
 *   and the copy module is written only when nothing has a problem.
 */
export function buildHelpFiles({ model, sources, sectionsSource }) {
    const files = new Map();
    const problems = [];
    const documents = new Map();
    const topics = model.flatMap(section => section.topics);
    const topicIds = new Set(topics.map(topic => topic.id));
    const topicDescriptions = [];

    for (const section of model) {
        const groups = section.groups?.map(group => ({ name: group.key, topics: group.topics })) ?? null;
        for (const message of findGroupingProblems(section.id, section.topics.map(topic => topic.id), groups)) {
            problems.push({ file: MODEL_FILE, line: 1, message });
        }
    }
    for (const topic of topics) {
        const file = `${SOURCE_DIRECTORY}/${topic.id}.md`;
        if (!sources.has(topic.id)) {
            problems.push({ file, line: 1, message: `The topic "${topic.id}" has no source file. Run npm run help:scaffold.` });
            continue;
        }
        const { document, problems: found } = readTopicSource({ id: topic.id, type: topic.type, text: sources.get(topic.id) });
        documents.set(topic.id, document);
        problems.push(...found);
        if (found.length === 0) {
            files.set(`${TEMPLATE_DIRECTORY}/${topic.id}.html`, renderTopic(document, topic.id));
            topicDescriptions.push([topic.id, document.description]);
        }
    }
    for (const id of sources.keys()) {
        if (!topicIds.has(id)) {
            problems.push({ file: `${SOURCE_DIRECTORY}/${id}.md`, line: 1, message: `"${id}" is not a topic of the Help model. Delete the file, or add the topic to help-model.js.` });
        }
    }

    const sections = readSections(sectionsSource, model);
    problems.push(...sections.problems);

    if (problems.length === 0) {
        files.set(COPY_MODULE_FILE, renderCopyModule({
            topics: topicDescriptions,
            sections: model.map(section => [section.id, sections.entries.find(entry => entry.id === section.id).text]),
        }));
    }
    return { files, problems, documents };
}

/** @returns {number} The first line (from 1) at which two texts differ. */
function firstDifferentLine(expected, actual) {
    const expectedLines = expected.split('\n');
    const actualLines = actual.split('\n');
    const length = Math.max(expectedLines.length, actualLines.length);
    for (let index = 0; index < length; index++) {
        if (expectedLines[index] !== actualLines[index]) return index + 1;
    }
    return 1;
}

/**
 * @typedef {object} HelpDisk
 * @property {Map<string, string>} templates Text of each file in the template folder, by file name.
 * @property {string | null} copyModule Text of the generated copy module, or null.
 */

/**
 * @param {HelpInputs & { disk: HelpDisk }} inputs
 * @returns {Problem[]} Every problem of the sources and every generated file that differs from what sync writes.
 */
export function checkHelp({ model, sources, sectionsSource, disk }) {
    const { files, problems } = buildHelpFiles({ model, sources, sectionsSource });
    const found = [...problems];
    const owned = new Set();

    for (const [file, expected] of files) {
        const isCopyModule = file === COPY_MODULE_FILE;
        const name = file.slice(file.lastIndexOf('/') + 1);
        if (!isCopyModule) owned.add(name);
        const actual = isCopyModule ? disk.copyModule : disk.templates.get(name);
        if (actual === null || actual === undefined) {
            found.push({ file, line: 1, message: 'The generated file does not exist. Run npm run help:sync.' });
        } else if (actual !== expected) {
            found.push({ file, line: firstDifferentLine(expected, actual), message: 'The generated file differs from the output of the sources. Run npm run help:sync.' });
        }
    }
    for (const topic of model.flatMap(section => section.topics)) owned.add(`${topic.id}.html`);
    for (const name of disk.templates.keys()) {
        if (!owned.has(name)) {
            found.push({ file: `${TEMPLATE_DIRECTORY}/${name}`, line: 1, message: 'No topic of the Help model owns this template. Run npm run help:sync, which deletes it.' });
        }
    }
    return found;
}

// The report

/**
 * Counts words as ASD-STE100 rule 8: a hyphenated word is one word (it holds no space), text in quotation marks, an
 * interface label, a typed text and a key are one word each, and text in parentheses is one word of its sentence and a
 * sentence of its own.
 * @param {string} text
 * @returns {{ text: string, words: number }[]} The sentences of the text, outer ones first.
 */
export function measureText(text) {
    const glue = span => span.replace(/\s+/g, GLUE);
    let outer = text
        .replace(new RegExp(`${ATOM_START}[^${ATOM_END}]*${ATOM_END}`, 'g'), span => glue(span.slice(1, -1)))
        .replace(/"[^"]*"|“[^”]*”/g, glue);
    const inner = [];
    let previous;
    do {
        previous = outer;
        outer = outer.replace(/\(([^()]*)\)/g, (match, content) => {
            inner.push(content);
            return `${PAREN_OPEN}${glue(content)}${PAREN_CLOSE}`;
        });
    } while (outer !== previous);

    const show = sentence => sentence.replace(new RegExp(GLUE, 'g'), ' ').replace(new RegExp(PAREN_OPEN, 'g'), '(').replace(new RegExp(PAREN_CLOSE, 'g'), ')').trim();
    const sentences = [];
    for (const source of [outer, ...inner]) {
        for (const sentence of source.split(/(?<=[.!?])\s+/)) {
            const words = sentence.split(/\s+/).filter(token => /[\p{L}\p{N}]/u.test(token)).length;
            if (words > 0) sentences.push({ text: show(sentence), words });
        }
    }
    return sentences;
}

/** @returns {number} The words of the longest sentence, which is what the limit applies to. */
export function countWords(text) {
    return measureText(text).reduce((most, sentence) => Math.max(most, sentence.words), 0);
}

const excerpt = text => (text.split(/\s+/).length > 8 ? `${text.split(/\s+/).slice(0, 8).join(' ')}...` : text);

/**
 * @param {HelpDocument} document
 * @param {string} file
 * @returns {{ file: string, line: number, message: string }[]} What passes the limits of Simplified Technical English; never a failure.
 */
export function reportDocument(document, file) {
    const findings = [];
    const add = (line, message) => findings.push({ file, line, message });
    const units = collectTextUnits(document);
    if (document.description !== null && document.description !== PLACEHOLDER) {
        units.push({ line: document.descriptionLine, text: document.description, kind: 'description', inSteps: false });
    }
    for (const unit of units) {
        const limit = unit.inSteps && unit.kind !== 'note' ? LIMITS.stepSentence : LIMITS.sentence;
        const sentences = measureText(unit.text);
        for (const sentence of sentences) {
            if (sentence.words > limit) {
                add(unit.line, `${sentence.words} words in a sentence, over the limit of ${limit} ${unit.inSteps && unit.kind !== 'note' ? 'in Steps' : 'here'}: "${excerpt(sentence.text)}"`);
            }
        }
        if ((unit.kind === 'paragraph' || unit.kind === 'note') && sentences.filter(sentence => !sentence.text.startsWith('(')).length > LIMITS.paragraphSentences) {
            add(unit.line, `A paragraph of more than ${LIMITS.paragraphSentences} sentences: "${excerpt(stripMarks(unit.text))}"`);
        }
        const outsideAtoms = unit.text.replace(new RegExp(`${ATOM_START}[^${ATOM_END}]*${ATOM_END}`, 'g'), '');
        if (outsideAtoms.includes(';')) {
            add(unit.line, `A semicolon, which Simplified Technical English does not allow: "${excerpt(stripMarks(unit.text))}"`);
        }
    }
    return findings.sort((a, b) => a.line - b.line);
}

// Scaffolds

/** @returns {string} The skeleton of a source file: every part is the placeholder. */
export function scaffoldSource(type) {
    const parts = ['---', `description: ${PLACEHOLDER}`, '---', '', PLACEHOLDER];
    for (const heading of FIXED_HEADINGS[type] ?? []) {
        parts.push('', `## ${heading}`, '', heading === STEPS_HEADING ? `1. ${PLACEHOLDER}` : PLACEHOLDER);
    }
    return `${parts.join('\n')}\n`;
}

/**
 * @param {HelpInputs} inputs
 * @returns {{ files: Map<string, string> }} The files to create, by path relative to the repository: a skeleton for each topic that
 *   has no source, and `SECTIONS.md` when it is missing or lacks a section. A source that exists is never in the map.
 */
export function scaffoldMissing({ model, sources, sectionsSource }) {
    const files = new Map();
    for (const topic of model.flatMap(section => section.topics)) {
        if (!sources.has(topic.id)) files.set(`${SOURCE_DIRECTORY}/${topic.id}.md`, scaffoldSource(topic.type));
    }
    const existing = sectionsSource === null ? [] : parseSections(sectionsSource).entries;
    const modelIds = model.map(section => section.id);
    if (sectionsSource === null || modelIds.some(id => !existing.some(entry => entry.id === id))) {
        const textOf = id => existing.find(entry => entry.id === id)?.text || PLACEHOLDER;
        const ordered = [...modelIds, ...existing.map(entry => entry.id).filter(id => !modelIds.includes(id))];
        files.set(`${SOURCE_DIRECTORY}/${SECTIONS_FILE}`, ordered.map(id => `## ${id}\n\n${textOf(id)}\n`).join('\n'));
    }
    return { files };
}

// The repository

function readFolder(directory) {
    const entries = new Map();
    if (!fs.existsSync(directory)) return entries;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isFile()) entries.set(entry.name, fs.readFileSync(path.join(directory, entry.name), 'utf8'));
    }
    return entries;
}

function readOrNull(file) {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/** @returns {HelpInputs & { disk: HelpDisk }} */
export function readRepository({ repoRoot = defaultRepoRoot, model = HELP_MODEL } = {}) {
    const sourceFolder = readFolder(path.join(repoRoot, SOURCE_DIRECTORY));
    const sources = new Map();
    for (const [name, text] of sourceFolder) {
        if (name.endsWith('.md') && name !== SECTIONS_FILE) sources.set(name.slice(0, -3), text);
    }
    return {
        model,
        sources,
        sectionsSource: sourceFolder.get(SECTIONS_FILE) ?? null,
        disk: {
            templates: readFolder(path.join(repoRoot, TEMPLATE_DIRECTORY)),
            copyModule: readOrNull(path.join(repoRoot, COPY_MODULE_FILE)),
        },
    };
}

function writeFiles(repoRoot, files) {
    const written = [];
    for (const [file, text] of files) {
        const fullPath = path.join(repoRoot, file);
        if (readOrNull(fullPath) === text) continue;
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, text);
        written.push(file);
    }
    return written;
}

/** @returns {Problem[]} */
export function checkRepository(options = {}) {
    return checkHelp(readRepository(options));
}

/**
 * Writes the generated files, and deletes a template that no topic owns. Nothing is written while a source has a problem.
 * @returns {{ problems: Problem[], written: string[], removed: string[] }}
 */
export function syncRepository(options = {}) {
    const repoRoot = options.repoRoot ?? defaultRepoRoot;
    const inputs = readRepository(options);
    const { files, problems } = buildHelpFiles(inputs);
    if (problems.length > 0) return { problems, written: [], removed: [] };

    const owned = new Set([...files.keys()].map(file => file.slice(file.lastIndexOf('/') + 1)));
    const removed = [];
    for (const name of inputs.disk.templates.keys()) {
        if (name.endsWith('.html') && !owned.has(name)) {
            fs.rmSync(path.join(repoRoot, TEMPLATE_DIRECTORY, name));
            removed.push(`${TEMPLATE_DIRECTORY}/${name}`);
        }
    }
    return { problems, written: writeFiles(repoRoot, files), removed };
}

/** @returns {{ created: string[] }} */
export function scaffoldRepository(options = {}) {
    const repoRoot = options.repoRoot ?? defaultRepoRoot;
    const { files } = scaffoldMissing(readRepository(options));
    return { created: writeFiles(repoRoot, files) };
}

/** @returns {{ file: string, line: number, message: string }[]} */
export function reportRepository(options = {}) {
    const { model, sources, sectionsSource } = readRepository(options);
    const findings = [];
    for (const topic of model.flatMap(section => section.topics)) {
        if (!sources.has(topic.id)) continue;
        const file = `${SOURCE_DIRECTORY}/${topic.id}.md`;
        const document = parseSource(sources.get(topic.id), file);
        if (document.problems.length === 0) findings.push(...reportDocument(document, file));
    }
    if (sectionsSource !== null) {
        const file = `${SOURCE_DIRECTORY}/${SECTIONS_FILE}`;
        for (const entry of parseSections(sectionsSource, file).entries) {
            if (entry.text === PLACEHOLDER) continue;
            const synthetic = { description: entry.text, descriptionLine: entry.line, parts: [], problems: [] };
            findings.push(...reportDocument(synthetic, file));
        }
    }
    return findings;
}

const USAGE = 'Usage: node scripts/help-sync.js [--check | --report | --scaffold]';

const formatProblem = ({ file, line, message }) => `${file}:${line}: ${message}`;

/** @returns {number} The exit code. */
export function run(argv, options = {}) {
    const flags = argv.filter(argument => argument.startsWith('--'));
    const known = ['--check', '--report', '--scaffold'];
    if (flags.length > 1 || flags.some(flag => !known.includes(flag)) || argv.length !== flags.length) {
        console.error(USAGE);
        return 1;
    }

    if (flags[0] === '--check') {
        const problems = checkRepository(options);
        problems.forEach(problem => console.error(formatProblem(problem)));
        console.log(problems.length === 0 ? 'The Help sources and the generated files agree.' : `${problems.length} problems.`);
        return problems.length === 0 ? 0 : 1;
    }
    if (flags[0] === '--report') {
        const findings = reportRepository(options);
        findings.forEach(finding => console.log(formatProblem(finding)));
        console.log(`${findings.length} findings. They are advice for the writer; nothing fails.`);
        return 0;
    }
    if (flags[0] === '--scaffold') {
        const { created } = scaffoldRepository(options);
        created.forEach(file => console.log(`Wrote ${file}`));
        console.log(created.length === 0 ? 'Every topic and section has a source.' : `${created.length} files written.`);
        return 0;
    }
    const { problems, written, removed } = syncRepository(options);
    if (problems.length > 0) {
        problems.forEach(problem => console.error(formatProblem(problem)));
        console.error(`${problems.length} problems. Nothing was written.`);
        return 1;
    }
    removed.forEach(file => console.log(`Removed ${file}`));
    written.forEach(file => console.log(`Wrote ${file}`));
    console.log(written.length + removed.length === 0 ? 'The generated files are up to date.' : `${written.length} files written, ${removed.length} removed.`);
    return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = run(process.argv.slice(2));
}
