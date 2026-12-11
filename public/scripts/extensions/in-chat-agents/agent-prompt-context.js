import { collectRecentCompanionResultEntries, getCompanionReferenceIds } from './companion/companion-shared.js';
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
const COMMENT_OPEN = /\{\{\s*\/\/(?!\/)/;
const SCOPED_COMMENT_CLOSE = /\{\{\s*\/\/\/\s*\}\}/;
const MACRO_DELIMITER = /\{\{|\}\}/g;
const TRIM_MACRO = /(?:\r?\n)*\{\{\s*trim\s*\}\}(?:\r?\n)*/gi;
const GROUP_CARD_FIELDS = [['description', 'Description'], ['personality', 'Personality'], ['scenario', 'Scenario']];
const RECENT_CHAT_INTRO = 'Recent chat before this response, oldest first. Read-only context: do not rewrite, repeat, or return it.';

function trimmed(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * Replaces {{char}} and {{user}} with a plain regex. Other macros stay as written. The macro engine
 * (`experimental_macro_engine`, on by default) does not evaluate a value that a macro returns. The
 * legacy engine runs post-env macros over the whole prompt, so with it off an inserted `{{...}}`
 * can still run once more.
 */
function fillNames(value, charName, userName) {
    let filled = value;
    if (charName) filled = filled.replace(CHAR_MACRO, () => charName);
    if (userName) filled = filled.replace(USER_MACRO, () => userName);
    return filled;
}

/**
 * Turns `</` followed by a tag-name character into `<\/`, so no inserted value can close a tag
 * of the template that wraps it and carry its own instructions out of that tag.
 */
function keepInsideBlock(value) {
    return value.replace(/<\/(?=[\w:])/g, '<\\/');
}

function attributeValue(value) {
    return keepInsideBlock(String(value ?? '').replace(/"/g, '\'').replace(/\s+/g, ' ').trim());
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

    const body = keepInsideBlock(lines.join('\n\n'));
    return `${RECENT_CHAT_INTRO}\n<recent_chat>\n${body}\n</recent_chat>`;
}

function buildGroupCards({ groupMembers, userName }) {
    if (!Array.isArray(groupMembers)) return '';

    return groupMembers
        .map(member => {
            const name = trimmed(member?.name);
            if (!name) return '';

            const sections = GROUP_CARD_FIELDS
                .map(([key, label]) => [label, fillNames(trimmed(member[key]), name, userName)])
                .filter(([, value]) => value)
                .map(([label, value]) => `${label}:\n${value}`);
            const body = keepInsideBlock(sections.join('\n\n'));
            return `<character name="${attributeValue(name)}"${member.muted ? ' muted="true"' : ''}>\n${body}\n</character>`;
        })
        .filter(Boolean)
        .join('\n\n');
}

function buildActiveLore({ activatedLore, charName, userName }) {
    if (!Array.isArray(activatedLore)) return '';

    return activatedLore
        .map(entry => fillNames(trimmed(entry), charName, userName))
        .filter(Boolean)
        .map(keepInsideBlock)
        .join('\n\n');
}

function trackerBlock(agent, chatMetadata) {
    const key = getTrackerMetadataKey(agent);
    const value = key ? trimmed(chatMetadata?.[key]) : '';
    if (!value) return '';

    const name = attributeValue(agent.name) || key;
    return `<tracker name="${name}">\n${keepInsideBlock(value)}\n</tracker>`;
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

/**
 * Removes `{{// ...}}` comments, including ones that span lines or hold other macros, and the
 * scoped form `{{//}}...{{///}}`. A comment that never closes stays as written.
 */
function stripComments(text) {
    let result = '';
    let rest = text;

    for (;;) {
        const open = COMMENT_OPEN.exec(rest);
        if (!open) return result + rest;

        const bodyStart = open.index + open[0].length;
        const scoped = /^\}\}/.exec(rest.slice(bodyStart));
        const end = scoped ? scopedCommentEnd(rest, bodyStart + scoped[0].length) : commentEnd(rest, bodyStart);
        result += rest.slice(0, open.index);
        if (end < 0) return result + rest.slice(open.index);
        rest = rest.slice(end);
    }
}

function scopedCommentEnd(text, from) {
    const close = SCOPED_COMMENT_CLOSE.exec(text.slice(from));
    return close ? from + close.index + close[0].length : from;
}

function commentEnd(text, from) {
    let depth = 1;
    MACRO_DELIMITER.lastIndex = from;
    for (let match = MACRO_DELIMITER.exec(text); match; match = MACRO_DELIMITER.exec(text)) {
        depth += match[0] === '{{' ? 1 : -1;
        if (depth === 0) return MACRO_DELIMITER.lastIndex;
    }
    return -1;
}

/** The author notes of a preset prompt are not rules, so they are removed before the prompt is shown. */
function stripPresetNotes(content) {
    return stripComments(content).replace(TRIM_MACRO, '').trim();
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
            const content = fillNames(stripPresetNotes(trimmed(prompt.content)), charName, userName);
            const name = attributeValue(prompt.name) || attributeValue(prompt.identifier);
            return content ? `<prompt name="${name}">\n${keepInsideBlock(content)}\n</prompt>` : '';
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

    const newest = agents
        .filter(agent => agent?.enabled !== false && getCompanionReferenceIds(agent).includes(CONTINUITY_COMPANION_TEMPLATE_ID))
        .flatMap(companion => collectRecentCompanionResultEntries(chat, readCompanionResults, companion.id, { beforeMessageIndex: windowEnd(chat, endIndex) }))
        .reduce((best, entry) => (!best || entry.messageIndex > best.messageIndex ? entry : best), null);

    return keepInsideBlock(trimmed(newest?.content));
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
        'active-authors-note': () => keepInsideBlock(fillNames(trimmed(input.authorsNote), charName, userName)),
        'tracker-state': () => buildTrackerState(input),
        'secrets-tracker': () => buildTrackerState(input, { secretsOnly: true }),
        'preset-prompts': () => buildPresetPrompts(input),
        'continuity-notes': () => buildContinuityNotes(input),
        lengthTarget: setting('lengthTarget', DEFAULT_LENGTH_TARGET),
        targetLanguage: setting('targetLanguage', DEFAULT_TARGET_LANGUAGE),
    };
}
