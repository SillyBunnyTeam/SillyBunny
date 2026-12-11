import { getCompanionReferenceIds, isEmptyOutputSentinel } from './companion/companion-shared.js';
import { getTrackerMetadataKey } from './tracker-state.js';

export const DEFAULT_LENGTH_TARGET = 'About 300 to 450 words';
export const DEFAULT_TARGET_LANGUAGE = 'English';
export const LENGTH_TRIMMER_TEMPLATE_ID = 'tpl-length-trimmer';
export const TRANSLATOR_TEMPLATE_ID = 'tpl-translator';

const CONTINUITY_COMPANION_TEMPLATE_ID = 'tpl-continuity-companion';
const SECRETS_TRACKER_TEMPLATE_ID = 'tpl-secrets-tracker';
const SECRETS_TRACKER_METADATA_KEY = 'agent_secret_data';
// Chat Completion keeps one prompt order for all characters under this id.
const GLOBAL_PROMPT_ORDER_ID = '100001';
const CHAR_MACRO = /\{\{\s*char\s*\}\}/gi;
const USER_MACRO = /\{\{\s*user\s*\}\}/gi;
const GROUP_CARD_FIELDS = [['description', 'Description'], ['personality', 'Personality'], ['scenario', 'Scenario']];
const RECENT_CHAT_INTRO = 'Recent chat before this response, oldest first. Read-only context: do not rewrite, repeat, or return it.';

function trimmed(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * Replaces {{char}} and {{user}} with a plain regex. Other macros stay as written, so a value that
 * is inserted through a macro is never evaluated a second time by the legacy macro engine.
 */
function fillNames(value, charName, userName) {
    let filled = value;
    if (charName) filled = filled.replace(CHAR_MACRO, () => charName);
    if (userName) filled = filled.replace(USER_MACRO, () => userName);
    return filled;
}

/**
 * Turns `</tag>` into `<\/tag>` for the given tags, so text inside a block cannot close that
 * block early and carry its own instructions out of it.
 */
function keepInsideBlock(value, ...tags) {
    return value.replace(new RegExp(`</(?=(?:${tags.join('|')})(?![\\w-]))`, 'gi'), '<\\/');
}

function attributeValue(value) {
    return String(value ?? '').replace(/"/g, '\'').replace(/\s+/g, ' ').trim();
}

function windowEnd(chat, endIndex) {
    return Number.isInteger(endIndex) ? Math.min(Math.max(endIndex, 0), chat.length) : chat.length;
}

/**
 * The last `count` visible, non-empty messages before `endIndex`, as a block that tells the model
 * to read it and not to return it. Empty when there is nothing to show.
 * @param {object[]|null|undefined} chat
 * @param {number|undefined} endIndex Index of the target message, or the chat length for the whole chat.
 * @param {number} count
 * @returns {string}
 */
export function formatRecentChat(chat, endIndex, count) {
    const limit = Math.trunc(Number(count));
    if (!Array.isArray(chat) || !(limit > 0)) return '';

    const lines = [];
    for (let index = windowEnd(chat, endIndex) - 1; index >= 0 && lines.length < limit; index--) {
        const message = chat[index];
        const text = typeof message?.mes === 'string' ? message.mes.trim() : '';
        if (!text || message.is_system) continue;

        const name = trimmed(message.name) || (message.is_user ? 'User' : 'Assistant');
        lines.unshift(`${name}: ${text}`);
    }
    if (lines.length === 0) return '';

    const body = keepInsideBlock(lines.join('\n\n'), 'recent_chat', 'assistant_response');
    return `${RECENT_CHAT_INTRO}\n<recent_chat>\n${body}\n</recent_chat>`;
}

function buildGroupCards({ groupMembers, userName }) {
    if (!Array.isArray(groupMembers)) return '';

    return groupMembers
        .map(member => {
            const name = attributeValue(member?.name);
            if (!name) return '';

            const sections = GROUP_CARD_FIELDS
                .map(([key, label]) => [label, fillNames(trimmed(member[key]), name, userName)])
                .filter(([, value]) => value)
                .map(([label, value]) => `${label}:\n${value}`);
            const body = keepInsideBlock(sections.join('\n\n'), 'character');
            return `<character name="${name}"${member.muted ? ' muted="true"' : ''}>\n${body}\n</character>`;
        })
        .filter(Boolean)
        .join('\n\n');
}

function buildActiveLore({ activatedLore, charName, userName }) {
    if (!Array.isArray(activatedLore)) return '';

    return activatedLore
        .map(entry => fillNames(trimmed(entry), charName, userName))
        .filter(Boolean)
        .join('\n\n');
}

function trackerBlock(agent, chatMetadata) {
    const key = getTrackerMetadataKey(agent);
    const value = key ? trimmed(chatMetadata?.[key]) : '';
    if (!value) return '';

    const name = attributeValue(agent.name) || key;
    return `<tracker name="${name}">\n${keepInsideBlock(value, 'tracker')}\n</tracker>`;
}

function isExtractTracker(agent) {
    return Boolean(agent?.postProcess?.enabled) && agent.postProcess.type === 'extract';
}

function isSecretsTracker(agent) {
    return getCompanionReferenceIds(agent).includes(SECRETS_TRACKER_TEMPLATE_ID)
        || getTrackerMetadataKey(agent) === SECRETS_TRACKER_METADATA_KEY;
}

function buildTrackerState({ agents, chatMetadata }, { secretsOnly = false } = {}) {
    if (!Array.isArray(agents)) return '';

    return agents
        .filter(agent => isExtractTracker(agent) && (!secretsOnly || isSecretsTracker(agent)))
        .map(agent => trackerBlock(agent, chatMetadata))
        .filter(Boolean)
        .join('\n\n');
}

function buildPresetPrompts({ chatCompletionSettings, generationType, charName, userName }) {
    const prompts = chatCompletionSettings?.prompts;
    const orders = chatCompletionSettings?.prompt_order;
    if (!Array.isArray(prompts) || !Array.isArray(orders)) return '';

    const order = orders.find(entry => String(entry?.character_id) === GLOBAL_PROMPT_ORDER_ID)?.order;
    if (!Array.isArray(order)) return '';

    return order
        .filter(item => item?.enabled === true)
        .map(item => prompts.find(prompt => prompt?.identifier === item.identifier))
        .filter(prompt => prompt && !prompt.marker && allowsGenerationType(prompt, generationType))
        .map(prompt => {
            const content = fillNames(trimmed(prompt.content), charName, userName);
            const name = attributeValue(prompt.name) || attributeValue(prompt.identifier);
            return content ? `<prompt name="${name}">\n${keepInsideBlock(content, 'prompt')}\n</prompt>` : '';
        })
        .filter(Boolean)
        .join('\n\n');
}

function allowsGenerationType(prompt, generationType) {
    const triggers = prompt.injection_trigger;
    return !Array.isArray(triggers) || triggers.length === 0 || triggers.includes(generationType);
}

function buildContinuityNotes({ agents, chat, endIndex, readCompanionResults }) {
    if (!Array.isArray(agents) || !Array.isArray(chat) || typeof readCompanionResults !== 'function') return '';

    const companions = agents.filter(agent => agent?.enabled !== false
        && getCompanionReferenceIds(agent).includes(CONTINUITY_COMPANION_TEMPLATE_ID));
    if (companions.length === 0) return '';

    for (let index = windowEnd(chat, endIndex) - 1; index >= 0; index--) {
        const results = readCompanionResults(chat[index]);
        if (!results || typeof results !== 'object') continue;

        for (const companion of companions) {
            const note = Object.hasOwn(results, companion.id) ? results[companion.id] : null;
            const content = trimmed(note?.content);
            if (note?.status === 'done' && content && !isEmptyOutputSentinel(content)) return content;
        }
    }

    return '';
}

/**
 * The macros that give an agent prompt the context of the reply it works on. Each value is a
 * zero-argument function that returns text, and returns '' when its source is missing, so a macro
 * that has nothing to say disappears instead of staying in the prompt as raw `{{...}}`.
 * @param {object} [sources]
 * @param {object} [sources.agent] The agent whose prompt is expanded.
 * @param {object[]} [sources.agents] Enabled agents that may run.
 * @param {object} [sources.chatMetadata]
 * @param {object[]} [sources.chat]
 * @param {number} [sources.endIndex] Index of the target message in `chat`; earlier messages only.
 * @param {(message: object) => object|undefined} [sources.readCompanionResults]
 * @param {{ name: string, muted?: boolean, description?: string, personality?: string, scenario?: string }[]} [sources.groupMembers]
 * @param {string[]} [sources.activatedLore] Entry texts the main generation activated.
 * @param {string} [sources.authorsNote]
 * @param {{ prompts?: object[], prompt_order?: object[] }|null} [sources.chatCompletionSettings]
 * @param {string} [sources.generationType]
 * @param {string} [sources.userName]
 * @param {string} [sources.charName]
 * @returns {Record<string, () => string>}
 */
export function buildAgentContextMacros(sources = {}) {
    const input = sources ?? {};
    const { charName, userName } = input;
    const setting = (key, fallback) => () => trimmed(input.agent?.settings?.[key]) || fallback;

    return {
        'group-cards': () => buildGroupCards(input),
        'active-lore': () => buildActiveLore(input),
        'active-authors-note': () => fillNames(trimmed(input.authorsNote), charName, userName),
        'tracker-state': () => buildTrackerState(input),
        'secrets-tracker': () => buildTrackerState(input, { secretsOnly: true }),
        'preset-prompts': () => buildPresetPrompts(input),
        'continuity-notes': () => buildContinuityNotes(input),
        lengthTarget: setting('lengthTarget', DEFAULT_LENGTH_TARGET),
        targetLanguage: setting('targetLanguage', DEFAULT_TARGET_LANGUAGE),
    };
}
