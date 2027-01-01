export const conversationState = {
    initialized: false,
    autoWorkerStarted: false,
    autoWorkerBusy: false,
    externalGenerationActive: false,
    generationActive: false,
    conversationReplyBusy: false,
    conversationUploadActive: false,
    sendQueueProcessing: false,
    sendQueueNeedsProcessing: false,
    scheduleGenerationBusy: false,
    conversationWorkspaceOpen: false,
    conversationSelectedAvatar: null,
    conversationSelectedGroupId: null,
    conversationUnavailableGroupId: null,
    conversationTimelineSearchQuery: '',
    conversationSearchOpen: false,
    conversationReplyTarget: null,
    /** The character or the group whose message is being drawn, for the media rule in chats.js. */
    drawnOwner: null,
    lastRenderedAvatar: null,
    lastRenderedConversationKey: '',
    lastRenderedMessageCount: 0,
    lastTimelineFingerprint: '',
    timelineBottomScrollPending: false,
    lastConversationListFingerprint: '',
    originalDocumentTitle: typeof document !== 'undefined' ? document.title : '',
    originalFaviconHref: '',
    faviconUpdateToken: 0,
};

export const sendQueue = [];
export const runtimeStatusOverrides = new Map();
export const memorySummaryBusyAvatars = new Set();
export const memorySummaryTimers = new Map();
export const activeTypingParticipants = new Map();
/** The pictures that are being made. @type {Set<import('./character-work.js').ImageWork>} */
export const imageWorks = new Set();
export const memberReplyBusyKeys = new Set();
export const groupAsideBusyKeys = new Set();
export const groupAsideLastSent = new Map();
export const conversationTimeouts = new Set();
export const activeConversationGenerationOperations = new Set();
export const activeConversationReplyOperations = new Set();
export const regenerationBusyKeys = new Set();

/** The same event that the Conversation workspace listens to for every other way out of it. */
export function closeConversationWorkspace() {
    if (conversationState.conversationWorkspaceOpen) {
        window.dispatchEvent(new CustomEvent('sb:close-conversation-workspace'));
    }
}

function syncConversationBusyState() {
    conversationState.conversationReplyBusy = activeConversationReplyOperations.size > 0;
    conversationState.generationActive = conversationState.externalGenerationActive || activeConversationGenerationOperations.size > 0;
}

export function beginConversationGenerationOperation({ reply = true } = {}) {
    const operation = Symbol('conversation-generation');
    activeConversationGenerationOperations.add(operation);
    if (reply) {
        activeConversationReplyOperations.add(operation);
    }
    syncConversationBusyState();
    return operation;
}

export function endConversationGenerationOperation(operation) {
    activeConversationGenerationOperations.delete(operation);
    activeConversationReplyOperations.delete(operation);
    syncConversationBusyState();
}

export function setExternalConversationGenerationActive(active) {
    conversationState.externalGenerationActive = Boolean(active);
    syncConversationBusyState();
}
