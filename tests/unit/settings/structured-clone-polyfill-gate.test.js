import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { installI18nGlobals } from '../../support/util/i18n-globals.js';
import { captureBrowserGlobals } from '../../support/util/browser-globals.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readPublic = relPath => readFileSync(path.join(repoRoot, 'public', relPath), 'utf8');

installI18nGlobals();

const restoreBrowserGlobals = captureBrowserGlobals();

afterEach(() => {
    jest.clearAllMocks();
    restoreBrowserGlobals();
});

describe('structuredClone polyfill gate', () => {
    test('structured-clone monkey-patch skips static import when native structuredClone exists', async () => {
        const src = readPublic('lib/structured-clone/monkey-patch.js');
        expect(src).not.toMatch(/^\s*import\s+structuredClone/m);
        expect(src).toContain('await import(\'./index.js\')');

        // Executing the module when native structuredClone exists leaves native function intact.
        const nativeRef = global.structuredClone;
        await import('../../../public/lib/structured-clone/monkey-patch.js');
        expect(global.structuredClone).toBe(nativeRef);
    });
});
