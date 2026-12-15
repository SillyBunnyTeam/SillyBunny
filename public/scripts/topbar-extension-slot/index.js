export const TOPBAR_EXTENSION_SLOT_ID = 'sb-topbar-extension-slot';

export const TOPBAR_ADOPTION_ATTRIBUTE = 'data-sb-topbar-adopt';

export const TOPBAR_ADOPTED_MARKER_ATTRIBUTE = 'data-sb-topbar-adopted';

/**
 * The nine upstream drawers that live in #top-settings-holder. SillyBunny relocates or
 * ghost-hides each of them, so they must never be treated as third-party markup. The same
 * nine ids are enumerated in the hide/inert rules in sillybunny-tabs.css; keep both in sync.
 */
export const TOPBAR_NATIVE_DRAWER_IDS = Object.freeze([
    'ai-config-button',
    'sys-settings-button',
    'advanced-formatting-button',
    'WI-SP-button',
    'user-settings-button',
    'backgrounds-button',
    'extensions-settings-button',
    'persona-management-button',
    'rightNavHolder',
]);

/** Tags that are never buttons, so adopting them into the bar would only break layout. */
const TOPBAR_ADOPTION_EXCLUDED_TAGS = Object.freeze([
    'SCRIPT',
    'STYLE',
    'TEMPLATE',
    'LINK',
    'META',
    'DIALOG',
]);

/**
 * Panels an extension parked in the top strip rather than a control. These are positioned
 * against the strip and would be mangled by the slot's flex layout.
 */
const TOPBAR_ADOPTION_EXCLUDED_CLASSES = Object.freeze([
    'drawer-content',
    'popup',
    'popup-holder',
]);

export const TOPBAR_ADOPTION_SKIP_REASON = Object.freeze({
    NOT_ELEMENT: 'not-element',
    NATIVE_DRAWER: 'native-drawer',
    SILLYBUNNY_OWNED: 'sillybunny-owned',
    OPTED_OUT: 'opted-out',
    EXCLUDED_TAG: 'excluded-tag',
    EXCLUDED_CLASS: 'excluded-class',
});

function normalizeClassNames(classNames) {
    if (Array.isArray(classNames)) {
        return classNames.map(name => String(name));
    }

    return String(classNames || '').split(/\s+/).filter(Boolean);
}

/**
 * Checks whether an element id belongs to one of the upstream top-bar drawers.
 * @param {unknown} id Element id.
 * @returns {boolean} True when the id is a native drawer.
 */
export function isNativeTopbarDrawerId(id) {
    return TOPBAR_NATIVE_DRAWER_IDS.includes(String(id || ''));
}

/**
 * Decides whether a node found in #top-bar or #top-settings-holder should be adopted into
 * the SillyBunny top bar's extension slot.
 * @param {object} descriptor Descriptor produced by describeTopbarNode().
 * @param {boolean} [descriptor.isElement=false] Whether the node is an Element.
 * @param {string} [descriptor.id=''] Element id.
 * @param {string} [descriptor.tagName=''] Uppercase tag name.
 * @param {string|string[]} [descriptor.classNames=[]] Class list.
 * @param {string|null} [descriptor.adoptAttribute=null] Value of data-sb-topbar-adopt.
 * @param {boolean} [descriptor.isSillyBunnyOwned=false] Whether SillyBunny created the node.
 * @returns {{shouldAdopt: boolean, reason: string}} Verdict and, when skipped, why.
 */
export function resolveTopbarNodeAdoption({
    isElement = false,
    id = '',
    tagName = '',
    classNames = [],
    adoptAttribute = null,
    isSillyBunnyOwned = false,
} = {}) {
    if (!isElement) {
        return { shouldAdopt: false, reason: TOPBAR_ADOPTION_SKIP_REASON.NOT_ELEMENT };
    }

    const normalizedAdoptAttribute = adoptAttribute === null || adoptAttribute === undefined
        ? null
        : String(adoptAttribute).trim().toLowerCase();

    if (normalizedAdoptAttribute === 'false') {
        return { shouldAdopt: false, reason: TOPBAR_ADOPTION_SKIP_REASON.OPTED_OUT };
    }

    if (isNativeTopbarDrawerId(id)) {
        return { shouldAdopt: false, reason: TOPBAR_ADOPTION_SKIP_REASON.NATIVE_DRAWER };
    }

    if (isSillyBunnyOwned) {
        return { shouldAdopt: false, reason: TOPBAR_ADOPTION_SKIP_REASON.SILLYBUNNY_OWNED };
    }

    // An explicit opt-in overrides only the heuristic exclusions below; an extension cannot
    // claim a native drawer or one of our own elements.
    if (normalizedAdoptAttribute === 'true') {
        return { shouldAdopt: true, reason: '' };
    }

    if (TOPBAR_ADOPTION_EXCLUDED_TAGS.includes(String(tagName || '').toUpperCase())) {
        return { shouldAdopt: false, reason: TOPBAR_ADOPTION_SKIP_REASON.EXCLUDED_TAG };
    }

    const names = normalizeClassNames(classNames);

    if (names.some(name => TOPBAR_ADOPTION_EXCLUDED_CLASSES.includes(name))) {
        return { shouldAdopt: false, reason: TOPBAR_ADOPTION_SKIP_REASON.EXCLUDED_CLASS };
    }

    return { shouldAdopt: true, reason: '' };
}

/**
 * Builds the adoption plan for one pass. Nodes already parented by the slot are omitted, which
 * is what makes repeated passes terminate instead of re-appending their own work forever.
 * @param {object} options Options.
 * @param {Array<object>} [options.nodes=[]] Descriptors, each carrying a stable `key`.
 * @param {Iterable<string>} [options.slotChildKeys=[]] Keys already parented by the slot.
 * @returns {{adoptKeys: string[], skipped: Array<{key: string, reason: string}>}} Plan.
 */
export function resolveTopbarAdoptionPlan({ nodes = [], slotChildKeys = [] } = {}) {
    const presentKeys = new Set(Array.from(slotChildKeys, key => String(key)));
    const adoptKeys = [];
    const skipped = [];

    for (const node of nodes) {
        const key = String(node?.key ?? '');
        const verdict = resolveTopbarNodeAdoption(node);

        if (!verdict.shouldAdopt) {
            skipped.push({ key, reason: verdict.reason });
            continue;
        }

        if (presentKeys.has(key)) {
            continue;
        }

        presentKeys.add(key);
        adoptKeys.push(key);
    }

    return { adoptKeys, skipped };
}

/**
 * Plans the mirror of extension badges from the ghosted native Characters icon onto the visible
 * proxy button. Extensions append their badge unconditionally on every setup pass, so older
 * copies with the same signature are dropped rather than stacking.
 * @param {object} options Options.
 * @param {Array<object>} [options.iconBadges=[]] Descriptors of children of #rightNavDrawerIcon.
 * @param {Array<object>} [options.hostBadges=[]] Descriptors of already mirrored badges.
 * @returns {{moveKeys: string[], removeKeys: string[]}} Keys to move and stale keys to drop.
 */
export function resolveCharacterBadgeMirrorPlan({ iconBadges = [], hostBadges = [] } = {}) {
    const adoptable = iconBadges.filter(badge => resolveTopbarNodeAdoption(badge).shouldAdopt);
    const adoptableKeys = new Set(adoptable.map(badge => String(badge?.key ?? '')));
    const winnerBySignature = new Map();
    const removeKeys = [];

    // Host badges first, then the ones on the native icon, so a freshly appended badge always
    // wins over whatever is already mirrored. Only the winner is moved: an earlier duplicate
    // appearing in the same batch must not end up in both lists, or the executor would remove
    // it and then immediately re-append it.
    for (const badge of [...hostBadges, ...adoptable]) {
        const signature = String(badge?.signature ?? '');
        const key = String(badge?.key ?? '');
        const previous = winnerBySignature.get(signature);

        if (previous !== undefined) {
            removeKeys.push(previous);
        }

        winnerBySignature.set(signature, key);
    }

    const moveKeys = Array.from(winnerBySignature.values()).filter(key => adoptableKeys.has(key));

    return { moveKeys, removeKeys };
}

export function createTopbarExtensionAdoptionController({
    getSlot,
    getTopSettingsHolder,
    getNativeCharacterDrawerIcon,
    isSillyBunnyOwnedElement,
    onAdopted,
}) {
    const state = {
        syncFrame: 0,
        adopting: false,
        observer: null,
    };

    function describeTopbarNode(node, index) {
        const isElement = node instanceof Element;

        return {
            node,
            key: isElement && node.id ? `id:${node.id}` : `index:${index}`,
            isElement,
            id: isElement ? node.id : '',
            tagName: isElement ? node.tagName : '',
            classNames: isElement ? Array.from(node.classList) : [],
            adoptAttribute: isElement ? node.getAttribute(TOPBAR_ADOPTION_ATTRIBUTE) : null,
            isSillyBunnyOwned: isSillyBunnyOwnedElement(node),
        };
    }

    function describeCharacterBadge(node, index) {
        const descriptor = describeTopbarNode(node, index);

        return {
            ...descriptor,
            key: `badge:${index}`,
            signature: `${descriptor.tagName}:${descriptor.classNames.join(' ')}`,
        };
    }

    /**
     * Mirrors extension badges from the ghosted native Characters icon onto the visible proxy
     * button. The badges are moved rather than copied because extensions flip visibility through
     * a global querySelector that reaches only the first copy.
     */
    function syncCharacterToggleBadges() {
        const drawerIcon = getNativeCharacterDrawerIcon();
        const proxyButton = document.getElementById('sb-character-toggle');

        if (!(drawerIcon instanceof HTMLElement) || !(proxyButton instanceof HTMLElement)) {
            return;
        }

        const iconNodes = Array.from(drawerIcon.children);
        const hostNodes = Array.from(proxyButton.querySelectorAll(`:scope > [${TOPBAR_ADOPTED_MARKER_ATTRIBUTE}='true']`));
        const iconBadges = iconNodes.map((node, index) => describeCharacterBadge(node, index));
        const hostBadges = hostNodes.map((node, index) => describeCharacterBadge(node, `host-${index}`));
        const plan = resolveCharacterBadgeMirrorPlan({ iconBadges, hostBadges });
        const byKey = new Map([...iconBadges, ...hostBadges].map(badge => [badge.key, badge.node]));

        for (const key of plan.removeKeys) {
            byKey.get(key)?.remove();
        }

        for (const key of plan.moveKeys) {
            const badge = byKey.get(key);

            if (badge instanceof HTMLElement) {
                badge.setAttribute(TOPBAR_ADOPTED_MARKER_ATTRIBUTE, 'true');
                proxyButton.appendChild(badge);
            }
        }

        proxyButton.classList.toggle(
            'sb-has-adopted-badge',
            proxyButton.querySelector(`:scope > [${TOPBAR_ADOPTED_MARKER_ATTRIBUTE}='true']`) !== null,
        );
    }

    function syncTopbarExtensionSlotEmptyState() {
        const slot = getSlot();

        if (!slot) {
            return;
        }

        slot.dataset.sbTopbarSlotEmpty = String(slot.children.length === 0);
    }

    /**
     * Moves third-party top-bar controls into the shell's own bar so bare upstream `.drawer`
     * rules in `#top-settings-holder` cannot stretch across the strip and swallow clicks.
     */
    function adopt(extraNodes = []) {
        const slot = getSlot();

        if (!slot || state.adopting) {
            return;
        }

        state.adopting = true;

        try {
            const candidates = [...extraNodes];

            for (const source of [getTopSettingsHolder(), document.getElementById('top-bar')]) {
                if (source instanceof HTMLElement) {
                    candidates.push(...source.children);
                }
            }

            const descriptors = candidates.map((node, index) => describeTopbarNode(node, index));
            // Only id-bearing slot children can be matched by key; id-less descriptors fall back to a
            // per-pass index, which would collide across the two lists. Those are covered by the
            // parentElement check instead.
            const slotChildKeys = Array.from(slot.children)
                .filter(node => node instanceof Element && node.id)
                .map(node => `id:${node.id}`);
            const plan = resolveTopbarAdoptionPlan({ nodes: descriptors, slotChildKeys });
            const byKey = new Map(descriptors.map(descriptor => [descriptor.key, descriptor.node]));

            for (const key of plan.adoptKeys) {
                const node = byKey.get(key);

                // The parent check, not an "already in place" helper, is what terminates repeated
                // passes: appendChild on a node the slot already holds still mutates childList.
                if (node instanceof HTMLElement && node.parentElement !== slot) {
                    slot.appendChild(node);
                }
            }

            syncCharacterToggleBadges();
            syncTopbarExtensionSlotEmptyState();
        } finally {
            state.adopting = false;
            // Drop the records our own moves just produced before they reach the callback.
            state.observer?.takeRecords();
        }

        onAdopted?.();
    }

    function queue() {
        if (state.syncFrame) {
            return;
        }

        state.syncFrame = window.requestAnimationFrame(() => {
            state.syncFrame = 0;
            adopt();
        });
    }

    function bind() {
        if (!getSlot()) {
            return;
        }

        if (!(state.observer instanceof MutationObserver)) {
            state.observer = new MutationObserver(() => queue());
        }

        const observer = state.observer;
        observer.disconnect();

        // childList only: extensions inject direct children, and subtree on #top-bar would fire on
        // every chatbar and search re-render inside #sb-topbar-stack.
        for (const target of [getTopSettingsHolder(), document.getElementById('top-bar'), getNativeCharacterDrawerIcon()]) {
            if (target instanceof HTMLElement) {
                observer.observe(target, { childList: true });
            }
        }

        queue();
    }

    function dispose() {
        if (state.syncFrame && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(state.syncFrame);
        }
        state.syncFrame = 0;
        state.observer?.disconnect();
        state.observer = null;
    }

    return {
        adopt,
        queue,
        bind,
        dispose,
    };
}
