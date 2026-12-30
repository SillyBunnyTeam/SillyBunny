import { chat } from '../../../../script.js';
import { hideChatMessageRange } from '../../../chats.js';
import { captureVisibleMessageAnchor, restoreVisibleMessageAnchor } from '../../../chat-render-lifecycle/anchor.js';
import { eventSource, event_types } from '../../../events.js';
import { t } from '../../../i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../../popup.js';
import { confirmVerb } from '../../../sillybunny-delete-confirm.js';
import { describeOpenChat, openRoleplayChat } from '../../../server-generations.js';
import { isTemporaryChat } from '../../../sillybunny-temporary-chat-state.js';
import { openActionMenu } from '../../../sillybunny-action-menu.js';
import { attachSortableKeys, reorderMenuItems } from '../../../sillybunny-editor/reorder-menu.js';
import { registerSidePanel } from '../../../sillybunny-editor/side-panel.js';
import { raiseNotice, withdrawNotice, withdrawNotices } from '../../../sillybunny-request-errors.js';
import { createStatusPage, spinnerMarkup } from '../../../sillybunny-editor/status-page.js';
import { accountStorage } from '../../../util/AccountStorage.js';
import { escapeHtml } from '../../../utils.js';
import {
    areAgentsGloballyEnabled,
    getAgents,
    getCompanionConfig,
    getHiddenAgentIds,
    isAgentEnabledForCurrentScope,
    isAgentHidden,
    isCompanionAgent,
    reorderAgentsIntoOrderSlots,
    saveAgent,
    setHiddenAgentIds,
} from '../agent-store.js';
import {
    COMPANION_RESULTS_UPDATED_EVENT,
    getCompanionResults,
    getLatestValidCompanionMessageIndex,
    runCompanionAgentOnMessage,
    runCompanionsOnMessage,
} from './companion-runner.js';
import {
    cleanCompanionAgentName,
    editCompanionResult,
    formatCompanionContent,
    insertChoiceIntoMessageInput,
    isSuppressedCompanionResult,
} from './companion-ui.js';
import {
    CHAT_ONLY_INPUT_MAX_CHARS,
    CHATROOM_REPLY_MAX_CHARS,
    MEMORY_SHARD_TEMPLATE_ID,
    PLOT_COMPASS_OBJECTIVE_MAX_CHARS,
    appendChatOnlyUserMessage,
    holdsReadableCompanionResults,
    isAssistantMessage,
    isChatOnlyAgent,
    isChatroomAgent,
    isLorebookAgent,
    isPlotCompassAgent,
    normalizeChatOnlyInput,
    normalizeChatroomReply,
    normalizePlotCompassObjective,
} from './companion-shared.js';

const PANEL_HISTORY_LIMIT = 5;
const SIDE_PANEL_ID = 'ica-companion-panel';
const SIDE_PANEL_SELECTOR = `.sb-side-panel[data-sb-side-panel-id="${SIDE_PANEL_ID}"]`;
// v2: v1 could persist scroll-corrupted positions on iOS (drag hijacked into a page scroll),
// pinning the handle to a screen edge with no way to drag it back. The old key is abandoned.
// The value is either a bare number (legacy: fraction along the right edge) or a JSON
// object { edge, fraction } once the handle has been docked somewhere else.
const HANDLE_POSITION_STORAGE_KEY = 'ica--tracker-panel-handle-top-v2';
const PANEL_LOCK_STORAGE_KEY = 'ica--tracker-panel-locked';
const HANDLE_DRAG_THRESHOLD_PX = 6;
const HANDLE_EDGES = ['right', 'left', 'top', 'bottom'];
const PANEL_ANCHOR_OPTIONS = {
    messageSelector: '.ica--tpanel-agent[data-agent-id]',
    keyAttribute: 'data-agent-id',
};

let panelInitialized = false;
let panelOpen = false;
/** How long MESSAGE_DELETED has to stay quiet before the panel renders again. */
const MESSAGE_DELETED_QUIET_MS = 50;
let panelOrigin = null;

export const captureCompanionPanelOrigin = () => panelOrigin;

// SillyBunny: restore the originating companion and scroll position after detail closes.
export function restoreCompanionPanelOrigin(restore, isCurrent) {
    if (!isCurrent() || isConversationModeActive()) return false;
    const shown = openCompanionPanel();
    // The panel stays hidden until its layout is ready, and a hidden element drops a scroll position.
    void Promise.resolve(shown).then(() => {
        if (!isCurrent()) return;
        const body = document.querySelector('#ica--tracker-panel .ica--tpanel-body');
        if (!body) return;
        const scroller = getPanelScroller();
        if (scroller) scroller.scrollTop = restore?.scrollTop ?? 0;
        const row = [...body.querySelectorAll('[data-agent-id]')].find(node => node.dataset.agentId === restore?.agentId);
        row?.querySelector('[data-action="panel-edit"]')?.focus({ preventScroll: true });
    });
    return true;
}

/** The side panel's body scrolls; the source element inside it does not. */
function getPanelScroller() {
    const panel = document.querySelector('#ica--tracker-panel');
    return panel?.closest('.sb-side-panel__body') ?? panel;
}
let panelLocked = getStoredPanelLocked();
let panelOpenedAt = 0;
let panelController = null;
let suppressHandleClickUntil = 0;
let handleNode = null;
let conversationModeObserver = null;

// SillyBunny divergence: Conversation Mode owns the shell while active, so the upstream companion panel must hide behind this DOM-state adapter.
export function isConversationModeActive() {
    const sheld = globalThis.document?.getElementById?.('sheld');
    return sheld?.dataset?.sbConversationMode === 'on'
        || sheld?.getAttribute?.('data-sb-conversation-mode') === 'on';
}

function syncConversationModePanelVisibility() {
    if (isConversationModeActive()) {
        closeCompanionPanel();
    }
    updateCompanionPanelHandleVisibility();
    panelHooks?.refreshAgentList?.();
}

function observeConversationModeState() {
    const sheld = globalThis.document?.getElementById?.('sheld');
    if (!sheld || typeof globalThis.MutationObserver !== 'function') {
        return;
    }

    if (typeof globalThis.HTMLElement === 'function' && !(sheld instanceof globalThis.HTMLElement)) {
        return;
    }

    // One observer instance for the panel lifecycle; re-init never stacks observers.
    conversationModeObserver?.disconnect?.();
    conversationModeObserver = new globalThis.MutationObserver(syncConversationModePanelVisibility);
    conversationModeObserver.observe(sheld, { attributes: true, attributeFilter: ['data-sb-conversation-mode'] });
}

function scrollChatMessageIntoView(messageElement) {
    const chatRoot = document.getElementById('chat');

    if (!(messageElement instanceof HTMLElement) || !(chatRoot instanceof HTMLElement) || !chatRoot.contains(messageElement)) {
        return;
    }

    const chatRect = chatRoot.getBoundingClientRect();
    const messageRect = messageElement.getBoundingClientRect();
    const delta = (messageRect.top - chatRect.top) - ((chatRect.height - messageRect.height) / 2);

    chatRoot.scrollTo({
        top: Math.min(Math.max(chatRoot.scrollTop + delta, 0), Math.max(0, chatRoot.scrollHeight - chatRoot.clientHeight)),
        behavior: 'smooth',
    });
}

/** Behavior owned by index.js (the agent editor) arrives through this seam — no import cycle. */
let panelHooks = null;

export function configureCompanionPanel(hooks) {
    panelHooks = hooks;
}

/** Keeps the dragged handle reachable: never closer than 8% to either end of its edge. */
export function clampHandleTopFraction(fraction) {
    const numeric = Number(fraction);
    return Math.min(0.92, Math.max(0.08, Number.isFinite(numeric) ? numeric : 0.5));
}

/** Accepts the legacy bare-number value (right-edge fraction) or the { edge, fraction } JSON. */
export function parseStoredHandlePosition(raw) {
    if (raw === null || raw === undefined || raw === '') {
        return null;
    }

    const numeric = Number(raw);
    if (Number.isFinite(numeric)) {
        return { edge: 'right', fraction: clampHandleTopFraction(numeric) };
    }

    try {
        const parsed = JSON.parse(String(raw));
        if (HANDLE_EDGES.includes(parsed?.edge)) {
            return { edge: parsed.edge, fraction: clampHandleTopFraction(parsed.fraction) };
        }
    } catch {
        // Garbage value: fall through to null.
    }

    return null;
}

function getStoredHandlePosition() {
    try {
        return parseStoredHandlePosition(accountStorage.getItem(HANDLE_POSITION_STORAGE_KEY));
    } catch {
        return null;
    }
}

function storeHandlePosition(edge, fraction) {
    try {
        accountStorage.setItem(HANDLE_POSITION_STORAGE_KEY, JSON.stringify({
            edge: HANDLE_EDGES.includes(edge) ? edge : 'right',
            fraction: clampHandleTopFraction(fraction),
        }));
    } catch {
        // Persistence failure must not make the handle unusable for this session.
    }
}

function getStoredPanelLocked() {
    try {
        return accountStorage.getItem(PANEL_LOCK_STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
}

function storePanelLocked(locked) {
    try {
        accountStorage.setItem(PANEL_LOCK_STORAGE_KEY, locked ? 'true' : 'false');
    } catch {
        // Persistence failure leaves the in-memory lock state unchanged.
    }
}

function getViewportWidth() {
    return globalThis.visualViewport?.width || globalThis.innerWidth || 1;
}

function getViewportHeight() {
    return globalThis.visualViewport?.height || globalThis.innerHeight || 1;
}

/** Picks the dock for a release point: nearest viewport edge plus the fraction along it. */
export function resolveHandleDock(centerX, centerY, viewportWidth, viewportHeight) {
    const distances = {
        left: centerX,
        right: viewportWidth - centerX,
        top: centerY,
        bottom: viewportHeight - centerY,
    };
    const edge = HANDLE_EDGES.reduce((best, candidate) => (distances[candidate] < distances[best] ? candidate : best), 'right');
    const fraction = edge === 'left' || edge === 'right'
        ? centerY / (viewportHeight || 1)
        : centerX / (viewportWidth || 1);

    return { edge, fraction: clampHandleTopFraction(fraction) };
}

/**
 * Positions in pixels via inline style: percentages on position:fixed elements resolve
 * against whatever containing block the page creates (mobile shells included), which can
 * pin the handle to the top edge. Pixels measured from the viewport cannot.
 */
function placeDockedHandle() {
    if (!handleNode?.getBoundingClientRect) {
        return;
    }

    const { edge, fraction } = getStoredHandlePosition() ?? { edge: 'right', fraction: 0.5 };
    handleNode.setAttribute('data-edge', edge);

    const rect = handleNode.getBoundingClientRect();
    const width = rect.width || 40;
    const height = rect.height || 110;
    const viewportWidth = getViewportWidth();
    const viewportHeight = getViewportHeight();

    let left;
    let top;
    if (edge === 'left' || edge === 'right') {
        left = edge === 'left' ? 0 : viewportWidth - width;
        top = clampHandleTopFraction(fraction) * viewportHeight - height / 2;
    } else {
        top = edge === 'top' ? 0 : viewportHeight - height;
        left = clampHandleTopFraction(fraction) * viewportWidth - width / 2;
    }

    handleNode.style.left = `${Math.round(Math.min(Math.max(left, 0), viewportWidth - width))}px`;
    handleNode.style.top = `${Math.round(Math.min(Math.max(top, 0), viewportHeight - height))}px`;
}

function requestHandlePlacement() {
    if (!handleNode) {
        return;
    }

    if (typeof globalThis.requestAnimationFrame === 'function') {
        globalThis.requestAnimationFrame(placeDockedHandle);
    } else {
        placeDockedHandle();
    }
}

/**
 * Touch drives touch, pointer events drive only mouse/pen. iOS WebKit's pointer events are
 * unreliable for touch drags on position:fixed elements (touch-action ignored, scroll
 * takeover firing pointercancel, spotty pointermove delivery after capture) — raw touch
 * events with a non-passive preventDefault have none of those problems.
 */
function bindHandleDrag(handleElement) {
    if (!handleElement?.addEventListener) {
        return;
    }

    handleNode = handleElement;
    placeDockedHandle();
    globalThis.addEventListener?.('resize', requestHandlePlacement);
    globalThis.visualViewport?.addEventListener?.('resize', requestHandlePlacement);

    let activeMode = null;
    let activePointerId = null;
    let startClientX = 0;
    let startClientY = 0;
    let startCenterX = 0;
    let startCenterY = 0;
    let dragging = false;

    const beginDrag = (clientX, clientY) => {
        startClientX = clientX;
        startClientY = clientY;
        const rect = handleElement.getBoundingClientRect();
        startCenterX = rect.left + rect.width / 2;
        startCenterY = rect.top + rect.height / 2;
        dragging = false;
    };

    const moveDrag = (clientX, clientY) => {
        const deltaX = clientX - startClientX;
        const deltaY = clientY - startClientY;
        if (!dragging && Math.max(Math.abs(deltaX), Math.abs(deltaY)) < HANDLE_DRAG_THRESHOLD_PX) {
            return;
        }

        dragging = true;
        const rect = handleElement.getBoundingClientRect();
        handleElement.style.left = `${Math.round(startCenterX + deltaX - rect.width / 2)}px`;
        handleElement.style.top = `${Math.round(startCenterY + deltaY - rect.height / 2)}px`;
    };

    const finishDrag = cancelled => {
        const wasDragging = dragging;
        dragging = false;
        activeMode = null;

        if (!wasDragging) {
            return;
        }

        // The click that follows the gesture would toggle the panel; swallow it.
        suppressHandleClickUntil = Date.now() + 350;

        if (!cancelled) {
            // Snap to the nearest viewport edge and remember the dock.
            const rect = handleElement.getBoundingClientRect();
            const dock = resolveHandleDock(
                rect.left + rect.width / 2,
                rect.top + rect.height / 2,
                getViewportWidth(),
                getViewportHeight(),
            );
            storeHandlePosition(dock.edge, dock.fraction);
        }

        // Cancelled drags re-place from storage; completed ones apply the new dock.
        placeDockedHandle();
    };

    handleElement.addEventListener('touchstart', event => {
        if (activeMode || !event.touches?.length) {
            return;
        }
        activeMode = 'touch';
        beginDrag(event.touches[0].clientX, event.touches[0].clientY);
    }, { passive: true });

    handleElement.addEventListener('touchmove', event => {
        if (activeMode !== 'touch' || !event.touches?.length) {
            return;
        }
        // Non-passive: the gesture must never become a page scroll, even where iOS
        // ignores touch-action on fixed elements.
        if (event.cancelable) {
            event.preventDefault();
        }
        moveDrag(event.touches[0].clientX, event.touches[0].clientY);
    }, { passive: false });

    const touchEnd = event => {
        if (activeMode !== 'touch') {
            return;
        }
        finishDrag(event.type === 'touchcancel');
    };
    handleElement.addEventListener('touchend', touchEnd);
    handleElement.addEventListener('touchcancel', touchEnd);

    handleElement.addEventListener('pointerdown', event => {
        if (activeMode || event.pointerType === 'touch') {
            return;
        }
        activeMode = 'pointer';
        activePointerId = event.pointerId;
        handleElement.setPointerCapture?.(event.pointerId);
        beginDrag(event.clientX, event.clientY);
    });

    handleElement.addEventListener('pointermove', event => {
        if (activeMode !== 'pointer' || event.pointerId !== activePointerId) {
            return;
        }
        event.preventDefault();
        moveDrag(event.clientX, event.clientY);
    });

    const pointerEnd = (event, cancelled) => {
        if (activeMode !== 'pointer' || event.pointerId !== activePointerId) {
            return;
        }
        handleElement.releasePointerCapture?.(event.pointerId);
        activePointerId = null;
        finishDrag(cancelled);
    };
    handleElement.addEventListener('pointerup', event => pointerEnd(event, false));
    handleElement.addEventListener('pointercancel', event => pointerEnd(event, true));
}

function getPanelAgents() {
    return getAgents().filter(agent => isCompanionAgent(agent) && agent.category !== 'tool');
}

// SillyBunny: the slide-out tracker panel is the home for 'panel'-mode companion state only.
// 'card' renders inline under the reply (handled by isHiddenCompanionResult in companion-ui),
// and 'hidden' is feedback-only and renders nowhere. When a live agent exists we trust its
// current editor config so flipping the Display dropdown takes effect on the next render; for
// orphaned results (deleted agent) we fall back to the mode stored on the result, defaulting to
// the product default ('panel') when absent.
function isPanelDisplayMode(agent, result = {}) {
    if (agent) {
        return getCompanionConfig(agent).displayMode === 'panel';
    }

    return (result.displayMode ?? 'panel') === 'panel';
}

function getLatestAssistantIndex() {
    return chat.findLastIndex(isAssistantMessage);
}

function getLatestValidCompanionIndex() {
    return getLatestValidCompanionMessageIndex();
}

async function savePlotCompassObjective(agent, objective) {
    if (!agent || !isPlotCompassAgent(agent)) {
        return;
    }

    agent.settings = agent.settings && typeof agent.settings === 'object' && !Array.isArray(agent.settings)
        ? { ...agent.settings }
        : {};
    agent.settings.plotCompassObjective = normalizePlotCompassObjective(objective);
    await saveAgent(agent);
}

/**
 * Collects the latest stored result (and a short history) per companion agent by walking
 * the chat backwards. Enabled agents without any stored state are included so the panel
 * can explain that they have not run yet.
 */
export function collectPanelAgentStates() {
    const byAgentId = new Map();

    for (const agent of getPanelAgents()) {
        // SillyBunny: only 'panel'-mode companions belong in the tracker panel; 'card' and 'hidden' are excluded.
        if (isAgentEnabledForCurrentScope(agent) && isPanelDisplayMode(agent)) {
            byAgentId.set(agent.id, { agentId: agent.id, agent, latest: null, history: [] });
        }
    }

    for (let messageIndex = chat.length - 1; messageIndex >= 0; messageIndex--) {
        const message = chat[messageIndex];
        // Notes on hidden hosts stay listed: "hide story above this shard" hides every earlier
        // shard's message, and skipping them here wiped those shards out of the panel entirely.
        if (!holdsReadableCompanionResults(message)) {
            continue;
        }

        for (const [agentId, result] of Object.entries(getCompanionResults(message))) {
            if (!result || typeof result !== 'object') {
                continue;
            }

            if (isSuppressedCompanionResult(agentId, result)) {
                continue;
            }

            // SillyBunny: resolve the agent up front so we can filter by display mode before
            // creating any panel state. 'card' and 'hidden' results stay out of the panel;
            // orphaned results fall back to the mode stored on the result itself.
            const existingState = byAgentId.get(agentId);
            const agent = existingState?.agent ?? getPanelAgents().find(candidate => candidate.id === agentId) ?? null;
            if (!isPanelDisplayMode(agent, result)) {
                continue;
            }

            let state = existingState;
            if (!state) {
                state = { agentId, agent, latest: null, history: [] };
                byAgentId.set(agentId, state);
            }

            const entry = { messageIndex, result, hostHidden: Boolean(message.is_system) };
            if (!state.latest) {
                state.latest = entry;
            } else if (state.history.length < PANEL_HISTORY_LIMIT) {
                state.history.push(entry);
            }
        }
    }

    // Mirror the agents page: order by injection.order; orphaned results sink to the bottom.
    // Enabled companions stay visible even before their first runnable turn so users can
    // see what is on and open settings from the panel.
    const orderOf = state => (state.agent ? Number(state.agent.injection?.order ?? 0) : Number.MAX_SAFE_INTEGER);
    return [...byAgentId.values()]
        .sort((a, b) => orderOf(a) - orderOf(b));
}

export function shouldShowCompanionPanelHandle() {
    if (isConversationModeActive() || !areAgentsGloballyEnabled()) {
        return false;
    }

    return collectPanelAgentStates().some(state => state.latest || state.agent);
}

function getStateDisplayName(state) {
    return cleanCompanionAgentName(state.agent?.name ?? state.latest?.result?.agentName);
}

function getStateIcon(state) {
    const icon = String(state.agent?.icon ?? state.latest?.result?.icon ?? '').trim();
    return icon || 'fa-user-astronaut';
}

function normalizeTokenCount(value) {
    const tokenCount = Number(value);
    return Number.isFinite(tokenCount) && tokenCount > 0 ? Math.round(tokenCount) : 0;
}

function formatTokenCount(value) {
    return normalizeTokenCount(value).toLocaleString();
}

function buildCompanionTokenUsagePillsHtml(result = {}) {
    const inputTokens = normalizeTokenCount(result?.tokenUsage?.inputTokens);
    const outputTokens = normalizeTokenCount(result?.tokenUsage?.outputTokens);

    const pills = [
        inputTokens ? `<span class="ica--card-pill ica--card-pill--tokens" title="Estimated Input Tokens" aria-label="Input Tokens ${escapeHtml(formatTokenCount(inputTokens))}"><span>Input</span><strong>${escapeHtml(formatTokenCount(inputTokens))}</strong></span>` : '',
        outputTokens ? `<span class="ica--card-pill ica--card-pill--tokens" title="Estimated Output Tokens" aria-label="Output Tokens ${escapeHtml(formatTokenCount(outputTokens))}"><span>Output</span><strong>${escapeHtml(formatTokenCount(outputTokens))}</strong></span>` : '',
    ].filter(Boolean).join('');

    return pills ? `<span class="ica--tpanel-agent-token-pills">${pills}</span>` : '';
}

function buildPanelEntryBody(agentId, entry) {
    const status = String(entry.result.status ?? 'done');
    if (status === 'pending') {
        return `<div class="ica--companion-pending">${spinnerMarkup('Updating')}<span>Updating…</span></div>`;
    }

    if (status === 'error') {
        return `<div class="ica--companion-error">${escapeHtml(entry.result.error || 'Companion run failed.')}</div>`;
    }

    return formatCompanionContent(agentId, entry.result, chat[entry.messageIndex], '.ica--tpanel-agent-body ');
}

function buildChatOnlyComposer(state) {
    if (!isChatOnlyAgent(state.agent)) {
        return '';
    }

    return `
        <div class="ica--chatonly-composer ica--tpanel-chatonly-composer">
            <label>
                <span class="ica--chatonly-live ica--tpanel-chatonly-live"><i class="fa-solid fa-circle"></i><span>Private Side Chat</span></span>
                <input type="text" class="text_pole ica--chatonly-input ica--tpanel-chatonly-input" data-role="chat-only-input" maxlength="${CHAT_ONLY_INPUT_MAX_CHARS}" placeholder="Type an aside…" aria-label="Private Side Chat">
            </label>
            <button type="button" class="menu_button menu_button_icon ica--chatonly-send ica--tpanel-chatonly-send" data-action="panel-chat-only-send" title="Send This Aside to Chat Only" aria-label="Send Aside">
                <i class="fa-solid fa-paper-plane"></i>
            </button>
        </div>
    `;
}

function buildPlotCompassObjectiveComposer(state) {
    if (!isPlotCompassAgent(state.agent)) {
        return '';
    }

    const objective = normalizePlotCompassObjective(state.agent?.settings?.plotCompassObjective);
    return `
        <div class="ica--plot-objective-composer ica--tpanel-plot-objective">
            <label>
                <span>Plot Objective</span>
                <input type="text" class="text_pole ica--plot-objective-input" data-role="plot-compass-objective" maxlength="${PLOT_COMPASS_OBJECTIVE_MAX_CHARS}" placeholder="Where should the story go?" value="${escapeHtml(objective)}" aria-label="Plot Objective">
            </label>
            <button type="button" class="menu_button menu_button_icon ica--plot-objective-save" data-action="panel-plot-compass-save" title="Save Objective and Rerun Plot Compass" aria-label="Save Plot Objective">
                <i class="fa-solid fa-compass"></i>
            </button>
        </div>
    `;
}

function buildChatroomReplyComposer(state) {
    if (!isChatroomAgent(state.agent)) {
        return '';
    }

    return `
        <div class="ica--chatonly-composer ica--tpanel-chatroom-reply">
            <label>
                <span class="ica--chatonly-live ica--tpanel-chatonly-live"><i class="fa-solid fa-comment"></i><span>Respond to the Chatroom</span></span>
                <input type="text" class="text_pole ica--chatonly-input ica--tpanel-chatroom-reply-input" data-role="chatroom-reply-input" maxlength="${CHATROOM_REPLY_MAX_CHARS}" placeholder="Respond to the chatroom…" aria-label="Respond to the Chatroom">
            </label>
            <button type="button" class="menu_button menu_button_icon ica--chatonly-send ica--tpanel-chatroom-reply-send" data-action="panel-chatroom-reply-send" title="Send Your Reply to the Chatroom" aria-label="Send Reply">
                <i class="fa-solid fa-paper-plane"></i>
            </button>
        </div>
    `;
}

function buildPanelEntryControls(state) {
    return [
        buildPlotCompassObjectiveComposer(state),
        buildChatOnlyComposer(state),
        buildChatroomReplyComposer(state),
    ].filter(Boolean).join('');
}

/** Marks a note whose host message is hidden from prompts - the note itself still counts. */
function buildAbsorbedPillHtml(entry) {
    return entry?.hostHidden
        ? '<span class="ica--card-pill ica--card-pill--absorbed" title="The messages associated with this note are hidden from chat history, but this note remains as context seen by the LLM.">Absorbed</span>'
        : '';
}

function buildPanelAgentSection(state) {
    const agentId = state.agentId ?? state.agent?.id ?? '';
    const latest = state.latest;
    const name = getStateDisplayName(state);
    const icon = getStateIcon(state);
    const isHidden = isAgentHidden(agentId);
    const canSendToLorebook = isLorebookAgent(state.agent);

    const settingsButton = state.agent
        ? '<button type="button" class="ica--cdash-action" data-action="panel-edit" title="Open This Companion\'s Agent Settings" aria-label="Agent Settings"><i class="fa-solid fa-gear"></i></button>'
        : '';
    const runLatestButton = state.agent
        ? '<button type="button" class="ica--cdash-action" data-action="panel-run-latest" title="Run This Companion on the Latest Assistant Reply" aria-label="Run Companion"><i class="fa-solid fa-play"></i></button>'
        : '';
    const hiddenTitle = isHidden ? 'Unhide This Companion' : 'Hide This Companion (Skipped on Auto-Trigger)';
    const hiddenLabel = isHidden ? 'Unhide Companion' : 'Hide Companion';
    const hiddenIcon = isHidden ? 'fa-eye-slash' : 'fa-eye';
    const hiddenButton = `<button type="button" class="ica--cdash-action" data-action="panel-hide" title="${hiddenTitle}" aria-label="${hiddenLabel}"><i class="fa-solid ${hiddenIcon}"></i></button>`;
    // Orphaned results have no agent to persist an order onto, so they get no drag handle.
    const dragHandleButton = state.agent
        ? '<button type="button" class="ica--cdash-action ica--tpanel-drag-handle" title="Drag to Reorder (Arrow Keys Nudge)" aria-label="Reorder Companion"><i class="fa-solid fa-grip-vertical"></i></button>'
        : '';

    if (!latest) {
        return `
            <section class="ica--tpanel-agent" data-agent-id="${escapeHtml(agentId)}" data-hidden="${isHidden}">
                <div class="ica--tpanel-agent-head">
                    <span class="ica--tpanel-agent-name"><i class="fa-solid ${escapeHtml(icon)}"></i><span>${escapeHtml(name)}</span></span>
                    <span class="ica--tpanel-agent-actions">${dragHandleButton}${hiddenButton}${runLatestButton}${settingsButton}</span>
                </div>
                <div class="ica--cdash-empty sb-inline-hint">No state yet. It will appear after the next reply${getCompanionConfig(state.agent).trigger === 'manual' ? ' you run it on' : ''}.</div>
                ${buildPanelEntryControls(state)}
            </section>
        `;
    }

    const historyHtml = state.history.length > 0
        ? `
            <details class="ica--tpanel-history">
                <summary>Previous states (${state.history.length})</summary>
                ${state.history.map(entry => `
                    <div class="ica--tpanel-history-entry" data-message-index="${entry.messageIndex}" data-host-hidden="${Boolean(entry.hostHidden)}">
                        <div class="ica--tpanel-history-head">
                            <span>Message #${entry.messageIndex}</span>
                            ${buildAbsorbedPillHtml(entry)}
                            ${buildCompanionTokenUsagePillsHtml(entry.result)}
                            ${canSendToLorebook && String(entry.result?.status ?? 'done') === 'done' ? '<button type="button" class="ica--cdash-action" data-action="panel-send-to-lorebook" title="Send This State to the Attached Lorebook" aria-label="Send History Entry to Lorebook"><i class="fa-solid fa-book-medical"></i></button>' : ''}
                            <button type="button" class="ica--cdash-action" data-action="panel-edit-note" title="Edit This State's Text" aria-label="Edit History Entry"><i class="fa-solid fa-pen-to-square"></i></button>
                        </div>
                        <div class="ica--tpanel-agent-body">${buildPanelEntryBody(agentId, entry)}</div>
                    </div>
                `).join('')}
            </details>
        `
        : '';

    // A hidden host cannot be re-run: runSingleCompanionAgent rejects system messages, so the
    // rerun controls would silently do nothing. Editing the stored text and jumping still work.
    const rerunButtons = latest.hostHidden
        ? ''
        : `
                    <button type="button" class="ica--cdash-action" data-action="panel-regenerate" title="Regenerate This State" aria-label="Regenerate State"><i class="fa-solid fa-rotate-right"></i></button>
                    <button type="button" class="ica--cdash-action" data-action="panel-fix" title="Fix: Re-Run with Strict Output Enforcement (Use When the Model Wrote Roleplay Instead)" aria-label="Fix State"><i class="fa-solid fa-wrench"></i></button>`;

    return `
        <section class="ica--tpanel-agent" data-agent-id="${escapeHtml(agentId)}" data-message-index="${latest.messageIndex}" data-hidden="${isHidden}" data-host-hidden="${Boolean(latest.hostHidden)}">
            <div class="ica--tpanel-agent-head">
                <span class="ica--tpanel-agent-name"><i class="fa-solid ${escapeHtml(icon)}"></i><span>${escapeHtml(name)}</span></span>
                <span class="ica--tpanel-agent-when">#${latest.messageIndex}</span>
                ${buildAbsorbedPillHtml(latest)}
                ${buildCompanionTokenUsagePillsHtml(latest.result)}
                <span class="ica--tpanel-agent-actions">
                    ${dragHandleButton}
                    ${hiddenButton}
                    ${runLatestButton}${rerunButtons}
                    ${canSendToLorebook && String(latest.result?.status ?? 'done') === 'done' ? '<button type="button" class="ica--cdash-action" data-action="panel-send-to-lorebook" title="Send This State to the Attached Lorebook" aria-label="Send State to Lorebook"><i class="fa-solid fa-book-medical"></i></button>' : ''}
                    <button type="button" class="ica--cdash-action" data-action="panel-edit-note" title="Edit This State's Text by Hand" aria-label="Edit State Text"><i class="fa-solid fa-pen-to-square"></i></button>
                    ${settingsButton}
                    <button type="button" class="ica--cdash-action" data-action="panel-jump" title="Scroll to the Source Message" aria-label="Scroll to Source Message"><i class="fa-solid fa-comment-dots"></i></button>
                </span>
            </div>
            <div class="ica--tpanel-agent-body">${buildPanelEntryBody(agentId, latest)}</div>
            ${buildPanelEntryControls(state)}
            ${buildCompactionButton(state)}
            ${historyHtml}
        </section>
    `;
}

function countVisibleStoryAbove(messageIndex) {
    return chat.slice(0, messageIndex).filter(message => message && !message.is_system).length;
}

/** The memory shard can replace the history it summarizes: offer hiding everything above it. */
function buildCompactionButton(state) {
    const isMemoryShard = state.agent?.sourceTemplateId === MEMORY_SHARD_TEMPLATE_ID
        || /memory shard/i.test(String(state.agent?.name ?? state.latest?.result?.agentName ?? ''));
    if (!isMemoryShard || !state.latest || state.latest.messageIndex < 1 || state.latest.result?.status !== 'done') {
        return '';
    }

    // Nothing left to absorb: either the shard's own host sits inside an already-hidden range,
    // or a previous compaction already hid everything above it. Offering the button again would
    // re-hide hidden messages and report a count of work it did not do.
    if (state.latest.hostHidden || countVisibleStoryAbove(state.latest.messageIndex) === 0) {
        return '';
    }

    return `
        <button type="button" class="menu_button menu_button_icon ica--tpanel-compact" data-action="panel-hide-before" title="Exclude every message above this shard from prompts — the shard carries the history from here on">
            <span>Hide Story Above This Shard</span>
        </button>
    `;
}

export function buildPanelHtml() {
    const states = collectPanelAgentStates();
    const body = states.length > 0
        ? states.map(buildPanelAgentSection).join('')
        : '<div class="ica--cdash-empty">No companion agents are enabled and no tracked state is stored in this chat yet. Convert a tracker to companion execution or enable a companion to see its state here.</div>';

    // The side panel's header carries the title, the menu and Close; the panel's own actions sit in this row.
    return `
        <div class="ica--tpanel-header">
            <span class="ica--tpanel-agent-actions">
                <button type="button" class="ica--cdash-action${panelLocked ? ' is-active' : ''}" data-action="panel-lock" title="${panelLocked ? 'Unlock Panel Auto-Close' : 'Keep Panel Open Until Unlocked'}" aria-label="${panelLocked ? 'Unlock Panel' : 'Lock Panel'}" aria-pressed="${panelLocked}"><i class="fa-solid ${panelLocked ? 'fa-lock' : 'fa-lock-open'}"></i></button>
                <button type="button" class="ica--cdash-action" data-action="panel-regenerate-all" title="Regenerate Every Companion on the Last Reply" aria-label="Regenerate All Companions"><i class="fa-solid fa-rotate-right"></i></button>
            </span>
        </div>
        <div class="ica--tpanel-body">${body}</div>
    `;
}

/** The panel's own empty state is the shared status page, with the description that `buildPanelHtml` wrote. */
function mountPanelStatusPage(panel) {
    const placeholder = panel?.querySelector?.('.ica--tpanel-body > .ica--cdash-empty');
    if (!placeholder) return;
    const { element } = createStatusPage({ state: 'empty', icon: 'user-group', title: t`No Companion State`, description: placeholder.textContent, compact: true });
    placeholder.replaceWith(element);
}

function renderPanel() {
    const panelElement = $('#ica--tracker-panel');
    const panel = panelElement[0];
    // The scroller is the side panel's body when the panel is docked in one, and the panel itself otherwise.
    const scroller = panel?.closest?.('.sb-side-panel__body') ?? panel;
    const anchor = captureVisibleMessageAnchor(scroller, PANEL_ANCHOR_OPTIONS);
    const previousHeights = new Map(Array.from(panel?.querySelectorAll(PANEL_ANCHOR_OPTIONS.messageSelector) ?? [], section => [
        section.getAttribute(PANEL_ANCHOR_OPTIONS.keyAttribute),
        section.getBoundingClientRect().height,
    ]));

    panelElement.html(buildPanelHtml());
    mountPanelStatusPage(panel);

    for (const section of panel?.querySelectorAll(PANEL_ANCHOR_OPTIONS.messageSelector) ?? []) {
        const previousHeight = previousHeights.get(section.getAttribute(PANEL_ANCHOR_OPTIONS.keyAttribute));
        if (previousHeight && section.querySelector('.ica--companion-pending')) {
            section.style.minHeight = `${previousHeight}px`;
        }
    }

    restoreVisibleMessageAnchor(scroller, anchor, PANEL_ANCHOR_OPTIONS);
    setupPanelSortable();
}

/** Persists the panel's visual order onto injection.order so the agents page stays in step. */
async function applyPanelReorder(orderedIds) {
    const changed = await reorderAgentsIntoOrderSlots(orderedIds);
    if (panelOpen) {
        renderPanel();
    }
    if (changed && typeof panelHooks?.refreshAgentList === 'function') {
        panelHooks.refreshAgentList();
    }
}

function setupPanelSortable() {
    const body = $('#ica--tracker-panel .ica--tpanel-body');
    if (!body.length || typeof body.sortable !== 'function') {
        return;
    }

    if (body.sortable('instance') !== undefined) {
        body.sortable('destroy');
    }

    body.sortable({
        items: '.ica--tpanel-agent',
        handle: '.ica--tpanel-drag-handle',
        // jQuery UI's mouse widget matches event.target against `cancel` before the `handle`
        // gate runs; its default (`input, textarea, button, select, option`) would swallow every
        // drag that starts on the grip because the grip is a <button>. Cancel the section's other
        // controls but leave the drag handle draggable.
        cancel: 'input, textarea, .menu_button, .ica--cdash-action:not(.ica--tpanel-drag-handle)',
        tolerance: 'pointer',
        distance: 5,
        placeholder: 'ica--tpanel-agent-placeholder',
        forcePlaceholderSize: true,
        start: function (_event, ui) {
            ui.placeholder.height(ui.item.outerHeight());
        },
        stop: async function () {
            const orderedIds = body.children('.ica--tpanel-agent').map((_, el) => el.dataset.agentId).get().filter(Boolean);
            await applyPanelReorder(orderedIds);
        },
    });
    // A section is found again by its agent, because the panel builds its sections anew after each move.
    attachSortableKeys(body[0], {
        name: row => row.querySelector('.ica--tpanel-agent-name')?.textContent,
        key: row => row.dataset.agentId,
    });
}

/** Re-renders the open panel; lets other surfaces (the agents page) push order changes in. */
export function refreshCompanionPanel() {
    if (panelOpen) {
        renderPanel();
    }
}

export function updateCompanionPanelHandleVisibility() {
    const conversationModeActive = isConversationModeActive();
    const shouldShow = shouldShowCompanionPanelHandle();
    // The handle sits on a viewport edge, where an open panel docks, so it hides while the panel shows.
    $('#ica--tracker-panel-handle').toggle?.(shouldShow && !panelOpen);
    // Conversation Mode hides both companion wand entries (panel + dashboard).
    $('#ica_tracker_panel_wand_item').toggle?.(!conversationModeActive);
    $('#ica_companions_wand_item').toggle?.(!conversationModeActive);
    if (shouldShow) {
        // Sizes are only measurable once visible; (re)place on the next frame.
        requestHandlePlacement();
    }
}

const companionNoticeOf = (chatKey, agentId) => `companion-note:${chatKey}:${agentId}`;

/** The panel shows why a companion could not write its note. While it is closed nothing does, so a notification names the companion. */
function reportCompanionResult({ messageIndex, agentId } = {}) {
    const { key, name: chatName, chat: target } = describeOpenChat();
    const result = getCompanionResults(chat[messageIndex])[agentId];
    if (!result) {
        return;
    }
    const notice = companionNoticeOf(key, agentId);
    if (result.status !== 'error') {
        if (result.status === 'done') {
            withdrawNotice(notice);
        }
        return;
    }
    if (panelOpen) {
        return;
    }
    const name = result.agentName || agentId;
    raiseNotice(notice, {
        type: 'warning',
        title: t`${name} could not write its note`,
        text: t`Please check the companion panel in “${chatName}” for details`,
        chat: target,
        from: { extension: 'in-chat-agents' },
        // A temporary chat cannot be opened again.
        ...(!isTemporaryChat() && { onclick: createCompanionAction({ target }).run, action: { name: 'open-companion-panel', values: { target } } }),
    });
}

/** What the notice of a companion does, also after a load of the page. Another chat can be open by then. @param {{ target: import('../../../server-generations.js').ChatTarget }} values */
export function createCompanionAction({ target }) {
    return {
        async run() {
            if (await openRoleplayChat(target)) {
                await openCompanionPanel();
            }
        },
    };
}

export function openCompanionPanel() {
    if (isConversationModeActive()) {
        closeCompanionPanel();
        updateCompanionPanelHandleVisibility();
        return;
    }

    const openChatNotices = companionNoticeOf(describeOpenChat().key, '');
    withdrawNotices((_notice, key) => key.startsWith(openChatNotices));

    panelOpen = true;
    panelOpenedAt = Date.now();
    renderPanel();
    $('#ica--tracker-panel').addClass('is-open').attr('aria-hidden', 'false');
    updateCompanionPanelHandleVisibility();
    if (!panelController) return undefined;

    // The side panel shows once its stylesheet and layout are ready; a close that comes first wins.
    return panelController.open({ opener: document.activeElement }).then(() => {
        if (!panelOpen) panelController.close({ restoreFocus: false, notify: false });
    }, error => {
        console.error('Could not open the companion panel', error);
        markPanelClosed();
    });
}

function markPanelClosed() {
    if (panelOpen) panelOrigin = {
        scrollTop: getPanelScroller()?.scrollTop ?? 0,
        agentId: document.activeElement?.closest('[data-agent-id]')?.dataset.agentId,
        settingsOpen: document.documentElement?.dataset.sbSettingsOpen === 'true',
    };
    panelOpen = false;
    $('#ica--tracker-panel').removeClass('is-open').attr('aria-hidden', 'true');
    updateCompanionPanelHandleVisibility();
}

/** Focus goes back to the opener only when the user closes the panel itself (Close, Escape): a click elsewhere has moved it on. */
export function closeCompanionPanel({ restoreFocus = false } = {}) {
    markPanelClosed();
    if (panelController?.isOpen) panelController.close({ restoreFocus, notify: false });
}

export function isCompanionPanelLocked() {
    return panelLocked;
}

export function setCompanionPanelLocked(locked) {
    panelLocked = Boolean(locked);
    storePanelLocked(panelLocked);
    if (panelOpen) {
        renderPanel();
    }
    return panelLocked;
}

function toggleCompanionPanel() {
    if (panelOpen) {
        closeCompanionPanel();
    } else {
        openCompanionPanel();
    }
}

async function handlePanelAction(event) {
    event.preventDefault();
    event.stopPropagation();

    const button = $(event.currentTarget);
    const action = button.attr('data-action');

    if (action === 'panel-lock') {
        setCompanionPanelLocked(!panelLocked);
        return;
    }

    if (action === 'panel-regenerate-all') {
        const lastValidIndex = getLatestValidCompanionIndex();
        if (lastValidIndex < 0) {
            toastr.warning('No message yet to run companions on');
            return;
        }
        button.prop('disabled', true);
        try {
            await runCompanionsOnMessage(lastValidIndex);
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    const section = button.closest('.ica--tpanel-agent');
    const agentId = section.attr('data-agent-id') || '';

    if (action === 'panel-hide') {
        if (!agentId) {
            toastr.warning('No companion selected');
            return;
        }

        const hiddenAgentIds = getHiddenAgentIds();
        if (hiddenAgentIds.has(agentId)) {
            hiddenAgentIds.delete(agentId);
        } else {
            hiddenAgentIds.add(agentId);
        }
        setHiddenAgentIds(hiddenAgentIds);

        if (panelOpen) {
            renderPanel();
        }
        return;
    }

    const messageIndex = Number(button.closest('[data-message-index]').attr('data-message-index'));

    if (action === 'panel-run-latest') {
        if (!agentId) {
            toastr.warning('No companion selected');
            return;
        }
        const lastValidIndex = getLatestValidCompanionIndex();
        if (lastValidIndex < 0) {
            toastr.warning('No message yet to run this companion on');
            return;
        }
        button.prop('disabled', true);
        try {
            await runCompanionAgentOnMessage(agentId, lastValidIndex);
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-chat-only-send') {
        const agent = getPanelAgents().find(candidate => candidate.id === agentId);
        if (!agent || !isChatOnlyAgent(agent)) {
            toastr.warning('Chat Only is not available');
            return;
        }

        const inputField = section.find('[data-role="chat-only-input"]');
        const userInput = normalizeChatOnlyInput(inputField.val());
        if (!userInput) {
            toastr.warning('Type an aside first');
            return;
        }

        const lastAssistantIndex = getLatestAssistantIndex();
        if (lastAssistantIndex < 0) {
            toastr.warning('No assistant reply yet to chat beside');
            return;
        }

        const state = collectPanelAgentStates().find(candidate => candidate.agentId === agentId || candidate.agent?.id === agentId);
        const transcript = appendChatOnlyUserMessage(state?.latest?.result?.content ?? '', userInput);
        button.prop('disabled', true);
        inputField.prop('disabled', true);
        try {
            await runCompanionAgentOnMessage(agentId, lastAssistantIndex, {
                pendingContent: transcript,
                extraContextSections: [{
                    title: 'Chat Only side chat',
                    content: transcript,
                }],
            });
        } finally {
            button.prop('disabled', false);
            inputField.prop('disabled', false).val('');
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-chatroom-reply-send') {
        const agent = getPanelAgents().find(candidate => candidate.id === agentId);
        if (!agent || !isChatroomAgent(agent)) {
            toastr.warning('Chatroom reply is not available');
            return;
        }

        const inputField = section.find('[data-role="chatroom-reply-input"]');
        const userInput = normalizeChatroomReply(inputField.val());
        if (!userInput) {
            toastr.warning('Type a reply first');
            return;
        }

        const lastAssistantIndex = getLatestAssistantIndex();
        if (lastAssistantIndex < 0) {
            toastr.warning('No assistant reply yet to respond to');
            return;
        }

        button.prop('disabled', true);
        inputField.prop('disabled', true);
        try {
            await runCompanionAgentOnMessage(agentId, lastAssistantIndex, {
                extraContextSections: [{
                    title: 'Viewer reply',
                    content: userInput,
                }],
            });
        } finally {
            button.prop('disabled', false);
            inputField.prop('disabled', false).val('');
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-plot-compass-save') {
        const agent = getPanelAgents().find(candidate => candidate.id === agentId);
        if (!agent || !isPlotCompassAgent(agent)) {
            toastr.warning('Plot Compass is not available');
            return;
        }

        const inputField = section.find('[data-role="plot-compass-objective"]');
        const objective = normalizePlotCompassObjective(inputField.val());
        // The section can be anchored to a hidden host now that hidden hosts keep their notes;
        // a companion cannot run on one, so fall back to the newest visible reply.
        const canRunOnSection = Number.isInteger(messageIndex) && !chat[messageIndex]?.is_system;
        const runIndex = canRunOnSection ? messageIndex : getLatestAssistantIndex();
        if (runIndex < 0) {
            toastr.warning('No assistant reply yet to plan from');
            return;
        }

        button.prop('disabled', true);
        inputField.prop('disabled', true);
        try {
            await savePlotCompassObjective(agent, objective);
            await runCompanionAgentOnMessage(agentId, runIndex);
            toastr.success(objective ? 'Plot Objective saved' : 'Plot Objective cleared');
        } finally {
            button.prop('disabled', false);
            inputField.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
        return;
    }

    if (action === 'panel-hide-before' && Number.isInteger(messageIndex) && messageIndex > 0) {
        const hideCount = countVisibleStoryAbove(messageIndex);
        if (hideCount === 0) {
            toastr.info('Everything above this shard is already hidden from prompts');
            return;
        }

        // SillyBunny: hiding prompt history is destructive and names the exclusion action.
        const result = await new Popup(
            `Exclude messages #0–#${messageIndex - 1} from prompts? The shard carries that history from here on; messages stay visible in the chat and can be unhidden later.`,
            POPUP_TYPE.CONFIRM,
            '',
            {
                ...confirmVerb('Exclude', { destructive: true }),
            },
        ).show();
        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }

        await hideChatMessageRange(0, messageIndex - 1, false);
        toastr.success(`Hid ${hideCount} message(s) from prompts`);
        if (panelOpen) {
            renderPanel();
        }
        return;
    }

    if (action === 'panel-edit-note' && agentId && Number.isInteger(messageIndex)) {
        const message = chat[messageIndex];
        const result = getCompanionResults(message)[agentId];
        if (!result) {
            toastr.warning('No stored state to edit');
            return;
        }
        await editCompanionResult(messageIndex, agentId, message, result);
        if (panelOpen) {
            renderPanel();
        }
        return;
    }

    if (action === 'panel-send-to-lorebook' && agentId && Number.isInteger(messageIndex)) {
        const startMessage = chat[messageIndex];
        const result = getCompanionResults(startMessage)[agentId];
        if (!result) {
            toastr.warning('No stored state to send');
            return;
        }

        const startChatId = globalThis.SillyTavern?.getContext?.()?.chatId;
        const startSwipeId = Number.isInteger(startMessage?.swipe_id) ? startMessage.swipe_id : 0;
        button.prop('disabled', true);
        try {
            const { sendCompanionResultToLorebook } = await import('./lorebook-sender.js');
            const currentSwipeId = Number.isInteger(startMessage?.swipe_id) ? startMessage.swipe_id : 0;
            if (
                chat[messageIndex] !== startMessage
                || currentSwipeId !== startSwipeId
                || globalThis.SillyTavern?.getContext?.()?.chatId !== startChatId
            ) {
                return;
            }
            await sendCompanionResultToLorebook(result.content);
        } catch (error) {
            console.error('[InChatAgents] Could not send companion note to lorebook:', error);
            toastr.error('Could not send entries to the lorebook.');
        } finally {
            button.prop('disabled', false);
        }
        return;
    }

    if (action === 'panel-edit') {
        if (!agentId || typeof panelHooks?.openEditor !== 'function') {
            toastr.warning('The agent editor is not available');
            return;
        }
        // The editor is its own popup; close the panel so they do not overlap on sheet edges.
        closeCompanionPanel();
        panelHooks.openEditor(agentId);
        return;
    }

    if (action === 'panel-jump') {
        closeCompanionPanel();
        const messageElement = document.querySelector(`.mes[mesid="${messageIndex}"]`);
        if (messageElement) {
            scrollChatMessageIntoView(messageElement);
        } else {
            toastr.info('That message is above the rendered window. Scroll up in the chat to load it.');
        }
        return;
    }

    if ((action === 'panel-regenerate' || action === 'panel-fix') && agentId && Number.isInteger(messageIndex)) {
        button.prop('disabled', true);
        try {
            await runCompanionAgentOnMessage(agentId, messageIndex, { repair: action === 'panel-fix' });
        } finally {
            button.prop('disabled', false);
            if (panelOpen) {
                renderPanel();
            }
        }
    }
}

export function initCompanionPanel() {
    if (panelInitialized) {
        return;
    }

    panelInitialized = true;
    $(document.body).append('<div id="ica--tracker-panel" class="ica--tpanel" data-edge="right" aria-hidden="true"></div>');
    $(document.body).append(`
        <button type="button" id="ica--tracker-panel-handle" class="ica--tpanel-handle" data-edge="right" title="Open the Companion Panel" aria-label="Open the Companion Panel" style="display:none">
            <i class="fa-solid fa-user-astronaut"></i>
        </button>
    `);

    const panelNode = $('#ica--tracker-panel')[0];
    if (typeof globalThis.HTMLElement === 'function' && panelNode instanceof globalThis.HTMLElement) {
        // A panel the user moved to a side keeps it; before that, the side follows the edge the handle was left on.
        panelController = registerSidePanel({
            id: SIDE_PANEL_ID,
            element: panelNode,
            title: 'Companions',
            defaultSide: getStoredHandlePosition()?.edge === 'left' ? 'left' : 'right',
            onClose: markPanelClosed,
        });
    }

    $('#ica--tracker-panel').on('click', '[data-action]', handlePanelAction);
    $('#ica--tracker-panel').on('keydown', '.ica--tpanel-drag-handle', async function (event) {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
            return;
        }

        event.preventDefault();
        event.stopPropagation();

        const section = this.closest('.ica--tpanel-agent');
        const sibling = event.key === 'ArrowUp' ? section?.previousElementSibling : section?.nextElementSibling;
        if (!section || !sibling?.classList?.contains('ica--tpanel-agent')) {
            return;
        }

        if (event.key === 'ArrowUp') {
            sibling.before(section);
        } else {
            sibling.after(section);
        }

        const agentId = section.dataset.agentId || '';
        const orderedIds = $('#ica--tracker-panel .ica--tpanel-body')
            .children('.ica--tpanel-agent')
            .map((_, el) => el.dataset.agentId)
            .get()
            .filter(Boolean);
        await applyPanelReorder(orderedIds);
        // applyPanelReorder re-renders the panel; put focus back so nudges can be chained.
        $('#ica--tracker-panel .ica--tpanel-agent')
            .filter((_, el) => el.dataset.agentId === agentId)
            .find('.ica--tpanel-drag-handle')
            .trigger('focus');
    });
    // The grip opens the move menu, so a section can be moved without a drag or Alt+Arrow keys. The jQuery UI mouse widget
    // swallows the click that ends a drag, so a drag never opens it.
    $('#ica--tracker-panel').on('click', '.ica--tpanel-drag-handle', function (event) {
        event.preventDefault();
        const section = this.closest('.ica--tpanel-agent');
        const agentId = section?.dataset.agentId;
        const orderedIds = $('#ica--tracker-panel .ica--tpanel-body')
            .children('.ica--tpanel-agent')
            .map((_, el) => el.dataset.agentId)
            .get()
            .filter(Boolean);
        const name = section?.querySelector('.ica--tpanel-agent-name')?.textContent ?? '';
        const items = reorderMenuItems({
            index: orderedIds.indexOf(agentId),
            count: orderedIds.length,
            name,
            move: async (to) => {
                const ids = orderedIds.filter(id => id !== agentId);
                ids.splice(to, 0, agentId);
                await applyPanelReorder(ids);
            },
            focus: () => [...document.querySelectorAll('#ica--tracker-panel .ica--tpanel-agent')]
                .find(el => el.dataset.agentId === agentId)?.querySelector('.ica--tpanel-drag-handle') ?? null,
        });
        if (items.length === 0) {
            return;
        }
        openActionMenu({ trigger: this, title: name, sections: [{ items }] });
    });
    $('#ica--tracker-panel').on('click', '.ica--tpanel-agent-body .ica--choice-line', function (event) {
        event.preventDefault();
        event.stopPropagation();
        const inserted = insertChoiceIntoMessageInput(this.textContent);
        if (inserted && !panelLocked) {
            closeCompanionPanel();
        }
    });
    $('#ica--tracker-panel-handle').on('click', () => {
        if (Date.now() < suppressHandleClickUntil) {
            return;
        }
        toggleCompanionPanel();
    });
    bindHandleDrag($('#ica--tracker-panel-handle')[0]);

    if (!$('#ica_tracker_panel_wand_item').length) {
        const menuItem = $(`
            <div id="ica_tracker_panel_wand_item" class="list-group-item flex-container flexGap5 interactable" title="Open the Companion Panel" tabindex="0">
                <div class="fa-solid fa-user-astronaut extensionsMenuExtensionButton"></div>
                <span>Companion Panel</span>
            </div>
        `);
        menuItem.on('click', () => openCompanionPanel());
        $('#extensionsMenu').append(menuItem);
    }

    // Tapping anywhere outside the panel closes it unless the user locks it open.
    // The grace window keeps the click that opened the panel from immediately closing it.
    $(document).on('click', event => {
        if (!panelOpen || panelLocked || Date.now() - panelOpenedAt < 250) {
            return;
        }
        // The panel's own header, and the menu it opens above the panel, belong to the panel.
        if (event.target?.closest?.(`#ica--tracker-panel, #ica--tracker-panel-handle, ${SIDE_PANEL_SELECTOR}, .sb-action-popover, .sb-action-sheet, .sb-action-sheet-backdrop`)) {
            return;
        }
        closeCompanionPanel();
    });

    eventSource.on(COMPANION_RESULTS_UPDATED_EVENT, reportCompanionResult);
    eventSource.on(COMPANION_RESULTS_UPDATED_EVENT, () => {
        if (panelOpen) {
            renderPanel();
        }
        updateCompanionPanelHandleVisibility();
    });

    const refreshPanel = () => {
        if (panelOpen) {
            renderPanel();
        }
        updateCompanionPanelHandleVisibility();
    };
    for (const eventName of [event_types.CHAT_CHANGED, event_types.MESSAGE_SWIPED].filter(Boolean)) {
        eventSource.on(eventName, refreshPanel);
    }
    if (event_types.MESSAGE_DELETED) {
        // Deleting many messages sends one event for each, and rendering the panel costs as much as a message or more, so the
        // panel renders when the events stop and then reads the chat as it is.
        let deletedTimer = 0;
        eventSource.on(event_types.MESSAGE_DELETED, () => {
            clearTimeout(deletedTimer);
            deletedTimer = setTimeout(refreshPanel, MESSAGE_DELETED_QUIET_MS);
        });
    }

    observeConversationModeState();
    syncConversationModePanelVisibility();
}
