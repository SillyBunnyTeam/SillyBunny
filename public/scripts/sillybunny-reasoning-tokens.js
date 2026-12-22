function positiveCount(value) {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? count : 0;
}

function setCountName(element, count) {
    const name = `${count} Thought Tokens`;
    element.setAttribute('aria-label', name);
    element.title = name;
}

function makeCountElement(count) {
    const element = document.createElement('span');
    element.className = 'sb-reasoning-token-count';
    element.setAttribute('role', 'img');
    setCountName(element, count);

    const visibleCount = document.createElement('span');
    visibleCount.className = 'sb-reasoning-token-count__visible';
    visibleCount.setAttribute('aria-hidden', 'true');
    visibleCount.textContent = `${count}t`;
    element.append(visibleCount);
    return element;
}

function updateCount(element, count) {
    setCountName(element, count);
    const visibleCount = element.querySelector('.sb-reasoning-token-count__visible');
    if (visibleCount) {
        visibleCount.textContent = `${count}t`;
    }
}

export function updateReasoningTokenDisplay(messageElement, message, liveCount = 0) {
    if (!(messageElement instanceof HTMLElement)) {
        return;
    }

    const count = Math.max(positiveCount(message?.extra?.reasoning_tokens), positiveCount(liveCount));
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
