/**
 * @typedef {(textArray: string[]) => boolean} ChatMatchFunction
 */

// getChatInfo reads this key to scan each message once instead of rescanning matchBuffer on every line.
export const INCREMENTAL_MATCHER_SYMBOL = Symbol('createIncrementalChatMatcher');

/**
 * Builds an O(M×F) fragment matcher for `/api/chats/search` using a `Set` of remaining unmatched fragments.
 * Remains callable as a standard `ChatMatchFunction` `(textArray: string[]) => boolean` for `file_id` checks.
 * @param {string[]} fragments Lowercased non-empty query fragments
 * @returns {ChatMatchFunction}
 */
export function createFragmentSearchMatcher(fragments) {
    const uniqueFragments = [...new Set(fragments)];
    const matcher = (textArray) => {
        if (uniqueFragments.length === 0) {
            return true;
        }
        const remaining = new Set(uniqueFragments);
        for (const text of textArray) {
            const lower = String(text ?? '').toLowerCase();
            for (const fragment of remaining) {
                if (lower.includes(fragment)) {
                    remaining.delete(fragment);
                    if (remaining.size === 0) {
                        return true;
                    }
                }
            }
        }
        return false;
    };
    matcher[INCREMENTAL_MATCHER_SYMBOL] = () => {
        const remaining = new Set(uniqueFragments);
        return (messageText) => {
            if (remaining.size === 0) {
                return true;
            }
            const lower = String(messageText ?? '').toLowerCase();
            for (const fragment of remaining) {
                if (lower.includes(fragment)) {
                    remaining.delete(fragment);
                    if (remaining.size === 0) {
                        return true;
                    }
                }
            }
            return false;
        };
    };
    return matcher;
}
