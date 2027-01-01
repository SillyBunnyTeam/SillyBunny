import { jest } from '@jest/globals';

export async function mockAgentRunnerPeers() {
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/llm-utils.js', () => ({
        buildFallbackPromptText: () => '',
        extractProfileResponseText: () => '',
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/profile-utils.js', () => ({
        getConnectionProfileDisplayName: () => '',
        getConnectionProfileModelName: () => '',
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/helper-prefill.js', () => ({
        appendHelperPrefillMessages: msgs => ({ promptMessages: msgs, allowAssistantPrefillTail: false }),
        parseHelperPrefillMessages: () => [],
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/tool-action-registry.js', () => ({
        getToolAction: () => null,
        getToolFormatter: () => null,
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tree-store.js', () => ({
        getSettings: () => ({}),
        replaceSettings: jest.fn(),
        isPathfinderSelfWrite: () => false,
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/entry-manager.js', () => ({
        onPathfinderWorldInfoUpdated: jest.fn(),
        onPathfinderWorldInfoRenamed: jest.fn(),
        onPathfinderWorldInfoDeleted: jest.fn(),
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/prompts/prompt-store.js', () => ({
        initializePromptStore: jest.fn(),
        setPromptStorePersistHook: jest.fn(),
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/prompts/default-prompts.js', () => ({
        getDefaultPrompts: () => ({}),
        getDefaultPipelines: () => ({}),
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-definitions.js', () => ({
        getPathfinderToolDefinitions: () => [],
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/pathfinder-tool-bridge.js', () => ({
        getContextualLorebooks: () => [],
        getForcedToolChoice: () => null,
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-confirmation.js', () => ({
        confirmToolCall: jest.fn(async () => true),
        shouldConfirmToolCall: () => false,
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/sidecar-retrieval.js', () => ({
        injectPathfinderRetrieval: jest.fn(),
        PATHFINDER_RETRIEVAL_PROMPT_KEYS: [],
        runSidecarRetrieval: jest.fn(),
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/auto-summary.js', () => ({
        resetAutoSummaryCount: jest.fn(),
        shouldAutoSummarize: () => false,
    }));
}
