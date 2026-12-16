import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import { formatProblem, stampCssCacheKeys } from '../../../scripts/stamp-css-cache-keys.js';

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));

describe('stylesheet cache keys', () => {
    test('every stylesheet reference carries the key that its sheet has now', () => {
        const { problems, references } = stampCssCacheKeys(`${REPOSITORY}public`);

        // A scan that reads no reference would pass without checking anything.
        expect(references).toBeGreaterThan(100);

        // The service worker and the browser cache /css/ by the full URL, so a changed sheet that keeps its key is served
        // stale, and a sheet under two keys loads twice (docs/lessons/cache-keys-and-static-serving.md).
        const stampFixes = problems.some(problem => ['missing', 'stale', 'unneeded'].includes(problem.kind));
        const codeFixes = problems.some(problem => ['unknown', 'unsupported'].includes(problem.kind));
        const advice = [
            stampFixes ? 'Run `npm run stamp:css` and commit the result.' : '',
            codeFixes ? 'A reference that names no file, or has a query other than ?v=<key> on a cached sheet, needs a fix in the code; `npm run stamp:css` cannot repair it.' : '',
        ].filter(Boolean);
        const report = problems.map(problem => formatProblem(problem, REPOSITORY));
        expect(report.length ? [...advice, ...report].join('\n') : '').toBe('');
    });
});
