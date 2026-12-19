/* eslint-disable playwright/no-standalone-expect -- Jest tests, not Playwright. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test, expect } from '@jest/globals';

const root = fileURLToPath(new URL('../../../public/scripts/', import.meta.url));
const LIST_SEARCH = 'sillybunny-editor/list-search.js';

function scriptFiles() {
    return readdirSync(root, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
        .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .filter(file => !file.startsWith('third-party/'));
}

/**
 * Files that call `createListSearch` with `closeEmptyOnBlur` set (`true`, or a value that the dialog frame passes on), with the
 * name of the element they pass as `field` and where the call is.
 */
function closeEmptyOnBlurCallers() {
    const callers = [];
    for (const file of scriptFiles()) {
        if (file === LIST_SEARCH) continue;
        const source = readFileSync(join(root, file), 'utf8');
        for (const call of source.matchAll(/createListSearch\(\{([\s\S]*?)\}\);/g)) {
            if (!/closeEmptyOnBlur:\s*(?:true|Boolean\()/.test(call[1])) continue;
            const named = /\bfield(?::\s*(\w+)|\s*,)/.exec(call[1]);
            const field = named ? named[1] ?? 'field' : null;
            callers.push({ file, source, field, at: call.index });
        }
    }
    return callers;
}

/**
 * Every write after `from` that opens or closes `name` without the search. A write before the search exists only sets the starting
 * state, so it cannot race the blur-close.
 */
function writesAfter(source, name, from) {
    const writes = [];
    const patterns = [`\\b${name}\\.hidden\\s*=`, `\\b${name}\\.(?:removeAttribute|toggleAttribute|setAttribute)\\(\\s*'hidden'`];
    for (const pattern of patterns) {
        for (const match of source.matchAll(new RegExp(pattern, 'g'))) {
            if (match.index > from) writes.push(source.slice(match.index, source.indexOf('\n', match.index)).trim());
        }
    }
    return writes;
}

describe('lists that close an empty search when focus leaves it', () => {
    const callers = closeEmptyOnBlurCallers();

    test('the scan finds every list of the app that sets closeEmptyOnBlur on its own search, and the dialog frame that passes it on', () => {
        expect(callers.map(({ file }) => file).sort()).toEqual([
            'extensions/in-chat-agents/ui/agent-list.js',
            'sillybunny-character-list.js',
            'sillybunny-editor/dialog.js',
            'sillybunny-persona-editor.js',
            'sillybunny-prompt-editor.js',
            'sillybunny-world-info-editor.js',
        ]);
        expect(callers.every(({ field }) => field !== null)).toBe(true);
    });

    test.each(callers.map(caller => [caller.file, caller]))('%s restores its search through the search, never by writing hidden on the field', (_file, { source, field, at }) => {
        // `animate: false` in the search's own open() and close() hides the field at once, so a blur-close cannot race a restore.
        expect(writesAfter(source, field, at)).toEqual([]);
    });
});
