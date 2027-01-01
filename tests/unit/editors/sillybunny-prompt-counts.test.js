import { describe, expect, jest, test } from '@jest/globals';
import { createPromptCounts } from '../../../public/scripts/sillybunny-prompt-counts.js';

describe('prompt content counts', () => {
    test('prompt content count cache evicts oldest entries past its byte budget while keeping newest', async () => {
        const total = 1660;
        const pad = 'x'.repeat(120);
        const bodyAt = index => `${String(index).padStart(6, '0')}-${pad}`;
        const countTokens = jest.fn(async () => 12);
        const { countContent } = createPromptCounts({ count: countTokens, currentTokenizer: () => 'test-tokenizer' });

        for (let i = 0; i < total; i++) {
            await countContent(bodyAt(i));
        }

        countTokens.mockClear();
        await countContent(bodyAt(total - 1));
        expect(countTokens).not.toHaveBeenCalled();

        await countContent(bodyAt(0));
        expect(countTokens).toHaveBeenCalledTimes(1);
    });

    test('prompt content count cache evicts oldest entries past its entry cap while the byte budget has room', async () => {
        // Short bodies keep the byte total of the cache far under its budget, so only the entry cap can evict.
        const total = 2100;
        const bodyAt = index => `body-${String(index).padStart(6, '0')}`;
        const countTokens = jest.fn(async () => 12);
        const { countContent } = createPromptCounts({ count: countTokens, currentTokenizer: () => 'test-tokenizer' });

        for (let i = 0; i < total; i++) {
            await countContent(bodyAt(i));
        }

        countTokens.mockClear();
        await countContent(bodyAt(total - 1));
        await countContent(bodyAt(total - 1000));
        expect(countTokens).not.toHaveBeenCalled();

        await countContent(bodyAt(0));
        expect(countTokens).toHaveBeenCalledTimes(1);
    });

    test('identical content shares one pending request and then reuses its count', async () => {
        const count = jest.fn(async () => 0);
        const cache = createPromptCounts({ count, currentTokenizer: () => 'test-tokenizer' });
        const pending = cache.countContent('body');
        expect(cache.countContent('body')).toBe(pending);
        expect(cache.hasCachedContentCount('body')).toBe(false);
        expect(await pending).toBe(0);
        expect(cache.getCachedContentCount('body')).toBe(0);
        expect(await cache.countContent('body')).toBe(0);
        expect(count).toHaveBeenCalledTimes(1);
    });

    test.each([false, true])('a result from a different tokenizer is not cached (clear: %s)', async clear => {
        let tokenizer = 'first';
        const cache = createPromptCounts({ count: async () => 12, currentTokenizer: () => tokenizer });
        const pending = cache.countContent('body');
        tokenizer = 'second';
        if (clear) cache.clearContentCountCache();

        expect(await pending).toBe(12);
        expect(cache.hasCachedContentCount('body')).toBe(false);
    });

    test('clearing drops stored counts but a pending count for the same tokenizer can still be stored', async () => {
        const cache = createPromptCounts({ count: async () => 12, currentTokenizer: () => '' });
        await cache.countContent('cached');
        const pending = cache.countContent('body');
        cache.clearContentCountCache();
        expect(cache.hasCachedContentCount('cached')).toBe(false);
        await pending;
        expect(cache.getCachedContentCount('body')).toBe(12);
    });

    test('clearing lets a new request start and the old tokenizer result does not remove it', async () => {
        let tokenizer = 'first';
        const { promise, resolve } = Promise.withResolvers();
        const count = jest.fn().mockResolvedValueOnce(12).mockReturnValueOnce(promise);
        const cache = createPromptCounts({ count, currentTokenizer: () => tokenizer });
        const pending = cache.countContent('body');
        tokenizer = 'second';
        cache.clearContentCountCache();
        const replacement = cache.countContent('body');
        expect(replacement).not.toBe(pending);
        await pending;
        expect(cache.countContent('body')).toBe(replacement);
        resolve(24);
        expect(await replacement).toBe(24);
        expect(cache.getCachedContentCount('body')).toBe(24);
    });

    test('a failed count is not cached and the next request retries it', async () => {
        const error = new Error('count failed');
        const count = jest.fn(async () => 12).mockRejectedValueOnce(error);
        const cache = createPromptCounts({ count, currentTokenizer: () => 'test-tokenizer' });
        await expect(cache.countContent('body')).rejects.toBe(error);
        expect(cache.hasCachedContentCount('body')).toBe(false);
        expect(await cache.countContent('body')).toBe(12);
        expect(count).toHaveBeenCalledTimes(2);
    });
});
