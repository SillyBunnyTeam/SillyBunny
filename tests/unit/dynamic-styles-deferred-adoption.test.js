/** @jest-environment jsdom */
import { beforeAll, beforeEach, describe, expect, test } from '@jest/globals';

let loadStylesheetAsync;
let loadRetryableStyle;

beforeAll(async () => {
    ({ loadStylesheetAsync } = await import('../../public/scripts/dynamic-styles.js'));
    ({ loadRetryableStyle } = await import('../../public/scripts/sillybunny-code-face.js'));
});

function buildHead() {
    document.head.innerHTML = `
        <link data-case="raw" data-sb-deferred-style data-sb-panel-style data-sb-href="css/raw-panel.css?v=20261101a" data-sb-media="all">
        <link data-case="rewritten" data-sb-deferred-style data-sb-panel-style data-sb-href="/frontend-assets/css/rewritten-panel-3e82856c1985.css" data-sb-media="all" data-sb-source-href="css/rewritten-panel.css">
        <link data-case="preload" rel="preload" as="style" data-sb-deferred-style href="css/preload-panel.css?v=20261101a">
        <link data-case="unrelated" rel="stylesheet" href="css/unrelated.css?v=20261101a">
        <link data-case="user" rel="stylesheet" href="css/user.css">
    `;
}

const byCase = name => document.head.querySelector(`[data-case="${name}"]`);
const headCases = () => Array.from(document.head.children, node => node.dataset.case ?? node.id);

describe('dynamic-styles loadStylesheetAsync adopts deferred placeholders in place', () => {
    beforeEach(buildHead);

    test.each([
        ['a raw data-sb-href with a ?v= key', 'css/raw-panel.css?v=20261101a', 'raw'],
        ['a rewritten hashed data-sb-href carrying data-sb-source-href without the query', 'css/rewritten-panel.css?v=20261101a', 'rewritten'],
        ['a rel="preload" link', 'css/preload-panel.css?v=20261101a', 'preload'],
    ])('uses %s instead of appending a second link', async (_label, href, id) => {
        const before = headCases();
        const placeholder = byCase(id);

        const loading = loadStylesheetAsync(href, { id: `adopted-${id}` });

        expect(headCases().length).toBe(before.length);
        expect(placeholder.id).toBe(`adopted-${id}`);
        expect(placeholder.relList.contains('stylesheet')).toBe(true);
        const userCss = document.querySelector('link[href="css/user.css"]');
        expect(placeholder.compareDocumentPosition(userCss) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        placeholder.dispatchEvent(new Event('load'));
        await expect(loading).resolves.toBe(placeholder);
    });

    test('loads the rewritten placeholder from its hashed data-sb-href', async () => {
        const placeholder = byCase('rewritten');
        const loading = loadStylesheetAsync('css/rewritten-panel.css?v=20261101a', { id: 'adopted-hashed' });

        expect(placeholder.getAttribute('href')).toBe('/frontend-assets/css/rewritten-panel-3e82856c1985.css');

        placeholder.dispatchEvent(new Event('load'));
        await loading;
    });

    test('does not match an unrelated stylesheet that shares a directory, a name prefix or a query key', async () => {
        const unrelated = byCase('unrelated');
        const placeholders = ['raw', 'rewritten', 'preload'].map(byCase);

        const loading = loadStylesheetAsync('css/unrelated-other.css?v=20261101a', { id: 'fresh-sheet' });

        const fresh = document.getElementById('fresh-sheet');
        expect(fresh).not.toBeNull();
        expect(fresh).not.toBe(unrelated);
        expect(placeholders.every(link => link.id !== 'fresh-sheet')).toBe(true);
        expect(headCases().at(-1)).toBe('fresh-sheet');
        expect(unrelated.getAttribute('href')).toBe('css/unrelated.css?v=20261101a');

        fresh.dispatchEvent(new Event('load'));
        await loading;
    });

    test('keeps the exact comparison for a plain stylesheet link, so a changed ?v= key loads the new URL', async () => {
        const unrelated = byCase('unrelated');

        const loading = loadStylesheetAsync('css/unrelated.css?v=20261102b', { id: 'bumped-sheet' });

        const bumped = document.getElementById('bumped-sheet');
        expect(bumped).not.toBe(unrelated);
        expect(headCases().at(-1)).toBe('bumped-sheet');
        expect(bumped.getAttribute('href')).toBe('css/unrelated.css?v=20261102b');

        bumped.dispatchEvent(new Event('load'));
        await loading;
    });

    test('times out a stalled deferred stylesheet with an Error and retries in place before user.css', async () => {
        const placeholder = byCase('raw');
        const stalled = loadStylesheetAsync('css/raw-panel.css?v=20261101a', { id: 'adopted-timeout', timeoutMs: 25 });

        await expect(stalled).rejects.toThrow(/timed out/i);
        expect(placeholder.dataset.sbStyleState).toBe('error');

        const retried = loadStylesheetAsync('css/raw-panel.css?v=20261101a', { id: 'adopted-timeout', timeoutMs: 250 });
        const replacement = document.getElementById('adopted-timeout');
        expect(replacement).not.toBeNull();
        expect(replacement).not.toBe(placeholder);
        expect(placeholder.isConnected).toBe(false);
        const userCss = document.querySelector('link[href="css/user.css"]');
        expect(replacement.compareDocumentPosition(userCss) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        replacement.dispatchEvent(new Event('load'));
        await expect(retried).resolves.toBe(replacement);
    });

    test('keeps a sheet that arrives after the timeout instead of replacing it on the next call', async () => {
        const placeholder = byCase('raw');
        const stalled = loadStylesheetAsync('css/raw-panel.css?v=20261101a', { id: 'adopted-late', timeoutMs: 25 });
        await expect(stalled).rejects.toThrow(/timed out/i);
        expect(placeholder.dataset.sbStyleState).toBe('error');

        placeholder.dispatchEvent(new Event('load'));
        expect(placeholder.dataset.sbStyleState).toBe('loaded');

        await expect(loadStylesheetAsync('css/raw-panel.css?v=20261101a', { id: 'adopted-late', timeoutMs: 250 })).resolves.toBe(placeholder);
        expect(document.getElementById('adopted-late')).toBe(placeholder);
        expect(placeholder.isConnected).toBe(true);
    });

    test('rejects with the load error event and preserves head order on retry', async () => {
        const placeholder = byCase('preload');
        const firstAttempt = loadStylesheetAsync('css/preload-panel.css?v=20261101a', { id: 'adopted-retry', timeoutMs: 250 });
        const failure = new Event('error');
        placeholder.dispatchEvent(failure);
        await expect(firstAttempt).rejects.toBe(failure);

        const secondAttempt = loadStylesheetAsync('css/preload-panel.css?v=20261101a', { id: 'adopted-retry', timeoutMs: 250 });
        const replacement = document.getElementById('adopted-retry');
        const userCss = document.querySelector('link[href="css/user.css"]');
        expect(replacement.compareDocumentPosition(userCss) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        replacement.dispatchEvent(new Event('load'));
        await expect(secondAttempt).resolves.toBe(replacement);
    });

    test('preserves the hashed built-asset URL when retrying a failed rewritten deferred placeholder', async () => {
        const placeholder = byCase('rewritten');
        const firstAttempt = loadStylesheetAsync('css/rewritten-panel.css?v=20261101a', { id: 'adopted-rewritten-retry', timeoutMs: 250 });
        const failure = new Event('error');
        placeholder.dispatchEvent(failure);
        await expect(firstAttempt).rejects.toBe(failure);

        const secondAttempt = loadStylesheetAsync('css/rewritten-panel.css?v=20261101a', { id: 'adopted-rewritten-retry', timeoutMs: 250 });
        const replacement = document.getElementById('adopted-rewritten-retry');
        expect(replacement).not.toBeNull();
        expect(replacement.getAttribute('href')).toBe('/frontend-assets/css/rewritten-panel-3e82856c1985.css');
        expect(replacement.getAttribute('data-sb-source-href')).toBe('css/rewritten-panel.css');
        const userCss = document.querySelector('link[href="css/user.css"]');
        expect(replacement.compareDocumentPosition(userCss) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        replacement.dispatchEvent(new Event('load'));
        await expect(secondAttempt).resolves.toBe(replacement);
    });

    test('deduplicates concurrent calls on a newly created link through one in-flight promise and timeout', async () => {
        const first = loadStylesheetAsync('css/concurrent-fresh.css?v=20261209a', { id: 'fresh-concurrent', timeoutMs: 30 });
        const second = loadStylesheetAsync('css/concurrent-fresh.css?v=20261209a', { id: 'fresh-concurrent', timeoutMs: 5000 });

        const [firstResult, secondResult] = await Promise.allSettled([first, second]);
        expect(firstResult.status).toBe('rejected');
        expect(secondResult.status).toBe('rejected');
        expect(firstResult.reason).toBe(secondResult.reason);
        expect(firstResult.reason.message).toMatch(/timed out/i);
    });

    test('loadRetryableStyle keeps failed deferred placeholders in head so retries preserve cascade order and hashed URLs', async () => {
        const placeholder = byCase('rewritten');
        const firstAttempt = loadRetryableStyle(loadStylesheetAsync, {
            href: 'css/rewritten-panel.css?v=20261101a',
            id: 'retryable-rewritten',
        });
        const failure = new Event('error');
        placeholder.dispatchEvent(failure);
        await expect(firstAttempt).rejects.toBe(failure);

        expect(placeholder.isConnected).toBe(true);
        expect(placeholder.dataset.sbStyleState).toBe('error');

        const secondAttempt = loadRetryableStyle(loadStylesheetAsync, {
            href: 'css/rewritten-panel.css?v=20261101a',
            id: 'retryable-rewritten',
        });
        const replacement = document.getElementById('retryable-rewritten');
        expect(replacement).not.toBeNull();
        expect(replacement).not.toBe(placeholder);
        expect(replacement.getAttribute('href')).toBe('/frontend-assets/css/rewritten-panel-3e82856c1985.css');
        const userCss = document.querySelector('link[href="css/user.css"]');
        expect(replacement.compareDocumentPosition(userCss) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        replacement.dispatchEvent(new Event('load'));
        await expect(secondAttempt).resolves.toBeUndefined();
    });
});
