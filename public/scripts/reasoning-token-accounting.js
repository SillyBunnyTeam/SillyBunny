export function getPositiveTokenCount(value) {
    const tokenCount = Number(value);
    return Number.isFinite(tokenCount) && tokenCount > 0 ? tokenCount : 0;
}

export function formatTokenCounterText(value) {
    const tokenCount = getPositiveTokenCount(value);
    return tokenCount > 0 ? `${tokenCount}t` : '';
}

function getActiveSwipeExtra(message) {
    if (typeof message?.swipe_id !== 'number' || !Array.isArray(message?.swipe_info)) {
        return null;
    }

    const swipeInfo = message.swipe_info[message.swipe_id];
    if (!swipeInfo || typeof swipeInfo !== 'object') {
        return null;
    }

    if (!swipeInfo.extra || typeof swipeInfo.extra !== 'object') {
        swipeInfo.extra = {};
    }

    return swipeInfo.extra;
}

/**
 * Stores output and reasoning token counts separately for message metadata.
 * @param {object} message Message to update.
 * @param {object} options Token accounting options.
 * @param {(text: string) => Promise<number>} options.countTokens Token counter to use when a count must be refreshed.
 * @param {string} [options.reasoning] Reasoning text to count separately.
 * @param {number} [options.reasoningTokens] Provider-reported reasoning token count, if available.
 * @param {boolean} [options.countOutput=true] Whether to refresh the visible output token count.
 * @param {boolean} [options.countReasoning=options.countOutput] Whether to count reasoning text locally.
 * @returns {Promise<{outputTokens: number, reasoningTokens: number}>}
 */
export async function updateReasoningTokenAccounting(
    message,
    {
        countTokens,
        reasoning = message?.extra?.reasoning ?? '',
        reasoningTokens = message?.extra?.reasoning_tokens ?? 0,
        countOutput = true,
        countReasoning = countOutput,
    },
) {
    if (!message || typeof message !== 'object') {
        return { outputTokens: 0, reasoningTokens: 0 };
    }

    if (typeof countTokens !== 'function') {
        throw new TypeError('countTokens must be a function');
    }

    if (!message.extra || typeof message.extra !== 'object') {
        message.extra = {};
    }

    let outputTokens = getPositiveTokenCount(message.extra.token_count);
    if (countOutput) {
        outputTokens = await countTokens(message.mes ?? '');
        message.extra.token_count = outputTokens;
    }

    const providerReasoningTokens = getPositiveTokenCount(reasoningTokens);
    let countedReasoningTokens = providerReasoningTokens;
    const reasoningText = String(reasoning ?? '');
    if (reasoningText && countReasoning) {
        const localReasoningTokens = getPositiveTokenCount(await countTokens(reasoningText));
        countedReasoningTokens = Math.max(providerReasoningTokens, localReasoningTokens);
    }

    message.extra.reasoning_tokens = countedReasoningTokens;

    const activeSwipeExtra = getActiveSwipeExtra(message);
    if (activeSwipeExtra) {
        activeSwipeExtra.token_count = outputTokens;
        activeSwipeExtra.reasoning_tokens = countedReasoningTokens;
    }

    return { outputTokens, reasoningTokens: countedReasoningTokens };
}

const SIX_DIGIT_COUNT = 100000;

function describeCount(element, count) {
    const name = `${count} Thought Tokens`;
    element.setAttribute('aria-label', name);
    element.title = name;
    element.classList.toggle('sb-reasoning-token-count--long', count >= SIX_DIGIT_COUNT);
}

function makeCountElement(count) {
    const element = document.createElement('span');
    element.className = 'sb-reasoning-token-count';
    element.setAttribute('role', 'img');
    describeCount(element, count);

    const visibleCount = document.createElement('span');
    visibleCount.className = 'sb-reasoning-token-count__visible';
    visibleCount.setAttribute('aria-hidden', 'true');
    visibleCount.textContent = `${count}t`;
    element.append(visibleCount);
    return element;
}

function updateCount(element, count) {
    describeCount(element, count);
    const visibleCount = element.querySelector('.sb-reasoning-token-count__visible');
    if (visibleCount) {
        visibleCount.textContent = `${count}t`;
    }
}

export function updateReasoningTokenDisplay(messageElement, message, liveCount = 0) {
    if (!(messageElement instanceof HTMLElement)) {
        return;
    }

    const count = Math.max(getPositiveTokenCount(message?.extra?.reasoning_tokens), getPositiveTokenCount(liveCount));
    let metadata = messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count');
    if (count <= 0) {
        metadata?.remove();
        return;
    }

    if (!metadata) {
        metadata = makeCountElement(count);
        metadata.insertAdjacentHTML('afterbegin', '<i class="fa-solid fa-brain" aria-hidden="true"></i>');
        const tokenCounter = messageElement.querySelector('.tokenCounterDisplay');
        tokenCounter?.after(metadata);
    } else {
        updateCount(metadata, count);
    }
}
