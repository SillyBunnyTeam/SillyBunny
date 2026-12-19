import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import { COMPOSED_SHEETS, partsDirectoryOf } from '../../../scripts/compose-stylesheets.js';

const PUBLIC = fileURLToPath(new URL('../../../public/', import.meta.url));
// Vendored and third-party code keeps its own values.
const SKIPPED_DIRECTORIES = new Set(['lib', 'third-party', 'quick-image-gen', 'node_modules']);
// Upstream's welcome stylesheet stays on disk for syncs and nothing loads it (tests/unit/home/sillybunny-home-stylesheet-guard.test.js), so its rules reach no text.
const UNLOADED_FILES = new Set([path.join(PUBLIC, 'css', 'welcome.css')]);
// A composed sheet is the join of its parts, so the parts are read once, in the sheet that loads.
const PART_FOLDERS = new Set(COMPOSED_SHEETS.map(sheet => path.join(PUBLIC, partsDirectoryOf(sheet))));

// libadwaita 1.10's `.body` is `line-height: 140%`; DESIGN.md gives Body the same value, through one token.
const BODY_LINE_HEIGHT = '1.4';
// Text that is not Body keeps a line height of its own: a config editor, a diff and a log, all monospace.
const NOT_BODY_SELECTORS = [
    '.sb-server-config-editor',
    '.ica-transform-diff',
    '.pf--retrieval-log-output, .pf--diagnostics-output',
];

function sourceFiles(directory) {
    const files = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            const folder = path.join(directory, entry.name);
            if (!SKIPPED_DIRECTORIES.has(entry.name) && !PART_FOLDERS.has(folder)) files.push(...sourceFiles(folder));
        } else if (/\.(css|html)$/.test(entry.name) && !UNLOADED_FILES.has(path.join(directory, entry.name))) {
            files.push(path.join(directory, entry.name));
        }
    }
    return files;
}

/** The selector of every rule that gives a line height of 1.55, the Body value before libadwaita's, as a number or as the token's fallback. */
function oldBodyLineHeights(css) {
    const text = css.replace(/\/\*[\s\S]*?\*\//g, comment => ' '.repeat(comment.length));
    const found = [];
    for (const match of text.matchAll(/line-height:\s*(?:var\(--sb-line-body,\s*)?1\.55\b/g)) {
        const open = text.lastIndexOf('{', match.index);
        const previous = Math.max(text.lastIndexOf('}', open), text.lastIndexOf('{', open - 1), text.lastIndexOf(';', open));
        found.push(text.slice(previous + 1, open).replace(/\s+/g, ' ').trim());
    }
    return found;
}

describe('the Body line height', () => {
    test('the token is the libadwaita value', () => {
        const style = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
        expect(style).toMatch(new RegExp(`--sb-line-body:\\s*${BODY_LINE_HEIGHT.replace('.', '\\.')};`));
    });

    test('the finder reads the selector of a rule, a comment and a fallback', () => {
        const css = '/* line-height: 1.55; */ .a, .b { color: red; line-height: 1.55; } @media (x) { .c { line-height: var(--sb-line-body, 1.55); } }';
        expect(oldBodyLineHeights(css)).toEqual(['.a, .b', '.c']);
    });

    test('every Body rule reads the token, and only monospace and log text keeps 1.55', () => {
        const found = [];
        for (const file of sourceFiles(PUBLIC)) {
            for (const selector of oldBodyLineHeights(fs.readFileSync(file, 'utf8'))) found.push(selector);
        }
        // A Body rule that writes the number would drift from the token the next time libadwaita changes it.
        expect(found.sort()).toEqual([...NOT_BODY_SELECTORS].sort());
    });
});
