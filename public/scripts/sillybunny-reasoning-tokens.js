function positiveCount(value) {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? count : 0;
}

function makeCountElement(count) {
    const element = document.createElement('span');
    element.className = 'sb-reasoning-token-count';
    element.setAttribute('role', 'img');
    element.setAttribute('aria-label', `${count} Thought Tokens`);

    const visibleCount = document.createElement('span');
    visibleCount.className = 'sb-reasoning-token-count__visible';
    visibleCount.setAttribute('aria-hidden', 'true');
    visibleCount.textContent = `${count}t`;
    element.append(visibleCount);
    return element;
}

function updateCount(element, count) {
    element.setAttribute('aria-label', `${count} Thought Tokens`);
    const visibleCount = element.querySelector('.sb-reasoning-token-count__visible');
    if (visibleCount) {
        visibleCount.textContent = `${count}t`;
    }
}

function hasVisibleReasoning(messageElement, details) {
    if (!details || messageElement.dataset.reasoningState === 'hidden') {
        const chat = messageElement.closest('#chat');
        return details?.dataset.hasContent === 'true' && chat?.dataset.showHiddenReasoning === 'true';
    }

    return details.dataset.hasContent === 'true'
        || messageElement.dataset.reasoningState === 'thinking';
}

function getPersistedReasoningCount(message) {
    const swipe = typeof message?.swipe_id === 'number' && Array.isArray(message?.swipe_info)
        ? message.swipe_info[message.swipe_id]
        : null;
    if (swipe?.extra && Object.hasOwn(swipe.extra, 'reasoning_tokens')) {
        return swipe.extra.reasoning_tokens;
    }
    return message?.extra?.reasoning_tokens;
}

export function updateReasoningTokenDisplay(messageElement, message, liveCount = 0) {
    if (!(messageElement instanceof HTMLElement)) {
        return;
    }

    const count = Math.max(positiveCount(getPersistedReasoningCount(message)), positiveCount(liveCount));
    const details = messageElement.querySelector('.mes_reasoning_details');
    const header = details?.querySelector('.mes_reasoning_header');
    const arrow = header?.querySelector('.mes_reasoning_arrow');
    const showInHeader = count > 0 && hasVisibleReasoning(messageElement, details) && header && arrow;
    let metadata = messageElement.querySelector('.mesAvatarWrapper > .sb-reasoning-token-count');
    let headerCount = header?.querySelector('.sb-reasoning-header-count');

    if (showInHeader) {
        if (!headerCount) {
            headerCount = makeCountElement(count);
            headerCount.classList.add('sb-reasoning-header-count');
            arrow.before(headerCount);
        } else {
            updateCount(headerCount, count);
        }
        metadata?.remove();
        return;
    }

    headerCount?.remove();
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
