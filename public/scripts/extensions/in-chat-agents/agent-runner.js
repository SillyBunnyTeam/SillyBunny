import {
    chat,
    chat_metadata,
    ensureSwipes,
    extension_prompt_roles,
    extension_prompt_types,
    extension_prompts,
    setExtensionPrompt,
    setAgentGenerationContextProvider,
    substituteParams,
    substituteParamsExtended,
    generateQuietPrompt,
    getCurrentChatId,
    isReplyKeptByReload,
    itemizedPrompts,
    normalizeContentText,
    saveChatDebounced,
    stopGeneration,
    streamingProcessor,
    syncMesToSwipe,
    updateMessageTokenAccounting,
} from '../../../script.js';
import { getContext } from '../../extensions.js';
import { eventSource, event_types } from '../../events.js';
import { t } from '../../i18n.js';
import { describeOpenChat } from '../../server-generations.js';
import { raiseNotice, reportFailure, withdrawNotice } from '../../sillybunny-request-errors.js';
import { is_group_generating } from '../../group-chats.js';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from '../../popup.js';
import { ToolManager } from '../../tool-calling.js';
import {
    areAgentsGloballyEnabled,
    getAgentById,
    getAgents,
    getAgentRegexScripts,
    getEnabledAgents,
    getEnabledToolAgents,
    getGlobalSettings,
    getPromptTransformMode,
    isCompanionAgent,
    isTrackerFixAgent,
    isPathfinderSubmoduleEnabled,
    saveAgent,
    isToolAgent,
    normalizePreProcessMaxTokens,
    normalizePromptTransformMaxTokens,
    resolveCompanionConnectionProfile,
    resolveCompanionConnectionProfileForRequest,
    resolveConnectionProfile,
    resolveConnectionProfileForRequest,
} from './agent-store.js';
import { regexFromString, uuidv4 } from '../../utils.js';
import { resetChatBackupSequence } from '../../chat-backup-sequence.js';
import { isKimiK3Model } from '../../openai-model-capabilities.js';
import { buildFallbackPromptText, extractProfileResponseText } from './llm-utils.js';
import { getConnectionProfileDisplayName, getConnectionProfileModelName } from './profile-utils.js';
import {
    appendHelperPrefillMessages,
    parseHelperPrefillMessages,
} from '../helper-prefill.js';
import {
    getToolAction,
    getToolFormatter,
} from './tool-action-registry.js';
import {
    getSettings as getPathfinderRuntimeSettings,
    replaceSettings as replacePathfinderRuntimeSettings,
    isPathfinderSelfWrite,
} from './pathfinder/tree-store.js';
import { onPathfinderWorldInfoUpdated, onPathfinderWorldInfoRenamed, onPathfinderWorldInfoDeleted } from './pathfinder/entry-manager.js';
import { initializePromptStore, setPromptStorePersistHook } from './pathfinder/prompts/prompt-store.js';
import { getDefaultPrompts, getDefaultPipelines } from './pathfinder/prompts/default-prompts.js';
import { getPathfinderToolDefinitions } from './pathfinder/tool-definitions.js';
import { getContextualLorebooks, getForcedToolChoice } from './pathfinder/pathfinder-tool-bridge.js';
import { confirmToolCall, shouldConfirmToolCall } from './pathfinder/tool-confirmation.js';
import { injectPathfinderRetrieval, PATHFINDER_RETRIEVAL_PROMPT_KEYS, runSidecarRetrieval } from './pathfinder/sidecar-retrieval.js';
import { resetAutoSummaryCount, shouldAutoSummarize } from './pathfinder/auto-summary.js';
import { buildRegexScriptRefsForAgent, cacheAgentRegexScripts, migrateLegacyRegexSnapshotsInMessages } from './regex-snapshot-store.js';
import { AGENT_REGEX_PLACEMENT, applyRegexScriptList } from './regex-scripts.js';
import { COMPANION_RESULTS_EXTRA_KEY, getCompanionReferenceIds } from './companion/companion-shared.js';
import { buildAgentContextMacros, formatRecentChat, TRANSLATOR_TEMPLATE_ID } from './agent-prompt-context.js';
import {
    getTrackerMetadataKey,
    getTrackerRepairPayload,
    inspectTrackerState,
    mergeTrackerRepairPayload,
    TRACKER_REPAIR_INSTRUCTION,
} from './tracker-state.js';
import {
    createAgentLine,
    createGenerationLifecycle,
    createMessageRefreshScheduler,
} from './generation-lifecycle.js';

const PROMPT_KEY_PREFIX = 'inchat_agent_';
const PATHFINDER_AUTO_SUMMARY_PROMPT_KEY = 'pathfinder_zz_auto_summary';
const MESSAGE_EXTRA_KEY = 'inChatAgents';
const POST_PROCESSING_RUNS_EXTRA_KEY = 'inChatAgentPostRuns';
const PATHFINDER_RETRIEVAL_CACHE_EXTRA_KEY = 'pathfinderRetrievalCache';
const PROMPT_RUNS_EXTRA_KEY = 'inChatAgentPromptRuns';
export const PROMPT_TRANSFORM_HISTORY_KEY = 'inChatAgentTransformHistory';
const PRE_GENERATION_INTERCEPT_HISTORY_KEY = 'inChatAgentPreGenerationInterceptHistory';
const MAX_TRANSFORM_HISTORY = 10;
const MAX_PATHFINDER_RETRIEVAL_CACHE = 6;
const PATHFINDER_RETRIEVAL_CONTEXT_MESSAGE_LIMIT = 10;
const pendingRegexSnapshotSaves = new WeakSet();
const migratedLegacyRegexSnapshotChatIds = new Set();
const GREETING_GENERATION_TYPE = 'first_message';
const IMPERSONATE_GENERATION_TYPE = 'impersonate';
export const COMPANION_OUTPUT_GENERATION_TYPE = 'companion_output';
const PREPEND_PROMPT_TRANSFORM_TEMPLATE_IDS = new Set([
    'tpl-scene-tracker',
    'tpl-time-tracker',
]);
const IMPERSONATE_PROMPT_TRANSFORM_TEMPLATE_IDS = new Set([
    'tpl-prose-polisher',
]);
// A translation must be the last rewrite, or a later rewrite would edit the reply in another language.
const FINAL_PROMPT_TRANSFORM_TEMPLATE_IDS = new Set([
    TRANSLATOR_TEMPLATE_ID,
]);
const PREPEND_PROMPT_TRANSFORM_TAG_RE = /\[(?:SCENE|TIME)\|/;
const ASSISTANT_RESPONSE_WRAPPER_RE = /^\s*<assistant_response>\s*([\s\S]*?)\s*<\/assistant_response>\s*$/i;
const CONTEXT_INTERCEPT_OUTPUT_RE = /^\s*<context>\s*([\s\S]*?)\s*<\/context>\s*$/i;
const BODY_GENERATING_FLAG_GRACE_MS = 1500;
const DEFERRED_POST_PROCESSING_RETRY_MS = 50;
const LATEST_ASSISTANT_POST_PROCESSING_FALLBACK_WINDOW_MS = 30000;
const MISSED_GENERATION_END_RECOVERY_MS = 200;
const PATHFINDER_SUMMARIZE_TOOL_NAME = 'Pathfinder_Summarize';
const PRE_GENERATION_INTERCEPT_TIMING = 'pre-generation';
const POST_MAIN_GENERATION_INTERCEPT_TIMING = 'post-main-generation';

/**
 * Entry texts by the reply they were activated for, for {{active-lore}}. Keyed by message object so
 * nothing is saved to the chat file, and a reloaded chat or an older message has none.
 * @type {WeakMap<object, string[]>}
 */
const replyActivatedLore = new WeakMap();
let agentRunnerInitialized = false;
let postGenerationRecoveryHooksInitialized = false;
let postGenerationRecoveryObserver = null;
let postGenerationRecoveryObserverArmed = false;
let postGenerationRecoveryCleanup = null;
const registeredEventListeners = [];
let manualRunQueue = null;
let manualRunQueuePromise = null;
const pendingManualRunLoadTokens = new Set();
let chatChangedRafId = null;
const pathfinderRetrievalCacheSession = uuidv4();
// ponytail: invalidate all retrieval caches on book changes; use per-book revisions only if this becomes costly.
let pathfinderRetrievalCacheRevision = 0;
let pathfinderToolRevision = 0;
let pathfinderChatSyncRevision = 0;
let companionRuntime = null;

function dismissDomPromptTransformToasts() {
    if (typeof globalThis.$ !== 'function' || typeof globalThis.toastr?.clear !== 'function') {
        return;
    }

    globalThis.$('.toast').filter((_, element) => {
        const title = globalThis.$(element).find('.toast-title').text().trim();
        const message = globalThis.$(element).find('.toast-message').text().trim();
        return globalThis.$(element).find('.ica--toast-cancel-agent').length > 0 ||
            (title === 'In-Chat Agent' && /^Running (?:prompt (?:rewrite|append) via |pre-generation )/u.test(message));
    }).each((_, element) => globalThis.toastr.clear(globalThis.$(element), { force: true }));
}

const lifecycle = createGenerationLifecycle({
    getCurrentChatId: getCurrentSnapshotChatId,
    bodyGeneratingFlagGraceMs: BODY_GENERATING_FLAG_GRACE_MS,
    latestAssistantFallbackWindowMs: LATEST_ASSISTANT_POST_PROCESSING_FALLBACK_WINDOW_MS,
    isManualQueueActive: () => pendingManualRunLoadTokens.size > 0 || Boolean(manualRunQueue?.isActive()),
    dismissToast: (toast, options) => {
        if (options) {
            globalThis.toastr?.clear?.(toast, options);
        } else {
            globalThis.toastr?.clear?.(toast);
        }
    },
    dismissDomPromptTransformToasts,
});

const messageRefreshScheduler = createMessageRefreshScheduler({
    getMessage: messageIndex => chat[messageIndex],
    refresh: refreshMessageAfterMutation,
});

export function registerCompanionRuntime(runtime = null) {
    companionRuntime = runtime && typeof runtime === 'object' ? runtime : null;
}

export function getAgentGenerationCancelRevision() {
    return lifecycle.getCancelRevision();
}

export function isAgentGenerationStopped() {
    return lifecycle.isStopRequested();
}

export function getAgentGenerationContext() {
    return lifecycle.getContext();
}

function shouldDeferAgentRegularBackup() {
    return Boolean(lifecycle.isRunActive() || lifecycle.getInternalPromptTransformDepth() > 0 || isMainGenerationStillActive());
}

function getLatestUserMessageText() {
    for (let index = chat.length - 1; index >= 0; index--) {
        const message = chat[index];
        if (message?.is_user) {
            return String(message.mes ?? '');
        }
    }

    return '';
}

function isRegexLiteral(value = '') {
    return /^\/[\s\S]+\/[a-z]*$/i.test(String(value ?? '').trim());
}

function companionTriggerMatches(keyword, messageText) {
    const normalizedKeyword = String(keyword ?? '').trim();
    if (!normalizedKeyword) {
        return false;
    }

    if (isRegexLiteral(normalizedKeyword)) {
        try {
            const regex = regexFromString(normalizedKeyword);
            if (regex instanceof RegExp) {
                return regex.test(messageText);
            }
        } catch (error) {
            console.warn('[InChatAgents] Invalid Companion trigger regex:', normalizedKeyword, error);
        }
    }

    return messageText.toLowerCase().includes(normalizedKeyword.toLowerCase());
}

function saveChatDebouncedForAgent({ deferBackup = shouldDeferAgentRegularBackup() } = {}) {
    saveChatDebounced({ deferBackup: Boolean(deferBackup), completeDeferredBackup: !deferBackup });
}

async function saveChatForAgent(context, { deferBackup = shouldDeferAgentRegularBackup() } = {}) {
    if (typeof context?.saveChat !== 'function') {
        return;
    }

    await context.saveChat({ deferBackup: Boolean(deferBackup), completeDeferredBackup: !deferBackup });
}

function migrateLegacyRegexSnapshotsForCurrentChat(chatId = getCurrentChatId()) {
    const migrationKey = String(chatId ?? '');
    if (!migrationKey || migratedLegacyRegexSnapshotChatIds.has(migrationKey) || chat.length === 0) {
        return;
    }

    migratedLegacyRegexSnapshotChatIds.add(migrationKey);
    const migrated = migrateLegacyRegexSnapshotsInMessages(chat, MESSAGE_EXTRA_KEY);
    if (migrated > 0) {
        saveChatDebounced();
    }
}

/** Track which tool names were registered by the agent system so we can cleanly unregister only our own. */
const agentRegisteredToolNames = new Set();

/** Tracks automatic post-processing per generated message revision so fallback events cannot double-apply agents. */
const processedPostProcessingRuns = new WeakMap();

function escapeToastHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** The text of Cancel on each card of an agent that runs. @type {Set<HTMLElement>} */
const cancelLabels = new Set();
const agentLine = createAgentLine(syncCancelLabels);

function syncCancelLabels() {
    const label = agentLine.size + (manualRunQueue?.waiting ?? 0) > 1 ? t`Cancel Agents` : t`Cancel Agent`;
    for (const element of cancelLabels) {
        if (element.textContent !== label) element.textContent = label;
    }
}

export function isAgentGenerationActive() {
    return lifecycle.isActive();
}

export function onAgentGenerationStateChanged(listener) {
    return lifecycle.onActivityChanged(listener);
}

function notifyAgentGenerationStateChanged() {
    lifecycle.notifyActivityChanged();
}

function getManualRunQueue() {
    if (manualRunQueue) {
        return Promise.resolve(manualRunQueue);
    }
    if (manualRunQueuePromise) {
        return manualRunQueuePromise;
    }

    const loadPromise = import('./manual-run-queue.js')
        .then(({ createManualRunQueue }) => {
            const queue = createManualRunQueue({
                execute: executeManualAgentRun,
                waitForIdle: lifecycle.waitForPromptTransformIdle,
                isPromptTransformOrRetrievalActive: lifecycle.isPromptTransformOrRetrievalActive,
                onChange: () => {
                    syncCancelLabels();
                    notifyAgentGenerationStateChanged();
                },
                notice: message => toastr.info(message),
            });
            if (manualRunQueuePromise === loadPromise) {
                manualRunQueue = queue;
            }
            return queue;
        })
        .catch(error => {
            if (manualRunQueuePromise === loadPromise) {
                manualRunQueuePromise = null;
            }
            console.error('[InChatAgents] Could not load manual run queue:', error);
            throw error;
        });

    manualRunQueuePromise = loadPromise;
    return loadPromise;
}

export function cancelAgentGeneration() {
    const wasActive = isAgentGenerationActive();
    const hadActiveManualRun = Boolean(manualRunQueue?.hasActiveRun());
    const queuedCount = manualRunQueue?.cancel() ?? 0;
    pendingManualRunLoadTokens.clear();

    lifecycle.terminateForCancel();
    releaseToolAgentRegistrations();
    clearLastStreamRegexSnapshot();
    clearPathfinderExtensionPrompts();

    const stopped = wasActive || hadActiveManualRun ? stopGeneration() : false;

    if (stopped || wasActive || queuedCount > 0) {
        toastr.info(queuedCount > 0 ? `Stopping agent generation and clearing ${queuedCount} queued run${queuedCount === 1 ? '' : 's'}…` : 'Stopping agent generation…');
        return true;
    }

    toastr.info('No agent generation is currently running');
    return false;
}

function isAbortSignalTriggered(error, signal = null) {
    return Boolean(signal?.aborted || error?.name === 'AbortError');
}

function abortActivePathfinderRetrieval(reason = 'Pathfinder retrieval cancelled.') {
    lifecycle.abortPathfinderRetrieval(reason);
}

function invalidateToolApprovals(force = false) {
    lifecycle.invalidateToolApprovals(force);
}

function releaseToolAgentRegistrations() {
    if (lifecycle.releaseToolSync()) {
        syncToolAgentRegistrations();
    }
}

function showPathfinderRetrievalToast() {
    lifecycle.showPathfinderRetrievalToast(() => toastr.info(t`Pathfinder is processing lore for this reply…`, '', { timeOut: 0, extendedTimeOut: 0 }));
}

function clearPathfinderRetrievalToast() {
    lifecycle.clearPathfinderRetrievalToast();
}

function showInitialGenerationToast() {
    lifecycle.showInitialGenerationToast(() => toastr.info('Generating initial message', 'In-Chat Agents', { timeOut: 0, extendedTimeOut: 0 }));
}

function clearInitialGenerationToast() {
    lifecycle.clearInitialGenerationToast();
}

function shouldShowPathfinderRetrievalToast(pathfinderAgent) {
    const settings = pathfinderAgent?.settings ?? {};
    return Boolean(settings.pipelineEnabled || settings.sidecarEnabled);
}

/**
 * Normalizes a manual-run target. Plain numbers/strings keep the historical
 * "run on this chat message" meaning; objects can address the composer text box
 * or a companion result on a message.
 * @param {number|string|{ kind?: string, messageIndex?: number, companionAgentId?: string }} target
 * @returns {{ kind: 'message'|'composer'|'companion', messageIndex: number, companionAgentId: string }}
 */
function normalizeManualRunTarget(target) {
    if (typeof target === 'number' || typeof target === 'string') {
        return { kind: 'message', messageIndex: Number(target), companionAgentId: '' };
    }

    const kind = ['message', 'composer', 'companion'].includes(String(target?.kind ?? '').trim())
        ? String(target.kind).trim()
        : 'message';

    return {
        kind,
        messageIndex: Number(target?.messageIndex ?? -1),
        companionAgentId: String(target?.companionAgentId ?? '').trim(),
    };
}

/**
 * Keeps the message and the swipe that a manual run was asked for. A run can wait in the queue for a while, and another swipe can show or
 * another chat can be open at its turn.
 * @param {ReturnType<typeof normalizeManualRunTarget>} target
 */
function pinManualRunTarget(target) {
    const message = target.kind === 'composer' ? null : chat[target.messageIndex];
    if (!message) {
        return { ...target, findMessage: () => target.messageIndex };
    }
    const chatId = getCurrentSnapshotChatId();
    const swipe = pinShownSwipe(message);
    return {
        ...target,
        /** @returns {number} The index of the message, or -1 while it does not show that swipe */
        findMessage: () => (getCurrentSnapshotChatId() === chatId && getShownSwipe(message) === swipe() ? chat.indexOf(message) : -1),
    };
}

/** The text that a manual run wrote last into each message. Of two runs in parallel, the one that ends last wins, and neither is an edit of the user. @type {WeakMap<object, string>} */
const manualRunTexts = new WeakMap();

/** @param {object} agent */
function reportChangedRunTarget(agent) {
    toastr.warning(t`The chat changed in the meantime`, t`Your message was not changed by ${agent.name}`);
}

function enqueueManualAgentRun(agentId, askedTarget) {
    lifecycle.clearStopIfIdle();
    const target = pinManualRunTarget(normalizeManualRunTarget(askedTarget));

    const parallel = getGlobalSettings().appendAgentsExecutionMode !== 'sequential';
    const cancelRevision = lifecycle.getCancelRevision();

    if (manualRunQueue) {
        return manualRunQueue.enqueue(agentId, target, { parallel, cancelRevision });
    }

    const loadToken = Symbol('manual-run-load');
    pendingManualRunLoadTokens.add(loadToken);
    notifyAgentGenerationStateChanged();

    return getManualRunQueue().then(queue => {
        const stillPending = pendingManualRunLoadTokens.delete(loadToken);
        if (!stillPending || cancelRevision !== lifecycle.getCancelRevision()) {
            notifyAgentGenerationStateChanged();
            return null;
        }
        return queue.enqueue(agentId, target, { parallel, cancelRevision });
    }, error => {
        pendingManualRunLoadTokens.delete(loadToken);
        notifyAgentGenerationStateChanged();
        throw error;
    });
}

function isPathfinderToolAgent(agent) {
    return agent?.sourceTemplateId === 'tpl-pathfinder' ||
        agent?.name === 'Pathfinder' ||
        (agent?.category === 'tool' && agent?.tools?.some(tool => tool.name?.startsWith('Pathfinder_')));
}

export function getPathfinderRuntimeAgent(agents = getEnabledToolAgents()) {
    if (!isPathfinderSubmoduleEnabled()) {
        return null;
    }

    return agents.find(agent => isPathfinderToolAgent(agent)) ?? null;
}

function getAgentToolByName(agent, toolName) {
    return Array.isArray(agent?.tools)
        ? agent.tools.find(tool => tool?.name === toolName)
        : null;
}

export function isPathfinderToolEnabledForAgent(agent, toolName) {
    const states = agent?.settings?.toolStates;
    if (states && typeof states === 'object' && Object.prototype.hasOwnProperty.call(states, toolName)) {
        return states[toolName] !== false;
    }

    const savedTool = getAgentToolByName(agent, toolName);
    return savedTool?.enabled !== false;
}

function getPathfinderToolStateMap(agent) {
    return Object.fromEntries(
        getPathfinderToolDefinitions().map(tool => [tool.name, isPathfinderToolEnabledForAgent(agent, tool.name)]),
    );
}

let pathfinderPromptStoreAgentId = null;

function syncPathfinderRuntimeSettings(agent = getPathfinderRuntimeAgent()) {
    const currentRuntimeSettings = getPathfinderRuntimeSettings();
    // Adopt each newly active agent's persisted prompt store and rebuild the
    // cache. For repeated syncs of the same agent, the cache remains the
    // source of truth so unsaved in-memory edits are not overwritten.
    const agentId = agent?.id ?? null;
    const hydratePrompts = Boolean(agent?.settings) && agentId !== pathfinderPromptStoreAgentId;
    const pipelinePrompts = hydratePrompts ? (agent.settings.pipelinePrompts ?? {}) : currentRuntimeSettings.pipelinePrompts;
    const pipelines = hydratePrompts ? (agent.settings.pipelines ?? {}) : currentRuntimeSettings.pipelines;

    // Replace, not merge: merging can never clear a key, so switching
    // Pathfinder agents would inherit the previous agent's lorebooks
    // and permissions.
    const nextRuntimeSettings = agent?.settings
        ? {
            ...agent.settings,
            toolStates: getPathfinderToolStateMap(agent),
            pipelinePrompts,
            pipelines,
        }
        : {
            pipelinePrompts,
            pipelines,
        };

    replacePathfinderRuntimeSettings(nextRuntimeSettings);

    if (hydratePrompts) {
        pathfinderPromptStoreAgentId = agentId;
        initializePromptStore(getDefaultPrompts(), getDefaultPipelines());
    }
}

function getRegisterableAgentTools(agent) {
    if (isPathfinderToolAgent(agent)) {
        if (!isPathfinderSubmoduleEnabled()) {
            return [];
        }

        const enabledTools = getPathfinderToolDefinitions()
            .filter(tool => isPathfinderToolEnabledForAgent(agent, tool.name));

        if (agent?.settings?.sidecarEnabled) {
            return enabledTools;
        }

        return enabledTools.filter(tool => tool.name === PATHFINDER_SUMMARIZE_TOOL_NAME);
    }

    return (agent.tools ?? []).filter(tool => tool.enabled !== false);
}

function isPathfinderSummarizeToolEnabled(agent) {
    return isPathfinderToolEnabledForAgent(agent, PATHFINDER_SUMMARIZE_TOOL_NAME);
}

export function getToolRecursionState() {
    return {
        depth: lifecycle.getToolRecursionDepth(),
        limit: ToolManager.RECURSE_LIMIT ?? 5,
        registeredToolNames: [...agentRegisteredToolNames],
    };
}

export async function syncPathfinderAgentLorebooksForCurrentChat(agent = getPathfinderRuntimeAgent(), { persist = false } = {}) {
    if (!isPathfinderSubmoduleEnabled()) {
        return false;
    }

    if (!agent || !isPathfinderToolAgent(agent)) {
        return false;
    }

    const chatId = getCurrentSnapshotChatId();
    const revision = pathfinderChatSyncRevision;
    const books = [...new Set(getContextualLorebooks().filter(Boolean))];
    const isCurrent = () => revision === pathfinderChatSyncRevision && chatId === getCurrentSnapshotChatId()
        && getPathfinderRuntimeAgent()?.id === agent.id;
    const update = current => {
        if (!current || !isCurrent() || current.settings?.autoSyncLorebooksOnChatChange === false) return null;
        const settings = current.settings ?? {};
        const contextualBooks = books.filter(book => settings.bookPermissions?.[book]?.enabled !== false);
        const selectedLorebook = contextualBooks[0] ?? '';
        const currentBooks = settings.enabledLorebooks ?? [];
        if (currentBooks.length === contextualBooks.length && currentBooks.every((book, index) => book === contextualBooks[index])
            && (settings.selectedLorebook ?? '') === selectedLorebook) return null;
        return { ...current, settings: { ...settings, enabledLorebooks: contextualBooks, selectedLorebook } };
    };
    let saved;
    if (persist) {
        saved = await saveAgent(agent.id, { update });
    } else {
        const current = getAgentById(agent.id) ?? agent;
        saved = update(current);
        if (saved) current.settings = saved.settings;
    }
    if (!saved || !isCurrent()) return false;
    syncToolAgentRegistrations();
    notifyAgentGenerationStateChanged();

    console.info('[Pathfinder] Synced enabled lorebooks to the current chat context.', {
        lorebooks: saved.settings.enabledLorebooks,
    });
    return true;
}

/**
 * Syncs tool registrations for all enabled tool-category agents.
 * Unregisters tools from disabled agents, registers tools from enabled ones.
 */
export function syncToolAgentRegistrations() {
    invalidateToolApprovals();
    const activeRetrievalRun = lifecycle.getPathfinderRetrievalRun();
    if (activeRetrievalRun && !activeRetrievalRun.isCurrent()) {
        abortActivePathfinderRetrieval();
        clearPathfinderExtensionPrompts();
    }
    if (lifecycle.isToolSyncDeferred()) {
        lifecycle.setPendingToolSync(true);
        return;
    }
    lifecycle.setPendingToolSync(false);

    const desiredTools = new Set();
    const allEnabledToolAgents = areAgentsGloballyEnabled() ? getEnabledToolAgents() : [];
    const pathfinderAgent = getPathfinderRuntimeAgent(allEnabledToolAgents);
    const enabledToolAgents = allEnabledToolAgents.filter(agent => !isPathfinderToolAgent(agent) || agent.id === pathfinderAgent?.id);
    syncPathfinderRuntimeSettings(pathfinderAgent);

    for (const agent of enabledToolAgents) {
        const enabledTools = getRegisterableAgentTools(agent);
        for (const tool of enabledTools) {
            desiredTools.add(tool.name);
        }
    }

    for (const name of agentRegisteredToolNames) {
        if (!desiredTools.has(name)) {
            ToolManager.unregisterFunctionTool(name);
            agentRegisteredToolNames.delete(name);
        }
    }

    for (const agent of enabledToolAgents) {
        const enabledTools = getRegisterableAgentTools(agent);
        for (const toolDef of enabledTools) {
            const action = getToolAction(toolDef.actionKey);
            if (!action) {
                console.warn(`[InChatAgents] Tool "${toolDef.name}" has actionKey "${toolDef.actionKey}" with no registered action. Skipping.`);
                continue;
            }

            const formatMessage = getToolFormatter(toolDef.formatMessageKey) ?? (async () => `Calling ${toolDef.displayName}...`);

            ToolManager.registerFunctionTool({
                name: toolDef.name,
                displayName: toolDef.displayName,
                description: toolDef.description,
                parameters: toolDef.parameters,
                action: async (args) => {
                    const { cancelRevision, runId, chatId } = getAgentGenerationContext();
                    const lorebookRevision = pathfinderToolRevision;
                    const controller = new AbortController();
                    const isCurrent = () => {
                        const liveAgent = getEnabledToolAgents().find(item => item.id === agent.id);
                        return !controller.signal.aborted && !lifecycle.isStopRequested() && areAgentsGloballyEnabled()
                            && cancelRevision === lifecycle.getCancelRevision() && runId === lifecycle.getRunId()
                            && lorebookRevision === pathfinderToolRevision
                            && chatId === getCurrentSnapshotChatId() && liveAgent
                            && (!isPathfinderToolAgent(liveAgent) || getPathfinderRuntimeAgent()?.id === agent.id)
                            && getRegisterableAgentTools(liveAgent).some(tool => tool.name === toolDef.name && tool.actionKey === toolDef.actionKey)
                            && getToolAction(toolDef.actionKey) === action;
                    };
                    const declined = 'The user declined this tool call. Continue the response without it and do not retry.';
                    if (!isCurrent()) return declined;

                    lifecycle.trackToolApproval(controller, isCurrent);
                    try {
                        if (shouldConfirmToolCall(toolDef.name, getEnabledToolAgents().find(item => item.id === agent.id)?.settings)) {
                            const approved = await confirmToolCall(toolDef.displayName ?? toolDef.name, args, controller.signal);
                            if (!approved) return declined;
                        }
                        if (!isCurrent()) return declined;
                        return await action(args, { signal: controller.signal, isCurrent });
                    } finally {
                        lifecycle.untrackToolApproval(controller);
                    }
                },
                formatMessage,
                stealth: toolDef.stealth ?? false,
            });

            agentRegisteredToolNames.add(toolDef.name);
        }
    }
}

function normalizeGenerationType(generationType) {
    switch (String(generationType ?? '').trim().toLowerCase()) {
        case 'continue':
        case GREETING_GENERATION_TYPE:
        case 'impersonate':
        case 'quiet':
        case COMPANION_OUTPUT_GENERATION_TYPE:
            return String(generationType).trim().toLowerCase();
        default:
            return 'normal';
    }
}

function isGreetingGenerationType(generationType) {
    return String(generationType ?? '').trim().toLowerCase() === GREETING_GENERATION_TYPE;
}

function isImpersonateGenerationType(generationType) {
    return normalizeGenerationType(generationType) === IMPERSONATE_GENERATION_TYPE;
}

function getUserMessageName() {
    try {
        const context = getContext();
        const userName = String(context?.name1 ?? '').trim();

        return userName || 'User';
    } catch {
        return 'User';
    }
}

function getStreamingTarget(messageIndex) {
    if (!Number.isInteger(Number(messageIndex))) {
        return null;
    }

    const liveStreamingProcessor = streamingProcessor;
    if (!liveStreamingProcessor || Number(liveStreamingProcessor.messageId) !== Number(messageIndex)) {
        return null;
    }

    return liveStreamingProcessor;
}

function isStreamingMessageStillActive(messageIndex) {
    const liveStreamingProcessor = getStreamingTarget(messageIndex);
    if (!liveStreamingProcessor) {
        return false;
    }

    return Boolean(
        !liveStreamingProcessor.isFinished ||
        lifecycle.isRunActive() ||
        isBodyGenerationFlagBlocking(),
    );
}

function isBodyGenerationFlagBlocking() {
    return lifecycle.isBodyGenerationFlagBlocking(document.body?.dataset?.generating === 'true');
}

function isMainGenerationStillActive() {
    return lifecycle.isMainGenerationStillActive(document.body?.dataset?.generating === 'true');
}

function wasStreamingMessageStopped(messageIndex) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return false;
    }

    if (lifecycle.isStreamingMessageMarkedStopped(numericMessageIndex)) {
        return true;
    }

    const liveStreamingProcessor = getStreamingTarget(messageIndex);
    if (!liveStreamingProcessor) {
        return false;
    }

    const isStopped = Boolean(
        lifecycle.isStopRequested() ||
        liveStreamingProcessor.isStopped ||
        liveStreamingProcessor.abortController?.signal?.aborted,
    );

    if (isStopped) {
        lifecycle.markStreamingMessageStopped(numericMessageIndex);
    }

    return isStopped;
}

function clearDeferredPostProcessing(messageIndex = null) {
    lifecycle.clearDeferredPostProcessing(messageIndex);
}

function clearLatestAssistantPostProcessingFallback() {
    lifecycle.clearLatestAssistantFallback();
}

function clearPostGenerationRecoveryCheck() {
    lifecycle.clearPostGenerationRecovery();
}

function clearPostGenerationStateAfterCompletion() {
    if (!lifecycle.completePostProcessingIfIdle()) {
        return;
    }

    clearLastStreamRegexSnapshot();
}

function normalizeSnapshotChatId(chatId) {
    return chatId === null || chatId === undefined ? '' : String(chatId);
}

function getCurrentSnapshotChatId() {
    try {
        return normalizeSnapshotChatId(getCurrentChatId());
    } catch {
        return '';
    }
}

function isActivationSnapshotForCurrentChat(snapshot) {
    if (!snapshot) {
        return false;
    }

    return normalizeSnapshotChatId(snapshot.chatId) === getCurrentSnapshotChatId();
}

function isCurrentGenerationChatStale() {
    return lifecycle.isChatStale();
}

function clearPendingPostProcessingForChatChange() {
    messageRefreshScheduler.cancelAll();
    manualRunQueue?.cancel();
    pendingManualRunLoadTokens.clear();
    lifecycle.terminateForChatChange(getCurrentSnapshotChatId());
    clearInChatAgentExtensionPrompts();
    releaseToolAgentRegistrations();
    clearLastStreamRegexSnapshot();
}

function clearStalePendingGenerationSnapshot() {
    const snapshot = lifecycle.getPendingGenerationSnapshot();
    if (!snapshot || isActivationSnapshotForCurrentChat(snapshot)) {
        return false;
    }

    clearPendingPostProcessingForChatChange();
    return true;
}

function cloneActivationSnapshot(snapshot, generationType) {
    const normalizedGenerationType = normalizeGenerationType(snapshot?.generationType ?? generationType);
    const snapshotChatId = snapshot && Object.hasOwn(snapshot, 'chatId')
        ? snapshot.chatId
        : getCurrentSnapshotChatId();

    return {
        generationType: normalizedGenerationType,
        activeAgentIds: Array.isArray(snapshot?.activeAgentIds)
            ? [...snapshot.activeAgentIds]
            : [],
        chatId: normalizeSnapshotChatId(snapshotChatId),
    };
}

function normalizeMessageRunValue(value) {
    if (value instanceof Date) {
        return value.toISOString();
    }

    if (value === null || value === undefined) {
        return '';
    }

    return String(value);
}

function getActiveSwipeInfo(message, { create = false } = {}) {
    if (!message || message.is_user || message.is_system) {
        return null;
    }

    if (create) {
        ensureSwipes(message);
    }

    if (typeof message.swipe_id !== 'number' || !Array.isArray(message.swipe_info)) {
        return null;
    }

    const swipeInfo = message.swipe_info[message.swipe_id];
    if (!swipeInfo || typeof swipeInfo !== 'object') {
        return null;
    }

    if (create && (!swipeInfo.extra || typeof swipeInfo.extra !== 'object')) {
        swipeInfo.extra = {};
    }

    return swipeInfo;
}

function cloneAgentExtraValue(value) {
    return value === undefined ? undefined : structuredClone(value);
}

/**
 * The swipe that the message shows now, as its record in the message, which stays the same object for as long as the swipe exists. A message
 * without a record gets one with its own data, or what is saved for the message would be out of reach from then on.
 */
export function getShownSwipe(message) {
    const hasRecord = Boolean(getActiveSwipeInfo(message)?.extra);
    const swipe = getActiveSwipeInfo(message, { create: true });
    if (swipe && !hasRecord) {
        swipe.extra = structuredClone(message.extra ?? {});
    }
    return swipe;
}

/** The places of the swipes that were deleted from each message since the page was loaded, in that order. @type {WeakMap<object, number[]>} */
const deletedSwipes = new WeakMap();

/** @param {{ messageId: number, swipeId: number }} data */
function noteDeletedSwipe({ messageId, swipeId }) {
    const message = chat[messageId];
    if (message) deletedSwipes.set(message, [...(deletedSwipes.get(message) ?? []), swipeId]);
}

/**
 * Keeps the swipe that a message shows now, for work that ends later.
 * @param {object} message
 * @returns {() => object|null} The record of that swipe. A reply that the model goes on with gets a new one in the same place, and a deleted swipe keeps its last one.
 */
export function pinShownSwipe(message) {
    let record = getShownSwipe(message);
    const swipeId = message?.swipe_id;
    const swipeCount = message?.swipe_info?.length;
    const deletionCount = deletedSwipes.get(message)?.length ?? 0;
    return () => {
        const records = message?.swipe_info;
        if (!record || !Array.isArray(records) || records.includes(record)) return record;

        let place = swipeId;
        const deletions = (deletedSwipes.get(message) ?? []).slice(deletionCount);
        for (const deleted of deletions) {
            if (deleted === place) return record;
            if (deleted < place) place--;
        }
        // A shorter list without a known deletion is one whose event is still on its way.
        if (records.length >= swipeCount - deletions.length) record = records[place] ?? record;
        return record;
    };
}

/** @param {object} [swipe] Another swipe of the message than the one that it shows. */
export function getAgentExtraValue(message, key, swipe = null) {
    const swipeInfo = swipe ?? getActiveSwipeInfo(message);
    if (swipeInfo?.extra) {
        return swipeInfo.extra[key];
    }

    return message?.extra?.[key];
}

export function setAgentExtraValue(message, key, value, swipe = null) {
    if (!message) {
        return;
    }

    const shownSwipe = getActiveSwipeInfo(message, { create: true });
    if (swipe && swipe !== shownSwipe) {
        swipe.extra = { ...swipe.extra, [key]: cloneAgentExtraValue(value) };
        return;
    }

    message.extra ??= {};
    message.extra[key] = value;

    const swipeInfo = shownSwipe;
    if (swipeInfo?.extra) {
        swipeInfo.extra[key] = cloneAgentExtraValue(value);
    }
}

export function deleteAgentExtraValue(message, key, swipe = null) {
    if (!message) {
        return;
    }

    if (swipe && swipe !== getActiveSwipeInfo(message)) {
        delete swipe.extra?.[key];
        return;
    }

    if (message.extra && Object.hasOwn(message.extra, key)) {
        delete message.extra[key];
    }

    const swipeInfo = getActiveSwipeInfo(message);
    if (swipeInfo?.extra && Object.hasOwn(swipeInfo.extra, key)) {
        delete swipeInfo.extra[key];
    }
}

function hasAgentExtraValue(message, key) {
    const swipeInfo = getActiveSwipeInfo(message);
    if (swipeInfo?.extra) {
        return Object.hasOwn(swipeInfo.extra, key);
    }

    return Boolean(
        (message?.extra && Object.hasOwn(message.extra, key)),
    );
}

function syncAssistantMessageTextToSwipe(message) {
    if (!message || message.is_user || message.is_system) {
        return;
    }

    ensureSwipes(message);

    if (typeof message.swipe_id === 'number' && Array.isArray(message.swipes) && typeof message.swipes[message.swipe_id] === 'string') {
        message.swipes[message.swipe_id] = message.mes;
    }
}

function getPostProcessingRunKey(message, generationType, activationSnapshot = null) {
    const snapshotAgentIds = Array.isArray(activationSnapshot?.activeAgentIds)
        ? activationSnapshot.activeAgentIds.join(',')
        : '';
    const swipeInfo = getActiveSwipeInfo(message);

    return [
        normalizeGenerationType(activationSnapshot?.generationType ?? generationType),
        normalizeMessageRunValue(swipeInfo?.gen_started ?? message?.gen_started),
        normalizeMessageRunValue(swipeInfo?.gen_finished ?? message?.gen_finished),
        normalizeMessageRunValue(swipeInfo?.send_date ?? message?.send_date),
        normalizeMessageRunValue(message?.swipe_id),
        snapshotAgentIds,
    ].join('|');
}

function getPostProcessingIndexRunKey(message, messageIndex, generationType, activationSnapshot = null) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return '';
    }

    const snapshotAgentIds = Array.isArray(activationSnapshot?.activeAgentIds)
        ? activationSnapshot.activeAgentIds.join(',')
        : '';

    return [
        lifecycle.getRunId(),
        numericMessageIndex,
        Number.isInteger(Number(message?.swipe_id)) ? Number(message.swipe_id) : 0,
        normalizeGenerationType(activationSnapshot?.generationType ?? generationType),
        snapshotAgentIds,
    ].join('|');
}

function getStoredPostProcessingRuns(message) {
    const storedRuns = getAgentExtraValue(message, POST_PROCESSING_RUNS_EXTRA_KEY);
    return Array.isArray(storedRuns)
        ? storedRuns
        : [];
}

function getMessageRevisionKey(message) {
    const swipeInfo = getActiveSwipeInfo(message);

    return [
        normalizeMessageRunValue(swipeInfo?.gen_started ?? message?.gen_started),
        normalizeMessageRunValue(swipeInfo?.gen_finished ?? message?.gen_finished),
        normalizeMessageRunValue(swipeInfo?.send_date ?? message?.send_date),
        normalizeMessageRunValue(message?.swipe_id),
    ].join('|');
}

function getPathfinderRetrievalCacheTarget(generationType) {
    if (normalizeGenerationType(generationType) !== 'normal') {
        return null;
    }

    const startLastAssistantIndex = lifecycle.getGenerationStartLastAssistantIndex();
    if (startLastAssistantIndex < 0 || startLastAssistantIndex !== chat.length - 1) {
        return null;
    }

    const message = chat[startLastAssistantIndex];
    if (!message || message !== lifecycle.getGenerationStartLastAssistantMessage() || message.is_user || message.is_system) {
        return null;
    }

    return {
        message,
        messageIndex: startLastAssistantIndex,
    };
}

function getPathfinderCacheMessageRole(message) {
    if (message?.is_system) {
        return 'system';
    }

    return message?.is_user ? 'user' : 'assistant';
}

function getPathfinderRetrievalContextSnapshot(targetMessageIndex) {
    const endIndex = Math.max(0, Number(targetMessageIndex));
    const startIndex = Math.max(0, endIndex - PATHFINDER_RETRIEVAL_CONTEXT_MESSAGE_LIMIT);

    return chat.slice(startIndex, endIndex).map((message, offset) => ({
        index: startIndex + offset,
        role: getPathfinderCacheMessageRole(message),
        name: normalizeMessageRunValue(message?.name),
        mes: normalizeMessageRunValue(message?.mes),
        swipeId: normalizeMessageRunValue(message?.swipe_id),
        sendDate: normalizeMessageRunValue(message?.send_date),
        genStarted: normalizeMessageRunValue(message?.gen_started),
        genFinished: normalizeMessageRunValue(message?.gen_finished),
    }));
}

function normalizePathfinderCacheValue(value, seen = new WeakSet()) {
    if (value instanceof Date) {
        return value.toISOString();
    }

    if (Array.isArray(value)) {
        return value.map(item => normalizePathfinderCacheValue(item, seen));
    }

    if (value && typeof value === 'object') {
        if (seen.has(value)) {
            return '[Circular]';
        }

        seen.add(value);
        const normalized = {};
        for (const key of Object.keys(value).sort()) {
            const item = value[key];
            if (typeof item === 'function' || item === undefined) {
                continue;
            }

            normalized[key] = normalizePathfinderCacheValue(item, seen);
        }
        seen.delete(value);
        return normalized;
    }

    if (typeof value === 'bigint') {
        return String(value);
    }

    return value ?? null;
}

function getPathfinderRetrievalSettingsSnapshot(pathfinderAgent) {
    let runtimeSettings = {};
    try {
        runtimeSettings = getPathfinderRuntimeSettings() ?? {};
    } catch {
        runtimeSettings = {};
    }

    return normalizePathfinderCacheValue({
        agentId: pathfinderAgent?.id ?? '',
        settings: pathfinderAgent?.settings ?? {},
        runtimeSettings,
    });
}

function buildPathfinderRetrievalCacheSignature(pathfinderAgent, activationSnapshot, generationType, cacheTarget) {
    if (!cacheTarget) {
        return '';
    }

    const signaturePayload = normalizePathfinderCacheValue({
        version: 2,
        cacheSession: pathfinderRetrievalCacheSession,
        lorebookRevision: pathfinderRetrievalCacheRevision,
        chatId: normalizeSnapshotChatId(activationSnapshot?.chatId ?? getCurrentSnapshotChatId()),
        generationType: normalizeGenerationType(generationType),
        targetMessageIndex: cacheTarget.messageIndex,
        promptKeys: PATHFINDER_RETRIEVAL_PROMPT_KEYS,
        context: getPathfinderRetrievalContextSnapshot(cacheTarget.messageIndex),
        pathfinder: getPathfinderRetrievalSettingsSnapshot(pathfinderAgent),
    });

    try {
        return JSON.stringify(signaturePayload);
    } catch {
        return '';
    }
}

function isPathfinderRetrievalCacheEntry(value) {
    return Boolean(
        value &&
        typeof value === 'object' &&
        typeof value.signature === 'string' &&
        Array.isArray(value.prompts),
    );
}

function appendPathfinderRetrievalCaches(target, value) {
    if (Array.isArray(value)) {
        target.push(...value.filter(isPathfinderRetrievalCacheEntry));
    }
}

function getStoredPathfinderRetrievalCaches(message) {
    const caches = [];
    appendPathfinderRetrievalCaches(caches, message?.extra?.[PATHFINDER_RETRIEVAL_CACHE_EXTRA_KEY]);

    if (Array.isArray(message?.swipe_info)) {
        for (const swipeInfo of message.swipe_info) {
            appendPathfinderRetrievalCaches(caches, swipeInfo?.extra?.[PATHFINDER_RETRIEVAL_CACHE_EXTRA_KEY]);
        }
    }

    const deduped = new Map();
    for (const cache of caches) {
        deduped.set(cache.signature, cache);
    }

    return [...deduped.values()];
}

function findPathfinderRetrievalCache(message, signature) {
    if (!signature) {
        return null;
    }

    return getStoredPathfinderRetrievalCaches(message).find(cache => cache.signature === signature) ?? null;
}

function getPathfinderPromptValue(key) {
    const prompt = extension_prompts[key];
    if (!prompt || prompt.value === undefined || prompt.value === null) {
        return '';
    }

    return String(prompt.value);
}

function capturePathfinderRetrievalPromptSnapshot() {
    return PATHFINDER_RETRIEVAL_PROMPT_KEYS
        .map(key => ({ key, value: getPathfinderPromptValue(key) }))
        .filter(prompt => prompt.value.trim());
}

function restorePathfinderRetrievalPromptSnapshot(cache) {
    if (!isPathfinderRetrievalCacheEntry(cache)) {
        return false;
    }

    for (const prompt of cache.prompts) {
        if (!PATHFINDER_RETRIEVAL_PROMPT_KEYS.includes(prompt?.key) || typeof prompt.value !== 'string' || !prompt.value.trim()) {
            continue;
        }

        setExtensionPrompt(
            prompt.key,
            prompt.value,
            extension_prompt_types.IN_PROMPT,
            4,
            false,
            extension_prompt_roles.SYSTEM,
        );
    }

    return true;
}

function storePathfinderRetrievalCache(message, signature, retrieval) {
    if (!message || !signature) {
        return;
    }

    const cacheEntry = {
        signature,
        prompts: capturePathfinderRetrievalPromptSnapshot(),
        retrieval: { ...retrieval, stageResults: [], metadata: {} },
        savedAt: Date.now(),
    };
    const caches = getStoredPathfinderRetrievalCaches(message).filter(cache => cache.signature !== signature);
    caches.push(cacheEntry);

    setAgentExtraValue(message, PATHFINDER_RETRIEVAL_CACHE_EXTRA_KEY, caches.slice(-MAX_PATHFINDER_RETRIEVAL_CACHE));
    saveChatDebouncedForAgent();
}

function hasProcessedPostProcessingRun(message, runKey, messageIndex = null, indexRunKey = '') {
    const numericMessageIndex = Number(messageIndex);
    const indexRuns = Number.isInteger(numericMessageIndex)
        ? lifecycle.getProcessedPostProcessingIndexRuns(numericMessageIndex)
        : null;

    return Boolean(
        runKey &&
        (
            processedPostProcessingRuns.get(message)?.has(runKey) ||
            getStoredPostProcessingRuns(message).includes(runKey) ||
            indexRuns?.includes(runKey) ||
            (indexRunKey && indexRuns?.includes(indexRunKey))
        ),
    );
}

function markPostProcessingRunProcessed(message, runKey, messageIndex = null, indexRunKey = '') {
    if (!message || !runKey) {
        return false;
    }

    let processedRuns = processedPostProcessingRuns.get(message);
    if (!processedRuns) {
        processedRuns = new Set();
        processedPostProcessingRuns.set(message, processedRuns);
    }

    processedRuns.add(runKey);
    const storedRuns = getStoredPostProcessingRuns(message).filter(value => value !== runKey);
    storedRuns.push(runKey);
    setAgentExtraValue(message, POST_PROCESSING_RUNS_EXTRA_KEY, storedRuns.slice(-MAX_TRANSFORM_HISTORY));
    lifecycle.recordProcessedPostProcessingIndexRun(messageIndex, runKey, indexRunKey, MAX_TRANSFORM_HISTORY);

    return true;
}

function getDeferredActivationSnapshot(generationType) {
    return cloneActivationSnapshot(
        lifecycle.getPendingGenerationSnapshot() ?? buildActivationSnapshot(generationType),
        generationType,
    );
}

function isAssistantPostProcessingGenerationType(generationType) {
    return !isGreetingGenerationType(generationType) && !isImpersonateGenerationType(generationType);
}

function deferPostProcessing(messageIndex, generationType, activationSnapshot = null) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return;
    }

    const snapshot = activationSnapshot
        ? cloneActivationSnapshot(activationSnapshot, generationType)
        : getDeferredActivationSnapshot(generationType);

    lifecycle.setDeferredPostProcessing(numericMessageIndex, {
        messageIndex: numericMessageIndex,
        generationType: snapshot.generationType,
        message: chat[numericMessageIndex] ?? null,
        activationSnapshot: snapshot,
        wasStreamingStopped: wasStreamingMessageStopped(numericMessageIndex),
    });

    if (!lifecycle.isRunActive()) {
        scheduleDeferredPostProcessingFlush(DEFERRED_POST_PROCESSING_RETRY_MS);
        schedulePostGenerationRecoveryCheck(DEFERRED_POST_PROCESSING_RETRY_MS);
    } else {
        scheduleMissedGenerationEndRecoveryCheck();
    }
}

function isDeferredPostProcessingMessageCurrent(pendingMessage) {
    if (!isActivationSnapshotForCurrentChat(pendingMessage.activationSnapshot)) {
        return false;
    }

    const message = chat[pendingMessage.messageIndex];

    if (!message || message.is_user || message.is_system) {
        return false;
    }

    if (message === pendingMessage.message) {
        return true;
    }

    if (pendingMessage.message && getMessageRevisionKey(message) === getMessageRevisionKey(pendingMessage.message)) {
        return true;
    }

    if (pendingMessage.messageIndex >= lifecycle.getGenerationStartChatLength()) {
        return true;
    }

    return isGenerationAssistantCandidate(pendingMessage.messageIndex, message);
}

function scheduleDeferredPostProcessingFlush(delayMs = 0) {
    lifecycle.scheduleDeferredFlush(delayMs, async () => {
        if (lifecycle.getDeferredPostProcessingSize() === 0 || lifecycle.isStopRequested()) {
            return;
        }

        if (lifecycle.isRunActive()) {
            return;
        }

        if (lifecycle.getInternalPromptTransformDepth() > 0) {
            scheduleDeferredPostProcessingFlush();
            return;
        }

        if (isBodyGenerationFlagBlocking()) {
            scheduleDeferredPostProcessingFlush(DEFERRED_POST_PROCESSING_RETRY_MS);
            return;
        }

        const pendingMessages = lifecycle.getDeferredPostProcessingEntries()
            .sort((a, b) => a.messageIndex - b.messageIndex);

        for (const pendingMessage of pendingMessages) {
            if (!lifecycle.hasDeferredPostProcessing(pendingMessage.messageIndex)) {
                continue;
            }

            if (!isDeferredPostProcessingMessageCurrent(pendingMessage)) {
                lifecycle.deleteDeferredPostProcessing(pendingMessage.messageIndex);
                continue;
            }

            if (pendingMessage.wasStreamingStopped || wasStreamingMessageStopped(pendingMessage.messageIndex)) {
                lifecycle.deleteDeferredPostProcessing(pendingMessage.messageIndex);
                continue;
            }

            if (isStreamingMessageStillActive(pendingMessage.messageIndex)) {
                scheduleDeferredPostProcessingFlush(DEFERRED_POST_PROCESSING_RETRY_MS);
                return;
            }

            lifecycle.deleteDeferredPostProcessing(pendingMessage.messageIndex);
            await processReceivedMessage(pendingMessage.messageIndex, pendingMessage.generationType, pendingMessage.activationSnapshot);

            if (lifecycle.isStopRequested()) {
                clearDeferredPostProcessing();
                return;
            }

            if (isMainGenerationStillActive()) {
                scheduleDeferredPostProcessingFlush(DEFERRED_POST_PROCESSING_RETRY_MS);
                return;
            }
        }

        clearPostGenerationStateAfterCompletion();

        if (lifecycle.getDeferredPostProcessingSize() > 0) {
            scheduleDeferredPostProcessingFlush();
        }
    });
}

function scheduleLatestAssistantPostProcessingFallback(delayMs = DEFERRED_POST_PROCESSING_RETRY_MS) {
    lifecycle.clearLatestAssistantFallbackTimer();

    if (clearStalePendingGenerationSnapshot()) {
        lifecycle.clearLatestAssistantFallback();
        return;
    }

    lifecycle.scheduleLatestAssistantFallback(delayMs, () => {
        if (!lifecycle.getPendingGenerationSnapshot() || lifecycle.isStopRequested() || lifecycle.isRunActive()) {
            lifecycle.clearLatestAssistantFallback();
            return;
        }

        if (lifecycle.getInternalPromptTransformDepth() > 0 || isBodyGenerationFlagBlocking()) {
            if (lifecycle.isWithinLatestAssistantFallbackWindow()) {
                scheduleLatestAssistantPostProcessingFallback(DEFERRED_POST_PROCESSING_RETRY_MS);
            } else {
                lifecycle.clearLatestAssistantFallback();
            }
            return;
        }

        const queueResult = queueLatestAssistantPostProcessingFromSnapshot();
        scheduleDeferredPostProcessingFlush();

        if (queueResult.retry && lifecycle.isWithinLatestAssistantFallbackWindow()) {
            scheduleLatestAssistantPostProcessingFallback(DEFERRED_POST_PROCESSING_RETRY_MS);
        } else {
            lifecycle.clearLatestAssistantFallback();
        }
    });
}

function hasPostGenerationRecoveryWork() {
    if (isCurrentGenerationChatStale()) {
        clearPendingPostProcessingForChatChange();
        return false;
    }
    if (lifecycle.isInvalidatedByChatChange()) {
        return false;
    }

    if (clearStalePendingGenerationSnapshot()) {
        return false;
    }

    return Boolean(
        !lifecycle.isStopRequested() &&
        (
            lifecycle.getDeferredPostProcessingSize() > 0 ||
            lifecycle.getPendingGenerationSnapshot()?.activeAgentIds?.length > 0
        ),
    );
}

function schedulePostGenerationRecoveryCheck(delayMs = 0) {
    if (!hasPostGenerationRecoveryWork() || lifecycle.isRunActive()) {
        return;
    }

    lifecycle.schedulePostGenerationRecovery(delayMs, () => {
        if (!hasPostGenerationRecoveryWork() || lifecycle.isRunActive()) {
            return;
        }

        queueLatestAssistantPostProcessingFromSnapshot();
        scheduleDeferredPostProcessingFlush();
    });
}

function hasRecoverableAssistantPostProcessingCandidate() {
    if (isCurrentGenerationChatStale()) {
        clearPendingPostProcessingForChatChange();
        return false;
    }
    if (lifecycle.isInvalidatedByChatChange()) {
        return false;
    }

    const snapshot = lifecycle.getPendingGenerationSnapshot();
    if (clearStalePendingGenerationSnapshot() || !snapshot || lifecycle.isStopRequested() || lifecycle.getInternalPromptTransformDepth() > 0) {
        return false;
    }

    const activationSnapshot = cloneActivationSnapshot(snapshot, snapshot.generationType);
    if (!isAssistantPostProcessingGenerationType(activationSnapshot.generationType)) {
        return false;
    }

    if (activationSnapshot.activeAgentIds.length === 0) {
        return false;
    }

    const messageIndex = getLatestAssistantMessageIndex();
    if (messageIndex < 0) {
        return false;
    }

    const message = chat[messageIndex];
    if (!isGenerationAssistantCandidate(messageIndex, message)) {
        return false;
    }

    const runKey = getPostProcessingRunKey(message, activationSnapshot.generationType, activationSnapshot);
    const indexRunKey = getPostProcessingIndexRunKey(message, messageIndex, activationSnapshot.generationType, activationSnapshot);
    return !hasProcessedPostProcessingRun(message, runKey, messageIndex, indexRunKey);
}

function hasActiveStreamingProcessorIgnoringGenerationFlag(messageIndex) {
    const liveStreamingProcessor = getStreamingTarget(messageIndex);
    if (!liveStreamingProcessor) {
        return false;
    }

    return Boolean(
        !liveStreamingProcessor.isFinished &&
        !liveStreamingProcessor.isStopped &&
        !liveStreamingProcessor.abortController?.signal?.aborted,
    );
}

function canRecoverMissedGenerationEnd() {
    if (!lifecycle.isRunActive() || !hasRecoverableAssistantPostProcessingCandidate()) {
        return false;
    }

    const messageIndex = getLatestAssistantMessageIndex();
    const message = chat[messageIndex];

    if (hasActiveStreamingProcessorIgnoringGenerationFlag(messageIndex)) {
        return false;
    }

    if (message?.gen_finished) {
        return true;
    }

    if (document.body?.dataset?.generating !== 'true') {
        return true;
    }

    return Date.now() - lifecycle.getGenerationStartedAt() > BODY_GENERATING_FLAG_GRACE_MS;
}

function recoverMissedGenerationEnd(reason = 'fallback') {
    if (clearStalePendingGenerationSnapshot() || !canRecoverMissedGenerationEnd()) {
        return false;
    }

    console.warn(`[InChatAgents] Recovering missed generation end via ${reason}; flushing queued post-processing.`);
    lifecycle.recoverMissedEnd();
    releaseToolAgentRegistrations();
    queueLatestAssistantPostProcessingFromSnapshot();
    scheduleDeferredPostProcessingFlush();
    observePostGenerationRecoveryTargets();
    schedulePostGenerationRecoveryCheck();
    lifecycle.resetLatestAssistantFallbackDeadline();
    scheduleLatestAssistantPostProcessingFallback();
    return true;
}

function scheduleMissedGenerationEndRecoveryCheck(delayMs = MISSED_GENERATION_END_RECOVERY_MS) {
    if (!lifecycle.isRunActive() || lifecycle.isStopRequested()) {
        return;
    }

    lifecycle.scheduleMissedGenerationEndRecovery(delayMs, () => {
        if (recoverMissedGenerationEnd('watchdog')) {
            return;
        }

        if (lifecycle.isRunActive() && hasRecoverableAssistantPostProcessingCandidate()) {
            scheduleMissedGenerationEndRecoveryCheck();
        }
    });
}

function isStreamingActiveForRecoveryObserver() {
    const liveStreamingProcessor = streamingProcessor;
    if (!liveStreamingProcessor) {
        return false;
    }

    return Boolean(
        !liveStreamingProcessor.isFinished &&
        !liveStreamingProcessor.isStopped &&
        !liveStreamingProcessor.abortController?.signal?.aborted,
    );
}

function observePostGenerationRecoveryTargets() {
    if (!postGenerationRecoveryObserver) {
        return;
    }

    // SillyBunny: disarm only #chat while streaming tokens; keep document.body[data-generating]
    // observed so missed-end recovery still triggers if streaming ends abnormally.
    const streamingActive = isStreamingActiveForRecoveryObserver();
    try {
        postGenerationRecoveryObserver.disconnect();
        if (document.body) {
            postGenerationRecoveryObserver.observe(document.body, {
                attributes: true,
                attributeFilter: ['data-generating'],
            });
        }

        if (!streamingActive) {
            const chatElement = document.getElementById?.('chat') ?? document.querySelector?.('#chat');
            if (chatElement) {
                postGenerationRecoveryObserver.observe(chatElement, {
                    childList: true,
                    subtree: false,
                });
            }
        }
        postGenerationRecoveryObserverArmed = !streamingActive;
    } catch (error) {
        console.warn('[InChatAgents] Could not start post-generation recovery observer:', error);
    }
}

function initPostGenerationRecoveryHooks() {
    if (postGenerationRecoveryHooksInitialized) {
        return;
    }

    postGenerationRecoveryHooksInitialized = true;
    const scheduleRecovery = () => {
        if (!recoverMissedGenerationEnd('event')) {
            scheduleMissedGenerationEndRecoveryCheck();
        }
        schedulePostGenerationRecoveryCheck();
    };
    const observeAndScheduleRecovery = () => {
        observePostGenerationRecoveryTargets();
        scheduleRecovery();
    };

    if (typeof MutationObserver === 'function') {
        try {
            postGenerationRecoveryObserver = new MutationObserver(scheduleRecovery);
            observePostGenerationRecoveryTargets();
        } catch (error) {
            console.warn('[InChatAgents] Could not start post-generation recovery observer:', error);
        }
    }

    const docTarget = typeof document !== 'undefined' ? document : null;
    if (typeof docTarget?.addEventListener === 'function') {
        docTarget.addEventListener('visibilitychange', scheduleRecovery);
        docTarget.addEventListener('DOMContentLoaded', observeAndScheduleRecovery);
    }

    const windowTarget = globalThis.window ?? globalThis;
    if (typeof windowTarget?.addEventListener === 'function') {
        windowTarget.addEventListener('pageshow', scheduleRecovery);
        windowTarget.addEventListener('focus', scheduleRecovery);
    }

    postGenerationRecoveryCleanup = () => {
        postGenerationRecoveryObserver?.disconnect();
        postGenerationRecoveryObserver = null;
        postGenerationRecoveryObserverArmed = false;
        docTarget?.removeEventListener?.('visibilitychange', scheduleRecovery);
        docTarget?.removeEventListener?.('DOMContentLoaded', observeAndScheduleRecovery);
        windowTarget?.removeEventListener?.('pageshow', scheduleRecovery);
        windowTarget?.removeEventListener?.('focus', scheduleRecovery);
        postGenerationRecoveryHooksInitialized = false;
    };
}

/**
 * Checks whether an agent should activate this turn.
 * @param {import('./agent-store.js').InChatAgent} agent
 * @param {string} generationType
 * @returns {boolean}
 */
function shouldActivate(agent, generationType) {
    const conditions = agent.conditions;

    if (conditions.generationTypes?.length > 0 && !conditions.generationTypes.includes(generationType)) {
        return false;
    }

    if (conditions.triggerProbability < 100 && Math.random() * 100 > conditions.triggerProbability) {
        return false;
    }

    if (conditions.triggerKeywords?.length > 0) {
        const triggerMessage = isCompanionAgent(agent)
            ? getLatestUserMessageText()
            : String(chat[chat.length - 1]?.mes ?? '');
        const lowerMessage = triggerMessage.toLowerCase();
        const hasKeyword = conditions.triggerKeywords.some(keyword => isCompanionAgent(agent)
            ? companionTriggerMatches(keyword, triggerMessage)
            : lowerMessage.includes(String(keyword ?? '').toLowerCase()));
        if (!hasKeyword) {
            return false;
        }
    }

    return true;
}

function getLatestAssistantMessageIndex() {
    for (let index = chat.length - 1; index >= 0; index--) {
        const message = chat[index];
        if (message && !message.is_user && !message.is_system) {
            return index;
        }
    }

    return -1;
}

function isGenerationAssistantCandidate(messageIndex, message) {
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    if (messageIndex >= lifecycle.getGenerationStartChatLength()) {
        return true;
    }

    if (message === lifecycle.getGenerationStartLastAssistantMessage()) {
        return getMessageRevisionKey(message) !== lifecycle.getGenerationStartLastAssistantRevision();
    }

    const startLastAssistantIndex = lifecycle.getGenerationStartLastAssistantIndex();
    return startLastAssistantIndex >= 0 &&
        messageIndex === startLastAssistantIndex &&
        messageIndex === chat.length - 1;
}

function queueLatestAssistantPostProcessingFromSnapshot() {
    if (isCurrentGenerationChatStale()) {
        clearPendingPostProcessingForChatChange();
        return { queued: false, retry: false };
    }
    if (lifecycle.isInvalidatedByChatChange()) {
        return { queued: false, retry: false };
    }

    const snapshot = lifecycle.getPendingGenerationSnapshot();
    if (clearStalePendingGenerationSnapshot() || !snapshot || lifecycle.isStopRequested()) {
        return { queued: false, retry: false };
    }

    const activationSnapshot = cloneActivationSnapshot(snapshot, snapshot.generationType);
    if (!isAssistantPostProcessingGenerationType(activationSnapshot.generationType)) {
        return { queued: false, retry: false };
    }

    if (activationSnapshot.activeAgentIds.length === 0) {
        return { queued: false, retry: false };
    }

    const messageIndex = getLatestAssistantMessageIndex();
    if (messageIndex < 0) {
        return { queued: false, retry: true };
    }

    const message = chat[messageIndex];
    if (!isGenerationAssistantCandidate(messageIndex, message)) {
        return { queued: false, retry: true };
    }

    if (wasStreamingMessageStopped(messageIndex)) {
        return { queued: false, retry: false };
    }

    const runKey = getPostProcessingRunKey(message, activationSnapshot.generationType, activationSnapshot);
    const indexRunKey = getPostProcessingIndexRunKey(message, messageIndex, activationSnapshot.generationType, activationSnapshot);

    if (hasProcessedPostProcessingRun(message, runKey, messageIndex, indexRunKey)) {
        return { queued: false, retry: false };
    }

    deferPostProcessing(messageIndex, activationSnapshot.generationType, activationSnapshot);
    return { queued: true, retry: false };
}

function buildActivationSnapshot(generationType) {
    const normalizedGenerationType = normalizeGenerationType(generationType);
    const chatId = getCurrentSnapshotChatId();
    if (!areAgentsGloballyEnabled()) {
        return {
            generationType: normalizedGenerationType,
            activeAgentIds: [],
            chatId,
        };
    }

    const activeAgents = getEnabledAgents().filter(agent => shouldActivate(agent, normalizedGenerationType));

    return {
        generationType: normalizedGenerationType,
        activeAgentIds: activeAgents.map(agent => agent.id),
        chatId,
    };
}

function getSnapshotAgents(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.activeAgentIds)) {
        return [];
    }

    return snapshot.activeAgentIds
        .map(id => getAgentById(id))
        .filter(Boolean);
}

function getActiveAgentsForMessage(generationType, activationSnapshot = null) {
    const snapshot = activationSnapshot ?? lifecycle.getPendingGenerationSnapshot() ?? buildActivationSnapshot(generationType);
    return getSnapshotAgents(snapshot);
}

function readGroupMembers({ groupId, groups, characters }) {
    if (!groupId || !Array.isArray(groups) || !Array.isArray(characters)) {
        return null;
    }

    const group = groups.find(entry => String(entry?.id) === String(groupId));
    if (!Array.isArray(group?.members)) {
        return null;
    }

    const mutedAvatars = new Set(group.disabled_members ?? []);
    return group.members.flatMap(avatar => {
        const character = characters.find(entry => entry?.avatar === avatar);
        return character
            ? [{
                name: character.name,
                muted: mutedAvatars.has(avatar),
                description: character.description ?? character.data?.description,
                personality: character.personality ?? character.data?.personality,
                scenario: character.scenario ?? character.data?.scenario,
            }]
            : [];
    });
}

function readAuthorsNote(messageIndex) {
    if (!Number.isInteger(messageIndex)) {
        return '';
    }

    return itemizedPrompts.find(item => Number(item?.mesId) === messageIndex)?.authorsNoteString ?? '';
}

// A message in the chat has the lore of the generation that produced it, or none. Text that is not
// in the chat yet (an impersonation draft) belongs to the generation that runs now.
function readActivatedLore(message, messageIndex) {
    if (Number.isInteger(messageIndex)) {
        return replyActivatedLore.get(message) ?? [];
    }

    const lore = lifecycle.getActivatedLore();
    return lore?.chatId === getCurrentSnapshotChatId() ? lore.entries : [];
}

function bindActivatedLoreToReply(messageIndex, generationType) {
    const message = chat[Number(messageIndex)];
    if (!message || message.is_user || !isAssistantPostProcessingGenerationType(generationType)) {
        return;
    }

    const lore = lifecycle.getActivatedLore();
    if (lore?.chatId === getCurrentSnapshotChatId() && lore.entries.length > 0) {
        replyActivatedLore.set(message, lore.entries);
    } else {
        replyActivatedLore.delete(message);
    }
    lifecycle.setActivatedLore(null);
}

// The synthetic message of a pass over user text carries the persona name, which is not {{char}}.
function readCharName(message, context) {
    return (message?.is_user ? '' : String(message?.name ?? '').trim()) || context.name2;
}

function readAgentPromptSources(agent, message, generationType) {
    let loadedContext = null;
    const context = () => loadedContext ??= getContext() ?? {};

    // Every value is read when a macro uses it, so a prompt that uses none of them pays nothing.
    return {
        agent,
        chat,
        chatMetadata: chat_metadata,
        generationType,
        readCompanionResults: target => getAgentExtraValue(target, COMPANION_RESULTS_EXTRA_KEY),
        get endIndex() { return getRecentChatEndIndex(message, undefined); },
        get userName() { return context().name1; },
        get charName() { return readCharName(message, context()); },
        get agents() { return getEnabledAgents(); },
        get groupMembers() { return readGroupMembers(context()); },
        get activatedLore() { return readActivatedLore(message, getRecentChatEndIndex(message, undefined)); },
        get authorsNote() { return readAuthorsNote(getRecentChatEndIndex(message, undefined)); },
        get chatCompletionSettings() { return context().mainApi === 'openai' ? context().chatCompletionSettings ?? null : null; },
    };
}

export function buildPromptDynamicMacros(messageText = '', message = null, agent = null, generationType = 'normal') {
    const normalizedGenerationType = normalizeGenerationType(generationType);
    const assistantName = String(message?.name ?? '').trim();
    const agentName = String(agent?.name ?? '').trim();

    return {
        ...buildAgentContextMacros(readAgentPromptSources(agent, message, normalizedGenerationType)),
        currentMessage: messageText,
        lastMessage: messageText,
        latestMessage: messageText,
        response: messageText,
        currentResponse: messageText,
        latestResponse: messageText,
        assistantMessage: messageText,
        assistantName,
        agentName,
        generationType: normalizedGenerationType,
    };
}

function updateMessageRegexSnapshot(message, activeAgents, generationType) {
    message.extra ??= {};
    const inlineAgents = activeAgents.filter(agent => !isCompanionAgent(agent));
    const regexScriptRefs = inlineAgents.flatMap(agent => {
        const scripts = getAgentRegexScripts(agent);
        cacheAgentRegexScripts(agent?.id, scripts);
        return buildRegexScriptRefsForAgent(agent?.id, scripts);
    });

    if (regexScriptRefs.length === 0) {
        if (hasAgentExtraValue(message, MESSAGE_EXTRA_KEY)) {
            deleteAgentExtraValue(message, MESSAGE_EXTRA_KEY);
            return true;
        }

        return false;
    }

    const previousSnapshot = getAgentExtraValue(message, MESSAGE_EXTRA_KEY);
    const nextSnapshot = {
        activeAgentIds: inlineAgents.map(agent => agent.id),
        generationType: normalizeGenerationType(generationType),
        regexScriptRefs,
        edited: Boolean(previousSnapshot?.edited),
    };

    const previousComparable = previousSnapshot
        ? {
            activeAgentIds: previousSnapshot.activeAgentIds,
            generationType: previousSnapshot.generationType,
            regexScriptRefs: previousSnapshot.regexScriptRefs,
            edited: Boolean(previousSnapshot.edited),
        }
        : null;

    if (JSON.stringify(previousComparable) === JSON.stringify(nextSnapshot)) {
        return false;
    }

    setAgentExtraValue(message, MESSAGE_EXTRA_KEY, nextSnapshot);
    return true;
}

function ensureMessageRegexSnapshot(messageIndex, generationType, activationSnapshot = null, options = {}) {
    const { refresh = true, save = true } = options;
    if (!isAssistantPostProcessingGenerationType(activationSnapshot?.generationType ?? generationType)) {
        return false;
    }

    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return false;
    }

    const message = chat[numericMessageIndex];
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const resolvedActivationSnapshot = activationSnapshot
        ? cloneActivationSnapshot(activationSnapshot, generationType)
        : getDeferredActivationSnapshot(generationType);
    const activeAgents = getActiveAgentsForMessage(generationType, resolvedActivationSnapshot);

    if (!updateMessageRegexSnapshot(message, activeAgents, generationType)) {
        if (save && pendingRegexSnapshotSaves.has(message)) {
            pendingRegexSnapshotSaves.delete(message);
            saveChatDebouncedForAgent();
        }

        return false;
    }

    if (save) {
        pendingRegexSnapshotSaves.delete(message);
        saveChatDebouncedForAgent();
    } else {
        pendingRegexSnapshotSaves.add(message);
    }

    if (refresh) {
        scheduleMessageRefresh(numericMessageIndex, message, { deferBackup: shouldDeferAgentRegularBackup(), skipReloadFallback: true });
    }

    return true;
}

function isRegexRefreshAgentCandidate(agent, generationType, { respectGenerationTypes = true } = {}) {
    if (!agent || isCompanionAgent(agent) || getAgentRegexScripts(agent).length === 0) {
        return false;
    }

    if (!respectGenerationTypes) {
        return true;
    }

    const normalizedGenerationType = normalizeGenerationType(generationType);
    const generationTypes = agent.conditions?.generationTypes;
    return !Array.isArray(generationTypes)
        || generationTypes.length === 0
        || generationTypes.includes(normalizedGenerationType);
}

function getRegexSnapshotRefreshAgents(message, agentId, generationType, { includeForcedAgent = false, respectGenerationTypes = true } = {}) {
    const enabledAgentsById = new Map(getEnabledAgents().map(agent => [agent.id, agent]));
    const previousSnapshot = getAgentExtraValue(message, MESSAGE_EXTRA_KEY);
    const agentIds = new Set(Array.isArray(previousSnapshot?.activeAgentIds) ? previousSnapshot.activeAgentIds : []);

    if (agentId) {
        agentIds.add(agentId);
    }

    const refreshAgents = [];
    for (const id of agentIds) {
        let agent = enabledAgentsById.get(id);

        if (!agent && includeForcedAgent && id === agentId) {
            agent = getAgentById(id);
        }

        if (isRegexRefreshAgentCandidate(agent, generationType, { respectGenerationTypes })) {
            refreshAgents.push(agent);
        }
    }

    return refreshAgents;
}

function refreshRegexSnapshotForAgentOnMessage(agentId, messageIndex, options = {}) {
    const {
        generationType = 'normal',
        includeForcedAgent = false,
        refresh = true,
        respectGenerationTypes = true,
        save = true,
        markPendingSave = !save,
    } = options;
    const normalizedGenerationType = normalizeGenerationType(generationType);
    if (!isAssistantPostProcessingGenerationType(normalizedGenerationType)) {
        return false;
    }

    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return false;
    }

    const message = chat[numericMessageIndex];
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const activeAgents = getRegexSnapshotRefreshAgents(message, agentId, normalizedGenerationType, {
        includeForcedAgent,
        respectGenerationTypes,
    });

    if (!updateMessageRegexSnapshot(message, activeAgents, normalizedGenerationType)) {
        return false;
    }

    if (save) {
        pendingRegexSnapshotSaves.delete(message);
        saveChatDebouncedForAgent();
    } else if (markPendingSave) {
        pendingRegexSnapshotSaves.add(message);
    }

    if (refresh) {
        scheduleMessageRefresh(numericMessageIndex, message, { deferBackup: shouldDeferAgentRegularBackup(), skipReloadFallback: true });
    }

    return true;
}

export function refreshRegexSnapshotsForAgent(agentId, { generationType = 'normal' } = {}) {
    let refreshed = 0;
    for (let messageIndex = 0; messageIndex < chat.length; messageIndex++) {
        if (refreshRegexSnapshotForAgentOnMessage(agentId, messageIndex, {
            generationType,
            markPendingSave: false,
            save: false,
        })) {
            refreshed++;
        }
    }

    if (refreshed > 0) {
        saveChatDebouncedForAgent();
    }

    return refreshed;
}

function resolveAgentConnectionProfile(agent) {
    return isCompanionAgent(agent)
        ? resolveCompanionConnectionProfileForRequest(agent?.connectionProfile)
        : resolveConnectionProfileForRequest(agent?.connectionProfile);
}

// For a run that makes no request, so it names the profile without a read.
function getAgentConnectionProfileLastKnown(agent) {
    return isCompanionAgent(agent)
        ? resolveCompanionConnectionProfile(agent?.connectionProfile)
        : resolveConnectionProfile(agent?.connectionProfile);
}

function runsAsFinalPromptTransform(agent) {
    return FINAL_PROMPT_TRANSFORM_TEMPLATE_IDS.has(String(agent?.sourceTemplateId ?? '').trim());
}

function getPromptTransformAgents(activeAgents) {
    const promptTransformAgents = activeAgents.filter(agent =>
        !isCompanionAgent(agent) &&
        (agent.phase === 'post' || agent.phase === 'both') &&
        agent.postProcess?.promptTransformEnabled &&
        String(agent.prompt ?? '').trim(),
    );

    return [
        ...promptTransformAgents.filter(agent => !runsAsFinalPromptTransform(agent)),
        ...promptTransformAgents.filter(runsAsFinalPromptTransform),
    ];
}

function getPromptTransformAgentsForMessage(activeAgents, generationType) {
    if (isGreetingGenerationType(generationType)) {
        // Greeting messages should remain untouched by prompt-based rewrites/appends.
        return [];
    }

    if (isImpersonateGenerationType(generationType)) {
        return [];
    }

    return getPromptTransformAgents(activeAgents);
}

function agentOptedIntoImpersonatePasses(agent) {
    if (agent?.conditions?.runOnImpersonate) {
        return true;
    }

    const sourceTemplateId = String(agent?.sourceTemplateId ?? '').trim();
    return IMPERSONATE_PROMPT_TRANSFORM_TEMPLATE_IDS.has(sourceTemplateId);
}

function getPromptTransformAgentsForImpersonate(activeAgents) {
    return getPromptTransformAgents(activeAgents).filter(agentOptedIntoImpersonatePasses);
}

function getRegexAgentsForImpersonate(activeAgents) {
    return activeAgents.filter(agent =>
        !isCompanionAgent(agent) &&
        !isToolAgent(agent) &&
        agentOptedIntoImpersonatePasses(agent) &&
        getAgentRegexScripts(agent).length > 0,
    );
}

/**
 * Applies the given agents' ST-style regex scripts directly to a plain text value
 * (impersonation composer text or a companion result), outside the message
 * regex-snapshot display pipeline. Runs the display-mode pass first so the common
 * markdownOnly scripts apply, then the raw-text pass for scripts with both mode
 * flags off.
 * @param {object[]} agents
 * @param {string} text
 * @param {{ characterOverride?: string }} [options]
 * @returns {string}
 */
function applyAgentRegexScriptsToText(agents, text, { characterOverride = '' } = {}) {
    let output = String(text ?? '');
    if (!output) {
        return output;
    }

    const baseOptions = {
        characterOverride,
        substituteParamsFn: substituteParams,
        substituteParamsExtendedFn: substituteParamsExtended,
    };

    for (const agent of agents) {
        const scripts = getAgentRegexScripts(agent);
        if (scripts.length === 0) {
            continue;
        }

        output = applyRegexScriptList(output, scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, { ...baseOptions, isMarkdown: true });
        output = applyRegexScriptList(output, scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, baseOptions);
    }

    return output;
}

function companionOutputPassTargetsCompanion(agent, companionReferenceIdSet) {
    const targetIds = Array.isArray(agent?.conditions?.companionOutputTargetAgentIds)
        ? agent.conditions.companionOutputTargetAgentIds.map(id => String(id ?? '').trim().toLowerCase()).filter(Boolean)
        : [];

    if (targetIds.length === 0) {
        return true;
    }

    return targetIds.some(id => companionReferenceIdSet.has(id));
}

function getCompanionOutputPostPassAgents(companionAgent) {
    if (!areAgentsGloballyEnabled()) {
        return [];
    }

    const companionReferenceIdSet = new Set(getCompanionReferenceIds(companionAgent).map(id => id.toLowerCase()));

    return getEnabledAgents().filter(agent =>
        agent.id !== companionAgent?.id &&
        !isCompanionAgent(agent) &&
        !isToolAgent(agent) &&
        agent?.conditions?.runOnCompanionOutputs &&
        companionOutputPassTargetsCompanion(agent, companionReferenceIdSet),
    );
}

function getPreGenerationInterceptAgents(activeAgents) {
    return activeAgents.filter(agent =>
        !isToolAgent(agent) &&
        !isCompanionAgent(agent) &&
        (agent.phase === 'pre' || agent.phase === 'both') &&
        agent.preProcess?.mode === 'intercept' &&
        agent.preProcess?.interceptTiming !== POST_MAIN_GENERATION_INTERCEPT_TIMING &&
        String(agent.prompt ?? '').trim(),
    ).sort((a, b) => Number(a?.injection?.order ?? 100) - Number(b?.injection?.order ?? 100));
}

function getPostMainGenerationInterceptAgents(activeAgents) {
    return activeAgents.filter(agent =>
        !isToolAgent(agent) &&
        !isCompanionAgent(agent) &&
        (agent.phase === 'pre' || agent.phase === 'both') &&
        agent.preProcess?.mode === 'intercept' &&
        agent.preProcess?.interceptTiming === POST_MAIN_GENERATION_INTERCEPT_TIMING &&
        String(agent.prompt ?? '').trim(),
    ).sort((a, b) => Number(a?.injection?.order ?? 100) - Number(b?.injection?.order ?? 100));
}

function describePromptTransformMode(mode) {
    return mode === 'append' ? 'prompt append' : 'prompt rewrite';
}

function shouldShowPromptTransformNotifications(agent) {
    return Boolean(
        getGlobalSettings()?.promptTransformShowNotifications &&
        agent?.postProcess?.promptTransformEnabled &&
        agent?.postProcess?.promptTransformShowNotifications,
    );
}

function shouldShowPreInterceptNotifications(agent) {
    return Boolean(
        getGlobalSettings()?.promptTransformShowNotifications &&
        agent?.preProcess?.mode === 'intercept',
    );
}

function shouldShowPostMainInterceptMessageFirst() {
    return getGlobalSettings()?.postMainInterceptShowMessageFirst !== false;
}

function describePromptTransformTarget(profileId = '', runner = '') {
    if (runner === 'main') {
        return 'the main model';
    }

    if (profileId) {
        return `profile "${getConnectionProfileDisplayName(profileId)}"`;
    }

    return 'the main model';
}

function getPromptTransformProfileLabel(profileId = '') {
    return profileId ? getConnectionProfileDisplayName(profileId) : 'Main model';
}

function getPromptTransformModelLabel(agent, profileId = '') {
    const modelOverride = String(agent?.modelOverride ?? '').trim();
    if (modelOverride) {
        return modelOverride;
    }

    if (!profileId) {
        return getPromptTransformProfileLabel(profileId);
    }

    const modelName = getConnectionProfileModelName(profileId);
    const profileLabel = getConnectionProfileDisplayName(profileId);
    if (modelName && profileLabel) {
        return `${modelName} (${profileLabel})`;
    }

    return modelName || profileLabel || getPromptTransformProfileLabel(profileId);
}

function getPromptTransformRunMetadata(agent, profileId = '') {
    return {
        order: Number(agent?.injection?.order ?? 0),
        profileLabel: getPromptTransformProfileLabel(profileId),
        modelLabel: getPromptTransformModelLabel(agent, profileId),
    };
}

function showPromptTransformRunningToast(agent, mode, profileId = '', options = {}) {
    const agentName = agent?.name || 'In-Chat Agent';
    const modeLabel = describePromptTransformMode(mode);
    const targetLabel = describePromptTransformTarget(profileId, profileId ? 'profile' : 'main');
    const metadata = getPromptTransformRunMetadata(agent, profileId);
    const cancelButtonClass = 'ica--toast-cancel-agent';
    const kind = ['preIntercept', 'postMainIntercept'].includes(String(options?.kind))
        ? String(options.kind)
        : 'postGen';
    const applyMode = ['wrap', 'patch'].includes(String(options?.applyMode))
        ? String(options.applyMode)
        : 'replace';
    const skipChanges = Boolean(options?.skipChanges && kind === 'postMainIntercept');
    const cancelHandler = typeof options?.onCancel === 'function'
        ? options.onCancel
        : cancelAgentGeneration;
    const runningLabel = skipChanges
        ? 'Generating main output for pre-generation intercept'
        : kind === 'preIntercept'
            ? `Running pre-generation ${applyMode} intercept…`
            : kind === 'postMainIntercept'
                ? `Running post-main ${applyMode} intercept…`
                : `Running ${modeLabel} via ${targetLabel}…`;
    const cancelLabel = skipChanges ? 'Skip Changes' : t`Cancel Agent`;
    const messageHtml = `
        <div>${escapeToastHtml(runningLabel)}</div>
        <div>${escapeToastHtml(`Order ${metadata.order} | Model: ${metadata.modelLabel}`)}</div>
        <button type="button" class="menu_button menu_button_icon caution ${cancelButtonClass}">
            <span>${escapeToastHtml(cancelLabel)}</span>
        </button>
    `;

    const toast = toastr.info(messageHtml, agentName, {
        timeOut: 0,
        extendedTimeOut: 0,
        tapToDismiss: false,
        closeButton: true,
        escapeHtml: false,
        onShown() {
            const toastElement = this instanceof HTMLElement ? this : this?.[0];
            const cancelButton = toastElement?.querySelector?.(`.${cancelButtonClass}`);
            cancelButton?.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                cancelHandler();
            });
        },
    });

    if (toast) {
        lifecycle.trackPromptTransformToast(toast);
        const label = skipChanges ? null : toast[0]?.querySelector?.(`.${cancelButtonClass} > span`);
        if (label) cancelLabels.add(label);
        syncCancelLabels();
    }

    return toast;
}

function clearPromptTransformRunningToast(toast) {
    cancelLabels.delete(toast?.[0]?.querySelector?.('.ica--toast-cancel-agent > span'));
    lifecycle.clearPromptTransformToast(toast);
}

async function commitOpenEditorForMessage(messageIndex) {
    if (!Number.isInteger(Number(messageIndex))) {
        return;
    }

    const editorDoneButton = $(`.mes[mesid="${Number(messageIndex)}"] .mes_edit_done:visible`).first();
    if (!editorDoneButton.length) {
        return;
    }

    editorDoneButton.trigger('click');
    await Promise.resolve();
}

function syncPromptTransformMessageState(message, messageIndex) {
    if (!message || message.is_user || message.is_system) {
        return;
    }

    if (message.extra?.display_text) {
        delete message.extra.display_text;
    }

    syncAssistantMessageTextToSwipe(message);
}

async function syncPromptTransformMessageStateAsync(message, messageIndex) {
    syncPromptTransformMessageState(message, messageIndex);

    if (!message || message.is_user || message.is_system) {
        return;
    }

    await updateMessageTokenAccounting(message);

    if (messageIndex === null || messageIndex === undefined || messageIndex === '') {
        return;
    }

    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex)) {
        return;
    }

    const messageElement = document.querySelector(`.mes[mesid="${numericMessageIndex}"]`);
    const context = getContext();
    if (messageElement && typeof context?.updateMessageMetaBadges === 'function') {
        context.updateMessageMetaBadges(messageElement, message);
    }
}

function syncAssistantMessageStateToSwipe(message, messageIndex) {
    if (!message || message.is_user || message.is_system) {
        return;
    }

    ensureSwipes(message);

    if (typeof message.swipe_id === 'number' && Array.isArray(message.swipes) && typeof message.swipes[message.swipe_id] === 'string') {
        message.swipes[message.swipe_id] = message.mes;
    }

    syncMesToSwipe(messageIndex);
}

/** @param {unknown} [error] What an `error` result failed with. */
function showPromptTransformResultToast(agent, result, error) {
    const agentName = agent?.name || result?.agentName || 'In-Chat Agent';

    switch (result?.status) {
        case 'changed':
            toastr.success(t`${agentName} made changes`, '', { timeOut: 3000 });
            break;
        case 'unchanged':
            toastr.info(t`${agentName} made no changes`, '', { timeOut: 2000 });
            break;
        case 'empty-response':
            toastr.warning(t`The model returned an empty reply`, t`${agentName} could not finish`, {
                timeOut: 7000,
                extendedTimeOut: 10000,
            });
            break;
        case 'error':
            reportFailure(t`${agentName} could not finish`, error, { timeOut: 10000, extendedTimeOut: 12000 });
            break;
    }
}

function updatePromptTransformRuns(message, runs) {
    message.extra ??= {};

    if (!Array.isArray(runs) || runs.length === 0) {
        if (hasAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY)) {
            deleteAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY);
            return true;
        }

        return false;
    }

    setAgentExtraValue(message, PROMPT_RUNS_EXTRA_KEY, runs.map(result => sanitizePromptTransformRunForStorage(result)));
    return true;
}

function updatePromptTransformHistory(message, run) {
    if (!message || !run || !run.changed) {
        return false;
    }

    const storedHistory = getAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY);
    const history = getPromptTransformHistoryForText(storedHistory, run.beforeText);
    const nextEntry = {
        agentId: run.agentId,
        agentName: run.agentName,
        mode: run.mode,
        order: run.order,
        profileLabel: run.profileLabel,
        modelLabel: run.modelLabel,
        beforeText: normalizeContentText(run.beforeText),
        afterText: normalizeContentText(run.nextMessageText),
        timestamp: run.timestamp,
    };

    history.push(nextEntry);

    const scopedHistory = getPromptTransformHistoryForText(history, run.nextMessageText);
    if (!scopedHistory.includes(nextEntry)) {
        scopedHistory.length = 0;
        scopedHistory.push(nextEntry);
    }

    while (scopedHistory.length > MAX_TRANSFORM_HISTORY) {
        scopedHistory.shift();
    }

    setAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY, scopedHistory);
    return true;
}

function shouldRefreshTransformHistoryUi(messageIndex, message) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex) || !message || message.is_user || message.is_system) {
        return false;
    }

    const messageElement = document.querySelector(`.mes[mesid="${numericMessageIndex}"]`);
    return Boolean(messageElement && hasAgentDocumentHistory(message) && !messageElement.querySelector('.agent-transform-badge'));
}

function getAppliedPromptTransformHistory(history, currentText) {
    const entries = Array.isArray(history) ? history : [];
    const scopedHistory = [];
    let expectedAfterText = normalizeContentText(currentText);
    let lastMatchedIndex = -1;

    // Keep only the contiguous edit chain that produced the active message text.
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (!entry || typeof entry !== 'object') {
            continue;
        }

        const afterText = normalizeContentText(entry.afterText);
        if (afterText !== expectedAfterText) {
            continue;
        }

        if (lastMatchedIndex === -1) {
            lastMatchedIndex = i;
        }
        scopedHistory.unshift(entry);
        expectedAfterText = normalizeContentText(entry.beforeText);
    }

    return { entries: scopedHistory, lastMatchedIndex };
}

function getRedoPromptTransformHistory(history, currentText, startIndex = 0) {
    const entries = Array.isArray(history) ? history : [];
    const redoEntries = [];
    let expectedBeforeText = normalizeContentText(currentText);

    for (let i = Math.max(0, startIndex); i < entries.length; i++) {
        const entry = entries[i];
        if (!entry || typeof entry !== 'object') {
            continue;
        }

        const beforeText = normalizeContentText(entry.beforeText);
        const afterText = normalizeContentText(entry.afterText);
        if (beforeText !== expectedBeforeText || afterText === expectedBeforeText) {
            continue;
        }

        redoEntries.push(entry);
        expectedBeforeText = afterText;
    }

    return redoEntries;
}

function getPromptTransformHistoryForText(history, currentText) {
    return getAppliedPromptTransformHistory(history, currentText).entries;
}

export function getPromptTransformHistoryForMessage(message) {
    const storedHistory = getAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY);
    const applied = getAppliedPromptTransformHistory(storedHistory, message?.mes);
    const redoEntries = getRedoPromptTransformHistory(
        storedHistory,
        message?.mes,
        applied.lastMatchedIndex >= 0 ? applied.lastMatchedIndex + 1 : 0,
    );
    return [...applied.entries, ...redoEntries];
}

function getPreGenerationInterceptHistoryFromValue(history) {
    return Array.isArray(history)
        ? history.filter(entry => entry && typeof entry === 'object')
        : [];
}

export function getPreGenerationInterceptHistoryForMessage(message) {
    return getPreGenerationInterceptHistoryFromValue(
        getAgentExtraValue(message, PRE_GENERATION_INTERCEPT_HISTORY_KEY),
    );
}

function hasAgentDocumentHistory(message) {
    return getPromptTransformHistoryForMessage(message).length > 0 ||
        getPreGenerationInterceptHistoryForMessage(message).length > 0;
}

function unwrapAssistantResponseWrapper(value) {
    let text = normalizeContentText(value);
    let previousText = null;
    let passCount = 0;

    while (text !== previousText && passCount < 8) {
        previousText = text;
        const match = text.match(ASSISTANT_RESPONSE_WRAPPER_RE);
        if (!match) {
            break;
        }

        text = match[1];
        passCount += 1;
    }

    return text;
}

function unwrapContextInterceptOutput(value = '') {
    let text = unwrapAssistantResponseWrapper(value);
    let previousText = null;
    let passCount = 0;

    while (text !== previousText && passCount < 8) {
        previousText = text;
        const match = text.match(CONTEXT_INTERCEPT_OUTPUT_RE);
        if (!match) {
            break;
        }

        text = match[1];
        passCount += 1;
    }

    return text;
}

function formatContextMessageContent(content) {
    if (typeof content === 'string') {
        return content;
    }

    if (content === null || content === undefined) {
        return '';
    }

    return JSON.stringify(content, null, 2);
}

function serializeChatContext(chatMessages) {
    return JSON.stringify((Array.isArray(chatMessages) ? chatMessages : []).map(message => ({
        ...message,
        content: formatContextMessageContent(message?.content),
    })), null, 2);
}

function parseChatContext(value) {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) {
        throw new Error('Intercepted chat context must be a JSON array of chat messages.');
    }

    const allowedRoles = new Set(['system', 'user', 'assistant', 'tool']);
    for (const [index, message] of parsed.entries()) {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            throw new Error(`Intercepted chat message at index ${index} must be an object.`);
        }

        if (!allowedRoles.has(message.role)) {
            throw new Error(`Intercepted chat message at index ${index} has an unsupported role.`);
        }

        const hasContent = typeof message.content === 'string' || Array.isArray(message.content);
        const hasToolCalls = Array.isArray(message.tool_calls);
        if (!hasContent && !hasToolCalls) {
            throw new Error(`Intercepted chat message at index ${index} must include content or tool_calls.`);
        }

        if (message.role === 'tool' && typeof message.tool_call_id !== 'string') {
            throw new Error(`Intercepted chat message at index ${index} must include tool_call_id for tool role.`);
        }
    }

    return parsed;
}

function buildPatchTaggedText(text, preProcess = {}) {
    const startTag = String(preProcess.patchStartTag ?? '').trim() || '<context_patch>';
    const endTag = String(preProcess.patchEndTag ?? '').trim() || '</context_patch>';
    return `${startTag}\n${text}\n${endTag}`;
}

function applyContextInterceptText(originalText, interceptText, preProcess = {}) {
    const outputText = unwrapContextInterceptOutput(interceptText);
    const applyMode = preProcess.applyMode === 'wrap' || preProcess.applyMode === 'patch'
        ? preProcess.applyMode
        : 'replace';

    if (applyMode === 'wrap') {
        const wrappedText = `${String(preProcess.wrapPrefix ?? '')}${outputText}${String(preProcess.wrapSuffix ?? '')}`;
        if (preProcess.wrapPosition === 'before') {
            return joinPromptTransformText(wrappedText, originalText);
        }

        return joinPromptTransformText(originalText, wrappedText);
    }

    if (applyMode === 'patch') {
        return joinPromptTransformText(originalText, buildPatchTaggedText(outputText, preProcess));
    }

    return outputText;
}

function buildPromptTransformMessages(agentPrompt, messageText, assistantName, generationType, mode, recentChat = '') {
    const isImpersonate = isImpersonateGenerationType(generationType);
    const isCompanionOutput = normalizeGenerationType(generationType) === COMPANION_OUTPUT_GENERATION_TYPE;
    const targetLabel = isImpersonate
        ? 'generated impersonation text'
        : isCompanionOutput
            ? 'companion agent note'
            : 'assistant response';
    const originalLabel = isImpersonate
        ? 'original text'
        : isCompanionOutput
            ? 'original note'
            : 'original response';
    const contentLabel = isImpersonate ? 'text' : isCompanionOutput ? 'note' : 'response';
    const actionInstruction = mode === 'append'
        ? `Generate only the new content that should be appended after the ${targetLabel} according to the instructions above. Do not repeat, rewrite, summarize, or quote the original ${targetLabel}. Return only the appended content, with no labels or commentary unless the appended content itself requires them.`
        : `Rewrite the ${targetLabel} according to the instructions above. Return only the final rewritten ${targetLabel}. If no changes are needed, return the ${originalLabel} verbatim. Do not add commentary, labels, or code fences unless the ${contentLabel} itself requires them.`;
    const currentAssistantResponse = unwrapAssistantResponseWrapper(messageText);
    const responseLabel = isImpersonate
        ? 'Current generated impersonation text'
        : isCompanionOutput
            ? 'Current companion agent note'
            : 'Current assistant response';

    return [
        {
            role: 'system',
            content: `${agentPrompt}\n\n${actionInstruction}`,
        },
        {
            role: 'user',
            content: `Assistant name: ${assistantName || 'Assistant'}\nGeneration type: ${generationType}\n\n${recentChat ? `${recentChat}\n\n` : ''}${responseLabel}:\n<assistant_response>\n${currentAssistantResponse}\n</assistant_response>`,
        },
    ];
}

// The target is the message at `messageIndex`, or else its place in the chat. Text that is not a chat message reads the whole chat.
function getRecentChatEndIndex(message, messageIndex) {
    if (Number.isInteger(messageIndex)) {
        return messageIndex;
    }

    const index = chat.indexOf(message);
    return index >= 0 ? index : undefined;
}

function buildContextInterceptMessages(agentPrompt, contextText, generationType, contextFormat, timing = PRE_GENERATION_INTERCEPT_TIMING) {
    if (timing === POST_MAIN_GENERATION_INTERCEPT_TIMING) {
        return [
            {
                role: 'system',
                content: `${agentPrompt}\n\nYou are modifying the assistant response after the main model generated it, before it is shown or saved. Return only the final assistant response requested by the instructions above. Do not add commentary, labels, or code fences unless they are part of the response itself. If no changes are needed, return the original response verbatim.`,
            },
            {
                role: 'user',
                content: `Generation type: ${generationType}\n\nMain model output:\n<assistant_response>\n${contextText}\n</assistant_response>`,
            },
        ];
    }

    const formatLabel = contextFormat === 'chat' ? 'JSON array of chat-completion messages' : 'plain text completion prompt';

    return [
        {
            role: 'system',
            content: `${agentPrompt}\n\nYou are modifying the complete outgoing context before the main model sees it. Return only the revised context content requested by the instructions above. Do not add commentary, labels, or code fences unless they are part of the context itself. If no changes are needed, return the original context content verbatim.`,
        },
        {
            role: 'user',
            content: `Generation type: ${generationType}\nContext format: ${formatLabel}\n\nOutgoing context:\n<context>\n${contextText}\n</context>`,
        },
    ];
}

function appendPromptTransformOutput(originalText, appendedText) {
    const baseText = unwrapAssistantResponseWrapper(originalText);
    const addition = unwrapAssistantResponseWrapper(appendedText).trim();

    if (!addition) {
        return baseText;
    }

    if (!baseText) {
        return addition;
    }

    if (baseText.endsWith('\n\n')) {
        return baseText + addition;
    }

    if (baseText.endsWith('\n')) {
        return `${baseText}\n${addition}`;
    }

    return `${baseText}\n\n${addition}`;
}

function joinPromptTransformText(leftText, rightText) {
    const left = unwrapAssistantResponseWrapper(leftText);
    const right = unwrapAssistantResponseWrapper(rightText);

    if (!left) {
        return right;
    }

    if (!right) {
        return left;
    }

    if (left.endsWith('\n\n') || right.startsWith('\n\n')) {
        return left + right;
    }

    if (left.endsWith('\n') || right.startsWith('\n')) {
        return `${left}\n${right}`;
    }

    return `${left}\n\n${right}`;
}

function shouldPrependPromptTransformOutput(agent, outputText = '') {
    const templateId = String(agent?.sourceTemplateId ?? '').trim();
    if (PREPEND_PROMPT_TRANSFORM_TEMPLATE_IDS.has(templateId)) {
        return true;
    }

    return PREPEND_PROMPT_TRANSFORM_TAG_RE.test(normalizeContentText(outputText));
}

function sanitizePromptTransformRunForStorage(result) {
    if (!result || typeof result !== 'object') {
        return result;
    }

    // Keep beforeText and nextMessageText for diff/undo — only strip raw outputText
    const storedResult = { ...result };
    delete storedResult.outputText;
    return storedResult;
}

function sanitizePreGenerationInterceptRunForStorage(result) {
    if (!result || typeof result !== 'object') {
        return result;
    }

    return {
        agentId: result.agentId,
        agentName: result.agentName,
        applyMode: result.applyMode,
        timing: result.timing === POST_MAIN_GENERATION_INTERCEPT_TIMING
            ? POST_MAIN_GENERATION_INTERCEPT_TIMING
            : PRE_GENERATION_INTERCEPT_TIMING,
        contextFormat: result.contextFormat,
        status: result.status,
        changed: Boolean(result.changed),
        beforeText: normalizeContentText(result.beforeText),
        afterText: normalizeContentText(result.afterText),
        outputText: normalizeContentText(result.outputText),
        profileId: result.profileId ?? '',
        runner: result.runner ?? '',
        role: result.role ?? '',
        timestamp: result.timestamp,
        error: result.error,
    };
}

function storePreGenerationInterceptHistory(message, runs) {
    if (!message || !Array.isArray(runs) || runs.length === 0) {
        return false;
    }

    const storedRuns = runs
        .map(result => sanitizePreGenerationInterceptRunForStorage(result))
        .filter(result => result && typeof result === 'object' && result.status !== 'skipped-empty-prompt');

    if (storedRuns.length === 0) {
        return false;
    }

    setAgentExtraValue(message, PRE_GENERATION_INTERCEPT_HISTORY_KEY, storedRuns.slice(-MAX_TRANSFORM_HISTORY));
    return true;
}

function consolidateAppendPromptTransformOutputs(baseText, agents, results) {
    const prependSegments = [];
    const appendSegments = [];
    const seenSegments = new Set();
    const agentMap = new Map((Array.isArray(agents) ? agents : []).map(agent => [agent.id, agent]));
    const normalizedBaseText = unwrapAssistantResponseWrapper(baseText);

    for (const result of Array.isArray(results) ? results : []) {
        const outputText = unwrapAssistantResponseWrapper(result?.outputText).trim();
        if (!outputText) {
            continue;
        }

        const agent = agentMap.get(result.agentId);
        const shouldPrepend = shouldPrependPromptTransformOutput(agent, outputText);
        const dedupeKey = `${shouldPrepend ? 'prepend' : 'append'}:${outputText}`;
        if (seenSegments.has(dedupeKey)) {
            continue;
        }

        seenSegments.add(dedupeKey);
        (shouldPrepend ? prependSegments : appendSegments).push(outputText);
    }

    let mergedText = normalizedBaseText;
    if (prependSegments.length > 0) {
        mergedText = joinPromptTransformText(prependSegments.join('\n\n'), mergedText);
    }
    if (appendSegments.length > 0) {
        mergedText = joinPromptTransformText(mergedText, appendSegments.join('\n\n'));
    }

    return {
        text: mergedText,
        changed: mergedText !== normalizedBaseText,
        beforeText: normalizedBaseText,
    };
}

function getConfiguredHelperPrefillText() {
    return getGlobalSettings()?.helperPrefillMessages ?? '';
}

function appendConfiguredHelperPrefillMessages(promptMessages) {
    const helperPrefillText = getConfiguredHelperPrefillText();
    const helperPrefillMessages = parseHelperPrefillMessages(helperPrefillText);
    if (helperPrefillMessages.length === 0) {
        return {
            promptMessages,
            allowAssistantPrefillTail: false,
        };
    }

    return {
        promptMessages: appendHelperPrefillMessages(promptMessages, helperPrefillText),
        allowAssistantPrefillTail: helperPrefillMessages.at(-1)?.role === 'assistant',
    };
}

function getUserFinalPromptTransformMessages(promptMessages, options = {}) {
    const messages = (Array.isArray(promptMessages) ? promptMessages : [])
        .filter(message => message && typeof message === 'object')
        .map(message => ({
            ...message,
            role: String(message.role ?? 'user').trim().toLowerCase() || 'user',
        }));

    if (messages.length === 0) {
        return [{ role: 'user', content: 'Return only the requested transformed text.' }];
    }

    const hasToolCallContext = messages.some(message => message.role === 'tool' || Array.isArray(message.tool_calls));
    const lastMessage = messages[messages.length - 1];
    if (lastMessage.role === 'user' || hasToolCallContext) {
        return messages;
    }

    if (options.allowAssistantPrefillTail && lastMessage.role === 'assistant') {
        return messages;
    }

    // Prompt-transform helper prompts are synthetic requests, not real chat/tool-call tails.
    // Keep providers that reject assistant-prefill tails happy by appending a tiny user turn
    // instead of role-flipping any existing assistant content.
    return [
        ...messages,
        { role: 'user', content: 'Return only the requested transformed text.' },
    ];
}

function canUseMainChatCompletionHelper(context) {
    return context?.mainApi === 'openai' && typeof context?.generateRaw === 'function';
}

async function requestMainChatCompletionPromptTransform(context, promptMessages, maxTokens, options = {}, signal = null) {
    const output = await context.generateRaw({
        prompt: getUserFinalPromptTransformMessages(promptMessages, options),
        api: 'openai',
        instructOverride: true,
        responseLength: maxTokens,
        trimNames: false,
        signal,
        cacheScope: 'auxiliary',
    });

    return {
        output: extractProfileResponseText({ content: output }),
        runner: 'main',
        profileId: '',
    };
}

async function requestProfilePromptTransform(CMRS, profileId, promptMessages, maxTokens, modelOverride = '', signal = null) {
    const requestOptions = {
        extractData: true,
        includePreset: true,
        includeInstruct: true,
        stream: false,
        signal,
    };

    if (modelOverride && modelOverride.trim()) {
        requestOptions.modelOverride = modelOverride.trim();
    }

    try {
        const primaryResponse = await CMRS.sendRequest(profileId, promptMessages, maxTokens, requestOptions);
        const primaryOutput = extractProfileResponseText(primaryResponse);
        if (primaryOutput.trim()) {
            return {
                output: primaryOutput,
                runner: 'profile',
                profileId,
            };
        }
    } catch (error) {
        if (isAbortSignalTriggered(error, signal)) {
            throw error;
        }

        console.warn(`[InChatAgents] Primary prompt transform request via ${describePromptTransformTarget(profileId, 'profile')} failed, retrying with fallback prompt formatting.`, error);
    }

    let fallbackPrompt = '';
    if (typeof CMRS.constructPrompt === 'function') {
        try {
            fallbackPrompt = CMRS.constructPrompt(promptMessages, profileId) ?? '';
        } catch (error) {
            console.warn(`[InChatAgents] Failed to construct fallback prompt for ${describePromptTransformTarget(profileId, 'profile')}.`, error);
        }
    }

    const fallbackRequestPrompt = Array.isArray(fallbackPrompt)
        ? fallbackPrompt
        : (normalizeContentText(fallbackPrompt).trim() ? normalizeContentText(fallbackPrompt) : buildFallbackPromptText(promptMessages));

    const fallbackOptions = {
        extractData: true,
        includePreset: true,
        includeInstruct: false,
        stream: false,
        signal,
    };

    if (modelOverride && modelOverride.trim()) {
        fallbackOptions.modelOverride = modelOverride.trim();
    }

    const fallbackResponse = await CMRS.sendRequest(profileId, fallbackRequestPrompt, maxTokens, fallbackOptions);

    return {
        output: extractProfileResponseText(fallbackResponse),
        runner: 'profile',
        profileId,
    };
}

export async function runAsInternalPromptTransform(requestFn, signal = null) {
    signal?.throwIfAborted();
    lifecycle.enterPromptTransform();
    let active = true;
    const finish = () => {
        if (!active) return;
        active = false;
        lifecycle.leavePromptTransform(() => {
            if (lifecycle.getDeferredPostProcessingSize() > 0 && !lifecycle.isStopRequested()) {
                scheduleDeferredPostProcessingFlush(0);
            }
        });
    };
    signal?.addEventListener('abort', finish, { once: true });
    try {
        return await requestFn();
    } finally {
        signal?.removeEventListener('abort', finish);
        finish();
    }
}

/**
 * Sends one helper request. `options.profileId` is a profile the caller already resolved (`''` for the live connection),
 * so the request goes where the caller said. Without it the profile is resolved here, once.
 */
export async function requestPromptTransform(agent, promptMessages, maxTokens, options = {}) {
    const modelOverride = typeof agent.modelOverride === 'string' ? agent.modelOverride.trim() : '';
    const context = getContext();
    const CMRS = context?.ConnectionManagerRequestService;
    const requestAbortController = new AbortController();
    const runInternalRequest = requestFn => runAsInternalPromptTransform(requestFn, requestAbortController.signal);
    // The controller is registered before the first await, so a Stop during the read of the profile reaches this request.
    lifecycle.trackAgentRequestController(requestAbortController);

    try {
        const profileId = typeof options.profileId === 'string' ? options.profileId : await resolveAgentConnectionProfile(agent);
        if (requestAbortController.signal.aborted) {
            throw new DOMException('', 'AbortError');
        }
        if (profileId) {
            if (!CMRS || typeof CMRS.sendRequest !== 'function') {
                throw new Error(`${describePromptTransformTarget(profileId, 'profile')} is set, but Connection Manager is unavailable.`);
            }

            return await runInternalRequest(
                () => requestProfilePromptTransform(CMRS, profileId, promptMessages, maxTokens, modelOverride, requestAbortController.signal),
            );
        }

        if (canUseMainChatCompletionHelper(context)) {
            return await runInternalRequest(
                () => requestMainChatCompletionPromptTransform(context, promptMessages, maxTokens, options, requestAbortController.signal),
            );
        }

        const quietPrompt = promptMessages
            .map(message => `${message.role.toUpperCase()}:\n${normalizeContentText(message?.content)}`)
            .join('\n\n');
        const preservedPrompts = Object.entries(extension_prompts)
            .filter(([key]) => key.startsWith(PROMPT_KEY_PREFIX));
        const origin = getAgentGenerationContext();

        for (const [key] of preservedPrompts) {
            delete extension_prompts[key];
        }

        try {
            return await runInternalRequest(async () => ({
                output: await generateQuietPrompt({
                    quietPrompt,
                    quietName: 'In-Chat Agent',
                    skipWIAN: true,
                    responseLength: maxTokens,
                    removeReasoning: true,
                    signal: requestAbortController.signal,
                }),
                runner: 'main',
                profileId: '',
            }));
        } finally {
            if (!requestAbortController.signal.aborted && lifecycle.isContextCurrent(origin)) {
                for (const [key, value] of preservedPrompts) {
                    if (!Object.hasOwn(extension_prompts, key)) extension_prompts[key] = value;
                }
            }
        }
    } finally {
        lifecycle.untrackAgentRequestController(requestAbortController);
    }
}

function getProtectedKimiPartialPrefill(message, messageIndex, messageText) {
    if (message?.is_user !== false || message?.is_system !== false || !Number.isInteger(messageIndex)) {
        return '';
    }

    const api = String(message.extra?.api ?? '').trim().toLowerCase();
    if (!['custom', 'moonshot', 'nanogpt', 'openrouter'].includes(api) || !isKimiK3Model(message.extra?.model)) {
        return '';
    }

    const promptBias = itemizedPrompts.find(item => Number(item?.mesId) === messageIndex)?.promptBias;
    return typeof promptBias === 'string' && promptBias && messageText.startsWith(promptBias) ? promptBias : '';
}

async function runPromptTransformAgent(agent, ...details) {
    const endRun = agentLine.start(agent);
    try {
        return await transformWithAgent(agent, ...details);
    } finally {
        endRun();
    }
}

async function transformWithAgent(agent, message, generationType, messageTextOverride = null, messageIndex = null, options = {}) {
    const applyToMessage = options.applyToMessage !== false;
    const currentMessageText = unwrapAssistantResponseWrapper(
        messageTextOverride !== null ? messageTextOverride : message?.mes,
    );
    const protectedPartialPrefill = getProtectedKimiPartialPrefill(message, messageIndex, currentMessageText);
    const transformMessageText = currentMessageText.slice(protectedPartialPrefill.length);
    const normalizedGenerationType = normalizeGenerationType(generationType);
    const promptTransformMode = getPromptTransformMode(agent);
    // A run that ends before its request names the profile as the label does. The request resolves it once, below.
    let profileId = getAgentConnectionProfileLastKnown(agent);
    let runMetadata = getPromptTransformRunMetadata(agent, profileId);
    const showNotifications = shouldShowPromptTransformNotifications(agent);

    if (!transformMessageText.trim()) {
        const result = {
            agentId: agent.id,
            agentName: agent.name,
            changed: false,
            status: 'skipped-empty-message',
            mode: promptTransformMode,
            profileId,
            ...runMetadata,
            runner: 'none',
            timestamp: new Date().toISOString(),
            outputText: '',
            nextMessageText: currentMessageText,
            beforeText: currentMessageText,
        };

        return result;
    }

    const expandedPrompt = substituteParams(agent.prompt, {
        name2Override: String(message?.name ?? '').trim(),
        original: transformMessageText,
        dynamicMacros: buildPromptDynamicMacros(transformMessageText, message, agent, normalizedGenerationType),
    }).trim();

    if (!expandedPrompt) {
        const result = {
            agentId: agent.id,
            agentName: agent.name,
            changed: false,
            status: 'skipped-empty-prompt',
            mode: promptTransformMode,
            profileId,
            ...runMetadata,
            runner: 'none',
            timestamp: new Date().toISOString(),
            outputText: '',
            nextMessageText: currentMessageText,
            beforeText: currentMessageText,
        };

        return result;
    }

    const helperRequest = appendConfiguredHelperPrefillMessages(buildPromptTransformMessages(
        expandedPrompt,
        transformMessageText,
        String(message?.name ?? '').trim(),
        normalizedGenerationType,
        promptTransformMode,
        formatRecentChat(chat, getRecentChatEndIndex(message, messageIndex), agent.postProcess?.promptTransformContextMessages),
    ));
    // Taken before the read of the profile, so a Stop during the read is seen.
    const cancelRevision = lifecycle.getCancelRevision();
    profileId = await resolveAgentConnectionProfile(agent);
    runMetadata = getPromptTransformRunMetadata(agent, profileId);
    if (lifecycle.getCancelRevision() !== cancelRevision) {
        return {
            agentId: agent.id,
            agentName: agent.name,
            changed: false,
            status: 'cancelled',
            mode: promptTransformMode,
            profileId,
            ...runMetadata,
            runner: 'none',
            timestamp: new Date().toISOString(),
            outputText: '',
            nextMessageText: currentMessageText,
            beforeText: currentMessageText,
        };
    }
    const runningToast = showNotifications
        ? showPromptTransformRunningToast(agent, promptTransformMode, profileId)
        : null;

    try {
        const maxTokens = normalizePromptTransformMaxTokens(agent.postProcess?.promptTransformMaxTokens);
        const response = await requestPromptTransform(
            agent,
            helperRequest.promptMessages,
            maxTokens,
            { allowAssistantPrefillTail: helperRequest.allowAssistantPrefillTail, profileId },
        );
        const promptOutputText = unwrapAssistantResponseWrapper(response.output).trim();

        if (!promptOutputText) {
            console.warn(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} agent "${agent.name}" returned an empty response.`);
            const result = {
                agentId: agent.id,
                agentName: agent.name,
                changed: false,
                status: 'empty-response',
                mode: promptTransformMode,
                profileId: response.profileId,
                ...getPromptTransformRunMetadata(agent, response.profileId),
                runner: response.runner,
                timestamp: new Date().toISOString(),
                outputText: '',
                nextMessageText: currentMessageText,
                beforeText: currentMessageText,
            };

            if (showNotifications) {
                showPromptTransformResultToast(agent, result);
            }

            return result;
        }

        const transformedMessageText = promptTransformMode === 'append'
            ? appendPromptTransformOutput(transformMessageText, promptOutputText)
            : promptOutputText;
        const nextMessageText = protectedPartialPrefill + transformedMessageText;
        if (lifecycle.getCancelRevision() !== cancelRevision) {
            return {
                agentId: agent.id,
                agentName: agent.name,
                changed: false,
                status: 'cancelled',
                mode: promptTransformMode,
                profileId: response.profileId,
                ...getPromptTransformRunMetadata(agent, response.profileId),
                runner: response.runner,
                timestamp: new Date().toISOString(),
                outputText: '',
                nextMessageText: currentMessageText,
                beforeText: currentMessageText,
            };
        }

        const changed = nextMessageText !== currentMessageText;
        if (changed && applyToMessage) {
            message.mes = nextMessageText;
            await syncPromptTransformMessageStateAsync(message, messageIndex);
        }

        console.info(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} agent "${agent.name}" ran via ${describePromptTransformTarget(response.profileId, response.runner)}${changed ? ' and changed the message.' : ' with no text change.'}`);

        const result = {
            agentId: agent.id,
            agentName: agent.name,
            changed,
            status: changed ? 'changed' : 'unchanged',
            mode: promptTransformMode,
            profileId: response.profileId,
            ...getPromptTransformRunMetadata(agent, response.profileId),
            runner: response.runner,
            timestamp: new Date().toISOString(),
            outputText: promptOutputText,
            nextMessageText,
            beforeText: currentMessageText,
        };

        if (showNotifications) {
            showPromptTransformResultToast(agent, result);
        }

        return result;
    } catch (error) {
        if (lifecycle.getCancelRevision() !== cancelRevision || lifecycle.isStopRequested() || isAbortSignalTriggered(error)) {
            return {
                agentId: agent.id,
                agentName: agent.name,
                changed: false,
                status: 'cancelled',
                mode: promptTransformMode,
                profileId,
                ...runMetadata,
                runner: 'cancelled',
                timestamp: new Date().toISOString(),
                outputText: '',
                nextMessageText: currentMessageText,
                beforeText: currentMessageText,
            };
        }

        console.warn(`[InChatAgents] ${describePromptTransformMode(promptTransformMode)} failed in agent "${agent.name}":`, error);
        const result = {
            agentId: agent.id,
            agentName: agent.name,
            changed: false,
            status: 'error',
            mode: promptTransformMode,
            error: error instanceof Error ? error.message : String(error),
            profileId,
            ...runMetadata,
            runner: 'error',
            timestamp: new Date().toISOString(),
            outputText: '',
            nextMessageText: currentMessageText,
            beforeText: currentMessageText,
        };

        if (showNotifications) {
            showPromptTransformResultToast(agent, result, error);
        }

        return result;
    } finally {
        clearPromptTransformRunningToast(runningToast);
    }
}

async function runPromptTransformAppendBatch(agents, message, generationType, messageTextOverride = null, messageIndex = null, { applyToMessage = true, cancelRevision = null } = {}) {
    const currentMessageText = unwrapAssistantResponseWrapper(
        messageTextOverride !== null ? messageTextOverride : message?.mes,
    );
    const isCancelled = () => cancelRevision !== null && lifecycle.getCancelRevision() !== cancelRevision;
    const globalSettings = getGlobalSettings();
    const executionMode = globalSettings.appendAgentsExecutionMode === 'sequential' ? 'sequential' : 'parallel';

    let results = [];

    if (isCancelled()) {
        return {
            results,
            changed: false,
            nextMessageText: currentMessageText,
            beforeText: currentMessageText,
            cancelled: true,
        };
    }

    if (executionMode === 'sequential') {
        for (const agent of agents) {
            if (isCancelled()) {
                break;
            }

            try {
                const result = await runPromptTransformAgent(agent, message, generationType, currentMessageText, messageIndex, {
                    applyToMessage: false,
                });
                results.push(result);
                if (isCancelled() || result.status === 'cancelled') {
                    break;
                }
            } catch (error) {
                results.push({
                    agentId: agent.id,
                    agentName: agent.name,
                    changed: false,
                    status: 'error',
                    mode: getPromptTransformMode(agent),
                    error: error instanceof Error ? error.message : String(error),
                    runner: 'error',
                    timestamp: new Date().toISOString(),
                    outputText: '',
                    nextMessageText: currentMessageText,
                    beforeText: currentMessageText,
                });
            }
        }
    } else {
        results = await Promise.all(
            agents.map(async (agent) => {
                try {
                    return await runPromptTransformAgent(agent, message, generationType, currentMessageText, messageIndex, {
                        applyToMessage: false,
                    });
                } catch (error) {
                    return {
                        agentId: agent.id,
                        agentName: agent.name,
                        changed: false,
                        status: 'error',
                        mode: getPromptTransformMode(agent),
                        error: error instanceof Error ? error.message : String(error),
                        runner: 'error',
                        timestamp: new Date().toISOString(),
                        outputText: '',
                        nextMessageText: currentMessageText,
                        beforeText: currentMessageText,
                    };
                }
            }),
        );
    }

    if (isCancelled() || results.some(result => result?.status === 'cancelled')) {
        return {
            results,
            changed: false,
            nextMessageText: currentMessageText,
            beforeText: currentMessageText,
            cancelled: true,
        };
    }

    const consolidated = consolidateAppendPromptTransformOutputs(currentMessageText, agents, results);
    if (consolidated.changed && applyToMessage) {
        message.mes = consolidated.text;
        await syncPromptTransformMessageStateAsync(message, messageIndex);
    }

    return {
        results,
        changed: consolidated.changed,
        nextMessageText: consolidated.text,
        beforeText: currentMessageText,
    };
}

async function refreshMessageAfterMutation(messageIndex, message, { deferBackup = false, skipReloadFallback = false } = {}) {
    const context = getContext();
    const messageElement = document.querySelector(`.mes[mesid="${messageIndex}"]`);

    if (messageElement && typeof context?.updateMessageBlock === 'function') {
        // Await the repaint so MESSAGE_UPDATED fires only after the DOM is actually
        // re-rendered. On the deferred mobile path updateMessageBlock resolves after the
        // rAF flush; otherwise it resolves synchronously. This lets DOM-mutating
        // listeners (e.g. Dialogue Colors) re-decorate against the final DOM instead of
        // racing the deferred render.
        await context.updateMessageBlock(messageIndex, message);

        if (typeof eventSource?.emit === 'function' && event_types?.MESSAGE_UPDATED) {
            await eventSource.emit(event_types.MESSAGE_UPDATED, messageIndex);
        }

        return;
    }

    // Bookkeeping-only mutations (regex snapshot adds/removals in message.extra) never change what an
    // unrendered message will look like once it is lazy-loaded, so they must not fall through to the
    // save+reload path below: reloading the whole chat for every off-screen message races the debounced
    // save against clearChat() and can persist an emptied chat. Persistence is already arranged by the
    // snapshot-update call sites that set this flag.
    if (skipReloadFallback) {
        return;
    }

    await saveChatForAgent(context, { deferBackup });

    if (typeof context?.reloadCurrentChat === 'function') {
        await context.reloadCurrentChat();
        return;
    }

    if (typeof eventSource?.emit === 'function' && event_types?.MESSAGE_UPDATED) {
        await eventSource.emit(event_types.MESSAGE_UPDATED, messageIndex);
        return;
    }

    if (typeof eventSource?.emit === 'function' && event_types?.CHAT_CHANGED) {
        await eventSource.emit(event_types.CHAT_CHANGED);
    }
}

function scheduleMessageRefresh(messageIndex, expectedMessage, options = {}) {
    messageRefreshScheduler.schedule(messageIndex, expectedMessage, options);
}

export function disposeAgentRunner() {
    if (chatChangedRafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(chatChangedRafId);
    }
    chatChangedRafId = null;
    pathfinderChatSyncRevision++;

    messageRefreshScheduler.cancelAll();
    manualRunQueue?.cancel();
    manualRunQueue = null;
    manualRunQueuePromise = null;
    pendingManualRunLoadTokens.clear();

    postGenerationRecoveryCleanup?.();
    postGenerationRecoveryCleanup = null;

    for (const [eventName, handler] of registeredEventListeners.splice(0)) {
        if (typeof eventSource?.removeListener === 'function') {
            eventSource.removeListener(eventName, handler);
        } else if (typeof eventSource?.off === 'function') {
            eventSource.off(eventName, handler);
        }
    }

    clearLastStreamRegexSnapshot();
    lifecycle.dispose();
    if (agentRunnerInitialized) {
        setAgentGenerationContextProvider(null);
        setPromptStorePersistHook(null);
    }
    agentRunnerInitialized = false;
}

function clearInChatAgentExtensionPrompts() {
    for (const key of Object.keys(extension_prompts)) {
        if (key.startsWith(PROMPT_KEY_PREFIX)) {
            delete extension_prompts[key];
        }
    }
    clearPathfinderExtensionPrompts();
}

function clearPathfinderExtensionPrompts() {
    for (const key of Object.keys(extension_prompts)) {
        if (PATHFINDER_RETRIEVAL_PROMPT_KEYS.includes(key) || key === PATHFINDER_AUTO_SUMMARY_PROMPT_KEY) {
            delete extension_prompts[key];
        }
    }
}

export function deactivatePathfinderRuntime() {
    invalidateToolApprovals();
    abortActivePathfinderRetrieval('Pathfinder disabled.');
    clearPathfinderExtensionPrompts();
    lifecycle.resetToolRecursionDepth();
    lifecycle.setPendingToolSync(true);
    releaseToolAgentRegistrations();
    notifyAgentGenerationStateChanged();
}

function injectPreGenerationAgentPrompts(activeAgents, generationType) {
    const promptAgents = activeAgents.filter(agent =>
        !isCompanionAgent(agent) &&
        (agent.phase === 'pre' || agent.phase === 'both') &&
        agent.preProcess?.mode !== 'intercept',
    );

    for (const agent of promptAgents) {
        if (isToolAgent(agent)) {
            continue;
        }

        const expandedPrompt = substituteParams(agent.prompt, {
            dynamicMacros: buildPromptDynamicMacros('', null, agent, generationType),
        });
        if (!expandedPrompt.trim()) {
            continue;
        }

        const key = PROMPT_KEY_PREFIX + agent.id;
        setExtensionPrompt(
            key,
            expandedPrompt,
            agent.injection.position,
            agent.injection.depth,
            agent.injection.scan,
            agent.injection.role,
            null,
            agent.name,
        );
    }
}

/**
 * Cleans up all in-chat agent extension prompts before a new generation.
 */
function onGenerationStarted(generationType, options, dryRun) {
    if (dryRun || options?.isAuxiliaryGeneration || (lifecycle.getInternalPromptTransformDepth() > 0 && normalizeGenerationType(generationType) === 'quiet')) {
        return;
    }

    // Generate dispatches a group wrapper before any member has started.
    if (getContext()?.groupId && !is_group_generating) return;

    abortActivePathfinderRetrieval();
    releaseToolAgentRegistrations();

    const normalizedGenerationType = normalizeGenerationType(generationType);
    clearLastStreamRegexSnapshot();
    resetChatBackupSequence();

    const latestAssistantMessageIndex = getLatestAssistantMessageIndex();
    const latestAssistantMessage = latestAssistantMessageIndex >= 0 ? chat[latestAssistantMessageIndex] : null;
    const lastMsg = chat[chat.length - 1];

    lifecycle.beginRun({
        generationType: normalizedGenerationType,
        chatId: getCurrentSnapshotChatId(),
        activationSnapshot: buildActivationSnapshot(normalizedGenerationType),
        chatLength: chat.length,
        lastAssistantIndex: latestAssistantMessageIndex,
        lastAssistantMessage: latestAssistantMessage,
        lastAssistantRevision: getMessageRevisionKey(latestAssistantMessage),
        isRecursiveToolPass: lastMsg?.extra?.tool_invocations != null,
    });

    clearInChatAgentExtensionPrompts();
}

function onGenerationEnded(_chatLength, generationContext) {
    const result = lifecycle.endRun({
        generationContext,
        currentChatId: getCurrentSnapshotChatId(),
    });
    if (!result.accepted) {
        return;
    }

    clearLastStreamRegexSnapshot();
    releaseToolAgentRegistrations();

    if (result.outcome === 'stopped') {
        observePostGenerationRecoveryTargets();
        return;
    }

    if (result.outcome === 'chat-changed') {
        if (isCurrentGenerationChatStale()) {
            clearPendingPostProcessingForChatChange();
        }
        observePostGenerationRecoveryTargets();
        return;
    }

    if (!lifecycle.getPendingGenerationSnapshot()) {
        lifecycle.setPendingGenerationSnapshot(buildActivationSnapshot(lifecycle.getCurrentMainGenerationType()));
    }
    queueLatestAssistantPostProcessingFromSnapshot();
    scheduleDeferredPostProcessingFlush();
    observePostGenerationRecoveryTargets();
    schedulePostGenerationRecoveryCheck();
    lifecycle.resetLatestAssistantFallbackDeadline();
    scheduleLatestAssistantPostProcessingFallback();
}

function onGenerationStopped(generationContext) {
    const stoppedMessageIndex = Number(streamingProcessor?.messageId);
    if (!lifecycle.terminateForStop({
        generationContext,
        currentChatId: getCurrentSnapshotChatId(),
        stoppedMessageIndex,
    })) {
        return;
    }

    clearLastStreamRegexSnapshot();
    resetChatBackupSequence();
    releaseToolAgentRegistrations();
    clearPathfinderExtensionPrompts();
    observePostGenerationRecoveryTargets();
}

/**
 * Injects pre-generation agent prompts.
 * @param {string} generationType
 * @param {object} options
 * @param {boolean} dryRun
 */
async function onGenerationAfterCommands(generationType, options, dryRun) {
    if (options?.isAuxiliaryGeneration || (lifecycle.getInternalPromptTransformDepth() > 0 && (dryRun || normalizeGenerationType(generationType) === 'quiet'))) {
        return;
    }

    if (!dryRun && getContext()?.groupId && !is_group_generating) return;

    const normalizedGenerationType = normalizeGenerationType(generationType);

    if (dryRun && lifecycle.isRunActive()) {
        return;
    }

    if (dryRun) {
        clearInChatAgentExtensionPrompts();
    } else {
        lifecycle.markPreparing();
    }

    if (!areAgentsGloballyEnabled()) {
        return;
    }

    const currentSnapshot = lifecycle.getPendingGenerationSnapshot();
    const activationSnapshot = dryRun
        ? buildActivationSnapshot(normalizedGenerationType)
        : currentSnapshot?.generationType === normalizedGenerationType
            ? cloneActivationSnapshot(currentSnapshot, normalizedGenerationType)
            : buildActivationSnapshot(normalizedGenerationType);

    if (!dryRun) {
        lifecycle.setPendingGenerationSnapshot(activationSnapshot);
    }

    const activeAgents = getSnapshotAgents(activationSnapshot);
    const pathfinderAgent = getPathfinderRuntimeAgent(activeAgents);

    if (!dryRun && pathfinderAgent) {
        abortActivePathfinderRetrieval();
        const run = {
            controller: new AbortController(),
            ...getAgentGenerationContext(),
            cacheRevision: pathfinderRetrievalCacheRevision,
            result: null,
            nativeApplied: false,
            skipWIAN: options?.skipWIAN,
        };
        run.isCurrent = () => lifecycle.getPathfinderRetrievalRun() === run && !run.controller.signal.aborted && !options?.signal?.aborted
            && !lifecycle.isStopRequested() && run.cancelRevision === lifecycle.getCancelRevision()
            && run.runId === lifecycle.getRunId() && run.chatId === getCurrentSnapshotChatId()
            && run.cacheRevision === pathfinderRetrievalCacheRevision && areAgentsGloballyEnabled()
            && getPathfinderRuntimeAgent(getEnabledAgents())?.id === pathfinderAgent.id
            && JSON.stringify(getPathfinderRetrievalSettingsSnapshot(getAgentById(pathfinderAgent.id))) === run.settingsSignature;
        run.writePrompt = (...args) => run.isCurrent() ? setExtensionPrompt(...args) : false;
        lifecycle.setPathfinderRetrievalRun(run);
        syncPathfinderRuntimeSettings(pathfinderAgent);
        run.settingsSignature = JSON.stringify(getPathfinderRetrievalSettingsSnapshot(pathfinderAgent));
        const retrievalCacheTarget = getPathfinderRetrievalCacheTarget(normalizedGenerationType);
        const retrievalCacheSignature = buildPathfinderRetrievalCacheSignature(pathfinderAgent, activationSnapshot, normalizedGenerationType, retrievalCacheTarget);
        const cachedRetrieval = findPathfinderRetrievalCache(retrievalCacheTarget?.message, retrievalCacheSignature);

        if (cachedRetrieval) {
            if (!run.isCurrent()) return;
            run.result = cachedRetrieval.retrieval;
            restorePathfinderRetrievalPromptSnapshot(cachedRetrieval);
        } else {
            const onAbort = () => run.controller.abort(options.signal.reason);
            options?.signal?.addEventListener('abort', onAbort, { once: true });
            if (options?.signal?.aborted) onAbort();
            lifecycle.trackPathfinderRetrievalController(run.controller);

            try {
                if (getGlobalSettings()?.promptTransformShowNotifications && shouldShowPathfinderRetrievalToast(pathfinderAgent)) {
                    showPathfinderRetrievalToast();
                }
                run.result = await runSidecarRetrieval(run.writePrompt, extension_prompt_types, extension_prompt_roles, run.controller.signal, {
                    chatMessages: getPathfinderRetrievalContextSnapshot(retrievalCacheTarget?.messageIndex ?? chat.length),
                    onSlow: showPathfinderRetrievalToast,
                });
            } finally {
                if (lifecycle.getPathfinderRetrievalRun() === run) clearPathfinderRetrievalToast();
                lifecycle.untrackPathfinderRetrievalController(run.controller);
                options?.signal?.removeEventListener('abort', onAbort);
            }

            if (run.isCurrent() && run.result?.success && run.result.cacheable !== false) {
                storePathfinderRetrievalCache(retrievalCacheTarget?.message, retrievalCacheSignature, run.result);
            }
        }

        if (run.controller.signal.aborted || lifecycle.getPathfinderRetrievalRun() !== run || !run.isCurrent()
            || lifecycle.isStopRequested() || options?.signal?.aborted || run.cancelRevision !== lifecycle.getCancelRevision()
            || run.runId !== lifecycle.getRunId() || run.chatId !== getCurrentSnapshotChatId()) {
            return;
        }

        if (shouldAutoSummarize() && isPathfinderSummarizeToolEnabled(pathfinderAgent)) {
            setExtensionPrompt(
                PATHFINDER_AUTO_SUMMARY_PROMPT_KEY,
                'Pathfinder memory summary is due. If the recent conversation contains a meaningful scene, event, state change, or resolved arc, call Pathfinder_Summarize with a concise title, useful content, significance, and arc when applicable. If nothing important happened, do not call it.',
                extension_prompt_types.IN_PROMPT,
                4,
                false,
                extension_prompt_roles.SYSTEM,
            );
            // SillyBunny: do NOT reset the counter here. The counter is reset
            // only after the Pathfinder_Summarize tool actually writes a summary.
            // Resetting at injection time caused the interval to be consumed even
            // when the model skipped or failed the tool call, preventing future
            // summaries from triggering. (#530)
        }
    }

    injectPreGenerationAgentPrompts(activeAgents, generationType);
    companionRuntime?.injectCompanionFeedbackPrompts?.(activeAgents, {
        excludeMessage: options?.companionHistoryTarget ?? null,
    });

    if (!dryRun) {
        lifecycle.markGenerating();
        syncToolAgentRegistrations();
    }
}

/**
 * Runs post-generation utilities on the received message and snapshots active regex scripts.
 * @param {number} messageIndex
 * @param {string} generationType
 * @param {{ generationType: string, activeAgentIds: string[], chatId: string } | null} activationSnapshot
 */
async function processReceivedMessage(messageIndex, generationType, activationSnapshot = null) {
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return;
    }

    if (!isAssistantPostProcessingGenerationType(activationSnapshot?.generationType ?? generationType)) {
        return;
    }

    const startChatId = getCurrentSnapshotChatId();
    const startCancelRevision = lifecycle.getCancelRevision();
    let startSwipeId = message.swipe_id;
    const isTargetCurrent = () => getCurrentSnapshotChatId() === startChatId
        && chat[messageIndex] === message
        && message.swipe_id === startSwipeId;
    const isCancelled = () => lifecycle.getCancelRevision() !== startCancelRevision || lifecycle.isStopRequested();

    const swipeId = Number(message?.swipe_id);
    const inFlightKey = `${startChatId}:${messageIndex}:${Number.isInteger(swipeId) ? swipeId : 0}`;
    if (lifecycle.isPostProcessingInFlight(inFlightKey)) {
        return;
    }

    lifecycle.addPostProcessingInFlight(inFlightKey);
    let endPass = () => {};
    try {
        syncAssistantMessageTextToSwipe(message);
        startSwipeId = message.swipe_id;

        const resolvedActivationSnapshot = activationSnapshot
            ? cloneActivationSnapshot(activationSnapshot, generationType)
            : cloneActivationSnapshot(lifecycle.getPendingGenerationSnapshot() ?? buildActivationSnapshot(generationType), generationType);
        const runKey = getPostProcessingRunKey(message, generationType, resolvedActivationSnapshot);
        const indexRunKey = getPostProcessingIndexRunKey(message, messageIndex, generationType, resolvedActivationSnapshot);
        if (hasProcessedPostProcessingRun(message, runKey, messageIndex, indexRunKey)) {
            return;
        }
        markPostProcessingRunProcessed(message, runKey, messageIndex, indexRunKey);

        const activeAgents = getActiveAgentsForMessage(generationType, resolvedActivationSnapshot);
        let chatStateChanged = false;
        let messageDisplayChanged = false;

        const cleanedAuxiliaryEchoes = companionRuntime?.stripAuxiliaryTrackerEchoes?.(message.mes, undefined, activeAgents);
        if (typeof cleanedAuxiliaryEchoes === 'string' && cleanedAuxiliaryEchoes !== normalizeContentText(message.mes)) {
            message.mes = cleanedAuxiliaryEchoes;
            await syncPromptTransformMessageStateAsync(message, messageIndex);
            if (!isTargetCurrent()) return;
            await refreshMessageAfterMutation(messageIndex, message, { deferBackup: true });
            chatStateChanged = true;
            if (!isTargetCurrent()) return;
        }

        // Companions normally run last so they see the post-transform reply; the concurrent
        // option trades that for speed and runs them against the current reply alongside the passes.
        const companionStageArgs = { messageIndex, message, generationType };
        const concurrentCompanionStage = getGlobalSettings().companionConcurrentWithPostGen && companionRuntime?.runCompanionStage
            ? companionRuntime.runCompanionStage({ ...companionStageArgs, activeAgents }).catch(error => {
                console.warn('[InChatAgents] Companion stage failed:', error);
            })
            : null;
        const promptTransformAgents = getPromptTransformAgentsForMessage(activeAgents, generationType);
        endPass = agentLine.expect([...promptTransformAgents, ...(companionRuntime?.getRunnableCompanionAgents?.(activeAgents, { messageIndex }) ?? [])]);
        const utilityAgents = isImpersonateGenerationType(generationType)
            ? []
            : activeAgents.filter(agent =>
                !isCompanionAgent(agent) &&
                agent.postProcess?.enabled &&
                agent.postProcess.type !== 'regex' &&
                (
                    agent.phase === 'post' ||
                    agent.phase === 'both' ||
                    agent.postProcess.type === 'extract'
                ),
            );

        if (storePreGenerationInterceptHistory(message, lifecycle.takePreGenerationInterceptRuns())) {
            chatStateChanged = true;
            messageDisplayChanged = true;
        }

        const promptRuns = [];
        let currentPromptTransformText = unwrapAssistantResponseWrapper(message.mes);
        if (currentPromptTransformText !== normalizeContentText(message.mes)) {
            message.mes = currentPromptTransformText;
            await syncPromptTransformMessageStateAsync(message, messageIndex);
            chatStateChanged = true;
            messageDisplayChanged = true;
            if (!isTargetCurrent()) return;
        }
        let appendBatch = [];
        const flushAppendBatch = async () => {
            if (appendBatch.length === 0) {
                return;
            }
            if (!isTargetCurrent() || isCancelled()) {
                appendBatch = [];
                return;
            }

            const batchAgents = appendBatch;
            appendBatch = [];

            const batchResult = await runPromptTransformAppendBatch(
                batchAgents,
                message,
                generationType,
                currentPromptTransformText,
                messageIndex,
                { applyToMessage: false, cancelRevision: startCancelRevision },
            );
            if (!isTargetCurrent() || batchResult.cancelled) {
                return;
            }
            if (batchResult.changed) {
                message.mes = batchResult.nextMessageText;
                await syncPromptTransformMessageStateAsync(message, messageIndex);
                if (!isTargetCurrent()) {
                    return;
                }
                chatStateChanged = true;
                messageDisplayChanged = true;
            }
            promptRuns.push(...batchResult.results);
            currentPromptTransformText = batchResult.nextMessageText;
        };

        for (const agent of promptTransformAgents) {
            if (!isTargetCurrent()) {
                return;
            }
            if (isCancelled()) {
                break;
            }

            if (getPromptTransformMode(agent) === 'append') {
                appendBatch.push(agent);
                continue;
            }

            await flushAppendBatch();
            if (!isTargetCurrent()) {
                return;
            }
            if (isCancelled()) {
                break;
            }

            try {
                const result = await runPromptTransformAgent(agent, message, generationType, currentPromptTransformText, messageIndex, {
                    applyToMessage: false,
                });
                if (!isTargetCurrent()) {
                    return;
                }
                if (isCancelled() || result.status === 'cancelled') {
                    break;
                }
                if (result.changed) {
                    message.mes = result.nextMessageText;
                    await syncPromptTransformMessageStateAsync(message, messageIndex);
                    if (!isTargetCurrent()) {
                        return;
                    }
                    chatStateChanged = true;
                    messageDisplayChanged = true;
                }
                promptRuns.push(result);
                currentPromptTransformText = result.nextMessageText;
            } catch (error) {
                if (!isTargetCurrent()) {
                    return;
                }
                promptRuns.push({
                    agentId: agent.id,
                    agentName: agent.name,
                    changed: false,
                    status: 'error',
                    mode: getPromptTransformMode(agent),
                    error: error instanceof Error ? error.message : String(error),
                    runner: 'error',
                    timestamp: new Date().toISOString(),
                });
                if (isCancelled()) {
                    break;
                }
            }
        }

        await flushAppendBatch();
        if (!isTargetCurrent()) {
            return;
        }

        if (updatePromptTransformRuns(message, promptRuns)) {
            chatStateChanged = true;
        }

        let promptHistoryChanged = false;
        for (const run of promptRuns) {
            promptHistoryChanged = updatePromptTransformHistory(message, run) || promptHistoryChanged;
        }

        if (promptHistoryChanged) {
            chatStateChanged = true;
        }

        if (isCancelled()) {
            if (chatStateChanged) {
                syncAssistantMessageStateToSwipe(message, messageIndex);
                saveChatDebouncedForAgent({ deferBackup: false });
            }
            if (messageDisplayChanged) {
                scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
            }
            return;
        }

        for (const agent of utilityAgents) {
            const postProcess = agent.postProcess;

            switch (postProcess.type) {
                case 'extract': {
                    if (!postProcess.extractPattern || !postProcess.extractVariable) {
                        break;
                    }

                    try {
                        const regex = new RegExp(postProcess.extractPattern, 'g');
                        const matches = message.mes.match(regex);
                        if (matches) {
                            chat_metadata[`agent_${postProcess.extractVariable}`] = matches.join('\n');
                            chatStateChanged = true;
                        }
                    } catch (error) {
                        console.warn(`[InChatAgents] Extract error in agent "${agent.name}":`, error);
                    }
                    break;
                }

                case 'append': {
                    if (!postProcess.appendText) {
                        break;
                    }

                    const appendedText = substituteParams(postProcess.appendText);
                    if (appendedText.trim()) {
                        message.mes += appendedText;
                        chatStateChanged = true;
                        messageDisplayChanged = true;
                    }
                    break;
                }
            }
        }

        if (updateMessageRegexSnapshot(message, activeAgents, generationType)) {
            chatStateChanged = true;
            messageDisplayChanged = true;
        }

        if (chatStateChanged) {
            syncAssistantMessageStateToSwipe(message, messageIndex);
            saveChatDebouncedForAgent({ deferBackup: false });
        }

        if (messageDisplayChanged) {
            scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
        }

        if (concurrentCompanionStage) {
            await concurrentCompanionStage;
        } else if (isTargetCurrent() && !isCancelled() && companionRuntime?.runCompanionStage) {
            try {
                await companionRuntime.runCompanionStage({ ...companionStageArgs, activeAgents });
            } catch (error) {
                console.warn('[InChatAgents] Companion stage failed:', error);
            }
        }
    } finally {
        endPass();
        lifecycle.deletePostProcessingInFlight(inFlightKey);
    }
}

async function onMessageReceived(messageIndex, generationType) {
    if (!areAgentsGloballyEnabled()) {
        return;
    }

    if (isGreetingGenerationType(generationType)) {
        lifecycle.setSwipeNavigationPending(false);
        clearDeferredPostProcessing(Number(messageIndex));
        return;
    }

    if (isCurrentGenerationChatStale()) {
        clearPendingPostProcessingForChatChange();
        return;
    }
    if (lifecycle.isInvalidatedByChatChange()) {
        return;
    }

    if (!isAssistantPostProcessingGenerationType(generationType)) {
        return;
    }

    if (lifecycle.getInternalPromptTransformDepth() > 0) {
        deferPostProcessing(Number(messageIndex), generationType, buildActivationSnapshot(generationType));
        return;
    }

    const numericMessageIndex = Number(messageIndex);
    const message = chat[numericMessageIndex];
    if (!message || message.is_user || message.is_system) {
        return;
    }

    ensureMessageRegexSnapshot(numericMessageIndex, generationType);

    if (lifecycle.isStopRequested() || wasStreamingMessageStopped(numericMessageIndex)) {
        clearDeferredPostProcessing(numericMessageIndex);
        return;
    }

    if (isStreamingMessageStillActive(numericMessageIndex)) {
        deferPostProcessing(numericMessageIndex, generationType);
        return;
    }

    if (isMainGenerationStillActive()) {
        deferPostProcessing(numericMessageIndex, generationType);
        return;
    }

    clearDeferredPostProcessing(numericMessageIndex);

    await processReceivedMessage(numericMessageIndex, generationType);
    clearPostGenerationStateAfterCompletion();
}

// Binds the lore before post-processing starts, because that can wait past the next generation.
async function onReplyReceived(messageIndex, generationType) {
    bindActivatedLoreToReply(messageIndex, generationType);
    await onMessageReceived(messageIndex, generationType);
}

let lastStreamRegexSnapshotProcessor = null;
let lastStreamRegexSnapshotMessageId = -1;

function clearLastStreamRegexSnapshot() {
    lastStreamRegexSnapshotProcessor = null;
    lastStreamRegexSnapshotMessageId = -1;
}

function onStreamTokenReceived() {
    if (postGenerationRecoveryObserverArmed && isStreamingActiveForRecoveryObserver()) {
        observePostGenerationRecoveryTargets();
    }

    if (lifecycle.getInternalPromptTransformDepth() > 0 || !areAgentsGloballyEnabled()) {
        return;
    }

    const liveStreamingProcessor = streamingProcessor;
    if (!liveStreamingProcessor || liveStreamingProcessor.type === 'impersonate') {
        return;
    }

    const numericMessageIndex = Number(liveStreamingProcessor.messageId);
    if (!Number.isInteger(numericMessageIndex) || numericMessageIndex < 0) {
        return;
    }

    // Active agents do not change mid-stream, so capture the regex snapshot once per streamed message.
    if (lastStreamRegexSnapshotProcessor === liveStreamingProcessor && lastStreamRegexSnapshotMessageId === numericMessageIndex) {
        return;
    }
    lastStreamRegexSnapshotProcessor = liveStreamingProcessor;
    lastStreamRegexSnapshotMessageId = numericMessageIndex;

    const snapshot = lifecycle.getPendingGenerationSnapshot();
    const generationType = snapshot?.generationType
        ?? lifecycle.getCurrentMainGenerationType()
        ?? liveStreamingProcessor.type;

    ensureMessageRegexSnapshot(
        numericMessageIndex,
        generationType,
        snapshot,
        { refresh: false, save: false },
    );
}

async function onCharacterMessageRendered(messageIndex, generationType) {
    if (!postGenerationRecoveryObserverArmed) {
        observePostGenerationRecoveryTargets();
    }

    const numericMessageIndex = Number(messageIndex);
    const message = chat[numericMessageIndex];

    if (isGreetingGenerationType(generationType)) {
        lifecycle.setSwipeNavigationPending(false);
        if (shouldRefreshTransformHistoryUi(numericMessageIndex, message)) {
            scheduleMessageRefresh(numericMessageIndex, message);
        }
        return;
    }

    if (lifecycle.isSwipeNavigationPending()) {
        lifecycle.setSwipeNavigationPending(false);
        if (shouldRefreshTransformHistoryUi(numericMessageIndex, message)) {
            scheduleMessageRefresh(numericMessageIndex, message);
        }
        return;
    }

    if (shouldRefreshTransformHistoryUi(numericMessageIndex, message)) {
        scheduleMessageRefresh(numericMessageIndex, message);
    }

    await onMessageReceived(messageIndex, generationType);
}

function onMessageEdited(messageIndex) {
    if (!areAgentsGloballyEnabled()) {
        return;
    }

    const message = chat[messageIndex];
    const snapshot = getAgentExtraValue(message, MESSAGE_EXTRA_KEY);
    if (!message || !snapshot) {
        return;
    }

    snapshot.edited = true;
    setAgentExtraValue(message, MESSAGE_EXTRA_KEY, snapshot);
    saveChatDebouncedForAgent();
}

async function runPromptTransformAgentsForText(promptTransformAgents, ...details) {
    const endPass = agentLine.expect(promptTransformAgents);
    try {
        return await transformTextWithAgents(promptTransformAgents, ...details);
    } finally {
        endPass();
    }
}

async function transformTextWithAgents(promptTransformAgents, initialText, generationType, { messageContext = {}, cancelRevision = null, stopOnFailure = false } = {}) {
    const message = {
        mes: initialText,
        name: getUserMessageName(),
        is_user: true,
        is_system: false,
        extra: {},
        ...messageContext,
    };
    const promptRuns = [];
    const initialPromptTransformText = unwrapAssistantResponseWrapper(initialText);
    const isCancelled = () => cancelRevision !== null && lifecycle.getCancelRevision() !== cancelRevision;
    const cancelledResult = () => ({
        promptRuns,
        text: initialPromptTransformText,
        changed: false,
        cancelled: true,
    });
    const failedResult = () => ({
        promptRuns,
        text: initialPromptTransformText,
        changed: false,
        failed: true,
    });
    let currentPromptTransformText = initialPromptTransformText;
    let appendBatch = [];

    const flushAppendBatch = async () => {
        if (appendBatch.length === 0) {
            return null;
        }

        if (isCancelled()) {
            return { cancelled: true };
        }

        const batchAgents = appendBatch;
        appendBatch = [];

        const batchResult = await runPromptTransformAppendBatch(
            batchAgents,
            message,
            generationType,
            currentPromptTransformText,
            null,
            { cancelRevision },
        );
        promptRuns.push(...batchResult.results);

        if (batchResult.cancelled || isCancelled() || batchResult.results.some(result => result?.status === 'cancelled')) {
            return { cancelled: true };
        }

        if (stopOnFailure && batchResult.results.some(result => result?.status === 'error')) {
            return { failed: true };
        }

        currentPromptTransformText = batchResult.nextMessageText;
        return null;
    };

    for (const agent of promptTransformAgents) {
        if (isCancelled()) {
            return cancelledResult();
        }

        if (getPromptTransformMode(agent) === 'append') {
            appendBatch.push(agent);
            continue;
        }

        const appendResult = await flushAppendBatch();
        if (appendResult?.cancelled) {
            return cancelledResult();
        }
        if (appendResult?.failed) {
            return failedResult();
        }

        try {
            const result = await runPromptTransformAgent(agent, message, generationType, currentPromptTransformText, null, {
                applyToMessage: false,
            });
            promptRuns.push(result);

            if (isCancelled() || result.status === 'cancelled') {
                return cancelledResult();
            }
            if (stopOnFailure && result.status === 'error') {
                return failedResult();
            }

            currentPromptTransformText = result.nextMessageText;
        } catch (error) {
            if (isCancelled()) {
                return cancelledResult();
            }

            promptRuns.push({
                agentId: agent.id,
                agentName: agent.name,
                changed: false,
                status: 'error',
                mode: getPromptTransformMode(agent),
                error: error instanceof Error ? error.message : String(error),
                runner: 'error',
                timestamp: new Date().toISOString(),
            });

            if (stopOnFailure) {
                return failedResult();
            }
        }
    }

    const appendResult = await flushAppendBatch();
    if (appendResult?.cancelled) {
        return cancelledResult();
    }
    if (appendResult?.failed) {
        return failedResult();
    }

    return {
        promptRuns,
        text: currentPromptTransformText,
        changed: currentPromptTransformText !== unwrapAssistantResponseWrapper(initialText),
    };
}

/**
 * Runs the post passes of every enabled inline agent that opted into companion-output
 * targeting (prompt pass first, agent regex second) against a completed companion result.
 * The caller stores the returned text back into the companion result so downstream
 * consumers (panel display, feedback injection, dependent companions) all see it.
 * @param {object} companionAgent The companion whose output is being transformed
 * @param {string} initialText The companion result content
 * @param {{ messageIndex?: number, cancelRevision?: number }} [options]
 * @returns {Promise<{ text: string, changed: boolean, cancelled?: boolean }>}
 */
export async function runCompanionOutputPostPasses(companionAgent, initialText, { messageIndex = -1, cancelRevision = getAgentGenerationCancelRevision() } = {}) {
    const baseText = String(initialText ?? '');
    if (!baseText.trim()) {
        return { text: baseText, changed: false };
    }

    const isCancelled = () => lifecycle.getCancelRevision() !== cancelRevision;
    if (isCancelled()) {
        return { text: baseText, changed: false, cancelled: true };
    }

    const transformers = getCompanionOutputPostPassAgents(companionAgent);
    if (transformers.length === 0) {
        return { text: baseText, changed: false };
    }

    const sourceMessage = chat[Number(messageIndex)] ?? null;
    const characterName = String(sourceMessage?.name ?? '').trim();
    let currentText = baseText;
    let changed = false;

    const promptAgents = getPromptTransformAgents(transformers);
    if (promptAgents.length > 0) {
        const promptResult = await runPromptTransformAgentsForText(
            promptAgents,
            currentText,
            COMPANION_OUTPUT_GENERATION_TYPE,
            {
                messageContext: characterName ? { name: characterName } : {},
                cancelRevision,
                stopOnFailure: true,
            },
        );
        if (promptResult.cancelled || isCancelled()) {
            return { text: baseText, changed: false, cancelled: true };
        }
        if (promptResult.failed) {
            const failure = promptResult.promptRuns.find(run => run?.status === 'error');
            throw new Error(failure?.error || 'Companion output prompt transform failed.');
        }

        currentText = promptResult.text;
        changed = changed || promptResult.changed;
    }

    if (isCancelled()) {
        return { text: baseText, changed: false, cancelled: true };
    }

    const regexAgents = transformers.filter(agent => getAgentRegexScripts(agent).length > 0);
    if (regexAgents.length > 0) {
        const regexText = applyAgentRegexScriptsToText(regexAgents, currentText, { characterOverride: characterName });
        if (regexText !== currentText) {
            currentText = regexText;
            changed = true;
        }
    }

    return { text: currentText, changed };
}

async function runContextInterceptAgent(agent, ...details) {
    const endRun = agentLine.start(agent);
    try {
        return await interceptWithAgent(agent, ...details);
    } finally {
        endRun();
    }
}

async function interceptWithAgent(agent, currentContextText, generationType, contextFormat, options = {}) {
    const timing = options.timing === POST_MAIN_GENERATION_INTERCEPT_TIMING
        ? POST_MAIN_GENERATION_INTERCEPT_TIMING
        : PRE_GENERATION_INTERCEPT_TIMING;
    const beforeText = normalizeContentText(currentContextText);
    const applyMode = ['wrap', 'patch'].includes(String(agent?.preProcess?.applyMode))
        ? String(agent.preProcess.applyMode)
        : 'replace';
    const baseResult = {
        agentId: agent.id,
        agentName: agent.name,
        applyMode,
        timing,
        contextFormat,
        changed: false,
        beforeText,
        afterText: beforeText,
        outputText: '',
        profileId: '',
        runner: 'none',
        timestamp: new Date().toISOString(),
    };
    const expandedPrompt = substituteParams(agent.prompt, {
        original: currentContextText,
        dynamicMacros: buildPromptDynamicMacros(currentContextText, null, agent, generationType),
    }).trim();

    if (!expandedPrompt || !currentContextText.trim()) {
        return {
            ...baseResult,
            status: 'skipped-empty-prompt',
        };
    }

    const helperRequest = appendConfiguredHelperPrefillMessages(
        buildContextInterceptMessages(expandedPrompt, currentContextText, generationType, contextFormat, timing),
    );
    // Taken before the read of the profile, so a Stop during the read is seen.
    const cancelRevision = lifecycle.getCancelRevision();
    const profileId = await resolveAgentConnectionProfile(agent);
    if (lifecycle.getCancelRevision() !== cancelRevision) {
        return {
            ...baseResult,
            status: 'cancelled',
            profileId,
        };
    }
    const skipChanges = timing === POST_MAIN_GENERATION_INTERCEPT_TIMING && Boolean(options?.skipChanges);
    const showRunningToast = skipChanges || shouldShowPreInterceptNotifications(agent);
    const runningToast = showRunningToast
        ? showPromptTransformRunningToast(agent, applyMode, profileId, {
            kind: timing === POST_MAIN_GENERATION_INTERCEPT_TIMING ? 'postMainIntercept' : 'preIntercept',
            applyMode,
            skipChanges,
            onCancel: skipChanges ? options?.onCancel : null,
        })
        : null;

    try {
        const response = await requestPromptTransform(
            agent,
            helperRequest.promptMessages,
            normalizePreProcessMaxTokens(agent.preProcess?.maxTokens),
            { allowAssistantPrefillTail: helperRequest.allowAssistantPrefillTail, profileId },
        );

        if (lifecycle.getCancelRevision() !== cancelRevision) {
            return {
                ...baseResult,
                status: 'cancelled',
                profileId: response.profileId,
                runner: response.runner,
            };
        }

        const outputText = unwrapContextInterceptOutput(response.output).trim();

        if (!outputText) {
            console.warn(`[InChatAgents] pre-generation intercept agent "${agent.name}" returned an empty response.`);
            return {
                ...baseResult,
                status: 'empty-response',
                profileId: response.profileId,
                runner: response.runner,
            };
        }

        return {
            ...baseResult,
            status: 'changed',
            changed: true,
            outputText,
            profileId: response.profileId,
            runner: response.runner,
        };
    } catch (error) {
        if (lifecycle.getCancelRevision() !== cancelRevision || lifecycle.isStopRequested() || isAbortSignalTriggered(error)) {
            return {
                ...baseResult,
                status: 'cancelled',
                profileId,
                runner: 'cancelled',
            };
        }

        throw error;
    } finally {
        clearPromptTransformRunningToast(runningToast);
    }
}

function getGenerationContextSnapshot(generationType = null) {
    const normalizedGenerationType = normalizeGenerationType(generationType ?? lifecycle.getCurrentMainGenerationType());
    const snapshot = lifecycle.getPendingGenerationSnapshot();

    if (snapshot?.generationType === normalizedGenerationType) {
        return cloneActivationSnapshot(snapshot, normalizedGenerationType);
    }

    return buildActivationSnapshot(normalizedGenerationType);
}

// With Patch Agents Execution set to Parallel, consecutive patch interceptors of the pre-generation phase run together.
// Every agent of such a batch is shown the context as it was before the batch, and the results are applied in list order afterwards.
// Any other interceptor, and every interceptor of the post-main phase, runs alone and in sequence.
function isParallelizableInterceptAgent(agent) {
    return String(agent?.preProcess?.applyMode ?? 'replace') === 'patch';
}

function partitionInterceptAgentBatches(interceptAgents) {
    if (getGlobalSettings()?.patchAgentsExecutionMode !== 'parallel') {
        return interceptAgents.map(agent => ({ parallel: false, agents: [agent] }));
    }

    /** @type {{ parallel: boolean, agents: object[] }[]} */
    const batches = [];
    let patchBatch = [];
    const flushPatchBatch = () => {
        if (patchBatch.length > 0) {
            batches.push({ parallel: patchBatch.length > 1, agents: patchBatch });
            patchBatch = [];
        }
    };

    for (const agent of interceptAgents) {
        if (isParallelizableInterceptAgent(agent)) {
            patchBatch.push(agent);
        } else {
            flushPatchBatch();
            batches.push({ parallel: false, agents: [agent] });
        }
    }
    flushPatchBatch();
    return batches;
}

async function runPreGenerationInterceptorsOnText(initialContextText, generationType, contextFormat) {
    if (lifecycle.getInternalPromptTransformDepth() > 0 || !areAgentsGloballyEnabled()) {
        return { text: initialContextText, runs: [] };
    }

    let currentContextText = String(initialContextText ?? '');
    if (!currentContextText.trim()) {
        return { text: currentContextText, runs: [] };
    }

    const activationSnapshot = getGenerationContextSnapshot(generationType);
    const interceptAgents = getPreGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
    if (interceptAgents.length === 0) {
        return { text: currentContextText, runs: [] };
    }

    const makeTextErrorRun = (agent, beforeText, error) => ({
        agentId: agent.id,
        agentName: agent.name,
        applyMode: ['wrap', 'patch'].includes(String(agent?.preProcess?.applyMode)) ? String(agent.preProcess.applyMode) : 'replace',
        timing: PRE_GENERATION_INTERCEPT_TIMING,
        contextFormat,
        changed: false,
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        beforeText,
        afterText: beforeText,
        outputText: '',
        profileId: '',
        runner: 'error',
        timestamp: new Date().toISOString(),
    });

    const runs = [];
    const endPass = agentLine.expect(interceptAgents);
    try {
        const batches = partitionInterceptAgentBatches(interceptAgents);
        outer: for (const batch of batches) {
            if (lifecycle.isStopRequested()) {
                break;
            }

            if (batch.parallel) {
                const batchInputText = currentContextText;
                const batchResults = await Promise.all(batch.agents.map(async (agent) => {
                    try {
                        return await runContextInterceptAgent(agent, batchInputText, activationSnapshot.generationType, contextFormat);
                    } catch (error) {
                        console.warn(`[InChatAgents] Pre-generation intercept agent "${agent.name}" failed. Leaving context unchanged for this agent.`, error);
                        return makeTextErrorRun(agent, batchInputText, error);
                    }
                }));

                for (let i = 0; i < batch.agents.length; i++) {
                    const agent = batch.agents[i];
                    const result = batchResults[i];
                    if (lifecycle.isStopRequested() || result.status === 'cancelled') {
                        runs.push({ ...result, status: 'cancelled', changed: false, beforeText: currentContextText, afterText: currentContextText });
                        break outer;
                    }
                    if (result.status !== 'changed') {
                        result.beforeText = currentContextText;
                        result.afterText = currentContextText;
                        runs.push(result);
                        continue;
                    }

                    result.beforeText = currentContextText;
                    currentContextText = applyContextInterceptText(currentContextText, result.outputText, agent.preProcess);
                    result.afterText = currentContextText;
                    result.changed = result.afterText !== result.beforeText;
                    result.status = result.changed ? 'changed' : 'unchanged';
                    runs.push(result);
                }
                continue;
            }

            const agent = batch.agents[0];
            try {
                const result = await runContextInterceptAgent(agent, currentContextText, activationSnapshot.generationType, contextFormat);
                if (result.status !== 'changed') {
                    runs.push(result);
                    if (result.status === 'cancelled') {
                        break;
                    }
                    continue;
                }

                currentContextText = applyContextInterceptText(currentContextText, result.outputText, agent.preProcess);
                result.afterText = currentContextText;
                result.changed = result.afterText !== result.beforeText;
                result.status = result.changed ? 'changed' : 'unchanged';
                runs.push(result);
            } catch (error) {
                console.warn(`[InChatAgents] Pre-generation intercept agent "${agent.name}" failed. Leaving context unchanged for this agent.`, error);
                runs.push(makeTextErrorRun(agent, currentContextText, error));
            }
        }
    } finally {
        endPass();
    }

    return { text: currentContextText, runs };
}

/**
 * Names each agent that failed or returned nothing, because the reply looks normal without its change. An agent that was skipped or
 * stopped did what the user wanted. It follows the switch of the agents' notifications.
 * @param {object[]} runs
 * @param {string} consequence
 */
function reportUnfinishedAgents(runs, consequence) {
    const { key, chat } = describeOpenChat();
    for (const { agentId, agentName, status } of runs) {
        const notice = `agent-run:${key}:${agentId}`;
        if (status === 'changed' || status === 'unchanged') {
            withdrawNotice(notice);
        } else if (['error', 'empty-response'].includes(status) && getGlobalSettings()?.promptTransformShowNotifications) {
            raiseNotice(notice, { type: 'warning', title: t`${agentName} could not finish`, text: consequence, chat, from: { extension: 'in-chat-agents' } });
        }
    }
}

function getContextInterceptChatRole(agent) {
    switch (Number(agent?.injection?.role)) {
        case extension_prompt_roles.USER:
            return 'user';
        case extension_prompt_roles.ASSISTANT:
            return 'assistant';
        default:
            return 'system';
    }
}

function insertContextInterceptChatMessage(chatMessages, content, agent) {
    const message = {
        role: getContextInterceptChatRole(agent),
        content,
    };

    if (agent?.preProcess?.wrapPosition === 'before') {
        chatMessages.unshift(message);
    } else {
        chatMessages.push(message);
    }
}

async function runPreGenerationInterceptorsOnChat(initialChatMessages, generationType) {
    if (lifecycle.getInternalPromptTransformDepth() > 0 || !areAgentsGloballyEnabled()) {
        return { chat: initialChatMessages, runs: [] };
    }

    let currentChatMessages = Array.isArray(initialChatMessages) ? [...initialChatMessages] : [];
    if (currentChatMessages.length === 0) {
        return { chat: currentChatMessages, runs: [] };
    }

    const activationSnapshot = getGenerationContextSnapshot(generationType);
    const interceptAgents = getPreGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
    if (interceptAgents.length === 0) {
        return { chat: currentChatMessages, runs: [] };
    }

    const makeChatErrorRun = (agent, contextText, error, partialResult = null) => ({
        agentId: agent.id,
        agentName: agent.name,
        applyMode: ['wrap', 'patch'].includes(String(agent?.preProcess?.applyMode)) ? String(agent.preProcess.applyMode) : 'replace',
        timing: PRE_GENERATION_INTERCEPT_TIMING,
        contextFormat: 'chat',
        changed: false,
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        beforeText: contextText,
        afterText: contextText,
        outputText: normalizeContentText(partialResult?.outputText),
        profileId: partialResult?.profileId ?? '',
        runner: partialResult?.runner ?? 'error',
        timestamp: partialResult?.timestamp ?? new Date().toISOString(),
    });

    const applyChatInterceptResult = (agent, result, beforeText) => {
        result.beforeText = beforeText;
        if (agent.preProcess?.applyMode === 'wrap') {
            insertContextInterceptChatMessage(
                currentChatMessages,
                `${String(agent.preProcess?.wrapPrefix ?? '')}${result.outputText}${String(agent.preProcess?.wrapSuffix ?? '')}`,
                agent,
            );
            result.afterText = serializeChatContext(currentChatMessages);
            result.changed = result.afterText !== result.beforeText;
            result.status = result.changed ? 'changed' : 'unchanged';
            result.role = getContextInterceptChatRole(agent);
            runs.push(result);
            return;
        }

        if (agent.preProcess?.applyMode === 'patch') {
            insertContextInterceptChatMessage(currentChatMessages, buildPatchTaggedText(result.outputText, agent.preProcess), agent);
            result.afterText = serializeChatContext(currentChatMessages);
            result.changed = result.afterText !== result.beforeText;
            result.status = result.changed ? 'changed' : 'unchanged';
            result.role = getContextInterceptChatRole(agent);
            runs.push(result);
            return;
        }

        currentChatMessages = parseChatContext(result.outputText);
        result.afterText = serializeChatContext(currentChatMessages);
        result.changed = result.afterText !== result.beforeText;
        result.status = result.changed ? 'changed' : 'unchanged';
        runs.push(result);
    };

    const runs = [];
    const endPass = agentLine.expect(interceptAgents);
    try {
        const batches = partitionInterceptAgentBatches(interceptAgents);
        outer: for (const batch of batches) {
            if (lifecycle.isStopRequested()) {
                break;
            }

            if (batch.parallel) {
                const batchContextText = serializeChatContext(currentChatMessages);
                const batchResults = await Promise.all(batch.agents.map(async (agent) => {
                    try {
                        return await runContextInterceptAgent(agent, batchContextText, activationSnapshot.generationType, 'chat');
                    } catch (error) {
                        console.warn(`[InChatAgents] Pre-generation intercept agent "${agent.name}" failed. Leaving chat context unchanged for this agent.`, error);
                        return makeChatErrorRun(agent, batchContextText, error);
                    }
                }));

                for (let i = 0; i < batch.agents.length; i++) {
                    const agent = batch.agents[i];
                    const result = batchResults[i];
                    const currentText = serializeChatContext(currentChatMessages);
                    if (lifecycle.isStopRequested() || result.status === 'cancelled') {
                        runs.push({ ...result, status: 'cancelled', changed: false, beforeText: currentText, afterText: currentText });
                        break outer;
                    }
                    if (result.status !== 'changed') {
                        result.beforeText = currentText;
                        result.afterText = currentText;
                        runs.push(result);
                        continue;
                    }

                    try {
                        applyChatInterceptResult(agent, result, currentText);
                    } catch (error) {
                        console.warn(`[InChatAgents] Pre-generation intercept agent "${agent.name}" failed. Leaving chat context unchanged for this agent.`, error);
                        runs.push(makeChatErrorRun(agent, currentText, error, result));
                    }
                }
                continue;
            }

            const agent = batch.agents[0];
            const contextText = serializeChatContext(currentChatMessages);
            let result = null;

            try {
                result = await runContextInterceptAgent(agent, contextText, activationSnapshot.generationType, 'chat');
                if (result.status !== 'changed') {
                    runs.push(result);
                    if (result.status === 'cancelled') {
                        break;
                    }
                    continue;
                }

                applyChatInterceptResult(agent, result, contextText);
            } catch (error) {
                console.warn(`[InChatAgents] Pre-generation intercept agent "${agent.name}" failed. Leaving chat context unchanged for this agent.`, error);
                runs.push(makeChatErrorRun(agent, contextText, error, result));
            }
        }
    } finally {
        endPass();
    }

    return { chat: currentChatMessages, runs };
}

async function runPostMainGenerationInterceptorsOnText(initialOutputText, generationType, options = {}) {
    if (lifecycle.getInternalPromptTransformDepth() > 0 || !areAgentsGloballyEnabled()) {
        return { text: initialOutputText, runs: [], cancelled: false };
    }

    let currentOutputText = String(initialOutputText ?? '');
    if (!currentOutputText.trim()) {
        return { text: currentOutputText, runs: [], cancelled: false };
    }

    if (lifecycle.isStopRequested()) {
        return { text: currentOutputText, runs: [], cancelled: true };
    }

    const activationSnapshot = options?.activationSnapshot
        ? cloneActivationSnapshot(options.activationSnapshot, generationType)
        : getGenerationContextSnapshot(generationType);
    const interceptAgents = getPostMainGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
    if (interceptAgents.length === 0) {
        return { text: currentOutputText, runs: [], cancelled: false };
    }

    const runs = [];
    const endPass = agentLine.expect(interceptAgents);
    try {
        for (const agent of interceptAgents) {
            if (lifecycle.isStopRequested()) {
                return { text: currentOutputText, runs, cancelled: true };
            }

            try {
                const result = await runContextInterceptAgent(
                    agent,
                    currentOutputText,
                    activationSnapshot.generationType,
                    'text',
                    {
                        timing: POST_MAIN_GENERATION_INTERCEPT_TIMING,
                        skipChanges: Boolean(options?.skipChanges),
                        onCancel: options?.onCancel,
                    },
                );

                if (lifecycle.isStopRequested() || result.status === 'cancelled') {
                    runs.push({ ...result, status: 'cancelled', changed: false, afterText: currentOutputText });
                    return { text: currentOutputText, runs, cancelled: true };
                }

                if (result.status !== 'changed') {
                    runs.push(result);
                    continue;
                }

                currentOutputText = applyContextInterceptText(currentOutputText, result.outputText, agent.preProcess);
                result.afterText = currentOutputText;
                result.changed = result.afterText !== result.beforeText;
                result.status = result.changed ? 'changed' : 'unchanged';
                runs.push(result);
            } catch (error) {
                console.warn(`[InChatAgents] Post-main intercept agent "${agent.name}" failed. Leaving generated output unchanged for this agent.`, error);
                runs.push({
                    agentId: agent.id,
                    agentName: agent.name,
                    applyMode: ['wrap', 'patch'].includes(String(agent?.preProcess?.applyMode)) ? String(agent.preProcess.applyMode) : 'replace',
                    timing: POST_MAIN_GENERATION_INTERCEPT_TIMING,
                    contextFormat: 'text',
                    changed: false,
                    status: 'error',
                    error: error instanceof Error ? error.message : String(error),
                    beforeText: currentOutputText,
                    afterText: currentOutputText,
                    outputText: '',
                    profileId: '',
                    runner: 'error',
                    timestamp: new Date().toISOString(),
                });

                if (lifecycle.isStopRequested()) {
                    return { text: currentOutputText, runs, cancelled: true };
                }
            }
        }
    } finally {
        endPass();
    }

    return { text: currentOutputText, runs, cancelled: false };
}

function buildPostMainInterceptReviewPopupContent(text) {
    return `
        <div class="ica--post-main-intercept-review">
            <p>Review the main output before it is shown in chat.</p>
            <pre class="ica--post-main-intercept-review-output"><code>${escapeToastHtml(text)}</code></pre>
        </div>
    `;
}

async function showPostMainInterceptReviewPopup(text) {
    const popupContent = buildPostMainInterceptReviewPopupContent(text);
    const result = await callGenericPopup(popupContent, POPUP_TYPE.TEXT, '', {
        tier: 'window',
        title: t`Review the main output before it is shown in chat`,
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        okButton: false,
        cancelButton: false,
        customButtons: [
            {
                text: 'Skip Intercept',
                result: POPUP_RESULT.CUSTOM1,
                classes: ['menu_button_primary'],
            },
            {
                text: 'Continue Intercept',
                result: POPUP_RESULT.CUSTOM2,
                classes: ['menu_button_primary'],
            },
        ],
    });

    return result === POPUP_RESULT.CUSTOM2;
}

function getPostMainGenerationInterceptorsForGeneration(generationType) {
    if (lifecycle.getInternalPromptTransformDepth() > 0 || !areAgentsGloballyEnabled()) {
        return [];
    }

    const activationSnapshot = getGenerationContextSnapshot(generationType);
    return getPostMainGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
}

async function onGenerateAfterCombinePrompts(eventData) {
    if (eventData?.dryRun || lifecycle.getInternalPromptTransformDepth() > 0 || !lifecycle.isRunActive()) {
        return;
    }

    if (!eventData || typeof eventData.prompt !== 'string') {
        return;
    }

    const result = await runPreGenerationInterceptorsOnText(
        eventData.prompt,
        lifecycle.getCurrentMainGenerationType(),
        'text',
    );
    eventData.prompt = result.text;
    lifecycle.pushPreGenerationInterceptRuns(result.runs);
    if (!lifecycle.isStopRequested()) {
        reportUnfinishedAgents(result.runs, t`The prompt was sent without its changes`);
    }
}

async function onChatCompletionPromptReady(eventData) {
    if (eventData?.dryRun || lifecycle.getInternalPromptTransformDepth() > 0 || !lifecycle.isRunActive()) {
        return;
    }

    if (!eventData || !Array.isArray(eventData.chat)) {
        return;
    }

    const originalChat = eventData.chat;
    const result = await runPreGenerationInterceptorsOnChat(originalChat, lifecycle.getCurrentMainGenerationType());
    const nextChat = result.chat;
    lifecycle.pushPreGenerationInterceptRuns(result.runs);
    if (!lifecycle.isStopRequested()) {
        reportUnfinishedAgents(result.runs, t`The prompt was sent without its changes`);
    }
    if (nextChat === originalChat || !result.runs.some(run => run.changed)) {
        return;
    }

    originalChat.splice(0, originalChat.length, ...nextChat);
    eventData.chat = originalChat;
    eventData.chatChanged = true;
}

async function onGenerationOutputBufferingDecision(eventData) {
    if (!eventData || eventData.dryRun || lifecycle.getInternalPromptTransformDepth() > 0 || !lifecycle.isRunActive()) {
        return;
    }

    const interceptAgents = getPostMainGenerationInterceptorsForGeneration(eventData.type ?? lifecycle.getCurrentMainGenerationType());
    if (interceptAgents.length > 0) {
        eventData.hasPostMainInterceptors = true;
        if (interceptAgents.some(shouldShowPreInterceptNotifications) || shouldShowPostMainInterceptMessageFirst()) {
            showInitialGenerationToast();
        }
    }
}

async function onMainGenerationOutputReady(eventData) {
    if (!eventData || eventData.dryRun || lifecycle.getInternalPromptTransformDepth() > 0) {
        return;
    }

    clearInitialGenerationToast();

    if (lifecycle.isStopRequested()) {
        eventData.cancelled = true;
        return;
    }

    if (!lifecycle.isRunActive() || typeof eventData.text !== 'string') {
        return;
    }

    const generationType = eventData.type ?? lifecycle.getCurrentMainGenerationType();
    const activationSnapshot = getGenerationContextSnapshot(generationType);
    const interceptAgents = getPostMainGenerationInterceptAgents(getSnapshotAgents(activationSnapshot));
    if (interceptAgents.length === 0) {
        return;
    }

    const shouldShowMessageFirst = shouldShowPostMainInterceptMessageFirst();
    if (shouldShowMessageFirst) {
        const runPostMainIntercepts = await showPostMainInterceptReviewPopup(eventData.text);
        if (lifecycle.isStopRequested()) {
            eventData.cancelled = true;
            return;
        }

        if (!runPostMainIntercepts) {
            return;
        }
    }

    const result = await runPostMainGenerationInterceptorsOnText(eventData.text, generationType, {
        activationSnapshot,
        skipChanges: false,
    });
    lifecycle.pushPreGenerationInterceptRuns(result.runs);

    if (result.cancelled || lifecycle.isStopRequested()) {
        eventData.cancelled = true;
        return;
    }

    reportUnfinishedAgents(result.runs, t`The reply was kept without its changes`);

    eventData.text = result.text;
}

async function onImpersonateReady(text = '') {
    if (lifecycle.getInternalPromptTransformDepth() > 0 || !areAgentsGloballyEnabled()) {
        return;
    }

    const textarea = document.querySelector('#send_textarea');
    if (!textarea) {
        return;
    }

    const textareaTextAtStart = normalizeContentText(textarea.value);
    const eventText = normalizeContentText(text);
    const initialText = textareaTextAtStart || eventText;
    if (!initialText.trim()) {
        return;
    }

    const startCancelRevision = lifecycle.getCancelRevision();
    const startChatId = getCurrentSnapshotChatId();
    const snapshot = lifecycle.getPendingGenerationSnapshot();
    const activationSnapshot = snapshot?.generationType === IMPERSONATE_GENERATION_TYPE
        ? cloneActivationSnapshot(snapshot, IMPERSONATE_GENERATION_TYPE)
        : buildActivationSnapshot(IMPERSONATE_GENERATION_TYPE);
    const activeAgents = getSnapshotAgents(activationSnapshot);
    const promptTransformAgents = getPromptTransformAgentsForImpersonate(activeAgents);
    const regexAgents = getRegexAgentsForImpersonate(activeAgents);
    if (promptTransformAgents.length === 0 && regexAgents.length === 0) {
        return;
    }

    // Impersonate produces user-side text; rewrite only the composer value, never the last assistant swipe.
    let transformedText = initialText;
    let changed = false;

    if (promptTransformAgents.length > 0) {
        const result = await runPromptTransformAgentsForText(promptTransformAgents, transformedText, IMPERSONATE_GENERATION_TYPE, {
            cancelRevision: startCancelRevision,
        });
        if (result.cancelled || lifecycle.getCancelRevision() !== startCancelRevision || getCurrentSnapshotChatId() !== startChatId) {
            return;
        }
        transformedText = result.text;
        changed = changed || result.changed;
    }

    if (regexAgents.length > 0) {
        const regexText = applyAgentRegexScriptsToText(regexAgents, transformedText, { characterOverride: getUserMessageName() });
        if (regexText !== transformedText) {
            transformedText = regexText;
            changed = true;
        }
    }

    if (!changed) {
        return;
    }

    if (normalizeContentText(textarea.value) !== textareaTextAtStart) {
        toastr.warning(t`Post pass impersonation was skipped because the message was edited while it was running`, t`Your message was not changed by agents`);
        return;
    }

    textarea.value = transformedText;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

async function onMessageSwiped(data) {
    // `MESSAGE_SWIPED` fires during swipe navigation before any overswipe generation starts.
    // Re-running prompt-transform / append agents here mutates the current swipe again,
    // which makes agents like Prose Polisher fire just from browsing swipes.
    // Real swipe generations are handled later by `MESSAGE_RECEIVED`.
    lifecycle.setSwipeNavigationPending(true);
    void data;
}

function onMessageSwipeDeleted(data) {
    if (lifecycle.getInternalPromptTransformDepth() > 0) {
        return;
    }

    lifecycle.setPendingGenerationSnapshot(null);
    clearLatestAssistantPostProcessingFallback();
    clearPostGenerationRecoveryCheck();
    clearDeferredPostProcessing(Number(data?.messageId));
}

/**
 * Handles CHAT_COMPLETION_SETTINGS_READY for tool-category agents.
 * Strips tools on the final recursion pass to force narrative output.
 * Tools must stay in OpenAI format here: the server backends convert
 * per-provider themselves (e.g. sendClaudeRequest filters on
 * tool.type === 'function'), so any client-side format conversion would
 * make the server drop every tool.
 * @param {object} data Generation data being prepared for the API call
 */
function onChatCompletionSettingsReady(data) {
    if (lifecycle.getInternalPromptTransformDepth() > 0 || !areAgentsGloballyEnabled() || agentRegisteredToolNames.size === 0) {
        return;
    }

    const recurseLimit = ToolManager.RECURSE_LIMIT ?? 5;
    if (lifecycle.getToolRecursionDepth() >= recurseLimit - 1) {
        delete data.tools;
        delete data.tool_choice;
        return;
    }

    // "Require tool use on every response": force only the first pass of a
    // turn. Forcing recursive passes too would make every turn consume the
    // whole recursion budget before the model may write its reply.
    if (lifecycle.getToolRecursionDepth() === 0 && getPathfinderRuntimeAgent()) {
        const forcedToolChoice = getForcedToolChoice(data.chat_completion_source, data.model);
        if (forcedToolChoice) {
            data.tool_choice = forcedToolChoice;
        }
    }
}

/**
 * Handles WORLDINFO_ENTRIES_LOADED for tool-category agents.
 * Pathfinder now leaves native World Info activation intact and de-dupes its
 * own injected retrieval context against naturally activated entries instead.
 * @param {object} data World info data with globalLore, characterLore, etc.
 */
function onWorldInfoEntriesLoaded(data) {
    void data;
}

// An activation counts only when it carries the origin of the generation that runs now. An event
// without it comes from a quiet or an agent request, and its entries are not the reply's lore.
function recordActivatedLore(entries, generationContext) {
    const origin = getAgentGenerationContext();
    if (lifecycle.getInternalPromptTransformDepth() > 0 || !lifecycle.isRunActive() || !Array.isArray(entries)
        || generationContext?.runId !== origin.runId || generationContext?.chatId !== origin.chatId
        || generationContext?.cancelRevision !== origin.cancelRevision) {
        return;
    }

    lifecycle.setActivatedLore({ chatId: origin.chatId, entries: entries.map(entry => String(entry?.content ?? '')) });
}

function onWorldInfoActivated(entries, generationContext) {
    recordActivatedLore(entries, generationContext);

    const run = lifecycle.getPathfinderRetrievalRun();
    // Native activation is emitted after retrieval, before either prompt builder
    // reads extension prompts. Untagged events cannot identify overlapping scans.
    if (lifecycle.getInternalPromptTransformDepth() > 0 || !lifecycle.isRunActive() || !run?.isCurrent()
        || !run.result?.success || run.nativeApplied || run.skipWIAN || !Array.isArray(entries)
        || generationContext?.runId !== run.runId || generationContext?.chatId !== run.chatId
        || generationContext?.cancelRevision !== run.cancelRevision) {
        return;
    }
    run.nativeApplied = true;
    injectPathfinderRetrieval(run.result, run.writePrompt, extension_prompt_types, extension_prompt_roles, entries);
}

function onChatChangedToolSync() {
    // A reload can also come from a listener that the reply waits for. Ending the agents of that reply would end the reply too.
    if (isReplyKeptByReload()) {
        return;
    }

    pathfinderChatSyncRevision++;
    clearPendingPostProcessingForChatChange();
    resetAutoSummaryCount();

    if (!areAgentsGloballyEnabled()) {
        if (chatChangedRafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
            globalThis.cancelAnimationFrame(chatChangedRafId);
        }
        chatChangedRafId = null;
        syncToolAgentRegistrations();
        return;
    }

    if (chatChangedRafId !== null) {
        return;
    }

    chatChangedRafId = requestAnimationFrame(() => {
        chatChangedRafId = null;
        if (!agentRunnerInitialized) {
            return;
        }
        lifecycle.resetToolRecursionDepth();
        const revision = pathfinderChatSyncRevision;
        void (async () => {
            try {
                const pathfinderAgent = getPathfinderRuntimeAgent();
                if (pathfinderAgent) {
                    await syncPathfinderAgentLorebooksForCurrentChat(pathfinderAgent, { persist: true });
                }
            } catch (error) {
                console.warn('[Pathfinder] Failed to save agent', error);
            } finally {
                if (revision === pathfinderChatSyncRevision) syncToolAgentRegistrations();
            }
        })();
    });
}

function invalidatePathfinderRetrieval() {
    pathfinderRetrievalCacheRevision++;
    abortActivePathfinderRetrieval();
    clearPathfinderExtensionPrompts();
}

function onWorldInfoUpdatedToolSync(name, data, options) {
    if (typeof name === 'string' && name) {
        // Other queued tools remain valid when a sibling tool commits its save.
        if (options?.replaced || !isPathfinderSelfWrite(name)) pathfinderToolRevision++;
        onPathfinderWorldInfoUpdated(name, data, options);
        invalidatePathfinderRetrieval();
    }
    syncToolAgentRegistrations();
}

async function onWorldInfoRenamedOrDeleted(oldName, newName = '') {
    if (typeof oldName !== 'string' || !oldName) return;
    pathfinderToolRevision++;
    if (newName) onPathfinderWorldInfoRenamed(oldName, newName);
    else onPathfinderWorldInfoDeleted(oldName);
    invalidatePathfinderRetrieval();

    const retarget = settings => {
        if (!settings || !(settings.enabledLorebooks?.includes(oldName) || settings.selectedLorebook === oldName
            || Object.hasOwn(settings.bookPermissions ?? {}, oldName))) return null;
        const enabledLorebooks = [...new Set((settings.enabledLorebooks ?? []).map(name => name === oldName ? newName : name).filter(Boolean))];
        const bookPermissions = { ...(settings.bookPermissions ?? {}) };
        if (newName && Object.hasOwn(bookPermissions, oldName)) {
            bookPermissions[newName] ??= bookPermissions[oldName];
        }
        delete bookPermissions[oldName];
        return {
            ...settings,
            enabledLorebooks,
            selectedLorebook: settings.selectedLorebook === oldName ? (newName || enabledLorebooks[0] || '') : settings.selectedLorebook,
            bookPermissions,
        };
    };

    for (const agent of getAgents().filter(isPathfinderToolAgent)) {
        const saved = await saveAgent(agent.id, { update: current => {
            const settings = retarget(current?.settings);
            return settings ? { ...current, settings } : null;
        } });
        if (!saved) continue;
        syncToolAgentRegistrations();
        notifyAgentGenerationStateChanged();
    }
    syncToolAgentRegistrations();
}

async function applyUndoRedoTransformText(message, messageIndex, nextText) {
    const startChatId = getCurrentSnapshotChatId();
    const initialSwipeInfo = getActiveSwipeInfo(message);
    const hadSwipeExtra = Boolean(initialSwipeInfo?.extra && typeof initialSwipeInfo.extra === 'object');

    message.mes = nextText;
    // Initialize swipes and seed swipe_info.extra synchronously before awaiting token accounting
    // so rapid Undo/Redo clicks and legacy swipes without .extra keep their transform history.
    syncPromptTransformMessageState(message, messageIndex);
    const seededSwipeInfo = getActiveSwipeInfo(message);
    if (seededSwipeInfo && !hadSwipeExtra) {
        seededSwipeInfo.extra = cloneAgentExtraValue(message.extra ?? {});
    }
    const effectiveSwipeId = message.swipe_id;

    await syncPromptTransformMessageStateAsync(message, messageIndex);

    if (
        getCurrentSnapshotChatId() !== startChatId
        || chat[messageIndex] !== message
        || message.swipe_id !== effectiveSwipeId
        || normalizeContentText(message.mes) !== normalizeContentText(nextText)
    ) {
        return false;
    }

    const swipeInfo = getActiveSwipeInfo(message);
    if (swipeInfo?.extra && typeof swipeInfo.extra === 'object') {
        delete swipeInfo.extra.display_text;
        if (message.extra?.token_count !== undefined) {
            swipeInfo.extra.token_count = message.extra.token_count;
        }
    }

    saveChatDebouncedForAgent();
    scheduleMessageRefresh(messageIndex, message);
    return true;
}

export async function undoPromptTransform(messageIndex) {
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const storedHistory = getAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY);
    const { entries: appliedHistory } = getAppliedPromptTransformHistory(storedHistory, message.mes);

    if (appliedHistory.length === 0) {
        return false;
    }

    const lastEntry = appliedHistory[appliedHistory.length - 1];
    return await applyUndoRedoTransformText(message, messageIndex, lastEntry.beforeText);
}

export async function redoPromptTransform(messageIndex) {
    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return false;
    }

    const storedHistory = getAgentExtraValue(message, PROMPT_TRANSFORM_HISTORY_KEY);
    const applied = getAppliedPromptTransformHistory(storedHistory, message.mes);
    const redoHistory = getRedoPromptTransformHistory(
        storedHistory,
        message.mes,
        applied.lastMatchedIndex >= 0 ? applied.lastMatchedIndex + 1 : 0,
    );

    if (redoHistory.length === 0) {
        return false;
    }

    const nextEntry = redoHistory[0];
    return await applyUndoRedoTransformText(message, messageIndex, nextEntry.afterText);
}

/**
 * Registers all event listeners for the agent runner.
 */
async function persistPathfinderRuntimeSettingsToAgent() {
    const agent = getPathfinderRuntimeAgent();
    if (!agent) {
        return;
    }

    const { pipelinePrompts, pipelines } = structuredClone(getPathfinderRuntimeSettings());
    await saveAgent(agent.id, { update: current => current
        ? { ...current, settings: { ...current.settings, pipelinePrompts, pipelines } }
        : null });
}

function subscribeRunnerEvent(eventName, handler) {
    if (!eventName) {
        return;
    }
    eventSource.on(eventName, handler);
    registeredEventListeners.push([eventName, handler]);
}

export function initAgentRunner() {
    if (agentRunnerInitialized) {
        return;
    }

    agentRunnerInitialized = true;
    setAgentGenerationContextProvider(getAgentGenerationContext);
    initPostGenerationRecoveryHooks();
    setPromptStorePersistHook(() => { void persistPathfinderRuntimeSettingsToAgent(); });

    subscribeRunnerEvent(event_types.GENERATION_STARTED, onGenerationStarted);
    subscribeRunnerEvent(event_types.GENERATION_AFTER_COMMANDS, onGenerationAfterCommands);
    subscribeRunnerEvent(event_types.GENERATION_ENDED, onGenerationEnded);
    subscribeRunnerEvent(event_types.GENERATION_STOPPED, onGenerationStopped);
    subscribeRunnerEvent(event_types.MESSAGE_RECEIVED, onReplyReceived);
    subscribeRunnerEvent(event_types.MESSAGE_EDITED, onMessageEdited);
    subscribeRunnerEvent(event_types.STREAM_TOKEN_RECEIVED, onStreamTokenReceived);
    subscribeRunnerEvent(event_types.CHARACTER_MESSAGE_RENDERED, onCharacterMessageRendered);
    subscribeRunnerEvent(event_types.IMPERSONATE_READY, onImpersonateReady);
    subscribeRunnerEvent(event_types.MESSAGE_SWIPED, onMessageSwiped);
    subscribeRunnerEvent(event_types.MESSAGE_SWIPE_DELETED, noteDeletedSwipe);
    subscribeRunnerEvent(event_types.MESSAGE_SWIPE_DELETED, onMessageSwipeDeleted);
    subscribeRunnerEvent(event_types.CHAT_COMPLETION_SETTINGS_READY, onChatCompletionSettingsReady);
    subscribeRunnerEvent(event_types.GENERATE_AFTER_COMBINE_PROMPTS, onGenerateAfterCombinePrompts);
    subscribeRunnerEvent(event_types.CHAT_COMPLETION_PROMPT_READY, onChatCompletionPromptReady);
    subscribeRunnerEvent(event_types.GENERATION_OUTPUT_BUFFERING_DECISION, onGenerationOutputBufferingDecision);
    subscribeRunnerEvent(event_types.MAIN_GENERATION_OUTPUT_READY, onMainGenerationOutputReady);
    subscribeRunnerEvent(event_types.WORLDINFO_ENTRIES_LOADED, onWorldInfoEntriesLoaded);
    subscribeRunnerEvent(event_types.WORLD_INFO_ACTIVATED, onWorldInfoActivated);

    if (event_types.CHAT_CHANGED) {
        subscribeRunnerEvent(event_types.CHAT_CHANGED, migrateLegacyRegexSnapshotsForCurrentChat);
        subscribeRunnerEvent(event_types.CHAT_CHANGED, onChatChangedToolSync);
        eventSource.on(event_types.CHAT_CHANGED, observePostGenerationRecoveryTargets);
        registeredEventListeners.push([event_types.CHAT_CHANGED, observePostGenerationRecoveryTargets]);
    }

    subscribeRunnerEvent(event_types.WORLDINFO_UPDATED, onWorldInfoUpdatedToolSync);
    subscribeRunnerEvent(event_types.WORLDINFO_RENAMED, onWorldInfoRenamedOrDeleted);
    subscribeRunnerEvent(event_types.WORLDINFO_DELETED, name => onWorldInfoRenamedOrDeleted(name));

    migrateLegacyRegexSnapshotsForCurrentChat();
}

/**
 * Runs a single inline agent's post passes (forced prompt pass, then agent regex)
 * on a plain text value that is not a chat message.
 * @param {object} agent
 * @param {string} text
 * @param {string} generationType Labeling context for the prompt pass
 * @param {{ characterOverride?: string, messageContext?: object }} [options]
 * @returns {Promise<{ text: string, changed: boolean }>}
 */
export async function runSingleAgentPostPassesOnText(agent, text, generationType, { characterOverride = '', messageContext = {} } = {}) {
    let currentText = String(text ?? '');
    let changed = false;

    if (String(agent?.prompt ?? '').trim()) {
        const promptResult = await runPromptTransformAgentsForText([agent], currentText, generationType, { messageContext });
        currentText = promptResult.text;
        changed = changed || promptResult.changed;
    }

    if (getAgentRegexScripts(agent).length > 0) {
        const regexText = applyAgentRegexScriptsToText([agent], currentText, { characterOverride });
        if (regexText !== currentText) {
            currentText = regexText;
            changed = true;
        }
    }

    return { text: currentText, changed };
}

async function executeManualComposerAgentRun(agent, cancelRevision) {
    if (isCompanionAgent(agent)) {
        toastr.warning('Companion agents attach notes to messages and cannot rewrite the composer text');
        return null;
    }

    const textarea = document.querySelector('#send_textarea');
    if (!textarea) {
        toastr.error('Composer text box not found');
        return null;
    }

    const initialText = normalizeContentText(textarea.value);
    if (!initialText.trim()) {
        toastr.warning('The composer text box is empty');
        return null;
    }

    const result = await runSingleAgentPostPassesOnText(agent, initialText, IMPERSONATE_GENERATION_TYPE, {
        characterOverride: getUserMessageName(),
    });

    if (lifecycle.getCancelRevision() !== cancelRevision) {
        return null;
    }

    if (!result.changed) {
        toastr.info(`“${agent.name}” made no changes to the composer text`, 'In-Chat Agents');
        return result;
    }

    if (normalizeContentText(textarea.value) !== initialText) {
        toastr.warning(t`The message was edited while the agent was running`, t`Your message was not changed by ${agent.name}`);
        return null;
    }

    textarea.value = result.text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return result;
}

async function executeManualAgentRun(agentId, target, cancelRevision = lifecycle.getCancelRevision()) {
    if (lifecycle.getCancelRevision() !== cancelRevision) {
        return null;
    }

    const startChatId = getCurrentSnapshotChatId();
    const agent = getAgentById(agentId);
    if (!agent) {
        toastr.error('Agent not found');
        return null;
    }

    if (target.kind === 'composer') {
        return await executeManualComposerAgentRun(agent, cancelRevision);
    }

    const messageIndex = target.findMessage();
    if (messageIndex < 0) {
        reportChangedRunTarget(agent);
        return null;
    }

    if (target.kind === 'companion') {
        if (isCompanionAgent(agent)) {
            toastr.warning('Companion agents cannot post-process other companion notes');
            return null;
        }

        if (!companionRuntime?.applyAgentPostPassesToCompanionResult) {
            toastr.error('Companion runtime is unavailable');
            return null;
        }

        return await companionRuntime.applyAgentPostPassesToCompanionResult(agent.id, messageIndex, target.companionAgentId, { cancelRevision });
    }

    await commitOpenEditorForMessage(messageIndex);

    if (lifecycle.getCancelRevision() !== cancelRevision || getCurrentSnapshotChatId() !== startChatId) {
        return null;
    }

    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return null;
    }

    if (isCompanionAgent(agent)) {
        if (!companionRuntime?.runCompanionAgentOnMessage) {
            toastr.error('Companion runtime is unavailable');
            return null;
        }

        return await companionRuntime.runCompanionAgentOnMessage(agent.id, messageIndex, { cancelRevision });
    }

    const generationType = 'normal';
    const getEffectiveSwipeId = targetMessage => (Number.isInteger(targetMessage?.swipe_id) ? targetMessage.swipe_id : 0);
    const startText = message.mes;
    const regexSnapshotChanged = refreshRegexSnapshotForAgentOnMessage(agent.id, messageIndex, {
        generationType,
        includeForcedAgent: true,
        markPendingSave: false,
        respectGenerationTypes: false,
        save: false,
    });
    const result = await runPromptTransformAgent(agent, message, generationType, null, messageIndex, {
        applyToMessage: false,
    });
    if (lifecycle.getCancelRevision() !== cancelRevision) {
        return null;
    }
    if (target.findMessage() !== messageIndex || getCurrentSnapshotChatId() !== startChatId || chat[messageIndex] !== message) {
        if (result.changed) reportChangedRunTarget(agent);
        return null;
    }
    if (result.changed && message.mes !== startText && message.mes !== manualRunTexts.get(message)) {
        toastr.warning(t`The message was edited while the agent was running`, t`Your message was not changed by ${agent.name}`);
        return null;
    }

    if (result.changed) {
        message.mes = result.nextMessageText;
        manualRunTexts.set(message, result.nextMessageText);
        syncPromptTransformMessageState(message, messageIndex);
        const effectiveSwipeId = getEffectiveSwipeId(message);
        await syncPromptTransformMessageStateAsync(message, messageIndex);
        if (
            getCurrentSnapshotChatId() !== startChatId
            || chat[messageIndex] !== message
            || getEffectiveSwipeId(message) !== effectiveSwipeId
        ) {
            return null;
        }
    }

    const promptTransformRunsChanged = updatePromptTransformRuns(message, [result]);
    if (regexSnapshotChanged || promptTransformRunsChanged) {
        saveChatDebouncedForAgent();
    }

    const historyChanged = updatePromptTransformHistory(message, result);
    if (historyChanged) {
        syncAssistantMessageStateToSwipe(message, messageIndex);
        saveChatDebouncedForAgent();
    }

    if (result.changed || regexSnapshotChanged) {
        scheduleMessageRefresh(messageIndex, message);
    }

    return result;
}

/**
 * Manually runs a single agent on a specific message (on-demand, not triggered by generation).
 * Requests are queued so repeated manual runs apply one at a time.
 * @param {string} agentId
 * @param {number} messageIndex
 * @returns {Promise<import('./agent-store.js').InChatAgent | null>}
 */
export async function runAgentOnMessage(agentId, messageIndex) {
    return await runAgentOnTarget(agentId, { kind: 'message', messageIndex: Number(messageIndex) });
}

/**
 * Manually runs a single agent on a chosen target: a chat message, the composer
 * text box, or a companion result on a message. Queued like other manual runs.
 * @param {string} agentId
 * @param {number|{ kind: 'message'|'composer'|'companion', messageIndex?: number, companionAgentId?: string }} target
 */
export async function runAgentOnTarget(agentId, target) {
    if (!areAgentsGloballyEnabled()) {
        toastr.warning('In-Chat Agents are disabled');
        return null;
    }

    return await enqueueManualAgentRun(agentId, target);
}

export async function runTrackerFixOnMessage(messageIndex, options = {}) {
    const endPasses = [];
    try {
        await fixTrackersOnMessage(messageIndex, { ...options, expectAgents: agents => endPasses.push(agentLine.expect(agents)) });
    } finally {
        endPasses.forEach(end => end());
    }
}

async function fixTrackersOnMessage(messageIndex, { cancelRevision = lifecycle.getCancelRevision(), expectAgents }) {
    resetChatBackupSequence();
    if (!areAgentsGloballyEnabled()) {
        toastr.warning('In-Chat Agents are disabled');
        return;
    }

    lifecycle.clearStopIfIdle();
    const fixChatId = getCurrentChatId();
    const fixCancelRevision = cancelRevision;
    const isFixCancelled = () => lifecycle.getCancelRevision() !== fixCancelRevision;

    await commitOpenEditorForMessage(messageIndex);
    if (isFixCancelled() || getCurrentChatId() !== fixChatId) {
        return;
    }

    const message = chat[messageIndex];
    if (!message || message.is_user || message.is_system) {
        return;
    }

    const generationType = 'normal';
    const getEffectiveSwipeId = targetMessage => (Number.isInteger(targetMessage?.swipe_id) ? targetMessage.swipe_id : 0);
    const fixSwipeId = getEffectiveSwipeId(message);
    const isFixTargetCurrent = () => getCurrentChatId() === fixChatId
        && chat[messageIndex] === message
        && getEffectiveSwipeId(message) === fixSwipeId;
    const enabledAgents = getEnabledAgents();
    const trackerAgents = enabledAgents.filter(agent => !isCompanionAgent(agent) && isTrackerFixAgent(agent));

    if (trackerAgents.length === 0) {
        toastr.info('No enabled tracker agents found');
        return;
    }

    const trackerExtractAgents = trackerAgents.filter(agent =>
        agent.postProcess?.enabled &&
        agent.postProcess.type === 'extract' &&
        agent.postProcess.extractVariable,
    );
    const trackerTransformAgents = trackerAgents.filter(agent =>
        !trackerExtractAgents.includes(agent) &&
        (agent.phase === 'post' || agent.phase === 'both') &&
        agent.postProcess?.promptTransformEnabled &&
        String(agent.prompt ?? '').trim(),
    );
    expectAgents([...trackerTransformAgents, ...trackerExtractAgents.filter(agent => inspectTrackerState(agent, message.mes).status !== 'valid')]);

    let regexSnapshotChanged = false;
    for (const agent of trackerAgents) {
        const changed = refreshRegexSnapshotForAgentOnMessage(agent.id, messageIndex, {
            generationType,
            includeForcedAgent: true,
            markPendingSave: false,
            respectGenerationTypes: false,
            save: false,
        });
        regexSnapshotChanged = regexSnapshotChanged || changed;
    }

    let chatStateChanged = false;
    let messageDisplayChanged = false;
    const promptRuns = [];
    let trackerRepairs = 0;
    let trackerRepairErrors = 0;
    let trackerMetadataUpdates = 0;
    let currentPromptTransformText = unwrapAssistantResponseWrapper(message.mes);

    if (currentPromptTransformText !== normalizeContentText(message.mes)) {
        message.mes = currentPromptTransformText;
        await syncPromptTransformMessageStateAsync(message, messageIndex);
        if (!isFixTargetCurrent()) return;
        chatStateChanged = true;
        messageDisplayChanged = true;
    }

    let appendBatch = [];
    const flushAppendBatch = async () => {
        if (appendBatch.length === 0) {
            return;
        }

        const batchAgents = appendBatch;
        appendBatch = [];

        const batchResult = await runPromptTransformAppendBatch(
            batchAgents,
            message,
            generationType,
            currentPromptTransformText,
            messageIndex,
            { applyToMessage: false, cancelRevision: fixCancelRevision },
        );
        if (!isFixTargetCurrent() || batchResult.cancelled) return;
        promptRuns.push(...batchResult.results);
        currentPromptTransformText = batchResult.nextMessageText;

        if (batchResult.changed) {
            chatStateChanged = true;
            messageDisplayChanged = true;
        }
    };

    for (const agent of trackerTransformAgents) {
        if (isFixCancelled()) break;

        if (getPromptTransformMode(agent) === 'append') {
            appendBatch.push(agent);
            continue;
        }

        await flushAppendBatch();
        if (!isFixTargetCurrent()) return;
        if (isFixCancelled()) break;

        try {
            const result = await runPromptTransformAgent(agent, message, generationType, currentPromptTransformText, messageIndex, {
                applyToMessage: false,
            });
            if (!isFixTargetCurrent()) return;
            if (isFixCancelled() || result.status === 'cancelled') break;
            promptRuns.push(result);
            currentPromptTransformText = result.nextMessageText;

            if (result.changed) {
                chatStateChanged = true;
                messageDisplayChanged = true;
            }
        } catch (error) {
            promptRuns.push({
                agentId: agent.id,
                agentName: agent.name,
                changed: false,
                status: 'error',
                mode: getPromptTransformMode(agent),
                error: error instanceof Error ? error.message : String(error),
                runner: 'error',
                timestamp: new Date().toISOString(),
            });
        }
    }

    await flushAppendBatch();
    if (!isFixTargetCurrent()) return;

    if (currentPromptTransformText !== message.mes) {
        message.mes = currentPromptTransformText;
        await syncPromptTransformMessageStateAsync(message, messageIndex);
        if (!isFixTargetCurrent()) return;
        chatStateChanged = true;
        messageDisplayChanged = true;
    }

    // SillyBunny divergence: Fix Trackers repairs the raw tracker block and then
    // derives metadata from that validated text instead of discarding model output.
    for (const agent of trackerExtractAgents) {
        if (isFixCancelled()) break;

        const inspection = inspectTrackerState(agent, message.mes);
        if (inspection.status === 'valid') {
            continue;
        }

        if (!String(agent.prompt ?? '').trim()) {
            trackerRepairErrors++;
            continue;
        }

        try {
            const repairAgent = {
                ...agent,
                prompt: `${String(agent.prompt).trim()}\n\n${TRACKER_REPAIR_INSTRUCTION}`,
                postProcess: {
                    ...agent.postProcess,
                    promptTransformMode: 'append',
                },
            };
            const result = await runPromptTransformAgent(repairAgent, message, generationType, message.mes, messageIndex, {
                applyToMessage: false,
            });
            if (!isFixTargetCurrent()) return;
            if (isFixCancelled() || result.status === 'cancelled') break;
            if (!String(result.outputText ?? '').trim() || result.status === 'error') {
                trackerRepairErrors++;
                continue;
            }

            const merged = mergeTrackerRepairPayload(agent, message.mes, result.outputText, {
                prepend: shouldPrependPromptTransformOutput(agent, result.outputText),
            });
            if (!merged.changed) {
                trackerRepairErrors++;
                continue;
            }

            message.mes = merged.text;
            currentPromptTransformText = merged.text;
            await syncPromptTransformMessageStateAsync(message, messageIndex);
            if (!isFixTargetCurrent()) return;
            chatStateChanged = true;
            messageDisplayChanged = true;
            trackerRepairs++;
        } catch (error) {
            trackerRepairErrors++;
            console.warn(`[InChatAgents] Tracker repair failed in agent "${agent.name}":`, error);
        }
    }

    if (!isFixTargetCurrent()) {
        return;
    }

    if (promptRuns.length > 0 && updatePromptTransformRuns(message, promptRuns)) {
        chatStateChanged = true;
    }

    let promptHistoryChanged = false;
    for (const run of promptRuns) {
        promptHistoryChanged = updatePromptTransformHistory(message, run) || promptHistoryChanged;
    }

    if (promptHistoryChanged) {
        chatStateChanged = true;
    }

    if (isFixCancelled()) {
        if (chatStateChanged || regexSnapshotChanged) {
            syncAssistantMessageStateToSwipe(message, messageIndex);
            saveChatDebouncedForAgent({ deferBackup: false });
        }
        if (messageDisplayChanged) {
            scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
        }
        return;
    }

    for (const agent of trackerExtractAgents) {
        const metadataKey = getTrackerMetadataKey(agent);
        if (!metadataKey) continue;

        let latestValue = '';
        for (let index = chat.length - 1; index >= 0; index--) {
            const candidate = chat[index];
            if (!candidate || candidate.is_user || candidate.is_system) continue;

            const payload = getTrackerRepairPayload(agent, candidate.mes).payload;
            if (payload) {
                latestValue = payload;
                break;
            }
        }

        if (latestValue) {
            if (chat_metadata[metadataKey] !== latestValue) {
                chat_metadata[metadataKey] = latestValue;
                chatStateChanged = true;
                trackerMetadataUpdates++;
            }
        } else if (Object.hasOwn(chat_metadata, metadataKey)) {
            delete chat_metadata[metadataKey];
            chatStateChanged = true;
            trackerMetadataUpdates++;
        }
    }

    const utilityAgents = trackerAgents.filter(agent =>
        agent.postProcess?.enabled &&
        agent.postProcess.type !== 'regex' &&
        agent.postProcess.type !== 'extract',
    );

    for (const agent of utilityAgents) {
        const postProcess = agent.postProcess;

        switch (postProcess.type) {
            case 'append': {
                if (!postProcess.appendText) {
                    break;
                }

                const appendedText = substituteParams(postProcess.appendText);
                if (appendedText.trim()) {
                    message.mes += appendedText;
                    chatStateChanged = true;
                    messageDisplayChanged = true;
                }
                break;
            }
        }
    }

    if (!isFixTargetCurrent()) {
        return;
    }

    if (chatStateChanged || regexSnapshotChanged) {
        syncAssistantMessageStateToSwipe(message, messageIndex);
        saveChatDebouncedForAgent({ deferBackup: false });
    }

    if (messageDisplayChanged) {
        scheduleMessageRefresh(messageIndex, message, { deferBackup: true });
    }

    const changedRuns = promptRuns.filter(r => r.changed);
    const failedRuns = promptRuns.filter(r => r.status === 'error');
    const postProcessRuns = utilityAgents.length + trackerMetadataUpdates;
    const errorRuns = failedRuns.length + trackerRepairErrors;
    const parts = [];
    if (trackerRepairs > 0) parts.push(`${trackerRepairs} tracker${trackerRepairs > 1 ? 's' : ''} regenerated`);
    if (changedRuns.length > 0) parts.push(`${changedRuns.length} prompt transform${changedRuns.length > 1 ? 's' : ''} applied`);
    if (postProcessRuns > 0) parts.push(`${postProcessRuns} post-process${postProcessRuns > 1 ? 'es' : ''} run`);
    if (regexSnapshotChanged) parts.push('regex snapshot updated');

    if (errorRuns > 0) {
        const fixed = trackerRepairs + changedRuns.length;
        toastr.warning(t`${fixed} fixed, ${errorRuns} failed`, t`Some trackers could not be fixed`);
    } else if (parts.length > 0) {
        toastr.success(parts.join(', '), 'Trackers fixed');
    } else {
        toastr.info(t`Fix Trackers made no changes`);
    }
}
