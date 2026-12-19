/* global globalThis */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test, expect, jest, beforeEach } from '@jest/globals';
import { findAgentSettingsWrites } from '../../support/helpers/agent-settings-writes.js';

const VENDORED_SOURCE_DIRECTORIES = new Set(['third-party', 'node_modules']);

// The app's own browser code: `public/script.js` and everything under `public/scripts/` except vendored extensions.
function listAppSources(publicRoot) {
    const files = [path.join(publicRoot, 'script.js')];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!VENDORED_SOURCE_DIRECTORIES.has(entry.name)) walk(full);
            } else if (entry.name.endsWith('.js')) {
                files.push(full);
            }
        }
    };
    walk(path.join(publicRoot, 'scripts'));
    return files;
}

describe('in-chat agent scoped enabled state', () => {
    let context;
    let extensionSettings;
    let saveSettingsDebounced;

    async function importStore() {
        jest.resetModules();

        context = { groupId: null };
        extensionSettings = {};
        saveSettingsDebounced = jest.fn();

        await jest.unstable_mockModule('../../../public/script.js', () => ({
            getRequestHeaders: jest.fn(() => ({})),
            saveSettingsDebounced,
        }));

        await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
            extension_settings: extensionSettings,
            getContext: jest.fn(() => context),
        }));

        await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
            regexFromString: jest.fn(value => {
                const match = String(value ?? '').match(/^\/([\s\S]*)\/([a-z]*)$/i);
                return match ? new RegExp(match[1], match[2]) : new RegExp(String(value ?? ''));
            }),
            uuidv4: jest.fn(() => 'test-uuid'),
        }));

        return await import('../../../public/scripts/extensions/in-chat-agents/agent-store.js');
    }

    beforeEach(() => {
        delete globalThis.fetch;
    });

    function useAgents(store) {
        store.loadAgents([
            {
                id: 'agent-individual',
                name: 'Individual Agent',
                enabled: true,
                category: 'custom',
                injection: { order: 10 },
            },
            {
                id: 'agent-group',
                name: 'Group Agent',
                enabled: false,
                category: 'tool',
                injection: { order: 20 },
            },
        ]);
    }

    test('deleting an agent waits for its pending save so it cannot reappear locally or on the server', async () => {
        const store = await importStore();
        useAgents(store);
        const persisted = new Map(store.getAgents().map(agent => [agent.id, structuredClone(agent)]));
        let finishSave;
        let started;
        const saving = new Promise(resolve => { started = resolve; });
        globalThis.fetch = jest.fn(async (url, request) => {
            const data = JSON.parse(request.body);
            if (url.endsWith('/save')) {
                await new Promise(resolve => { finishSave = resolve; started(); });
                persisted.set(data.id, data);
            } else {
                persisted.delete(data.id);
            }
            return { ok: true };
        });
        const pending = store.saveAgent({ ...store.getAgentById('agent-individual'), name: 'Edited' });
        await saving;
        const deletion = store.deleteAgent('agent-individual');
        finishSave();
        await Promise.all([pending, deletion]);
        expect(store.getAgents().some(agent => agent.id === 'agent-individual')).toBe(false);
        expect(persisted.has('agent-individual')).toBe(false);
    });

    test('keeps individual and group enabled agents separate when scoped toggles are enabled', async () => {
        const store = await importStore();
        useAgents(store);

        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);

        store.setGlobalSettings({ separateRecentChats: true });
        expect(store.initializeScopedAgentEnableState()).toBe(true);
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);

        context.groupId = 'group-1';
        expect(store.getEnabledAgents()).toEqual([]);

        const groupAgent = store.getAgentById('agent-group');
        store.setAgentEnabledForCurrentScope(groupAgent, true);
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-group']);
        expect(store.getEnabledToolAgents().map(agent => agent.id)).toEqual(['agent-group']);

        context.groupId = null;
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);
    });

    test('persists scoped global settings without changing extension state shape', async () => {
        const store = await importStore();
        useAgents(store);

        store.setGlobalSettings({ separateRecentChats: true });
        store.initializeScopedAgentEnableState();
        store.persistAgentGlobalSettings();

        expect(extensionSettings.inChatAgents.globalSettings.enabledAgentIdsByChatType).toEqual({
            individual: ['agent-individual'],
            group: [],
        });
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('switching the scoped lists on and back off puts the saved lists back (F-113)', async () => {
        const store = await importStore();
        useAgents(store);
        const saved = structuredClone(store.getGlobalSettings().enabledAgentIdsByChatType);
        const initialized = store.getGlobalSettings().scopedEnabledAgentIdsInitialized;

        const before = store.captureScopedEnableState();
        store.setGlobalSettings({ separateRecentChats: true });
        store.initializeScopedAgentEnableState();
        const seeded = store.captureScopedEnableState();
        expect(store.getGlobalSettings().enabledAgentIdsByChatType).not.toEqual(saved);

        store.setGlobalSettings({ separateRecentChats: false });
        expect(store.restoreScopedEnableState(before, seeded)).toBe(true);
        expect(store.getGlobalSettings().enabledAgentIdsByChatType).toEqual(saved);
        expect(store.getGlobalSettings().scopedEnabledAgentIdsInitialized).toBe(initialized);
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);
    });

    test('switching the scoped lists off keeps lists that were edited while they were in use', async () => {
        const store = await importStore();
        useAgents(store);

        const before = store.captureScopedEnableState();
        store.setGlobalSettings({ separateRecentChats: true });
        store.initializeScopedAgentEnableState();
        const seeded = store.captureScopedEnableState();
        context.groupId = 'group-1';
        store.setAgentEnabledForCurrentScope(store.getAgentById('agent-group'), true);

        store.setGlobalSettings({ separateRecentChats: false });
        expect(store.restoreScopedEnableState(before, seeded)).toBe(false);
        expect(store.getGlobalSettings().enabledAgentIdsByChatType.group).toEqual(['agent-group']);
    });

    test('exposes an empty helper prefill global setting by default', async () => {
        const store = await importStore();

        expect(store.getGlobalSettings().helperPrefillMessages).toBe('');
    });

    test('stores hidden companion IDs in global settings', async () => {
        const store = await importStore();

        expect([...store.getHiddenAgentIds()]).toEqual([]);

        store.setGlobalSettings({
            hiddenCompanionAgentIds: ['companion-b', '', ' companion-a ', 'companion-b'],
        });

        expect(store.getGlobalSettings().hiddenCompanionAgentIds).toEqual(['companion-a', 'companion-b']);
        expect(store.isAgentHidden('companion-a')).toBe(true);
        expect(store.isAgentHidden('missing-companion')).toBe(false);

        store.setHiddenAgentIds(new Set(['companion-c', 'companion-a']));

        expect(store.getGlobalSettings().hiddenCompanionAgentIds).toEqual(['companion-a', 'companion-c']);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);
    });

    test('resolves compact regex snapshots from runtime cache', async () => {
        const store = await importStore();
        const snapshotStore = await import('../../../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        const regexScript = {
            id: 'script-1',
            findRegex: '/foo/g',
            replaceString: '<div>bar</div>',
        };

        store.loadAgents([{
            id: 'agent-1',
            name: 'Regex Agent',
            regexScripts: [regexScript],
        }]);

        const refs = snapshotStore.buildRegexScriptRefsForAgent('agent-1', store.getAgentById('agent-1').regexScripts);
        expect(snapshotStore.resolveRegexScriptsForSnapshot({ regexScriptRefs: refs })).toEqual(store.getAgentById('agent-1').regexScripts);
        expect(JSON.stringify({ regexScriptRefs: refs })).not.toContain(regexScript.replaceString);
        expect(snapshotStore.resolveRegexScriptsForSnapshot({ regexScripts: [regexScript] })).toEqual([regexScript]);
    });

    test('migrates legacy regex snapshots in messages and swipe metadata when refs are resolvable', async () => {
        const store = await importStore();
        const snapshotStore = await import('../../../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        const regexScript = {
            id: 'script-1',
            findRegex: '/foo/g',
            replaceString: 'bar',
        };

        store.loadAgents([{
            id: 'agent-1',
            name: 'Regex Agent',
            regexScripts: [regexScript],
        }]);

        const storedRegexScript = store.getAgentById('agent-1').regexScripts[0];
        const legacySnapshot = {
            activeAgentIds: ['agent-1'],
            generationType: 'normal',
            regexScripts: [structuredClone(storedRegexScript)],
            edited: true,
            extraField: 'preserved',
        };
        const message = {
            extra: { inChatAgents: structuredClone(legacySnapshot) },
            swipe_info: [{ extra: { inChatAgents: structuredClone(legacySnapshot) } }],
        };

        expect(snapshotStore.migrateLegacyRegexSnapshotsInMessages([message])).toBe(2);

        const expectedRefs = snapshotStore.buildRegexScriptRefsForAgent('agent-1', store.getAgentById('agent-1').regexScripts);
        expect(message.extra.inChatAgents).toMatchObject({
            activeAgentIds: ['agent-1'],
            generationType: 'normal',
            edited: true,
            extraField: 'preserved',
            regexScriptRefs: expectedRefs,
        });
        expect(message.extra.inChatAgents.regexScripts).toBeUndefined();
        expect(message.swipe_info[0].extra.inChatAgents.regexScriptRefs).toEqual(expectedRefs);
        expect(message.swipe_info[0].extra.inChatAgents.regexScripts).toBeUndefined();
        expect(snapshotStore.resolveRegexScriptsForSnapshot(message.extra.inChatAgents)).toEqual(store.getAgentById('agent-1').regexScripts);
    });

    test('leaves legacy regex snapshots inline when refs are missing, changed, or ambiguous', async () => {
        const store = await importStore();
        const snapshotStore = await import('../../../public/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        const legacyScript = {
            id: 'script-1',
            findRegex: '/foo/g',
            replaceString: 'old',
        };
        store.loadAgents([
            {
                id: 'agent-1',
                name: 'Changed Regex Agent',
                regexScripts: [{ ...legacyScript, replaceString: 'new' }],
            },
            {
                id: 'agent-2',
                name: 'Ambiguous Regex Agent A',
                regexScripts: [legacyScript],
            },
            {
                id: 'agent-3',
                name: 'Ambiguous Regex Agent B',
                regexScripts: [legacyScript],
            },
        ]);
        const mismatchedLegacyScript = {
            ...structuredClone(store.getAgentById('agent-1').regexScripts[0]),
            replaceString: 'old',
        };
        const ambiguousLegacyScript = structuredClone(store.getAgentById('agent-2').regexScripts[0]);
        const mismatchMessage = {
            extra: {
                inChatAgents: {
                    activeAgentIds: ['agent-1'],
                    generationType: 'normal',
                    regexScripts: [structuredClone(mismatchedLegacyScript)],
                },
            },
        };
        const ambiguousMessage = {
            extra: {
                inChatAgents: {
                    activeAgentIds: ['agent-2', 'agent-3'],
                    generationType: 'normal',
                    regexScripts: [structuredClone(ambiguousLegacyScript)],
                },
            },
        };
        const missingMessage = {
            extra: {
                inChatAgents: {
                    activeAgentIds: ['missing-agent'],
                    generationType: 'normal',
                    regexScripts: [structuredClone(ambiguousLegacyScript)],
                },
            },
        };

        expect(snapshotStore.migrateLegacyRegexSnapshotsInMessages([mismatchMessage, ambiguousMessage, missingMessage])).toBe(0);
        expect(mismatchMessage.extra.inChatAgents.regexScripts).toEqual([mismatchedLegacyScript]);
        expect(mismatchMessage.extra.inChatAgents.regexScriptRefs).toBeUndefined();
        expect(ambiguousMessage.extra.inChatAgents.regexScripts).toEqual([ambiguousLegacyScript]);
        expect(ambiguousMessage.extra.inChatAgents.regexScriptRefs).toBeUndefined();
        expect(missingMessage.extra.inChatAgents.regexScripts).toEqual([ambiguousLegacyScript]);
        expect(missingMessage.extra.inChatAgents.regexScriptRefs).toBeUndefined();
    });

    test('recovers legacy enabled agents missing from initialized scoped settings', async () => {
        const store = await importStore();
        store.setGlobalSettings({
            separateRecentChats: true,
            scopedEnabledAgentIdsInitialized: true,
            enabledAgentIdsByChatType: {
                individual: ['agent-individual'],
                group: [],
            },
        });
        store.loadAgents([
            {
                id: 'agent-individual',
                name: 'Individual Agent',
                enabled: true,
                category: 'custom',
                injection: { order: 10 },
            },
            {
                id: 'agent-post',
                name: 'Saved Post Agent',
                enabled: true,
                category: 'content',
                injection: { order: 20 },
                phase: 'post',
            },
            {
                id: 'agent-disabled',
                name: 'Disabled Agent',
                enabled: false,
                category: 'custom',
                injection: { order: 30 },
            },
        ]);

        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual']);
        expect(store.reconcileScopedEnabledAgentIdsFromLegacyFlags()).toBe(true);
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['agent-individual', 'agent-post']);
        expect(store.getGlobalSettings().enabledAgentIdsByChatType).toEqual({
            individual: ['agent-individual', 'agent-post'],
            group: [],
        });
    });

    test('normalizes pre-generation intercept settings with safe defaults', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'agent-intercept',
            name: 'Intercept Agent',
            preProcess: {
                mode: 'intercept',
                interceptTiming: 'post-main-generation',
                applyMode: 'patch',
                wrapPosition: 'before',
                wrapPrefix: 'prefix',
                wrapSuffix: 'suffix',
                patchStartTag: '',
                patchEndTag: '<done>',
                maxTokens: 999999,
            },
        }]);

        expect(store.getAgentById('agent-intercept').preProcess).toEqual(expect.objectContaining({
            mode: 'intercept',
            interceptTiming: 'post-main-generation',
            applyMode: 'patch',
            wrapPosition: 'before',
            wrapPrefix: 'prefix',
            wrapSuffix: 'suffix',
            patchStartTag: '<context_patch>',
            patchEndTag: '<done>',
            maxTokens: 64000,
        }));

        store.loadAgents([{
            id: 'agent-invalid-intercept',
            name: 'Invalid Intercept Agent',
            preProcess: {
                mode: 'unknown',
                interceptTiming: 'after-lunch',
                applyMode: 'unknown',
                wrapPosition: 'middle',
                maxTokens: 'not-a-number',
            },
        }]);

        expect(store.getAgentById('agent-invalid-intercept').preProcess).toEqual(expect.objectContaining({
            mode: 'inject',
            interceptTiming: 'pre-generation',
            applyMode: 'replace',
            wrapPosition: 'after',
            maxTokens: store.DEFAULT_AGENT_MAX_TOKENS,
        }));
    });

    test('keeps the recent-message count of the prompt pass as a whole number of 0 or more with no upper limit', async () => {
        const store = await importStore();
        const countOf = value => store.normalizeAgent({ postProcess: { promptTransformContextMessages: value } }).postProcess.promptTransformContextMessages;

        expect(store.createDefaultAgent().postProcess.promptTransformContextMessages).toBe(0);
        expect(store.normalizeAgent({}).postProcess.promptTransformContextMessages).toBe(0);
        expect(countOf('12')).toBe(12);
        expect(countOf(7.9)).toBe(7);
        expect(countOf(500)).toBe(500);
        expect(countOf(-3)).toBe(0);
        expect(countOf('abc')).toBe(0);
        expect(countOf(null)).toBe(0);
        expect(countOf(Number.NaN)).toBe(0);
        expect(countOf(Infinity)).toBe(0);
        expect(store.normalizePromptTransformContextMessages('4')).toBe(4);
        expect(store.normalizePromptTransformContextMessages(undefined)).toBe(0);
    });

    test('defaults agents to inline execution with companion settings available', async () => {
        const store = await importStore();
        const agent = store.createDefaultAgent();

        expect(agent.execution).toBe('inline');
        expect(agent.companion).toEqual({
            trigger: 'auto',
            displayMode: 'panel',
            format: 'markdown',
            rawPrompt: false,
            inlinePhase: '',
            minContextTokens: 0,
            contextMessages: 10,
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeAuthorsNote: true,
            includeSystemPrompt: true,
            includeHistory: true,
            includeInChatHistory: false,
            chatHistoryDepth: 1,
            includeAllChatHistory: true,
            keepInChatHistoryWhenHostHidden: false,
            historyDepth: 3,
            feedback: {
                enabled: false,
                depth: 1,
            },
            batch: false,
            batchAgentIds: [],
            sendContextToCompanions: false,
            contextRecipientAgentIds: [],
            dependencies: [],
            waitForDependencies: false,
            maxTokens: 64000,
        });
        expect(store.isCompanionAgent(agent)).toBe(false);
    });

    test('normalizes companion execution settings with safe defaults and clamps', async () => {
        const store = await importStore();

        expect(store.normalizeCompanionConfig({
            trigger: 'manual',
            displayMode: 'hidden',
            format: 'html',
            contextMessages: 999,
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeHistory: true,
            includeInChatHistory: true,
            chatHistoryDepth: 999,
            includeAllChatHistory: false,
            keepInChatHistoryWhenHostHidden: true,
            historyDepth: -1,
            feedback: {
                enabled: true,
                depth: 999,
            },
            batch: true,
            batchAgentIds: ['continuity-companion', 'director-commentary'],
            sendContextToCompanions: true,
            contextRecipientAgentIds: ['level-up-companion', 'stats-companion'],
            dependencies: ['level-up-companion'],
            waitForDependencies: true,
            maxTokens: 999999,
        })).toEqual(expect.objectContaining({
            trigger: 'manual',
            displayMode: 'hidden',
            format: 'html',
            // Context Messages and Notes to keep have no upper bound: they are look-back dials,
            // and a ceiling silently rewrote whatever the user saved.
            contextMessages: 999,
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeHistory: true,
            includeInChatHistory: true,
            chatHistoryDepth: 999,
            includeAllChatHistory: false,
            keepInChatHistoryWhenHostHidden: true,
            historyDepth: 1,
            feedback: {
                enabled: true,
                depth: 10,
            },
            batch: true,
            batchAgentIds: ['continuity-companion', 'director-commentary'],
            sendContextToCompanions: true,
            contextRecipientAgentIds: ['level-up-companion', 'stats-companion'],
            dependencies: ['level-up-companion'],
            waitForDependencies: true,
            maxTokens: 64000,
        }));

        expect(store.normalizeCompanionConfig({
            trigger: 'sometimes',
            displayMode: 'window',
            format: 'pdf',
            contextMessages: 'never',
            historyDepth: 'never',
            feedback: { depth: 'never' },
            maxTokens: 'never',
        })).toEqual(store.createDefaultCompanionConfig());

        // The reported case: 200 survives a save/load round trip instead of snapping back to 50.
        expect(store.normalizeCompanionConfig({
            contextMessages: 200,
            chatHistoryDepth: 200,
        })).toEqual(expect.objectContaining({
            contextMessages: 200,
            chatHistoryDepth: 200,
        }));

        // The lower bound still holds.
        expect(store.normalizeCompanionConfig({
            contextMessages: 0,
            chatHistoryDepth: -5,
        })).toEqual(expect.objectContaining({
            contextMessages: 1,
            chatHistoryDepth: 1,
        }));
    });

    test('normalizes category and execution independently for companion agents', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'pure-companion',
                name: 'Pure Companion',
                category: 'companion',
                execution: 'inline',
            },
            {
                id: 'tracker-companion',
                name: 'Status Tracker',
                category: 'companion',
                sourceTemplateId: 'tpl-status-tracker',
                execution: 'companion',
            },
        ]);

        expect(store.getAgentById('pure-companion')).toEqual(expect.objectContaining({
            category: 'companion',
            execution: 'companion',
        }));
        expect(store.isCompanionAgent(store.getAgentById('pure-companion'))).toBe(true);
        expect(store.getCompanionConfig(store.getAgentById('pure-companion'))).toEqual(store.createDefaultCompanionConfig());

        expect(store.getAgentById('tracker-companion')).toEqual(expect.objectContaining({
            category: 'tracker',
            execution: 'companion',
        }));
        expect(store.isCompanionAgent(store.getAgentById('tracker-companion'))).toBe(true);
    });

    test('converts an inline tracker to companion execution while keeping its identity', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'inline-tracker',
            name: 'Inline Tracker',
            category: 'tracker',
            phase: 'pre',
            prompt: 'Track statuses.',
            regexScripts: [{ id: 'rs-1', scriptName: 'Beautifier', findRegex: '/foo/', replaceString: 'bar' }],
            injection: { position: 1, depth: 6, role: 2, order: 42, scan: true },
            conditions: { triggerKeywords: ['status'], triggerProbability: 100, generationTypes: ['normal'] },
        }]);
        const agent = store.getAgentById('inline-tracker');

        expect(store.convertAgentExecution(agent, 'companion')).toBe(true);

        expect(agent.execution).toBe('companion');
        expect(agent.phase).toBe('post');
        expect(agent.category).toBe('tracker');
        expect(store.isCompanionAgent(agent)).toBe(true);
        expect(agent.companion).toEqual({
            ...store.createDefaultCompanionConfig(),
            displayMode: 'panel',
            rawPrompt: true,
            inlinePhase: 'pre',
            feedback: { enabled: true, depth: 1 },
        });
        expect(agent.regexScripts).toHaveLength(1);
        expect(agent.regexScripts[0]).toEqual(expect.objectContaining({ findRegex: '/foo/', replaceString: 'bar' }));
        expect(agent.injection).toEqual(expect.objectContaining({ position: 1, depth: 6, role: 2, order: 42, scan: true }));
        expect(agent.conditions.triggerKeywords).toEqual(['status']);
        expect(agent.prompt).toBe('Track statuses.');
    });

    test('converts a companion-category agent back to inline by moving it to custom', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'pure-companion',
            name: 'Pure Companion',
            category: 'companion',
            execution: 'companion',
            prompt: 'Write a side note.',
        }]);
        const agent = store.getAgentById('pure-companion');

        expect(store.convertAgentExecution(agent, 'inline')).toBe(true);

        expect(agent.execution).toBe('inline');
        expect(agent.category).toBe('custom');
        expect(store.isCompanionAgent(agent)).toBe(false);
    });

    test('round-trips a customized companion config through inline conversion', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'customized-companion',
            name: 'Customized Companion',
            category: 'custom',
            execution: 'companion',
            prompt: 'Write a side note.',
            companion: { trigger: 'manual', format: 'text', maxTokens: 4096 },
        }]);
        const agent = store.getAgentById('customized-companion');

        expect(store.convertAgentExecution(agent, 'inline')).toBe(true);
        expect(agent.companion).toEqual(expect.objectContaining({ trigger: 'manual', format: 'text', maxTokens: 4096 }));

        expect(store.convertAgentExecution(agent, 'companion')).toBe(true);
        expect(store.isCompanionAgent(agent)).toBe(true);
        expect(agent.companion).toEqual(expect.objectContaining({ trigger: 'manual', format: 'text', maxTokens: 4096 }));
    });

    test('keeps converted trackers in the automatic panel loop', async () => {
        const store = await importStore();
        store.loadAgents([
            { id: 'plain-tracker', name: 'Plain Tracker', category: 'tracker', phase: 'pre' },
            { id: 'plain-content', name: 'Content Agent', category: 'content', phase: 'post' },
        ]);

        const plainTracker = store.getAgentById('plain-tracker');
        expect(store.convertAgentExecution(plainTracker, 'companion')).toBe(true);
        expect(plainTracker.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            rawPrompt: true,
            feedback: expect.objectContaining({ enabled: true }),
        }));

        const contentAgent = store.getAgentById('plain-content');
        expect(store.convertAgentExecution(contentAgent, 'companion')).toBe(true);
        expect(contentAgent.companion).toEqual(expect.objectContaining({
            displayMode: 'panel',
            rawPrompt: false,
            feedback: expect.objectContaining({ enabled: false }),
        }));
    });

    test('applies the tracker auto-loop defaults once and only to tracker companions', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'manual-card-tracker',
                name: 'Manual Card Tracker',
                category: 'tracker',
                execution: 'companion',
                companion: { trigger: 'manual', displayMode: 'card', feedback: { enabled: false, depth: 2 } },
            },
            { id: 'inline-tracker', name: 'Inline Tracker', category: 'tracker' },
            { id: 'note-companion', name: 'Note Companion', category: 'companion', execution: 'companion' },
        ]);

        const trackerCompanion = store.getAgentById('manual-card-tracker');
        expect(store.applyTrackerCompanionAutoLoopDefaults(trackerCompanion)).toBe(true);
        expect(trackerCompanion.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            rawPrompt: true,
            feedback: { enabled: true, depth: 2 },
        }));
        expect(store.applyTrackerCompanionAutoLoopDefaults(trackerCompanion)).toBe(false);

        expect(store.applyTrackerCompanionAutoLoopDefaults(store.getAgentById('inline-tracker'))).toBe(false);
        const noteCompanion = store.getAgentById('note-companion');
        expect(store.applyTrackerCompanionAutoLoopDefaults(noteCompanion)).toBe(false);
        expect(noteCompanion.companion.displayMode).toBe('panel');
    });

    test('normalizes the panel display mode for companion configs', async () => {
        const store = await importStore();

        expect(store.normalizeCompanionConfig({ displayMode: 'panel' }).displayMode).toBe('panel');
        expect(store.normalizeCompanionConfig({ displayMode: 'window' }).displayMode).toBe('panel');
        expect(store.normalizeCompanionConfig({}).minContextTokens).toBe(0);
        expect(store.normalizeCompanionConfig({ minContextTokens: 30000 }).minContextTokens).toBe(30000);
        expect(store.normalizeCompanionConfig({ minContextTokens: 500000 }).minContextTokens).toBe(200000);
    });

    test('grants context access defaults to companions while honoring explicit choices', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'opted-out-companion',
                name: 'Opted Out',
                category: 'companion',
                execution: 'companion',
                companion: { includeCharacterCard: false, includePersona: false, includeWorldInfo: false, includeAuthorsNote: false, includeSystemPrompt: false },
            },
            { id: 'fresh-companion', name: 'Fresh', category: 'companion', execution: 'companion' },
            { id: 'inline-agent', name: 'Inline', category: 'custom' },
        ]);

        // Stored explicit false survives normalization; absent keys pick up the new true defaults.
        const optedOut = store.getAgentById('opted-out-companion');
        expect(optedOut.companion.includeCharacterCard).toBe(false);
        expect(store.getAgentById('fresh-companion').companion).toEqual(expect.objectContaining({
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeAuthorsNote: true,
            includeSystemPrompt: true,
        }));

        expect(store.applyCompanionContextAccessDefaults(optedOut)).toBe(true);
        expect(optedOut.companion).toEqual(expect.objectContaining({
            includeCharacterCard: true,
            includeAuthorsNote: true,
            includeSystemPrompt: true,
            includeHistory: true,
        }));
        expect(store.applyCompanionContextAccessDefaults(optedOut)).toBe(false);
        expect(store.applyCompanionContextAccessDefaults(store.getAgentById('inline-agent'))).toBe(false);
    });

    test('moves card-mode companions into the panel once', async () => {
        const store = await importStore();
        store.loadAgents([
            { id: 'card-companion', name: 'Card Companion', category: 'companion', execution: 'companion', companion: { displayMode: 'card' } },
            { id: 'hidden-companion', name: 'Hidden Companion', category: 'companion', execution: 'companion', companion: { displayMode: 'hidden' } },
            { id: 'inline-agent', name: 'Inline', category: 'custom' },
        ]);

        const cardCompanion = store.getAgentById('card-companion');
        expect(store.applyCompanionPanelDisplayDefault(cardCompanion)).toBe(true);
        expect(cardCompanion.companion.displayMode).toBe('panel');
        expect(store.applyCompanionPanelDisplayDefault(cardCompanion)).toBe(false);

        const hiddenCompanion = store.getAgentById('hidden-companion');
        expect(store.applyCompanionPanelDisplayDefault(hiddenCompanion)).toBe(false);
        expect(hiddenCompanion.companion.displayMode).toBe('hidden');

        expect(store.applyCompanionPanelDisplayDefault(store.getAgentById('inline-agent'))).toBe(false);
    });

    test('resolves companion connection profiles through the dedicated default', async () => {
        const store = await importStore();
        store.setGlobalSettings({ connectionProfile: 'default-profile', companionConnectionProfile: 'cheap-profile' });

        expect(store.resolveCompanionConnectionProfile('agent-profile')).toBe('agent-profile');
        expect(store.resolveCompanionConnectionProfile('')).toBe('cheap-profile');
        expect(store.resolveConnectionProfile('')).toBe('default-profile');

        store.setGlobalSettings({ companionConnectionProfile: '' });
        expect(store.resolveCompanionConnectionProfile('')).toBe('default-profile');
    });

    test('restores the inline phase when converting a companion back', async () => {
        const store = await importStore();
        store.loadAgents([{
            id: 'pre-gen-tracker',
            name: 'Pre Tracker',
            category: 'tracker',
            phase: 'pre',
            prompt: 'Track things.',
        }]);
        const agent = store.getAgentById('pre-gen-tracker');

        expect(store.convertAgentExecution(agent, 'companion')).toBe(true);
        expect(agent.phase).toBe('post');
        expect(agent.companion.inlinePhase).toBe('pre');

        expect(store.convertAgentExecution(agent, 'inline')).toBe(true);
        expect(agent.phase).toBe('pre');
    });

    test('refuses no-op and tool-agent execution conversions', async () => {
        const store = await importStore();
        store.loadAgents([
            { id: 'already-companion', name: 'Companion', category: 'companion', execution: 'companion' },
            { id: 'already-inline', name: 'Inline', category: 'custom' },
            { id: 'tool-agent', name: 'Tool', category: 'tool' },
        ]);

        expect(store.convertAgentExecution(store.getAgentById('already-companion'), 'companion')).toBe(false);
        expect(store.convertAgentExecution(store.getAgentById('already-inline'), 'inline')).toBe(false);
        expect(store.convertAgentExecution(store.getAgentById('tool-agent'), 'companion')).toBe(false);
        expect(store.convertAgentExecution(undefined, 'companion')).toBe(false);
    });

    test('preserves disabled Pathfinder summary tool toggles while normalizing agents', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'pathfinder-agent',
                name: 'Pathfinder',
                category: 'tool',
                sourceTemplateId: 'tpl-pathfinder',
                tools: [
                    { name: 'Pathfinder_Summarize', enabled: false },
                    { name: 'Pathfinder_Search', enabled: true },
                ],
            },
        ]);

        expect(store.getAgentById('pathfinder-agent').tools).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'Pathfinder_Summarize', enabled: false }),
            expect.objectContaining({ name: 'Pathfinder_Search', enabled: true }),
        ]));
    });

    test('removes duplicate Pathfinder template agents while keeping the bundled automatic entry', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-pathfinder',
            name: 'Pathfinder',
            prompt: '',
            category: 'tool',
        }];
        const agents = [
            {
                id: 'keep-pathfinder',
                name: 'Pathfinder',
                prompt: '',
                category: 'tool',
                sourceTemplateId: 'tpl-pathfinder',
                author: 'SillyBunny',
                tools: [{ name: 'Pathfinder_Search' }],
            },
            {
                id: 'duplicate-pathfinder',
                name: 'Pathfinder',
                prompt: '',
                category: 'tool',
                author: 'SillyBunny',
                tools: [{ name: 'Pathfinder_Search' }],
            },
            {
                id: 'custom-locked-pathfinder',
                name: 'Pathfinder',
                prompt: '',
                category: 'tool',
                sourceTemplateId: 'tpl-pathfinder',
                author: 'SillyBunny',
                phaseLocked: true,
                tools: [{ name: 'Pathfinder_Search' }],
            },
        ];

        expect(store.getRedundantBundledAgentDuplicateIds(agents, templates)).toEqual(['duplicate-pathfinder']);
    });

    test('removes same-template duplicates while keeping the current template prompt', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-prose-polisher',
            name: 'Prose Polisher',
            prompt: 'new bundled wording',
            category: 'content',
        }];
        const agents = [
            {
                id: 'old-prose-polisher',
                name: 'Prose Polisher',
                prompt: 'old bundled wording',
                sourceTemplateId: 'tpl-prose-polisher',
                enabled: true,
            },
            {
                id: 'current-prose-polisher',
                name: 'Prose Polisher',
                prompt: 'new bundled wording',
                sourceTemplateId: 'tpl-prose-polisher',
                enabled: false,
            },
        ];

        expect(store.getRedundantBundledAgentDuplicateIds(agents, templates)).toEqual(['old-prose-polisher']);
    });

    test('refreshes saved bundled agents from the latest template while preserving runtime state', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-chatroom-companion',
            name: 'Chatroom',
            prompt: 'latest bundled prompt',
            author: 'SillyBunny',
            category: 'companion',
            execution: 'companion',
            version: 2,
            companion: {
                trigger: 'auto',
                displayMode: 'panel',
                format: 'html',
                includeWorldInfo: true,
                maxTokens: 32000,
            },
            regexScripts: [{
                id: 'latest-renderer',
                scriptName: 'Latest renderer',
                findRegex: '/x/g',
                replaceString: 'y',
            }],
        }];
        const agents = [{
            id: 'saved-chatroom',
            name: 'Chatroom',
            prompt: 'old bundled prompt',
            author: 'SillyBunny',
            category: 'companion',
            execution: 'companion',
            sourceTemplateId: 'tpl-chatroom-companion',
            version: 1,
            enabled: true,
            favorite: true,
            connectionProfile: 'sidecar-profile',
            modelOverride: 'small-model',
            injection: { order: 420 },
            companion: {
                trigger: 'manual',
                displayMode: 'card',
                format: 'markdown',
                includeWorldInfo: false,
                maxTokens: 2048,
            },
            regexScripts: [],
            settings: {
                chatroomStyle: 'reddit',
            },
        }];

        const plan = store.getBundledAgentLatestTemplatePlan(agents, templates);

        expect(plan.redundantIds).toEqual([]);
        expect(plan.updates).toHaveLength(1);
        expect(plan.updates[0].agent).toEqual(expect.objectContaining({
            id: 'saved-chatroom',
            name: 'Chatroom',
            prompt: 'latest bundled prompt',
            sourceTemplateId: 'tpl-chatroom-companion',
            enabled: true,
            favorite: true,
            connectionProfile: 'sidecar-profile',
            modelOverride: 'small-model',
            phaseLocked: false,
            settings: { chatroomStyle: 'reddit' },
        }));
        expect(plan.updates[0].agent.injection.order).toBe(420);
        expect(plan.updates[0].agent.companion).toEqual(expect.objectContaining({
            trigger: 'manual',
            displayMode: 'card',
            format: 'markdown',
            includeWorldInfo: false,
            maxTokens: 2048,
        }));
        expect(plan.updates[0].agent.regexScripts).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'latest-renderer' }),
        ]));
    });

    test('dedupes existing bundled setup copies while updating the keeper', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-relationship-lens-companion',
            name: 'Relationship Lens',
            prompt: 'latest relationship prompt',
            author: 'SillyBunny',
            category: 'companion',
            execution: 'companion',
            version: 2,
            companion: {
                includeCharacterCard: true,
                includePersona: true,
                includeWorldInfo: true,
            },
        }];
        const agents = [
            {
                id: 'old-relationship-lens',
                name: 'Relationship Lens',
                prompt: 'stale relationship prompt',
                author: 'SillyBunny',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-relationship-lens-companion',
                version: 1,
                enabled: true,
            },
            {
                id: 'duplicate-relationship-lens',
                name: 'Relationship Lens',
                prompt: 'another stale prompt',
                author: 'SillyBunny',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-relationship-lens-companion',
                version: 1,
                enabled: false,
            },
            {
                id: 'locked-relationship-lens',
                name: 'Relationship Lens',
                prompt: 'custom locked prompt',
                author: 'SillyBunny',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-relationship-lens-companion',
                version: 1,
                phaseLocked: true,
            },
        ];

        const plan = store.getBundledAgentLatestTemplatePlan(agents, templates);

        expect(plan.redundantIds).toEqual(['duplicate-relationship-lens']);
        expect(plan.updates).toHaveLength(1);
        expect(plan.updates[0].agent.id).toBe('old-relationship-lens');
        expect(plan.updates[0].agent.prompt).toBe('latest relationship prompt');
        expect(plan.updates[0].agent.companion).toEqual(expect.objectContaining({
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
        }));
    });

    test('does not refresh same-version bundled agents while still removing duplicates', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-current-agent',
            name: 'Current Agent',
            prompt: 'current bundled prompt',
            author: 'SillyBunny',
            category: 'companion',
            execution: 'companion',
            version: 2,
        }];
        const agents = [
            {
                id: 'current-agent',
                name: 'Current Agent',
                prompt: 'stale bundled prompt',
                author: 'SillyBunny',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-current-agent',
                version: 2,
                enabled: true,
                settings: { runtimeState: 'preserve' },
            },
            {
                id: 'duplicate-current-agent',
                name: 'Current Agent',
                prompt: 'stale bundled prompt',
                author: 'SillyBunny',
                category: 'companion',
                execution: 'companion',
                sourceTemplateId: 'tpl-current-agent',
                version: 2,
                enabled: false,
            },
        ];

        const plan = store.getBundledAgentLatestTemplatePlan(agents, templates);

        expect(plan.updates).toEqual([]);
        expect(plan.redundantIds).toEqual(['duplicate-current-agent']);
    });

    test('does not mark phase-locked same-template duplicates redundant', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-prose-polisher',
            name: 'Prose Polisher',
            prompt: 'new bundled wording',
            category: 'content',
        }];
        const agents = [
            {
                id: 'old-locked-prose-polisher',
                name: 'Prose Polisher',
                prompt: 'old bundled wording',
                sourceTemplateId: 'tpl-prose-polisher',
                phaseLocked: true,
            },
            {
                id: 'current-prose-polisher',
                name: 'Prose Polisher',
                prompt: 'new bundled wording',
                sourceTemplateId: 'tpl-prose-polisher',
            },
        ];

        expect(store.getRedundantBundledAgentDuplicateIds(agents, templates)).toEqual([]);
    });

    test('matches bundled template snapshots after template prompt wording changes', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-achievements-tracker',
            name: 'Achievements Tracker',
            prompt: 'new bundled wording',
            author: 'Purachina',
            category: 'tracker',
        }];

        const agent = {
            id: 'saved-achievements',
            name: 'Achievements Tracker',
            prompt: 'old bundled wording',
            author: 'Purachina',
            category: 'tracker',
        };

        expect(store.findTemplateForAgentSnapshot(agent, templates)?.id).toBe('tpl-achievements-tracker');
    });

    test('normalizes legacy bundled tracker copies with stale categories', async () => {
        const store = await importStore();
        store.loadAgents([
            {
                id: 'saved-status',
                name: 'Saved Status',
                category: 'custom',
                sourceTemplateId: 'tpl-status-tracker',
                enabled: true,
            },
            {
                id: 'saved-scene',
                name: 'Scene Tracker',
                category: 'custom',
                enabled: true,
            },
        ]);

        expect(store.getAgentById('saved-status').category).toBe('tracker');
        expect(store.getAgentById('saved-scene').category).toBe('tracker');
        expect(store.getEnabledAgents().map(agent => agent.id)).toEqual(['saved-status', 'saved-scene']);
    });

    test('considers pre-phase extract trackers repairable', async () => {
        const store = await importStore();

        expect(store.isTrackerFixAgent({
            category: 'tracker',
            phase: 'pre',
            postProcess: {
                enabled: true,
                type: 'extract',
            },
        })).toBe(true);
        expect(store.isTrackerFixAgent({
            category: 'tracker',
            phase: 'pre',
            postProcess: {
                enabled: false,
                type: 'extract',
            },
        })).toBe(false);
        expect(store.isTrackerFixAgent({
            category: 'tracker',
            phase: 'pre',
            postProcess: {
                enabled: true,
                type: 'append',
            },
        })).toBe(false);
    });

    test('keeps prompt-changed custom snapshots from matching bundled templates', async () => {
        const store = await importStore();
        const templates = [{
            id: 'tpl-scene-tracker',
            name: 'Scene Tracker',
            prompt: 'new scene wording',
            author: 'Purachina',
            category: 'tracker',
        }];

        const agent = {
            id: 'custom-scene',
            name: 'Scene Tracker',
            prompt: 'custom scene wording',
            author: 'Someone Else',
            category: 'tracker',
        };

        expect(store.findTemplateForAgentSnapshot(agent, templates)).toBeNull();
    });

    test('owns autoSeededTemplateIds as the sole extension_settings.inChatAgents writer', async () => {
        const store = await importStore();
        extensionSettings.inChatAgents = {
            autoSeededTemplateIds: ['tpl-existing', '  ', 'tpl-existing'],
            groups: [{ id: 'legacy-group' }],
            dismissedTemplatesCallout: true,
        };

        expect([...store.getAutoSeededTemplateIds()]).toEqual(['tpl-existing']);
        store.getAutoSeededTemplateIds().add('tpl-added');
        store.persistAgentGlobalSettings();

        expect(extensionSettings.inChatAgents.autoSeededTemplateIds).toEqual(['tpl-existing', 'tpl-added']);
        expect(extensionSettings.inChatAgents.dismissedTemplatesCallout).toBe(true);
        expect(Object.hasOwn(extensionSettings.inChatAgents, 'groups')).toBe(false);
        expect(saveSettingsDebounced).toHaveBeenCalledTimes(1);

        store.restoreAutoSeededTemplateIds({ autoSeededTemplateIds: [' tpl-restored ', '', null] });
        store.persistAgentGlobalSettings();
        expect(extensionSettings.inChatAgents.autoSeededTemplateIds).toEqual(['tpl-restored']);

        const publicRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'public');
        const writers = listAppSources(publicRoot)
            .map(file => ({ file, source: readFileSync(file, 'utf8') }))
            .filter(({ source }) => source.includes('inChatAgents') && findAgentSettingsWrites(source).length > 0)
            .map(({ file }) => path.relative(publicRoot, file).replace(/\\/g, '/'));
        expect(writers).toEqual(['scripts/extensions/in-chat-agents/agent-store.js']);
    });

    test('keeps the agent in memory when deleteAgent fails on the server', async () => {
        const store = await importStore();
        useAgents(store);
        globalThis.fetch = jest.fn(async () => ({ ok: false }));

        await expect(store.deleteAgent('agent-individual')).rejects.toThrow('Failed to delete agent');
        expect(store.getAgentById('agent-individual')).toBeTruthy();
    });
});

describe('findAgentSettingsWrites', () => {
    const writeForms = {
        'assignment': 'extension_settings.inChatAgents = {};',
        'nested assignment': 'extension_settings.inChatAgents.globalSettings.separateRecentChats = true;',
        'compound assignment': 'extension_settings.inChatAgents.count += 1;',
        'update': 'extension_settings.inChatAgents.count++;',
        'destructuring assignment': '({ a: extension_settings.inChatAgents.a } = value);',
        'delete': 'delete extension_settings.inChatAgents.groups;',
        'Object.assign': 'Object.assign(extension_settings.inChatAgents, { x: 1 });',
        'nested Object.assign': 'Object.assign(extension_settings.inChatAgents.globalSettings, { x: 1 });',
        'Object.defineProperty': 'Object.defineProperty(extension_settings.inChatAgents, "x", { value: 1 });',
        'Reflect.set': 'Reflect.set(extension_settings.inChatAgents, "x", 1);',
        'push': 'extension_settings.inChatAgents.autoSeededTemplateIds.push("a");',
        'splice': 'extension_settings.inChatAgents.globalSettings.list.splice(0, 1);',
        'sort': 'extension_settings.inChatAgents.autoSeededTemplateIds.sort();',
        'bracket access': 'extension_settings[\'inChatAgents\'] = {};',
        'bracket access below the object': 'extension_settings[\'inChatAgents\'].x = 1;',
        'bracket access with a template literal': 'extension_settings[`inChatAgents`].x = 1;',
        'a key kept in a constant': 'const KEY = \'inChatAgents\'; extension_settings[KEY].x = 1;',
        'getContext().extensionSettings': 'getContext().extensionSettings.inChatAgents.x = 1;',
        'getContext().extensionSettings by bracket': 'SillyTavern.getContext().extensionSettings[\'inChatAgents\'] = {};',
        'an extensionSettings variable': 'const { extensionSettings } = getContext(); extensionSettings.inChatAgents.x = 1;',
        'a context variable': 'const context = getContext(); context.extensionSettings.inChatAgents.x = 1;',
        'a variable that holds the object': 'const mine = extension_settings.inChatAgents; mine.x = 1;',
        'a variable that holds the object, with a default': 'const mine = extension_settings.inChatAgents ?? {}; mine.x = 1;',
        'a variable that holds the settings': 'const all = getContext().extensionSettings; all.inChatAgents.x = 1;',
        'a destructured part of the object': 'const { globalSettings } = extension_settings.inChatAgents; globalSettings.x = 1;',
        'a method call on a variable': 'const mine = extension_settings.inChatAgents; mine.autoSeededTemplateIds.push("a");',
        'an import under another name': 'import { extension_settings as settings } from \'./extensions.js\'; settings.inChatAgents.x = 1;',
        'a loop target': 'for (extension_settings.inChatAgents.item of list) {}',
    };

    test.each(Object.entries(writeForms))('finds %s', (_name, source) => {
        expect(findAgentSettingsWrites(source)).toHaveLength(1);
    });

    test.each(Object.entries({
        'a read': 'const value = extension_settings.inChatAgents.globalSettings.x;',
        'a comparison': 'if (extension_settings.inChatAgents.x === 1) {}',
        'a read of a variable': 'const mine = extension_settings.inChatAgents; const x = mine.x;',
        'a copy that is changed': 'const copy = structuredClone(extension_settings.inChatAgents); copy.x = 1;',
        'a spread read': 'const copy = { ...extension_settings.inChatAgents, x: 1 };',
        'array reads': 'extension_settings.inChatAgents.autoSeededTemplateIds.map(id => id).slice(0, 1).includes("a");',
        'another extension': 'extension_settings.regex.x = 1;',
        'the chat message field': 'message.extra.inChatAgents.edited = true; mes.extra.inChatAgents = {};',
        'a field of fetched settings': 'settings.inChatAgents.x = 1;',
        'a comment': '// extension_settings.inChatAgents = {};\n/* delete extension_settings.inChatAgents.groups; */',
        'a string': 'const text = "extension_settings.inChatAgents = {}";',
    }))('ignores %s', (_name, source) => {
        expect(findAgentSettingsWrites(source)).toEqual([]);
    });
});
