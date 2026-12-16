export const PROMPT_MANAGER_RENDER_SKIP_REASON = Object.freeze({
    NONE: 'none',
    NON_OPENAI_API: 'non-openai-api',
    MISSING_CHARACTER: 'missing-character',
    GENERATION_ACTIVE: 'generation-active',
});

export const PROMPT_MANAGER_RENDER_MODE = Object.freeze({
    DRY_RUN: 'dry-run',
    LIVE: 'live',
});

function normalizeString(value) {
    return String(value ?? '').trim();
}

/**
 * Resolves whether Prompt Manager should render now, wait, or skip.
 * @param {object} options Options.
 * @param {string} [options.mainApi=''] Active main API.
 * @param {string} [options.promptOrderStrategy='global'] Prompt order strategy.
 * @param {boolean} [options.hasActiveCharacter=false] Whether a character context is active.
 * @param {boolean} [options.afterTryGenerate=true] Whether render should run a dry generation first.
 * @param {boolean} [options.isSendPressed=false] Whether normal generation is active.
 * @param {boolean} [options.isGroupGenerating=false] Whether group generation is active.
 * @returns {{shouldRender: boolean, shouldWaitForGeneration: boolean, shouldRunDryGenerate: boolean, mode: string|null, skipReason: string}}
 */
export function resolvePromptManagerRenderState({
    mainApi = '',
    promptOrderStrategy = 'global',
    hasActiveCharacter = false,
    afterTryGenerate = true,
    isSendPressed = false,
    isGroupGenerating = false,
} = {}) {
    if (normalizeString(mainApi).toLowerCase() !== 'openai') {
        return {
            shouldRender: false,
            shouldWaitForGeneration: false,
            shouldRunDryGenerate: false,
            mode: null,
            skipReason: PROMPT_MANAGER_RENDER_SKIP_REASON.NON_OPENAI_API,
        };
    }

    if (promptOrderStrategy === 'character' && !hasActiveCharacter) {
        return {
            shouldRender: false,
            shouldWaitForGeneration: false,
            shouldRunDryGenerate: false,
            mode: null,
            skipReason: PROMPT_MANAGER_RENDER_SKIP_REASON.MISSING_CHARACTER,
        };
    }

    if (isSendPressed || isGroupGenerating) {
        return {
            shouldRender: false,
            shouldWaitForGeneration: true,
            shouldRunDryGenerate: false,
            mode: null,
            skipReason: PROMPT_MANAGER_RENDER_SKIP_REASON.GENERATION_ACTIVE,
        };
    }

    const shouldRunDryGenerate = Boolean(afterTryGenerate);

    return {
        shouldRender: true,
        shouldWaitForGeneration: false,
        shouldRunDryGenerate,
        mode: shouldRunDryGenerate
            ? PROMPT_MANAGER_RENDER_MODE.DRY_RUN
            : PROMPT_MANAGER_RENDER_MODE.LIVE,
        skipReason: PROMPT_MANAGER_RENDER_SKIP_REASON.NONE,
    };
}

/**
 * Resolves Prompt Manager scroll restoration policy after a render.
 * @param {object} options Options.
 * @param {unknown} [options.scrollPosition=null] Captured scroll position.
 * @returns {{shouldRestore: boolean, scrollPosition: number|null, shouldRestoreAfterAnimationFrame: boolean}}
 */
export function resolvePromptManagerScrollRestore({
    scrollPosition = null,
} = {}) {
    if (scrollPosition === undefined || scrollPosition === null) {
        return {
            shouldRestore: false,
            scrollPosition: null,
            shouldRestoreAfterAnimationFrame: false,
        };
    }

    const numericScrollPosition = Number(scrollPosition);
    const shouldRestore = Number.isFinite(numericScrollPosition);

    return {
        shouldRestore,
        scrollPosition: shouldRestore ? numericScrollPosition : null,
        shouldRestoreAfterAnimationFrame: shouldRestore,
    };
}

/**
 * Creates the compatibility-facing prompt manager lifecycle seam.
 * Runtime call sites should depend on this shape instead of individual helpers.
 * @returns {object}
 */
export function createPromptManagerLifecycle() {
    return {
        render: {
            mode: PROMPT_MANAGER_RENDER_MODE,
            skipReason: PROMPT_MANAGER_RENDER_SKIP_REASON,
            resolveState: resolvePromptManagerRenderState,
        },
        scroll: {
            resolveRestore: resolvePromptManagerScrollRestore,
        },
    };
}

/**
 * Flattens a rendered prompt message or message collection into message-like items.
 *
 * @param {object|null|undefined} item Rendered message or message collection.
 * @returns {object[]} Rendered message-like items.
 */
function flattenRenderedMessages(item) {
    if (!item) {
        return [];
    }

    if (typeof item.flatten === 'function') {
        return item.flatten();
    }

    if (typeof item.getCollection === 'function') {
        return item.getCollection().flatMap(flattenRenderedMessages);
    }

    return [item];
}

/**
 * Gets the latest rendered content for a marker prompt from a chat completion message tree.
 * Marker prompt definitions usually have empty content; the resolved runtime content lives in
 * the generated MessageCollection keyed by marker identifier.
 *
 * @param {string} identifier Prompt identifier, e.g. worldInfoBefore.
 * @param {object|null|undefined} messages Root message collection.
 * @returns {{ role: string, content: string }} Rendered marker role and content.
 */
export function getRenderedMarkerPrompt(identifier, messages) {
    const renderedItem = messages?.getItemByIdentifier?.(identifier);
    const renderedMessages = flattenRenderedMessages(renderedItem)
        .filter(message => typeof message?.content === 'string' && message.content.length > 0);

    return {
        role: renderedMessages[0]?.role || 'system',
        content: renderedMessages.map(message => message.content).join('\n\n'),
    };
}

/**
 * Reorders rendered prompts while keeping omitted entries with their preceding row.
 * @template {{ identifier: string }} T
 * @param {T[]} promptOrder Complete persisted order.
 * @param {string[]} reorderedIdentifiers Identifiers in the new rendered order.
 * @returns {T[]} Complete order, including collapsed marker children.
 */
export function reorderPromptOrder(promptOrder, reorderedIdentifiers) {
    const renderedIdentifiers = new Set(reorderedIdentifiers);
    const orderIdentifiers = new Set(promptOrder.map(entry => entry.identifier));
    if (orderIdentifiers.size !== promptOrder.length
        || renderedIdentifiers.size !== reorderedIdentifiers.length
        || reorderedIdentifiers.some(identifier => !orderIdentifiers.has(identifier))) {
        return [...promptOrder];
    }
    const blocks = new Map();
    const leadingEntries = [];
    let currentBlock = leadingEntries;

    // SillyBunny: collapsed children have no DOM rows, but must move with their marker.
    for (const entry of promptOrder) {
        if (renderedIdentifiers.has(entry.identifier)) {
            currentBlock = [];
            blocks.set(entry.identifier, currentBlock);
        }
        currentBlock.push(entry);
    }

    const reordered = [...leadingEntries];
    for (const identifier of reorderedIdentifiers) {
        const block = blocks.get(identifier);
        if (block) {
            reordered.push(...block);
        }
    }
    return reordered;
}

const PROMPT_INLINE_SET_VARIABLE_REGEX = /{{\s*(setvar|setglobalvar)\s*::\s*([^:}]+?)\s*::|{{\s*(setvar|setglobalvar)\s+([^\s}]+)/gi;
const PROMPT_SCOPED_SET_VARIABLE_REGEX = /{{\s*#?\s*(setvar|setglobalvar)\s*::\s*([^:}]+?)\s*}}/gi;

function normalizePromptVariableName(name) {
    return String(name ?? '').trim();
}

function getVariableScopeName(macroName) {
    return String(macroName ?? '').toLowerCase().includes('global') ? 'global' : 'local';
}

function addPromptVariableName(names, macroName, name) {
    const variableName = normalizePromptVariableName(name);

    if (!variableName) {
        return;
    }

    names[getVariableScopeName(macroName)].add(variableName);
}

/**
 * Extracts variable names written by setvar/setglobalvar macros in prompt content.
 * @param {string} content Prompt content
 * @returns {{ local: string[], global: string[] }} Local and global variable names
 */
export function collectPromptSetVariableNames(content) {
    const names = {
        local: new Set(),
        global: new Set(),
    };

    if (typeof content !== 'string') {
        return { local: [], global: [] };
    }

    for (const match of content.matchAll(PROMPT_INLINE_SET_VARIABLE_REGEX)) {
        const macroName = match[1] ?? match[3];
        const name = match[2] ?? match[4];

        addPromptVariableName(names, macroName, name);
    }

    for (const match of content.matchAll(PROMPT_SCOPED_SET_VARIABLE_REGEX)) {
        addPromptVariableName(names, match[1], match[2]);
    }

    return {
        local: [...names.local],
        global: [...names.global],
    };
}

/**
 * Deletes local and global variables written by a disabled prompt so stale toggle values do not persist.
 * @param {string} content Prompt content.
 * @param {{ deleteLocalVariable: (name: string) => void, deleteGlobalVariable: (name: string) => void }} deleters
 */
export function clearPromptSetVariables(content, { deleteLocalVariable, deleteGlobalVariable }) {
    const { local, global } = collectPromptSetVariableNames(content);

    for (const name of local) {
        deleteLocalVariable(name);
    }

    for (const name of global) {
        deleteGlobalVariable(name);
    }
}
