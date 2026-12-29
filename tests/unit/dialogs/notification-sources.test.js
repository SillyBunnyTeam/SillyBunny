import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@jest/globals';
import { SHELL_TARGETS } from '../../../public/scripts/sillybunny-home/shell-targets.js';

const scripts = fileURLToPath(new URL('../../../public/scripts/', import.meta.url));
const files = readdirSync(scripts, { recursive: true }).filter(file => file.endsWith('.js') && !file.includes('third-party'));

/** `from: { page: 'x' }` or `from: { extension: 'x' }` of a message, wherever it is in the call. */
const SOURCE = /\bfrom: (?:[^\n]*\? )?\{ (page|extension): '([^']+)' \}/g;

test('every message that names a page or an extension names one that exists', () => {
    const named = files.flatMap(file => [...readFileSync(join(scripts, file), 'utf8').matchAll(SOURCE)].map(([, kind, id]) => ({ file, kind, id })));
    expect(named.length).toBeGreaterThan(15);
    const extensions = readdirSync(join(scripts, 'extensions'));
    expect(named.filter(({ kind, id }) => !(kind === 'page' ? SHELL_TARGETS : extensions).includes(id))).toEqual([]);
});
