/**
 * Bridge between the Character Expressions extension and the In-Chat Agents system.
 *
 * SillyBunny divergence: this module lets expression classification run as a companion
 * agent instead of blocking the main generation pipeline with a synchronous classifier.
 *
 * The expressions agent is a bundled companion template (`tpl-expressions-agent`).
 * After each assistant reply the companion classifies the emotional tone and stores the
 * result in `message.extra.inChatAgentCompanionResults`. The expressions extension reads
 * that result here and falls back to the configured fallback expression when the agent
 * is unavailable or has not finished yet.
 */

import { getContext, extension_settings } from '../../extensions.js';
import { system_message_types } from '../../../script.js';
import { t } from '../../i18n.js';
import { normalizeAgentExpressionLabel } from './expressions-agent-utils.js';

const EXPRESSIONS_AGENT_TEMPLATE_ID = 'tpl-expressions-agent';
const QIG_EXTENSION_NAME = 'quick-image-gen';
const CHARACTER_CARD_PROMPT_LIMIT = 2400;
const CHARACTER_CARD_FIELD_LIMITS = {
    description: 1400,
    creatorNotes: 650,
    personality: 450,
    scenario: 450,
    charDepthPrompt: 350,
};
const EXPRESSION_SPRITE_FRAMING = {
    bust: 'bust',
    fullBody: 'full_body',
};
const DEFAULT_EXPRESSION_SPRITE_FRAMING = EXPRESSION_SPRITE_FRAMING.bust;
export const LEGACY_DEFAULT_EXPRESSION_SPRITE_PROMPT = [
    'Create one image in a matching character expression sprite set for {{characterName}}.',
    'Expression to show: {{expression}}.',
    'Use these character card details as the source of truth for the character\'s actual appearance:',
    '{{characterCard}}',
    '{{framingInstructions}}',
    'Preserve the same character identity, species, body, hair, eyes, clothing, accessories, colors, and style described in the card.',
    'Consistency rules: same front-facing angle, same crop, same scale, same head and body position, same outfit, same hairstyle, same accessories, plain white or transparent background.',
    'Only the facial expression should change. Keep pose, camera, composition, and silhouette stable across all generated expressions.',
    'Clean isolated character sprite, emotional face, production-ready expression sheet tile.',
].join('\n');
export const DEFAULT_EXPRESSION_SPRITE_PROMPT = [
    '{{generationInstructions}}',
    '{{sheetInstructions}}',
    'Use these character card details as the source of truth for the character\'s actual appearance:',
    '{{characterCard}}',
    '{{framingInstructions}}',
    'Preserve the same character identity, species, body, hair, eyes, clothing, accessories, colors, and style described in the card.',
    'Consistency rules: same front-facing angle, same crop, same scale, same head and body position, same outfit, same hairstyle, same accessories, true transparent background.',
    'If true alpha transparency is unavailable, use flat pure white only. Never draw a checkerboard or transparency grid.',
    'Only the facial expression should change. Keep pose, camera, composition, and silhouette stable across all generated expressions.',
    'Clean isolated character sprite, emotional face, production-ready expression sheet tile.',
].join('\n');

/**
 * Cached import handles for the companion subsystem. Populated lazily because the
 * in-chat-agents extension loads after expressions (loading_order 20 vs 6).
 * @type {{agentStore?: object, companionShared?: object, qigBridge?: object}}
 */
const moduleCache = {
    agentStore: null,
    companionShared: null,
    qigBridge: null,
};

/**
 * Lazily load the in-chat-agents store. Failure is non-fatal and returns null so the
 * expression extension degrades gracefully when the agent subsystem is disabled.
 * @returns {Promise<object|null>}
 */
async function getAgentStore() {
    if (moduleCache.agentStore) return moduleCache.agentStore;
    try {
        moduleCache.agentStore = await import('../in-chat-agents/agent-store.js');
        return moduleCache.agentStore;
    } catch (error) {
        console.debug('[Expressions Agent] agent-store not available:', error.message);
        return null;
    }
}

/**
 * Lazily load the companion shared constants module.
 * @returns {Promise<object|null>}
 */
async function getCompanionShared() {
    if (moduleCache.companionShared) return moduleCache.companionShared;
    try {
        moduleCache.companionShared = await import('../in-chat-agents/companion/companion-shared.js');
        return moduleCache.companionShared;
    } catch (error) {
        console.debug('[Expressions Agent] companion-shared not available:', error.message);
        return null;
    }
}

/**
 * Lazily load the expression sprite bridge. This avoids pulling in Quick Image Gen
 * until a sprite actually needs to be generated.
 * @returns {Promise<object|null>}
 */
async function getQigBridge() {
    if (moduleCache.qigBridge) return moduleCache.qigBridge;
    try {
        moduleCache.qigBridge = await import('./expression-sprite-bridge.js');
        return moduleCache.qigBridge;
    } catch (error) {
        console.debug('[Expressions Agent] expression-sprite-bridge not available:', error.message);
        return null;
    }
}

/**
 * Returns the last assistant-authored message in the current chat.
 * @param {object} context
 * @returns {object|null}
 */
function getLatestAssistantMessage(context) {
    if (!Array.isArray(context?.chat)) return null;
    for (let i = context.chat.length - 1; i >= 0; i--) {
        const mes = context.chat[i];
        if (!mes || mes.is_user || mes.is_system || mes.extra?.type === system_message_types.NARRATOR) {
            continue;
        }
        return mes;
    }
    return null;
}

function normalizePromptText(value) {
    return String(value || '')
        .replace(/\r/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function truncatePromptText(value, limit) {
    const text = normalizePromptText(value);
    if (!text || text.length <= limit) return text;
    return `${text.slice(0, limit).trim()}...`;
}

function normalizeLookupValue(value) {
    return String(value || '')
        .split(/[\\/]/)
        .pop()
        .replace(/\.[^/.]+$/, '')
        .trim()
        .toLowerCase();
}

function findCharacterIndex(context, characterName, characterAvatar) {
    const characters = Array.isArray(context?.characters) ? context.characters : [];
    const avatarKey = normalizeLookupValue(characterAvatar);
    const nameKey = String(characterName || '').trim().toLowerCase();

    if (avatarKey) {
        const avatarIndex = characters.findIndex(character => normalizeLookupValue(character?.avatar) === avatarKey);
        if (avatarIndex !== -1) return avatarIndex;
    }

    if (nameKey) {
        const nameIndex = characters.findIndex(character => String(character?.name || '').trim().toLowerCase() === nameKey);
        if (nameIndex !== -1) return nameIndex;
    }

    const activeIndex = Number(context?.characterId);
    if (Number.isInteger(activeIndex) && characters[activeIndex]) return activeIndex;

    return -1;
}

function getCharacterCardFieldsForSprite(context, characterIndex, character = {}) {
    if (typeof context?.getCharacterCardFields === 'function' && characterIndex !== -1) {
        try {
            const fields = context.getCharacterCardFields({ chid: characterIndex });
            if (fields && typeof fields === 'object') return fields;
        } catch (error) {
            console.warn('[Expressions Agent] Character card lookup failed:', error);
        }
    }

    return {
        description: character.description,
        personality: character.personality,
        scenario: character.scenario,
        creatorNotes: character.data?.creator_notes || character.creatorcomment,
        charDepthPrompt: character.data?.extensions?.depth_prompt?.prompt,
    };
}

function buildCharacterCardPrompt(fields = {}) {
    const parts = [
        ['Description', fields.description, CHARACTER_CARD_FIELD_LIMITS.description],
        ['Creator notes', fields.creatorNotes, CHARACTER_CARD_FIELD_LIMITS.creatorNotes],
        ['Personality', fields.personality, CHARACTER_CARD_FIELD_LIMITS.personality],
        ['Scenario', fields.scenario, CHARACTER_CARD_FIELD_LIMITS.scenario],
        ['Depth note', fields.charDepthPrompt, CHARACTER_CARD_FIELD_LIMITS.charDepthPrompt],
    ]
        .map(([label, value, limit]) => {
            const text = truncatePromptText(value, limit);
            return text ? `${label}: ${text}` : '';
        })
        .filter(Boolean)
        .join('\n');

    return truncatePromptText(parts, CHARACTER_CARD_PROMPT_LIMIT);
}

function getExpressionSpriteFraming() {
    const framing = extension_settings?.expressions?.agentSpriteFraming;
    return Object.values(EXPRESSION_SPRITE_FRAMING).includes(framing)
        ? framing
        : DEFAULT_EXPRESSION_SPRITE_FRAMING;
}

function getExpressionSpritePromptTemplate() {
    const prompt = String(extension_settings?.expressions?.agentSpritePrompt || '').trim();
    return prompt || DEFAULT_EXPRESSION_SPRITE_PROMPT;
}

function getExpressionSpritePromptContext(characterName, characterAvatar) {
    const context = getContext();
    const characters = Array.isArray(context?.characters) ? context.characters : [];
    const characterIndex = findCharacterIndex(context, characterName, characterAvatar);
    const character = characterIndex !== -1 ? characters[characterIndex] : null;
    const fields = getCharacterCardFieldsForSprite(context, characterIndex, character || {});

    return {
        characterName: character?.name || characterName || context.name2 || 'character',
        characterCard: buildCharacterCardPrompt(fields),
        framing: getExpressionSpriteFraming(),
        promptTemplate: getExpressionSpritePromptTemplate(),
    };
}

/**
 * Find the enabled expressions agent among active in-chat agents.
 * @returns {Promise<object|null>}
 */
async function getExpressionsAgent() {
    const agentStore = await getAgentStore();
    if (!agentStore) return null;

    const { getEnabledAgents, getAgentById } = agentStore;
    if (typeof getEnabledAgents !== 'function') return null;

    const enabledAgents = getEnabledAgents();
    if (!Array.isArray(enabledAgents)) return null;

    const companionShared = await getCompanionShared();
    const isExpressionsAgent = companionShared?.isExpressionsAgent
        ? companionShared.isExpressionsAgent.bind(companionShared)
        : (agent) => (agent?.sourceTemplateId || agent?.id) === EXPRESSIONS_AGENT_TEMPLATE_ID;

    let agent = enabledAgents.find(isExpressionsAgent);

    // If not found by template id, try a direct id lookup as a fallback.
    if (!agent && typeof getAgentById === 'function') {
        agent = getAgentById(EXPRESSIONS_AGENT_TEMPLATE_ID);
        if (agent && !isExpressionsAgent(agent)) agent = null;
    }

    return agent;
}

/**
 * Check whether the expressions agent is installed, enabled, and ready to use.
 * @returns {Promise<boolean>}
 */
export async function isExpressionsAgentAvailable() {
    const agent = await getExpressionsAgent();
    return Boolean(agent);
}

/**
 * Returns the Quick Image Gen LLM override Connection Manager profile id, if any.
 * @returns {string}
 */
function getQigLlmOverrideProfileId() {
    const qigSettings = extension_settings?.[QIG_EXTENSION_NAME];
    if (!qigSettings?.llmOverrideEnabled) return '';
    return String(qigSettings.llmOverrideProfileId || '').trim();
}

/**
 * Keep the Expressions Agent's connectionProfile in sync with the user's preference.
 * If sharing with QIG is enabled, the agent adopts QIG's LLM override profile. If not,
 * any previously-synced value is cleared so the agent falls back to its own setting.
 *
 * @returns {Promise<boolean>} True if the agent was found and updated.
 */
export async function syncExpressionsAgentProfile() {
    const agent = await getExpressionsAgent();
    if (!agent?.id) return false;

    const agentStore = await getAgentStore();
    if (!agentStore?.saveAgent) return false;

    const targetProfile = extension_settings.expressions.agentUseQigLlmProfile
        ? getQigLlmOverrideProfileId()
        : '';

    const currentProfile = String(agent.connectionProfile || '');
    if (currentProfile === targetProfile) return true;

    agent.connectionProfile = targetProfile;
    await agentStore.saveAgent(agent);
    console.debug('[Expressions Agent] Synced connection profile to:', targetProfile || '(none)');
    return true;
}

/**
 * Read the expression label the companion agent stored for the latest assistant reply.
 *
 * @param {object} [context] - Optional SillyBunny context. Defaults to getContext().
 * @param {string[]} [allowedExpressions] - Optional list of valid expression labels.
 * @returns {Promise<string|null>} The classified expression label, or null if not ready.
 */
export async function getAgentExpressionLabel(context, allowedExpressions) {
    const ctx = context || getContext();
    const message = getLatestAssistantMessage(ctx);
    if (!message?.extra?.inChatAgentCompanionResults) return null;

    const agent = await getExpressionsAgent();
    if (!agent?.id) return null;

    const result = message.extra.inChatAgentCompanionResults[agent.id];
    if (!result || result.status !== 'done' || typeof result.content !== 'string') {
        return null;
    }

    return normalizeAgentExpressionLabel(result.content, allowedExpressions);
}

/**
 * Trigger Quick Image Gen to create a sprite for the given expression. This is best-effort:
 * failures are logged but never block the expression update. The caller is responsible for
 * saving the returned URL into the character's sprite folder via the existing upload path.
 *
 * @param {string} expression - The expression label to generate a sprite for.
 * @param {string} [characterName] - Optional character name to include in the image prompt.
 * @param {string} [characterAvatar] - Optional avatar filename used to resolve the character card.
 * @param {(progress?: number) => void} [onProgress] - Hears how far the image is, from 0 to 1.
 * @returns {Promise<string|null>} A URL/data-URI for the generated image, or null on failure.
 */
export async function maybeGenerateExpressionSprite(expression, characterName = null, characterAvatar = null, onProgress = undefined) {
    if (!expression) return null;

    const qigBridge = await getQigBridge();
    if (!qigBridge?.generateExpressionSprite) {
        console.debug('[Expressions Agent] Quick Image Gen sprite generator is not available');
        return null;
    }

    const promptContext = getExpressionSpritePromptContext(characterName, characterAvatar);

    try {
        console.debug(`[Expressions Agent] Requesting sprite for ${expression} from QIG`);
        const imageUrl = await qigBridge.generateExpressionSprite(expression, promptContext, onProgress);
        return imageUrl || null;
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        console.error('[Expressions Agent] Failed to generate sprite:', error);
        return null;
    }
}

/**
 * Trigger Quick Image Gen to create a sprite sheet for multiple expressions.
 * @param {string[]} expressions - Expression labels to generate in sheet order.
 * @param {string} [characterName] - Optional character name to include in the image prompt.
 * @param {string} [characterAvatar] - Optional avatar filename used to resolve the character card.
 * @returns {Promise<{imageUrl: string, grid: {columns: number, rows: number}}|null>} Generated sheet image and grid metadata.
 */
export async function maybeGenerateExpressionSpriteSheet(expressions, characterName = null, characterAvatar = null) {
    const labels = Array.isArray(expressions) ? expressions.filter(Boolean) : [];
    if (labels.length === 0) return null;

    const qigBridge = await getQigBridge();
    if (!qigBridge?.generateExpressionSpriteSheet) {
        console.debug('[Expressions Agent] Quick Image Gen sprite sheet generator is not available');
        return null;
    }

    const promptContext = getExpressionSpritePromptContext(characterName, characterAvatar);

    try {
        console.debug(`[Expressions Agent] Requesting sprite sheet for ${labels.length} expressions from QIG`);
        const sheet = await qigBridge.generateExpressionSpriteSheet(labels, promptContext);
        return sheet?.imageUrl ? sheet : null;
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        console.error('[Expressions Agent] Failed to generate sprite sheet:', error);
        return null;
    }
}

/**
 * Stop the active Quick Image Gen sprite request, if one is running.
 * @returns {Promise<boolean>} True when a running request was asked to stop.
 */
export async function stopExpressionSpriteGeneration() {
    const qigBridge = await getQigBridge();
    if (qigBridge?.stopExpressionSpriteGeneration) {
        return !!qigBridge.stopExpressionSpriteGeneration();
    }
    return false;
}

/**
 * Shows one sprite in the making among the app's running work, until the task is over. The work of several sprites has a message of its own.
 * @template T
 * @param {string} expression - The expression label.
 * @param {object} options
 * @param {boolean} [options.isAsked] - The user asked for it. Nothing on the page shows that it goes on.
 * @param {() => void} options.stop
 * @param {(onProgress: (progress?: number) => void) => Promise<T>} task
 * @returns {Promise<T>}
 */
export async function withSpriteWork(expression, { isAsked = false, stop }, task) {
    /** @type {import('../../sillybunny-running-work.js').Work|null} */
    let work = {
        title: t`Sprite generation`,
        text: t`Generating a sprite for ${expression}…`,
        from: { extension: 'expressions' },
        controls: [{ id: 'stop', name: t`Stop`, run: stop }],
        hasRing: isAsked,
    };
    const sync = () => void import('../../sillybunny-running-work.js').then(({ syncWork }) => syncWork('expression-sprite', work)).catch(error => console.warn('Running work did not load:', error));
    sync();
    try {
        return await task((progress) => {
            if (!work) return;
            work = { ...work, progress };
            sync();
        });
    } finally {
        work = null;
        sync();
    }
}
