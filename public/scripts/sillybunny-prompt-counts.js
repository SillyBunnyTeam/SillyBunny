// Keep enough cached prompt counts for large presets while bounding retained key bytes.
const CONTENT_COUNTS_MAX_ENTRIES = 2048;
const CONTENT_COUNTS_MAX_BYTES = 512 * 1024;
const CONTENT_COUNT_INLINE_KEY_MAX = 128;

function hashPromptContent(text, seed) {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// Keep map keys compact so editing large prompt bodies does not retain full draft text in memory.
function contentCacheKey(content) {
    if (content.length <= CONTENT_COUNT_INLINE_KEY_MAX) {
        return `=${content}`;
    }
    return `#${content.length}:${hashPromptContent(content, 0).toString(36)}:${hashPromptContent(content, 0x9e3779b9).toString(36)}`;
}

export function createPromptCounts({ count, currentTokenizer }) {
    const contentCounts = new Map();
    let contentCountsBytes = 0;
    const contentRequests = new Map();

    function getCachedContentCount(content) {
        if (typeof content !== 'string') return undefined;
        const key = contentCacheKey(content);
        const entry = contentCounts.get(key);
        if (!entry) return undefined;
        contentCounts.delete(key);
        contentCounts.set(key, entry);
        return entry.count;
    }

    function hasCachedContentCount(content) {
        return typeof content === 'string' && contentCounts.has(contentCacheKey(content));
    }

    function setCachedContentCount(key, count) {
        const existing = contentCounts.get(key);
        if (existing) {
            contentCountsBytes = Math.max(0, contentCountsBytes - existing.bytes);
            contentCounts.delete(key);
        }
        const entryBytes = key.length * 2 + 64;
        if (entryBytes > CONTENT_COUNTS_MAX_BYTES) return;
        while (
            contentCounts.size > 0
            && (
                contentCounts.size >= CONTENT_COUNTS_MAX_ENTRIES
                || contentCountsBytes + entryBytes > CONTENT_COUNTS_MAX_BYTES
            )
        ) {
            const oldestKey = contentCounts.keys().next().value;
            const oldest = contentCounts.get(oldestKey);
            contentCounts.delete(oldestKey);
            if (oldest) contentCountsBytes = Math.max(0, contentCountsBytes - oldest.bytes);
        }
        contentCounts.set(key, { count, bytes: entryBytes });
        contentCountsBytes += entryBytes;
    }

    function clearContentCountCache() {
        contentCounts.clear();
        contentCountsBytes = 0;
        contentRequests.clear();
    }

    function countContent(content) {
        const cached = getCachedContentCount(content);
        if (cached !== undefined) return Promise.resolve(cached);
        const key = contentCacheKey(content);
        if (contentRequests.has(key)) return contentRequests.get(key);
        const expectedTokenizer = currentTokenizer();
        const request = count(content);
        const pending = request.then(count => {
            if (currentTokenizer() === expectedTokenizer) {
                setCachedContentCount(key, count);
            }
            return count;
        }).finally(() => {
            if (contentRequests.get(key) === pending) contentRequests.delete(key);
        });
        contentRequests.set(key, pending);
        return pending;
    }

    return { getCachedContentCount, hasCachedContentCount, clearContentCountCache, countContent };
}
