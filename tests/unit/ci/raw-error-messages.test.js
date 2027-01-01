import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import { parse } from 'acorn';
import { full } from 'acorn-walk';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const read = file => readFileSync(`${repoRoot}/${file}`, 'utf8');
/** SillyTavern's own messages keep their words, so its files are not checked. */
const upstreamFiles = new Set(JSON.parse(read('tests/support/fixtures/upstream-origin-public-files.json')));
const ERROR_NAME = /^(?:e|ex|err|error|exception|failure|cause)$/;

/** Whether a value is an error or the text of one, with no words of the app around it. */
function isRawError(node) {
    switch (node?.type) {
        case 'Identifier': return ERROR_NAME.test(node.name);
        case 'ChainExpression': return isRawError(node.expression);
        case 'MemberExpression': return node.property.name === 'message' && isRawError(node.object);
        case 'LogicalExpression': return isRawError(node.left) || isRawError(node.right);
        case 'TemplateLiteral': return node.quasis.every(part => !part.value.cooked.trim()) && node.expressions.some(isRawError);
        case 'CallExpression': return node.callee.name === 'String'
            ? node.arguments.some(isRawError)
            : node.callee.property?.name === 'toString' && isRawError(node.callee.object);
        default: return false;
    }
}

/** @param {string} source @returns {number[]} The lines of the messages whose text is an error as it was thrown. */
function findRawErrorMessages(source) {
    const lines = [];
    full(parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true }), (node) => {
        if (node.type !== 'CallExpression') return;
        const callee = node.callee.type === 'ChainExpression' ? node.callee.expression : node.callee;
        if (!['error', 'warning', 'info', 'success'].includes(callee.property?.name)) return;
        if (!/toastr?$/i.test(source.slice(callee.object.start, callee.object.end))) return;
        if (isRawError(node.arguments[0])) lines.push(node.loc.start.line);
    });
    return lines;
}

describe('a message that shows an error as it was thrown', () => {
    test.each([
        ['toastr.error(error.message);', [1]],
        ['toastr.error(String(error?.message ?? error), t`Not saved`);', [1]],
        ['globalThis.toastr?.warning?.(`${err}`);', [1]],
        ['toastr.error(e.toString());', [1]],
        ['toastr.error(t`Check the server connection, then try again`, t`Not saved`);', []],
        ['console.error(error);', []],
        ['reportFailure(t`Your prompt could not be saved`, error);', []],
    ])('is found in %s', (source, lines) => {
        expect(findRawErrorMessages(source)).toEqual(lines);
    });

    test('is nowhere in SillyBunny: reportFailure() of sillybunny-request-errors.js names the action and the cause', () => {
        const files = execFileSync('git', ['ls-files', 'public/scripts/*.js'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 24 }).trim().split('\n')
            .filter(file => !upstreamFiles.has(file) && !/\/(?:lib|third-party|quick-image-gen)\//.test(file));
        expect(files.length).toBeGreaterThan(300);
        expect(files.flatMap(file => findRawErrorMessages(read(file)).map(line => `${file}:${line}`))).toEqual([]);
    });
});
