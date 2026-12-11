import { uuidv4 } from '../../utils.js';
import {
    applyCompanionContextAccessDefaults,
    applyCompanionPanelDisplayDefault,
    applyTrackerCompanionAutoLoopDefaults,
    createDefaultAgent,
    DEFAULT_AGENT_MAX_TOKENS,
    deleteAgent,
    findTemplateForAgentSnapshot,
    getAgentRegexScripts,
    getAgents,
    getAutoSeededTemplateIds,
    getBundledAgentLatestTemplatePlan,
    getCompanionConfig,
    getGlobalSettings,
    getPromptTransformMode,
    getRedundantBundledAgentDuplicateIds,
    isAgentEnabledForCurrentScope,
    isCompanionAgent,
    isPathfinderSubmoduleEnabled,
    LEGACY_AGENT_MAX_TOKENS,
    normalizeAgentCategory,
    persistAgentGlobalSettings,
    saveAgent,
    setGlobalSettings,
} from './agent-store.js';
import { getPathfinderToolDefinitions } from './pathfinder/tool-definitions.js';
import { normalizeRegexScript } from './regex-scripts.js';

export const DEFAULT_BUNDLED_TEMPLATE_IDS = new Set([]);
export const INTERNAL_BUNDLED_TEMPLATE_IDS = new Set([
    'tpl-pathfinder',
]);
export const HIDDEN_TEMPLATE_BROWSER_IDS = new Set([
    'tpl-pathfinder',
]);
export const REMOVED_BUNDLED_TEMPLATE_IDS = new Set([
    'tpl-anti-slop-regex',
    'tpl-director-core',
    'tpl-nsfw-mode',
]);
const REMOVED_BUNDLED_AGENT_NAMES = new Set(['anti-slop regex', 'director core', 'nsfw mode']);
const BUNDLED_REGEX_POST_DEFAULT_EXCLUDED_TEMPLATE_IDS = new Set(['tpl-chatroom-companion', 'tpl-message-inbox-companion']);

export function findSourceTemplateForAgent(agent, templates = []) {
    const sourceTemplateId = String(agent?.sourceTemplateId ?? '').trim();
    return sourceTemplateId ? templates.find(template => template.id === sourceTemplateId) ?? null : null;
}

export function getAgentOrderValue(agent) {
    const order = Number(agent?.injection?.order ?? 0);
    return Number.isFinite(order) ? order : 0;
}

export function getAgentVersionValue(agent) {
    const version = Number(agent?.version ?? 1);
    return Number.isFinite(version) ? version : 1;
}

export function getTemplateVersionValue(template) {
    const version = Number(template?.version ?? 1);
    return Number.isFinite(version) ? version : 1;
}

export function hasTemplateUpdate(agent, templates = []) {
    const sourceTemplate = findSourceTemplateForAgent(agent, templates);
    return Boolean(sourceTemplate && getTemplateVersionValue(sourceTemplate) > getAgentVersionValue(agent));
}

export function getAgentsWithTemplateUpdates(agents = [], templates = []) {
    return agents.filter(agent => hasTemplateUpdate(agent, templates));
}

function getBundledRegexScriptsForTemplate(templateId, regexBundles) {
    const bundledScripts = regexBundles[String(templateId ?? '').trim()];
    return Array.isArray(bundledScripts) ? bundledScripts.map(script => normalizeRegexScript(script ?? {})) : [];
}

function shouldUseTrackerPromptPassDefaults(template) {
    return String(template?.category ?? '') === 'tracker';
}

function applyBundledTrackerPromptPass(template) {
    if (!shouldUseTrackerPromptPassDefaults(template)) return template;
    const postProcess = template?.postProcess && typeof template.postProcess === 'object' ? template.postProcess : {};
    return {
        ...template,
        phase: 'pre',
        postProcess: {
            ...postProcess,
            promptTransformEnabled: false,
            promptTransformShowNotifications: Object.hasOwn(postProcess, 'promptTransformShowNotifications')
                ? Boolean(postProcess.promptTransformShowNotifications) : true,
            promptTransformMode: 'append',
            promptTransformMaxTokens: Number.isFinite(Number(postProcess.promptTransformMaxTokens))
                ? Number(postProcess.promptTransformMaxTokens) : DEFAULT_AGENT_MAX_TOKENS,
        },
    };
}

function isBundledRegexPostDefaultTemplate(template, bundledScripts = null, { regexBundles = {} } = {}) {
    const templateId = String(template?.id ?? '').trim();
    if (!template || shouldUseTrackerPromptPassDefaults(template) || BUNDLED_REGEX_POST_DEFAULT_EXCLUDED_TEMPLATE_IDS.has(templateId)) return false;
    const resolvedScripts = Array.isArray(bundledScripts) ? bundledScripts
        : (Array.isArray(template.regexScripts) ? template.regexScripts : getBundledRegexScriptsForTemplate(templateId, regexBundles));
    return resolvedScripts.length > 0;
}

function applyBundledRegexPostDefaults(template, bundledScripts) {
    if (!isBundledRegexPostDefaultTemplate(template, bundledScripts)) return template;
    const postProcess = template?.postProcess && typeof template.postProcess === 'object' ? template.postProcess : {};
    const hasPrompt = Boolean(String(template?.prompt ?? '').trim());
    return {
        ...template,
        phase: 'post',
        postProcess: {
            ...postProcess,
            promptTransformEnabled: hasPrompt ? true : Boolean(postProcess.promptTransformEnabled),
            promptTransformShowNotifications: Object.hasOwn(postProcess, 'promptTransformShowNotifications')
                ? Boolean(postProcess.promptTransformShowNotifications) : true,
            promptTransformMode: hasPrompt ? (shouldUseTrackerPromptPassDefaults(template) ? 'append' : 'rewrite')
                : (postProcess.promptTransformMode === 'append' ? 'append' : 'rewrite'),
            promptTransformMaxTokens: Number.isFinite(Number(postProcess.promptTransformMaxTokens))
                ? Number(postProcess.promptTransformMaxTokens) : DEFAULT_AGENT_MAX_TOKENS,
        },
    };
}

function applyBundledPathfinderToolStates(template) {
    if (String(template?.id ?? '').trim() !== 'tpl-pathfinder') return template;
    const tools = Array.isArray(template?.tools) ? template.tools : [];
    if (tools.length === 0) return template;
    const existingSettings = template?.settings && typeof template.settings === 'object' ? template.settings : {};
    const toolStates = {
        ...(existingSettings.toolStates && typeof existingSettings.toolStates === 'object' ? existingSettings.toolStates : {}),
    };
    for (const tool of tools) {
        if (!tool?.name || Object.hasOwn(toolStates, tool.name)) continue;
        toolStates[tool.name] = tool.enabled !== false;
    }
    return {
        ...template,
        settings: {
            ...existingSettings,
            toolStates,
        },
    };
}

export function mergeTemplateDefaults(template, { regexBundles = {} } = {}) {
    const normalizedTemplate = { ...template, category: normalizeAgentCategory(template?.category, template?.id, template?.name) };
    const templateWithPathfinderToolStates = applyBundledPathfinderToolStates(normalizedTemplate);
    const templateWithPromptPass = applyBundledTrackerPromptPass(templateWithPathfinderToolStates);
    const bundledScripts = getBundledRegexScriptsForTemplate(templateWithPromptPass?.id, regexBundles);
    const templateWithRegexPostDefaults = applyBundledRegexPostDefaults(templateWithPromptPass, bundledScripts);
    return {
        ...templateWithRegexPostDefaults,
        regexScripts: bundledScripts.length > 0 ? bundledScripts : getAgentRegexScripts(templateWithRegexPostDefaults),
    };
}

export function getDefaultBundledTemplates(templates = []) {
    return templates.filter(template => {
        const templateId = String(template?.id ?? '').trim();
        return DEFAULT_BUNDLED_TEMPLATE_IDS.has(templateId) || INTERNAL_BUNDLED_TEMPLATE_IDS.has(templateId);
    });
}

export function buildAgentFromTemplate(template, options = {}) {
    const agent = {
        ...createDefaultAgent(),
        ...structuredClone(mergeTemplateDefaults(template, options)),
        id: uuidv4(),
        sourceTemplateId: template.id,
        enabled: false,
    };
    delete agent.subcategory;
    return agent;
}

function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// toolStates is merged by tool so that a tool the template adds keeps its default state.
function mergeSavedSettings(templateSettings, savedSettings) {
    const base = isRecord(templateSettings) ? templateSettings : {};
    if (!isRecord(savedSettings)) return base;

    const merged = { ...base, ...structuredClone(savedSettings) };
    if (isRecord(base.toolStates) && isRecord(savedSettings.toolStates)) {
        merged.toolStates = { ...base.toolStates, ...structuredClone(savedSettings.toolStates) };
    }
    return merged;
}

export function buildUpdatedAgentFromTemplate(agent, template, options = {}) {
    const updatedAgent = buildAgentFromTemplate(template, options);
    updatedAgent.id = agent.id;
    updatedAgent.enabled = Boolean(agent.enabled);
    updatedAgent.favorite = Boolean(agent.favorite);
    updatedAgent.connectionProfile = typeof agent.connectionProfile === 'string' ? agent.connectionProfile : '';
    updatedAgent.modelOverride = typeof agent.modelOverride === 'string' ? agent.modelOverride : '';
    updatedAgent.injection = { ...updatedAgent.injection, order: getAgentOrderValue(agent) };
    updatedAgent.settings = mergeSavedSettings(updatedAgent.settings, agent.settings);
    updatedAgent.phaseLocked = false;
    return updatedAgent;
}

export function buildAgentFromSnapshot(snapshot) {
    return { ...createDefaultAgent(), ...structuredClone(snapshot), id: uuidv4(), enabled: false };
}

export function hasMatchingAgentSnapshot(snapshot, existingAgents = []) {
    const snapshotTemplateId = String(snapshot?.sourceTemplateId ?? '').trim();
    const snapshotName = String(snapshot?.name ?? '').trim().toLowerCase();
    const snapshotPrompt = String(snapshot?.prompt ?? '').trim();
    return existingAgents.some(agent => {
        const existingTemplateId = String(agent?.sourceTemplateId ?? '').trim();
        const existingName = String(agent?.name ?? '').trim().toLowerCase();
        const existingPrompt = String(agent?.prompt ?? '').trim();
        if (snapshotTemplateId && existingTemplateId === snapshotTemplateId) return true;
        if (snapshotTemplateId && snapshotName && existingName === snapshotName) return true;
        if (!snapshotName || existingName !== snapshotName) return false;
        return snapshotPrompt ? existingPrompt === snapshotPrompt : true;
    });
}

function isRemovedBundledAgent(agent) {
    return REMOVED_BUNDLED_TEMPLATE_IDS.has(String(agent?.sourceTemplateId ?? '').trim())
        || (REMOVED_BUNDLED_AGENT_NAMES.has(String(agent?.name ?? '').trim().toLowerCase()) && String(agent?.author ?? '').trim().toLowerCase() === 'sillybunny');
}

export function isPathfinderAgent(agent) {
    return agent?.sourceTemplateId === 'tpl-pathfinder' || agent?.name === 'Pathfinder'
        || (agent?.category === 'tool' && agent?.tools?.some(tool => tool.name?.startsWith('Pathfinder_')));
}

export async function ensureDefaultBundledAgents(context) {
    const autoSeededTemplateIds = context.autoSeededTemplateIds ?? getAutoSeededTemplateIds();
    const persistState = context.persistState ?? persistAgentGlobalSettings;
    let touchedSeedState = false;
    for (const template of getDefaultBundledTemplates(context.templates)) {
        const templateId = String(template?.id ?? '').trim();
        if (!templateId) continue;
        if (INTERNAL_BUNDLED_TEMPLATE_IDS.has(templateId) || !autoSeededTemplateIds.has(templateId)) {
            const seededAgent = buildAgentFromTemplate(template, context);
            if (!hasMatchingAgentSnapshot(seededAgent, context.getAgents())) await context.saveAgent(seededAgent);
        }
        if (!autoSeededTemplateIds.has(templateId)) {
            autoSeededTemplateIds.add(templateId);
            touchedSeedState = true;
        }
    }
    if (touchedSeedState) persistState();
}

export function listAgentEntries({ agents, templates, regexBundles = {} }) {
    const entries = agents.filter(agent => !isPathfinderAgent(agent) && !isRemovedBundledAgent(agent)).map(agent => {
        const template = findSourceTemplateForAgent(agent, templates);
        return { key: `agent:${agent.id}`, kind: 'agent', agent, template, subcategory: String(template?.subcategory ?? '').trim() };
    });
    const savedTemplateIds = new Set(agents.map(agent => String(agent.sourceTemplateId ?? '').trim()));
    for (const template of templates) {
        if (savedTemplateIds.has(template.id) || HIDDEN_TEMPLATE_BROWSER_IDS.has(template.id) || REMOVED_BUNDLED_TEMPLATE_IDS.has(template.id)) continue;
        const agent = {
            ...structuredClone(mergeTemplateDefaults(template, { regexBundles })),
            id: template.id,
            sourceTemplateId: template.id,
            enabled: false,
            favorite: Boolean(template.favorite),
        };
        delete agent.subcategory;
        entries.push({ key: `agent-template:${template.id}`, kind: 'agent-template', agent, template, subcategory: String(template.subcategory ?? '').trim() });
    }
    return entries;
}

const RESERVED_EDIT_FIELDS = new Set(['id', 'sourceTemplateId', 'enabled', 'subcategory']);
const MERGED_EDIT_FIELDS = new Set(['injection', 'preProcess', 'postProcess', 'conditions', 'companion', 'settings']);

function applyAgentEdits(agent, edits) {
    for (const [key, value] of Object.entries(edits)) {
        if (RESERVED_EDIT_FIELDS.has(key)) continue;
        const clonedValue = structuredClone(value);
        agent[key] = MERGED_EDIT_FIELDS.has(key) && clonedValue && typeof clonedValue === 'object' && !Array.isArray(clonedValue)
            ? { ...agent[key], ...clonedValue } : clonedValue;
    }
    return agent;
}

async function saveEnabledAgent(agent, context) {
    const settings = getGlobalSettings();
    const previousScopeState = {
        enabledAgentIdsByChatType: structuredClone(settings.enabledAgentIdsByChatType),
        scopedEnabledAgentIdsInitialized: settings.scopedEnabledAgentIdsInitialized,
    };
    let saved;
    try {
        if (settings.separateRecentChats) context.initializeScopedAgentEnableState();
        context.setAgentEnabledForCurrentScope(agent, true);
        saved = await context.saveAgent(agent);
    } catch (error) {
        // Restore the trusted snapshot directly: setGlobalSettings re-infers legacy initialization.
        Object.assign(getGlobalSettings(), previousScopeState);
        throw error;
    }
    context.persistState();
    return saved;
}

export async function materialise(templateId, { enable = false, favorite, edits = {} } = {}, context) {
    const template = context.templates.find(template => template.id === templateId);
    if (!template) throw new Error(`Unknown agent template: ${templateId}`);
    const existing = context.getAgents().find(agent => String(agent.sourceTemplateId ?? '').trim() === templateId);
    const agent = applyAgentEdits(existing ? structuredClone(existing) : buildAgentFromTemplate(template, context), edits);
    if (favorite !== undefined) agent.favorite = Boolean(favorite);
    return enable ? saveEnabledAgent(agent, context) : context.saveAgent(agent);
}

export function buildRestoredAgentFromTemplate(agent, template, options = {}) {
    return {
        ...buildAgentFromTemplate(template, options),
        id: agent.id,
        enabled: Boolean(agent.enabled),
        favorite: Boolean(agent.favorite),
        connectionProfile: agent.connectionProfile,
        modelOverride: agent.modelOverride,
    };
}

export async function restoreDefault(agentId, context) {
    const agent = context.getAgents().find(agent => agent.id === agentId);
    if (!agent) return null;
    const template = findTemplateForAgentSnapshot(agent, context.templates);
    if (!template) return null;
    return context.saveAgent(buildRestoredAgentFromTemplate(agent, template, context));
}

export async function resetBundledAgents(context) {
    const autoSeededTemplateIds = context.autoSeededTemplateIds ?? getAutoSeededTemplateIds();
    const persistState = context.persistState ?? persistAgentGlobalSettings;
    const agents = context.getAgents().filter(agent => !isPathfinderAgent(agent));
    const missingDefaults = getDefaultBundledTemplates(context.templates)
        .filter(template => !HIDDEN_TEMPLATE_BROWSER_IDS.has(template.id))
        .filter(template => !hasMatchingAgentSnapshot(buildAgentFromTemplate(template, context), agents));
    let reset = 0;
    for (const agent of agents) {
        if (await restoreDefault(agent.id, context)) reset++;
    }
    for (const template of missingDefaults) {
        await context.saveAgent(buildAgentFromTemplate(template, context));
        autoSeededTemplateIds.add(template.id);
    }
    if (missingDefaults.length > 0) persistState();
    return { reset, added: missingDefaults.length };
}

export async function duplicate(key, context) {
    const separator = key.indexOf(':');
    const kind = key.slice(0, separator);
    const id = key.slice(separator + 1);
    const source = kind === 'agent' ? context.getAgents().find(agent => agent.id === id)
        : kind === 'agent-template' ? context.templates.find(template => template.id === id) : null;
    if (!source) throw new Error(`Unknown agent entry: ${key}`);
    const copy = kind === 'agent' ? buildAgentFromSnapshot(source) : buildAgentFromTemplate(source, context);
    copy.sourceTemplateId = '';
    const sharesTemplateName = context.templates.some(template => String(template.name ?? '').trim().toLowerCase() === String(copy.name ?? '').trim().toLowerCase());
    if (source.sourceTemplateId || sharesTemplateName || findTemplateForAgentSnapshot(copy, context.templates)) {
        if (typeof context.t !== 'function') throw new TypeError('Agent duplication requires a translated copy name.');
        const name = copy.name;
        copy.name = context.t`${name} (Copy)`;
    }
    return context.saveAgent(copy);
}

function findMatchingSavedAgent(snapshot, agents) {
    const templateId = String(snapshot.sourceTemplateId ?? '').trim();
    return (templateId ? agents.find(agent => String(agent.sourceTemplateId ?? '').trim() === templateId) : null)
        ?? agents.find(agent => hasMatchingAgentSnapshot(snapshot, [agent]));
}

export async function turnOnGroup(group, context) {
    const resolved = new Map();
    const addSnapshot = snapshot => {
        const candidates = [...context.getAgents(), ...Array.from(resolved.values(), entry => entry.agent)];
        const existing = findMatchingSavedAgent(snapshot, candidates);
        const agent = existing ?? snapshot;
        if (!resolved.has(agent.id)) resolved.set(agent.id, { agent, added: !existing });
    };
    for (const id of group.agentTemplateIds ?? []) {
        const template = context.templates.find(template => template.id === id);
        if (template) addSnapshot(buildAgentFromTemplate(template, context));
    }
    for (const snapshot of group.customAgents ?? []) addSnapshot(buildAgentFromSnapshot(snapshot));
    if (!group.builtin && !group.customAgents?.length) {
        for (const id of group.agentTemplateIds ?? []) {
            if (context.templates.some(template => template.id === id)) continue;
            const agent = context.getAgents().find(agent => agent.id === id);
            if (agent && !resolved.has(agent.id)) resolved.set(agent.id, { agent, added: false });
        }
    }
    let added = 0;
    let enabled = 0;
    for (const { agent, added: isNew } of resolved.values()) {
        const wasEnabled = isAgentEnabledForCurrentScope(agent);
        if (isNew || !wasEnabled) await saveEnabledAgent(structuredClone(agent), context);
        if (isNew) added++;
        if (!wasEnabled) enabled++;
    }
    return { added, enabled, agentIds: [...resolved.keys()] };
}

// Each step below brings the saved agents up to the bundled templates. A step is either gated by a version
// that it stores in the global settings, or it checks each agent and finds nothing to do on a second run.
// The steps that rewrite an agent from its template skip an agent with `phaseLocked`, because the user customised
// that agent. The Pathfinder tools step, the purge of removed bundled agents and the two version-gated settings
// steps do not check it.

/**
 * What the steps read from the extension entry. The module keeps no copy of it. The entry replaces `templates` and
 * `regexBundles` when it loads the templates again, so a step must read them from the context each time it needs them.
 * @typedef {object} BundledAgentSyncContext
 * @property {object[]} templates The bundled templates, already loaded.
 * @property {Record<string, unknown>} regexBundles The regex bundles of the templates.
 * @property {() => void} persistState Saves the extension settings.
 */

const LEVEL_UP_COMPANION_TEMPLATE_ID = 'tpl-level-up-companion';
const USER_BASED_STATS_TEMPLATE_ID = 'tpl-user-based-stats-generator';
const LEVEL_UP_STATS_CONTEXT_LINKS_VERSION = 2;
const TRACKER_COMPANION_AUTO_LOOP_VERSION = 4;
const CYOA_CHOICES_TEMPLATE_ID = 'tpl-cyoa-choices';
const CYOA_CHOICES_EMPTY_ROW_CLEANUP_SCRIPT_ID = '9fa2958c-215f-4fef-9a3e-804c0846f4fb';
const BUNDLED_PROMPT_TRANSFORM_IMPERSONATE_TEMPLATE_IDS = new Set([
    'tpl-prose-polisher',
]);

function normalizeCompanionBatchAgentIds(value = []) {
    const rawValues = Array.isArray(value)
        ? value
        : String(value ?? '').split(/[\n,]/);
    const seenIds = new Set();
    const ids = [];

    for (const rawValue of rawValues) {
        const id = String(rawValue ?? '').trim().slice(0, 128);
        const key = id.toLowerCase();
        if (!id || seenIds.has(key)) continue;

        seenIds.add(key);
        ids.push(id);
    }

    return ids;
}

function getTemplateRegexCount(template) {
    return Array.isArray(template?.regexScripts) ? template.regexScripts.length : 0;
}

async function migrateTrackerCompanionsToAutoLoop(context) {
    const settings = getGlobalSettings();
    const appliedVersion = Number(settings.trackerCompanionAutoLoopVersion ?? (settings.trackerCompanionAutoLoopApplied ? 1 : 0)) || 0;
    if (appliedVersion >= TRACKER_COMPANION_AUTO_LOOP_VERSION) {
        return 0;
    }

    let migrated = 0;
    for (const agent of getAgents()) {
        const candidate = structuredClone(agent);
        const contextChanged = applyCompanionContextAccessDefaults(candidate);
        const displayChanged = applyCompanionPanelDisplayDefault(candidate);
        const loopChanged = applyTrackerCompanionAutoLoopDefaults(candidate);
        if (contextChanged || displayChanged || loopChanged) {
            await saveAgent(candidate);
            migrated++;
        }
    }

    setGlobalSettings({
        trackerCompanionAutoLoopApplied: true,
        trackerCompanionAutoLoopVersion: TRACKER_COMPANION_AUTO_LOOP_VERSION,
    });
    context.persistState();
    return migrated;
}

function getLevelUpStatsContextRecipientTemplateId(agent) {
    const templateId = String(agent?.sourceTemplateId || agent?.id || '').trim();
    if (templateId === LEVEL_UP_COMPANION_TEMPLATE_ID) {
        return USER_BASED_STATS_TEMPLATE_ID;
    }

    if (templateId === USER_BASED_STATS_TEMPLATE_ID) {
        return LEVEL_UP_COMPANION_TEMPLATE_ID;
    }

    return '';
}

function applyLevelUpStatsContextLinkDefault(agent) {
    const recipientTemplateId = getLevelUpStatsContextRecipientTemplateId(agent);
    if (!recipientTemplateId || !isCompanionAgent(agent)) {
        return false;
    }

    const companion = getCompanionConfig(agent);
    const recipientIds = normalizeCompanionBatchAgentIds(companion.contextRecipientAgentIds);
    const dependencyIds = normalizeCompanionBatchAgentIds(companion.dependencies);
    const templateId = String(agent?.sourceTemplateId || agent?.id || '').trim();
    const recipientKey = recipientTemplateId.toLowerCase();
    let changed = false;

    if (!recipientIds.some(id => id.toLowerCase() === recipientKey)) {
        recipientIds.push(recipientTemplateId);
        changed = true;
    }

    if (!companion.sendContextToCompanions) {
        companion.sendContextToCompanions = true;
        changed = true;
    }

    if (templateId === USER_BASED_STATS_TEMPLATE_ID) {
        const dependencyKey = LEVEL_UP_COMPANION_TEMPLATE_ID.toLowerCase();
        if (!dependencyIds.some(id => id.toLowerCase() === dependencyKey)) {
            dependencyIds.push(LEVEL_UP_COMPANION_TEMPLATE_ID);
            changed = true;
        }

        if (!companion.waitForDependencies) {
            companion.waitForDependencies = true;
            changed = true;
        }
    }

    if (!changed) {
        return false;
    }

    agent.companion = {
        ...(agent.companion || {}),
        ...companion,
        sendContextToCompanions: true,
        contextRecipientAgentIds: recipientIds,
        dependencies: dependencyIds,
        waitForDependencies: templateId === USER_BASED_STATS_TEMPLATE_ID ? true : companion.waitForDependencies,
    };
    return true;
}

async function migrateLevelUpStatsContextLinks(context) {
    const settings = getGlobalSettings();
    const appliedVersion = Number(settings.levelUpStatsContextLinksVersion ?? 0) || 0;
    if (appliedVersion >= LEVEL_UP_STATS_CONTEXT_LINKS_VERSION) {
        return 0;
    }

    let migrated = 0;
    for (const agent of getAgents()) {
        const candidate = structuredClone(agent);
        if (applyLevelUpStatsContextLinkDefault(candidate)) {
            await saveAgent(candidate);
            migrated++;
        }
    }

    setGlobalSettings({
        levelUpStatsContextLinksVersion: LEVEL_UP_STATS_CONTEXT_LINKS_VERSION,
    });
    context.persistState();
    return migrated;
}

function shouldMigratePathfinderAgentTools(agent, template) {
    if (!template) {
        return false;
    }

    if (String(template?.id ?? '').trim() !== 'tpl-pathfinder') {
        return false;
    }

    const templateTools = Array.isArray(template?.tools) ? template.tools : [];
    const agentTools = Array.isArray(agent?.tools) ? agent.tools : [];
    const agentToolNames = new Set(agentTools.map(tool => tool?.name).filter(Boolean));
    const expectedToolNames = new Set([...templateTools, ...getPathfinderToolDefinitions()].map(tool => tool?.name).filter(Boolean));
    const toolStates = agent?.settings?.toolStates;
    const hasAllToolStates = toolStates && typeof toolStates === 'object' && [...expectedToolNames].every(name => Object.hasOwn(toolStates, name));

    return expectedToolNames.size > 0 && ([...expectedToolNames].some(name => !agentToolNames.has(name)) || !hasAllToolStates);
}

function getDefaultPathfinderTools(template) {
    const toolsByName = new Map();
    const templateTools = Array.isArray(template?.tools) ? template.tools : [];
    for (const tool of [...templateTools, ...getPathfinderToolDefinitions()]) {
        if (tool?.name && !toolsByName.has(tool.name)) {
            toolsByName.set(tool.name, tool);
        }
    }

    return [...toolsByName.values()];
}

/**
 * Gives each saved Pathfinder agent the tools and tool toggles of its template.
 * @param {BundledAgentSyncContext} context
 * @returns {Promise<number>} How many agents changed.
 */
export async function migratePathfinderAgentTools(context) {
    let migratedCount = 0;

    for (const agent of getAgents()) {
        const template = findTemplateForAgentSnapshot(agent, context.templates);
        if (!shouldMigratePathfinderAgentTools(agent, template)) {
            continue;
        }

        const candidate = structuredClone(agent);
        const existingTools = Array.isArray(candidate.tools) ? candidate.tools : [];
        const existingToolNames = new Set(existingTools.map(tool => tool?.name).filter(Boolean));
        const defaultTools = getDefaultPathfinderTools(template);
        const missingTools = defaultTools
            .filter(tool => tool?.name && !existingToolNames.has(tool.name))
            .map(tool => structuredClone(tool));
        const toolStates = { ...(candidate.settings?.toolStates || {}) };
        for (const tool of [...existingTools, ...missingTools]) {
            if (!tool?.name || Object.hasOwn(toolStates, tool.name)) {
                continue;
            }
            toolStates[tool.name] = tool.enabled !== false;
        }

        candidate.tools = [...existingTools, ...missingTools];
        candidate.settings = {
            ...(candidate.settings || {}),
            toolStates,
        };
        candidate.sourceTemplateId = candidate.sourceTemplateId || template.id;
        await saveAgent(candidate);
        migratedCount++;
    }

    return migratedCount;
}

function shouldSkipBundledTemplateMigrations(agent) {
    return Boolean(agent?.phaseLocked);
}

function shouldMigrateBundledRegex(agent, context) {
    if (!agent || shouldSkipBundledTemplateMigrations(agent) || getAgentRegexScripts(agent).length > 0) {
        return false;
    }

    const template = findTemplateForAgentSnapshot(agent, context.templates);
    return Boolean(template && getTemplateRegexCount(template) > 0);
}

async function migrateBundledRegexScriptsToSavedAgents(context) {
    for (const agent of getAgents()) {
        if (!shouldMigrateBundledRegex(agent, context)) {
            continue;
        }

        const template = findTemplateForAgentSnapshot(agent, context.templates);
        if (!template) {
            continue;
        }

        const candidate = structuredClone(agent);
        candidate.regexScripts = structuredClone(template.regexScripts);
        candidate.sourceTemplateId = candidate.sourceTemplateId || template.id;
        await saveAgent(candidate);
    }
}

function hasCyoaChoiceEmptyRowCleanup(agent) {
    return getAgentRegexScripts(agent).some(script =>
        script.id === CYOA_CHOICES_EMPTY_ROW_CLEANUP_SCRIPT_ID
        || String(script.scriptName ?? '').trim().toLowerCase() === 'remove empty choice rows',
    );
}

function shouldMigrateCyoaChoiceRegexCleanup(agent, template) {
    if (!template || shouldSkipBundledTemplateMigrations(agent)) {
        return false;
    }

    if (String(template?.id ?? '').trim() !== CYOA_CHOICES_TEMPLATE_ID) {
        return false;
    }

    if (String(agent?.name ?? '').trim() !== String(template?.name ?? '').trim()) {
        return false;
    }

    if (String(agent?.prompt ?? '').trim() !== String(template?.prompt ?? '').trim()) {
        return false;
    }

    return !hasCyoaChoiceEmptyRowCleanup(agent);
}

async function migrateCyoaChoiceRegexCleanupToSavedAgents(context) {
    let migratedCount = 0;

    for (const agent of getAgents()) {
        const template = findTemplateForAgentSnapshot(agent, context.templates);
        if (!shouldMigrateCyoaChoiceRegexCleanup(agent, template)) {
            continue;
        }

        const candidate = structuredClone(agent);
        candidate.regexScripts = structuredClone(template.regexScripts);
        candidate.sourceTemplateId = candidate.sourceTemplateId || template.id;
        await saveAgent(candidate);
        migratedCount++;
    }

    return migratedCount;
}

async function migrateBundledTemplateMetadataToSavedAgents(context) {
    let migratedCount = 0;

    for (const agent of getAgents()) {
        if (shouldSkipBundledTemplateMigrations(agent)) {
            continue;
        }

        const template = findTemplateForAgentSnapshot(agent, context.templates);
        if (!template) {
            continue;
        }

        const desiredTemplate = mergeTemplateDefaults(template, context);
        const desiredAuthor = typeof desiredTemplate.author === 'string' ? desiredTemplate.author : '';
        const currentAuthor = typeof agent.author === 'string' ? agent.author : '';

        if (currentAuthor === desiredAuthor) {
            continue;
        }

        const candidate = structuredClone(agent);
        candidate.author = desiredAuthor;
        candidate.sourceTemplateId = candidate.sourceTemplateId || template.id;
        await saveAgent(candidate);
        migratedCount++;
    }

    return migratedCount;
}

function shouldMigrateBundledTrackerPromptPass(agent, template, context) {
    if (!template || !shouldUseTrackerPromptPassDefaults(template)) {
        return false;
    }

    if (shouldSkipBundledTemplateMigrations(agent)) {
        return false;
    }

    if (String(agent?.name ?? '').trim() !== String(template?.name ?? '').trim()) {
        return false;
    }

    if (String(agent?.prompt ?? '').trim() !== String(template?.prompt ?? '').trim()) {
        return false;
    }

    const mergedDefaults = mergeTemplateDefaults(template, context);
    const desiredPhase = mergedDefaults.phase ?? 'pre';
    const desiredRole = mergedDefaults.injection?.role ?? 1;
    const desiredPromptTransformEnabled = Boolean(mergedDefaults.postProcess?.promptTransformEnabled);
    const desiredPromptTransformMode = mergedDefaults.postProcess?.promptTransformMode === 'append' ? 'append' : 'rewrite';
    return String(agent?.phase ?? '') !== desiredPhase
        || Number(agent?.injection?.role ?? 0) !== desiredRole
        || Boolean(agent?.postProcess?.promptTransformEnabled) !== desiredPromptTransformEnabled
        || (agent?.postProcess?.promptTransformMode ?? 'rewrite') !== desiredPromptTransformMode;
}

async function migrateBundledTrackerPromptPassesToSavedAgents(context) {
    let migratedCount = 0;

    for (const agent of getAgents()) {
        const template = findTemplateForAgentSnapshot(agent, context.templates);
        if (!shouldMigrateBundledTrackerPromptPass(agent, template, context)) {
            continue;
        }

        const mergedTemplate = mergeTemplateDefaults(template, context);
        const candidate = structuredClone(agent);
        candidate.phase = String(mergedTemplate.phase ?? 'pre');
        candidate.injection = {
            ...(candidate.injection || {}),
            role: Number(mergedTemplate.injection?.role ?? 1),
        };
        candidate.sourceTemplateId = candidate.sourceTemplateId || template.id;
        candidate.postProcess = {
            ...(candidate.postProcess || {}),
            promptTransformEnabled: Boolean(mergedTemplate.postProcess?.promptTransformEnabled),
            promptTransformShowNotifications: Object.hasOwn(mergedTemplate.postProcess ?? {}, 'promptTransformShowNotifications')
                ? Boolean(mergedTemplate.postProcess?.promptTransformShowNotifications)
                : true,
            promptTransformMode: mergedTemplate.postProcess?.promptTransformMode === 'append' ? 'append' : 'rewrite',
            promptTransformMaxTokens: Number(mergedTemplate.postProcess?.promptTransformMaxTokens) || DEFAULT_AGENT_MAX_TOKENS,
        };
        await saveAgent(candidate);
        migratedCount++;
    }

    return migratedCount;
}

function shouldMigrateBundledRegexPostDefaults(agent, template, context) {
    if (!template) {
        return false;
    }

    if (shouldSkipBundledTemplateMigrations(agent)) {
        return false;
    }

    const desiredTemplate = mergeTemplateDefaults(template, context);
    if (!isBundledRegexPostDefaultTemplate(desiredTemplate, desiredTemplate.regexScripts)) {
        return false;
    }

    if (String(agent?.name ?? '').trim() !== String(template?.name ?? '').trim()) {
        return false;
    }

    if (String(agent?.prompt ?? '').trim() !== String(template?.prompt ?? '').trim()) {
        return false;
    }

    if (String(agent?.phase ?? '') !== String(desiredTemplate?.phase ?? 'post')) {
        return true;
    }

    if (!desiredTemplate?.postProcess?.promptTransformEnabled) {
        return false;
    }

    if (!agent?.postProcess?.promptTransformEnabled) {
        return true;
    }

    return getPromptTransformMode(agent) !== getPromptTransformMode(desiredTemplate);
}

function shouldMigrateBundledPromptTransformImpersonate(agent, template, context) {
    if (!template) {
        return false;
    }

    if (shouldSkipBundledTemplateMigrations(agent)) {
        return false;
    }

    const templateId = String(template?.id ?? '').trim();
    if (!BUNDLED_PROMPT_TRANSFORM_IMPERSONATE_TEMPLATE_IDS.has(templateId)) {
        return false;
    }

    if (String(agent?.name ?? '').trim() !== String(template?.name ?? '').trim()) {
        return false;
    }

    if (String(agent?.prompt ?? '').trim() !== String(template?.prompt ?? '').trim()) {
        return false;
    }

    const desiredTemplate = mergeTemplateDefaults(template, context);
    const desiredRunOnImpersonate = Boolean(desiredTemplate?.conditions?.runOnImpersonate);
    return Boolean(agent?.conditions?.runOnImpersonate) !== desiredRunOnImpersonate;
}

async function migrateBundledPromptTransformImpersonateToSavedAgents(context) {
    let migratedCount = 0;

    for (const agent of getAgents()) {
        const template = findTemplateForAgentSnapshot(agent, context.templates);
        if (!shouldMigrateBundledPromptTransformImpersonate(agent, template, context)) {
            continue;
        }

        const desiredTemplate = mergeTemplateDefaults(template, context);
        const candidate = structuredClone(agent);
        candidate.conditions = {
            ...(candidate.conditions || {}),
            runOnImpersonate: Boolean(desiredTemplate?.conditions?.runOnImpersonate),
        };
        await saveAgent(candidate);
        migratedCount++;
    }

    return migratedCount;
}

async function migrateBundledRegexPostDefaultsToSavedAgents(context) {
    let migratedCount = 0;

    for (const agent of getAgents()) {
        const template = findTemplateForAgentSnapshot(agent, context.templates);
        if (!shouldMigrateBundledRegexPostDefaults(agent, template, context)) {
            continue;
        }

        const desiredTemplate = mergeTemplateDefaults(template, context);
        const candidate = structuredClone(agent);
        candidate.phase = String(desiredTemplate.phase ?? 'post');
        candidate.sourceTemplateId = candidate.sourceTemplateId || template.id;

        if (desiredTemplate?.postProcess?.promptTransformEnabled) {
            candidate.postProcess = {
                ...(candidate.postProcess || {}),
                promptTransformEnabled: true,
                promptTransformShowNotifications: Object.hasOwn(desiredTemplate.postProcess ?? {}, 'promptTransformShowNotifications')
                    ? Boolean(desiredTemplate.postProcess.promptTransformShowNotifications)
                    : true,
                promptTransformMode: getPromptTransformMode(desiredTemplate),
                promptTransformMaxTokens: Number(desiredTemplate.postProcess?.promptTransformMaxTokens) || DEFAULT_AGENT_MAX_TOKENS,
            };
        }

        await saveAgent(candidate);
        migratedCount++;
    }

    return migratedCount;
}

async function migrateLegacyPromptTransformMaxTokens() {
    let migratedCount = 0;

    for (const agent of getAgents()) {
        if (shouldSkipBundledTemplateMigrations(agent)) {
            continue;
        }

        const currentValue = Number(agent?.postProcess?.promptTransformMaxTokens);
        if (currentValue !== LEGACY_AGENT_MAX_TOKENS) {
            continue;
        }

        const candidate = structuredClone(agent);
        candidate.postProcess = {
            ...(candidate.postProcess || {}),
            promptTransformMaxTokens: DEFAULT_AGENT_MAX_TOKENS,
        };
        await saveAgent(candidate);
        migratedCount++;
    }

    return migratedCount;
}

async function removeRedundantBundledAgentDuplicates({ templates }) {
    const redundantIds = getRedundantBundledAgentDuplicateIds(getAgents(), templates);

    for (const agentId of redundantIds) {
        await deleteAgent(agentId);
    }

    return redundantIds.length;
}

async function refreshBundledAgentsFromLatestTemplates({ templates }) {
    const { updates, redundantIds } = getBundledAgentLatestTemplatePlan(getAgents(), templates);

    for (const agentId of redundantIds) {
        await deleteAgent(agentId);
    }

    for (const update of updates) {
        await saveAgent(update.agent);
    }

    return {
        updatedCount: updates.length,
        removedCount: redundantIds.length,
    };
}

async function purgeRemovedBundledAgents() {
    let removedCount = 0;

    for (const agent of [...getAgents()]) {
        if (!isRemovedBundledAgent(agent)) {
            continue;
        }

        await deleteAgent(agent.id);
        removedCount++;
    }

    return removedCount;
}

/**
 * Runs every step in order. `onStepDone(step, count)` runs after each step that succeeds and reports
 * (all steps below except the regex copy step), with the number of agents the step changed (0 when none).
 * Each step runs in its own try/catch so one failure does not block later steps; failed version-gated
 * steps leave their markers unwritten for a future retry, and the call rejects with an `AggregateError`
 * containing every step error once all steps finish.
 * The steps: `latestTemplateUpdates`, `latestTemplateDuplicates`, `cyoaChoiceRegex`, `templateCredits`,
 * `trackerPromptPass`, `regexPostDefaults`, `pathfinderTools` (only with the Pathfinder submodule on),
 * `promptTransformImpersonate`, `promptTransformTokens`, `removedBundledAgents`, `redundantDuplicates`,
 * `trackerAutoLoop` and `levelUpLinks`.
 * @param {BundledAgentSyncContext} context
 * @param {(step: string, count: number) => void} onStepDone
 */
export async function syncBundledAgents(context, onStepDone) {
    const errors = [];
    const runStep = async (stepFn, report) => {
        try {
            const result = await stepFn();
            report?.(result);
        } catch (error) {
            errors.push(error);
        }
    };

    await runStep(
        () => refreshBundledAgentsFromLatestTemplates(context),
        (latestTemplates) => {
            onStepDone('latestTemplateUpdates', latestTemplates.updatedCount);
            onStepDone('latestTemplateDuplicates', latestTemplates.removedCount);
        },
    );

    await runStep(() => migrateBundledRegexScriptsToSavedAgents(context));
    await runStep(() => migrateCyoaChoiceRegexCleanupToSavedAgents(context), count => onStepDone('cyoaChoiceRegex', count));
    await runStep(() => migrateBundledTemplateMetadataToSavedAgents(context), count => onStepDone('templateCredits', count));
    await runStep(() => migrateBundledTrackerPromptPassesToSavedAgents(context), count => onStepDone('trackerPromptPass', count));
    await runStep(() => migrateBundledRegexPostDefaultsToSavedAgents(context), count => onStepDone('regexPostDefaults', count));

    if (isPathfinderSubmoduleEnabled()) {
        await runStep(() => migratePathfinderAgentTools(context), count => onStepDone('pathfinderTools', count));
    }

    await runStep(() => migrateBundledPromptTransformImpersonateToSavedAgents(context), count => onStepDone('promptTransformImpersonate', count));
    await runStep(() => migrateLegacyPromptTransformMaxTokens(), count => onStepDone('promptTransformTokens', count));
    await runStep(() => purgeRemovedBundledAgents(), count => onStepDone('removedBundledAgents', count));
    await runStep(() => removeRedundantBundledAgentDuplicates(context), count => onStepDone('redundantDuplicates', count));
    await runStep(() => migrateTrackerCompanionsToAutoLoop(context), count => onStepDone('trackerAutoLoop', count));
    await runStep(() => migrateLevelUpStatsContextLinks(context), count => onStepDone('levelUpLinks', count));

    if (errors.length > 0) {
        throw new AggregateError(errors, `Bundled agent sync failed in ${errors.length} step(s)`);
    }
}
