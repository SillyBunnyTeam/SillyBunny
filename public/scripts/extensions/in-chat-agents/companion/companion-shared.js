/**
 * Shared companion constants and helpers.
 *
 * This module has ZERO imports and no side effects on import: it is the single
 * source of truth for the template IDs, value sets and small helpers that
 * the companion runner, UI, panel and dashboard all need. Keeping it dependency
 * free means every consumer (and every test) can import it as the real module
 * without dragging in script.js or other heavy runtime singletons.
 */

export const CHATROOM_TEMPLATE_ID = 'tpl-chatroom-companion';
export const DIRECTORS_COMMENTARY_TEMPLATE_ID = 'tpl-directors-commentary-companion';
export const PLOT_COMPASS_TEMPLATE_ID = 'tpl-plot-compass-companion';
const CHAT_ONLY_TEMPLATE_ID = 'tpl-chat-only-companion';
const MESSAGE_INBOX_TEMPLATE_ID = 'tpl-message-inbox-companion';
export const MEMORY_SHARD_TEMPLATE_ID = 'tpl-memory-shard-companion';
export const EXPRESSIONS_AGENT_TEMPLATE_ID = 'tpl-expressions-agent';
export const COMPANION_RESULTS_EXTRA_KEY = 'inChatAgentCompanionResults';

const ESCAPED_MACRO_OPEN_RE = /\\\{\\\{/g;
const ESCAPED_MACRO_CLOSE_RE = /\\\}\\\}/g;
const ENTITY_OPEN_BRACE_RE = /&(?:#123|#x7b|lcub);/gi;
const ENTITY_CLOSE_BRACE_RE = /&(?:#125|#x7d|rcub);/gi;

export const CHATROOM_CUSTOM_STYLE_VALUE = 'custom';
export const CHATROOM_STYLE_VALUES = new Set([
    'mixed',
    'in-world',
    'discord/twitch',
    'twitter/x',
    'reddit',
    'ao3/wattpad',
    'newsroom',
    'thread-board/4chan',
    'infomercial',
    CHATROOM_CUSTOM_STYLE_VALUE,
]);

export const CHATROOM_REPLY_MAX_CHARS = 2000;

const CHATROOM_CUSTOM_STYLES_MAX_CHARS = 6000;
const CHATROOM_CUSTOM_STYLE_NAME_MAX_CHARS = 80;
const CHATROOM_CUSTOM_STYLE_PROMPT_MAX_CHARS = 2000;
const CHATROOM_EXTRA_CHARACTER_LIMIT = 12;
const CHATROOM_EXTRA_CHARACTER_AVATAR_MAX_CHARS = 256;
export const DIRECTOR_COMMENTARY_CUSTOM_VOICE_VALUE = 'custom';
const DIRECTOR_COMMENTARY_CUSTOM_VOICES_MAX_CHARS = 6000;
const DIRECTOR_COMMENTARY_CUSTOM_VOICE_NAME_MAX_CHARS = 80;
const DIRECTOR_COMMENTARY_CUSTOM_VOICE_PROMPT_MAX_CHARS = 2000;
const DIRECTOR_COMMENTARY_VOICE_VALUES = new Set([
    'active',
    'conspiratorial-absurdity',
    'bureaucratic-irony',
    'cosmic-playbook',
    'beige-undercurrents',
    'gossipy-voyeurism',
    'cruel-realism',
    'solemn-witness',
    'grand-satirical-stage',
    'randomised',
    DIRECTOR_COMMENTARY_CUSTOM_VOICE_VALUE,
]);

export function normalizeChatroomStyle(value = '') {
    const normalized = String(value ?? '').trim().toLowerCase();
    return CHATROOM_STYLE_VALUES.has(normalized) ? normalized : 'mixed';
}

function normalizeChatroomCustomStyles(value = '') {
    return String(value ?? '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, CHATROOM_CUSTOM_STYLES_MAX_CHARS);
}

export function normalizeChatroomCustomStyleName(value = '') {
    return String(value ?? '').trim().slice(0, CHATROOM_CUSTOM_STYLE_NAME_MAX_CHARS);
}

export function parseChatroomCustomStyles(value = '') {
    const seenNames = new Set();
    return normalizeChatroomCustomStyles(value)
        .split('\n')
        .map(line => {
            const separatorIndex = line.indexOf(':');
            if (separatorIndex <= 0) return null;

            const name = normalizeChatroomCustomStyleName(line.slice(0, separatorIndex));
            const prompt = line.slice(separatorIndex + 1).trim().slice(0, CHATROOM_CUSTOM_STYLE_PROMPT_MAX_CHARS);
            const normalizedName = name.toLowerCase();

            if (!name || !prompt || seenNames.has(normalizedName)) return null;
            seenNames.add(normalizedName);
            return { name, prompt };
        })
        .filter(Boolean);
}

export function getChatroomCustomStylesSetting(settings = {}) {
    const customStyles = normalizeChatroomCustomStyles(settings?.chatroomCustomStyles);
    if (customStyles) return customStyles;

    const legacyCustomStyle = String(settings?.chatroomCustomStyle ?? '').trim();
    return legacyCustomStyle ? normalizeChatroomCustomStyles(`Custom: ${legacyCustomStyle}`) : '';
}

export function normalizeChatroomExtraCharacterAvatars(value = []) {
    const rawValues = Array.isArray(value)
        ? value
        : String(value ?? '').split(/[\n,]/);
    const seenAvatars = new Set();
    const avatars = [];

    for (const rawValue of rawValues) {
        const avatar = String(rawValue ?? '').trim().slice(0, CHATROOM_EXTRA_CHARACTER_AVATAR_MAX_CHARS);
        const key = avatar.toLowerCase();
        if (!avatar || seenAvatars.has(key)) continue;

        seenAvatars.add(key);
        avatars.push(avatar);
        if (avatars.length >= CHATROOM_EXTRA_CHARACTER_LIMIT) break;
    }

    return avatars;
}

// The caller passes the context, because this module imports nothing.
export function getActiveChatroomCharacterAvatarKeys(context) {
    const activeAvatars = new Set();
    const characters = Array.isArray(context?.characters) ? context.characters : [];

    if (context?.groupId) {
        const activeGroup = Array.isArray(context?.groups)
            ? context.groups.find(group => String(group?.id ?? '') === String(context.groupId ?? ''))
            : null;
        const members = Array.isArray(activeGroup?.members) ? activeGroup.members : [];
        for (const avatar of members) {
            const value = String(avatar ?? '').trim();
            if (value) activeAvatars.add(value.toLowerCase());
        }
        return activeAvatars;
    }

    const characterIndex = Number(context?.characterId);
    if (Number.isInteger(characterIndex) && characters[characterIndex]?.avatar) {
        activeAvatars.add(String(characters[characterIndex].avatar).trim().toLowerCase());
    }

    return activeAvatars;
}

export function normalizeDirectorCommentaryVoice(value = '') {
    const normalized = String(value ?? '').trim().toLowerCase();
    return DIRECTOR_COMMENTARY_VOICE_VALUES.has(normalized) ? normalized : 'active';
}

function normalizeDirectorCustomVoices(value = '') {
    return String(value ?? '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, DIRECTOR_COMMENTARY_CUSTOM_VOICES_MAX_CHARS);
}

export function normalizeDirectorCustomVoiceName(value = '') {
    return String(value ?? '').trim().slice(0, DIRECTOR_COMMENTARY_CUSTOM_VOICE_NAME_MAX_CHARS);
}

export function parseDirectorCustomVoices(value = '') {
    const seenNames = new Set();
    return normalizeDirectorCustomVoices(value)
        .split('\n')
        .map(line => {
            const separatorIndex = line.indexOf(':');
            if (separatorIndex <= 0) return null;

            const name = normalizeDirectorCustomVoiceName(line.slice(0, separatorIndex));
            const prompt = line.slice(separatorIndex + 1).trim().slice(0, DIRECTOR_COMMENTARY_CUSTOM_VOICE_PROMPT_MAX_CHARS);
            const normalizedName = name.toLowerCase();

            if (!name || !prompt || seenNames.has(normalizedName)) return null;
            seenNames.add(normalizedName);
            return { name, prompt };
        })
        .filter(Boolean);
}

export function getDirectorCustomVoicesSetting(settings = {}) {
    const customVoices = normalizeDirectorCustomVoices(settings?.directorCommentaryCustomVoices);
    if (customVoices) return customVoices;

    const legacyCustomVoice = String(settings?.directorCommentaryCustomVoice ?? '').trim();
    return legacyCustomVoice ? normalizeDirectorCustomVoices(`Custom: ${legacyCustomVoice}`) : '';
}

// SillyBunny: an agent with nothing to report returns one of these instead of prose or an empty
// string, so "nothing happened" is a deliberate answer rather than a failed run. Tracker companions
// are taught their sentinel automatically; other custom companions can opt in through their prompt.
const EMPTY_OUTPUT_SENTINELS = new Set([
    'phone-none', 'PHONE_NONE',
    'tracker-none', 'TRACKER_NONE',
    'levelup-none', 'LEVELUP_NONE',
    'stats-none', 'STATS_NONE',
]);
export const TRACKER_EMPTY_OUTPUT_INSTRUCTION = 'Empty-turn rule: when your own instructions above produce no block for this turn, reply with exactly the single line tracker-none and nothing else. Apply this only when your instructions genuinely yield no content; when they call for output every turn, always produce that output in full.';

export function isEmptyOutputSentinel(content = '') {
    return EMPTY_OUTPUT_SENTINELS.has(String(content ?? '').trim());
}

/**
 * Whether a result should render as nothing at all rather than as a note.
 * @param {string} agentId
 * @param {object} [result]
 * @returns {boolean}
 */
export function isSuppressedCompanionResult(agentId, result = {}) {
    return isEmptyOutputSentinel(result?.content);
}

export const CHAT_ONLY_INPUT_MAX_CHARS = 2000;
const CHAT_ONLY_TRANSCRIPT_MAX_CHARS = 12000;
export const PLOT_COMPASS_OBJECTIVE_MAX_CHARS = 2000;

/**
 * The template an agent was created from, falling back to its own id.
 * @param {object} [agent]
 * @returns {string}
 */
function getAgentTemplateId(agent = {}) {
    return String(agent?.sourceTemplateId ?? agent?.id ?? '').trim();
}

export function getCompanionReferenceIds(agent = {}) {
    const ids = [agent?.id, getAgentTemplateId(agent)];
    const seenIds = new Set();

    return ids
        .map(id => String(id ?? '').trim())
        .filter(id => {
            if (!id || seenIds.has(id)) return false;

            seenIds.add(id);
            return true;
        });
}

export function isMessageInboxAgent(agent = null) {
    return getAgentTemplateId(agent) === MESSAGE_INBOX_TEMPLATE_ID;
}

export function isChatroomAgent(agent = null) {
    return getAgentTemplateId(agent) === CHATROOM_TEMPLATE_ID;
}

export function isChatOnlyAgent(agent = null) {
    return getAgentTemplateId(agent) === CHAT_ONLY_TEMPLATE_ID;
}

export function isPlotCompassAgent(agent = null) {
    return getAgentTemplateId(agent) === PLOT_COMPASS_TEMPLATE_ID;
}

export function isExpressionsAgent(agent = null) {
    return getAgentTemplateId(agent) === EXPRESSIONS_AGENT_TEMPLATE_ID;
}

export function normalizeChatOnlyInput(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(0, CHAT_ONLY_INPUT_MAX_CHARS);
}

function normalizeChatOnlyTranscript(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(-CHAT_ONLY_TRANSCRIPT_MAX_CHARS);
}

export function appendChatOnlyUserMessage(transcript = '', userInput = '') {
    const previous = normalizeChatOnlyTranscript(transcript);
    const nextLine = `You: ${normalizeChatOnlyInput(userInput)}`;
    return normalizeChatOnlyTranscript(previous ? `${previous}\n\n${nextLine}` : nextLine);
}

export function normalizePlotCompassObjective(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(0, PLOT_COMPASS_OBJECTIVE_MAX_CHARS);
}

export function normalizeChatroomReply(value = '') {
    return String(value ?? '').replaceAll(/\r\n?/g, '\n').trim().slice(0, CHATROOM_REPLY_MAX_CHARS);
}

/**
 * A message authored by the assistant (not the user, not a system note).
 * @param {object} message
 * @returns {boolean}
 */
export function isAssistantMessage(message) {
    return Boolean(message && !message.is_user && !message.is_system);
}

/**
 * A message that can host companion results (assistant or user, but not a system note).
 * @param {object} message
 * @returns {boolean}
 */
export function isValidCompanionMessage(message) {
    return Boolean(message && !message.is_system);
}

/**
 * Whether stored companion results on this message should still be listed and fed back.
 *
 * Hiding is a prompt-side decision: `is_system` drops the story text from context, but the
 * notes an agent wrote about that story still exist. Memory Shard depends on this - its own
 * "hide story above this shard" button hides every earlier shard's host message, so gating on
 * `is_system` here would erase every previous shard from the panel and from the shard's own
 * prior-notes window. Context selection keeps using isValidCompanionMessage / isAssistantMessage.
 * @param {object} message
 * @param {{ allowUserMessage?: boolean }} [options]
 * @returns {boolean}
 */
export function holdsReadableCompanionResults(message, { allowUserMessage = true } = {}) {
    return Boolean(message && (allowUserMessage || !message.is_user));
}

/**
 * The newest finished results of one companion before a message, newest first.
 *
 * Sentinel results are skipped instead of counted, so the scan keeps walking back to the last
 * turn that carried real content. A tracker that reported no change therefore keeps feeding its
 * previous block forward instead of dropping out of the feedback window.
 * @param {object[]} chat
 * @param {(message: object) => object|undefined|null} readResults Reads the stored results of a message, by companion id.
 * @param {string} agentId
 * @param {{ beforeMessageIndex?: number, depth?: number, excludeChatHistory?: boolean, normalizeText?: (value: unknown) => string }} [options]
 * @returns {object[]} Each result with its `messageIndex`.
 */
export function collectRecentCompanionResultEntries(chat, readResults, agentId, {
    beforeMessageIndex = chat.length,
    depth = 1,
    excludeChatHistory = false,
    normalizeText = value => String(value ?? '').trim(),
} = {}) {
    const found = [];
    const maxDepth = Math.max(1, Math.min(10, Number(depth) || 1));

    for (let index = Math.min(beforeMessageIndex - 1, chat.length - 1); index >= 0 && found.length < maxDepth; index--) {
        const message = chat[index];
        // Hidden hosts still count: "hide story above this shard" turns every earlier shard's
        // message into a system note, and dropping those left the shard with no prior shards to
        // consolidate and trackers with no last known state.
        if (!holdsReadableCompanionResults(message, { allowUserMessage: false })) {
            continue;
        }

        const stored = readResults(message);
        const result = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored[agentId] : null;
        if (result?.status === 'done' && normalizeText(result.content) && !isEmptyOutputSentinel(result.content) && !(excludeChatHistory && result.includeInChatHistory === true)) {
            found.push({
                messageIndex: index,
                ...result,
            });
        }
    }

    return found;
}

export function normalizeCompanionMacroSyntax(content = '') {
    return String(content ?? '')
        .replace(ESCAPED_MACRO_OPEN_RE, '{{')
        .replace(ESCAPED_MACRO_CLOSE_RE, '}}')
        .replace(ENTITY_OPEN_BRACE_RE, '{')
        .replace(ENTITY_CLOSE_BRACE_RE, '}');
}

function getActiveCompanionResults(message) {
    const swipeInfo = !message?.is_user
        && typeof message?.swipe_id === 'number'
        && Array.isArray(message?.swipe_info)
        ? message.swipe_info[message.swipe_id]
        : null;
    const stored = swipeInfo?.extra
        ? swipeInfo.extra[COMPANION_RESULTS_EXTRA_KEY]
        : message?.extra?.[COMPANION_RESULTS_EXTRA_KEY];

    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

function isRetainedCompanionResult(result) {
    return Boolean(
        result
        && result.status === 'done'
        && result.includeInChatHistory === true
        && String(result.content ?? '').trim()
        && !isEmptyOutputSentinel(result.content),
    );
}

/**
 * Whether a hidden host has retained Companion output configured to remain in context.
 * @param {object} message
 * @returns {boolean}
 */
export function hasCompanionChatHistoryForHiddenHost(message) {
    if (!message?.is_system || message?.is_user) {
        return false;
    }

    return Object.values(getActiveCompanionResults(message))
        .some(result => isRetainedCompanionResult(result) && result.keepInChatHistoryWhenHostHidden === true);
}

/**
 * Selects the latest retained results for each Companion across the supplied candidate messages.
 * @param {object[]} messages
 * @param {{ policyMessages?: object[] }} options
 * @returns {Map<object, Set<string>>}
 */
export function selectCompanionChatHistory(messages = [], { policyMessages = messages } = {}) {
    const policyByAgent = new Map();

    for (const message of policyMessages) {
        if (!message || message.is_user) continue;

        for (const [agentId, result] of Object.entries(getActiveCompanionResults(message))) {
            if (isRetainedCompanionResult(result)) {
                policyByAgent.set(agentId, result);
            }
        }
    }

    const candidatesByAgent = new Map();

    for (const message of messages) {
        if (!message || message.is_user) continue;

        for (const [agentId, result] of Object.entries(getActiveCompanionResults(message))) {
            if (!isRetainedCompanionResult(result)) continue;

            if (!message.is_system || result.keepInChatHistoryWhenHostHidden === true) {
                const candidates = candidatesByAgent.get(agentId) ?? [];
                candidates.push({ message, result });
                candidatesByAgent.set(agentId, candidates);
            }
        }
    }

    const selections = new Map();
    for (const [agentId, candidates] of candidatesByAgent) {
        const policy = policyByAgent.get(agentId) ?? candidates.at(-1)?.result ?? {};
        const depth = Math.max(1, Math.floor(Number(policy.chatHistoryDepth) || 1));
        const selected = policy.includeAllChatHistory === false
            ? candidates.slice(-depth)
            : candidates;

        for (const { message } of selected) {
            const agentIds = selections.get(message) ?? new Set();
            agentIds.add(agentId);
            selections.set(message, agentIds);
        }
    }

    return selections;
}

/**
 * Collects retained Companion content selected for a prompt-only chat message.
 * @param {object} message
 * @param {(content: string) => string} resolveMacros
 * @param {{ agentIds?: Set<string>|null }} options
 * @returns {{ identifier: string, name: string, role: string, content: string, kind: string }[]}
 */
export function getCompanionChatHistoryContributions(message, resolveMacros = content => content, { agentIds = null } = {}) {
    if (!message || message.is_user || (message.is_system && !(agentIds instanceof Set))) {
        return [];
    }

    return Object.entries(getActiveCompanionResults(message))
        .filter(([agentId, result]) => isRetainedCompanionResult(result) && (!(agentIds instanceof Set) || agentIds.has(agentId)))
        .map(([agentId, result]) => ({
            identifier: `inchat_agent_companion_history_${agentId}`,
            name: String(result.agentName ?? 'Companion').trim() || 'Companion',
            role: 'assistant',
            content: String(resolveMacros(normalizeCompanionMacroSyntax(result.content ?? '')) ?? '').trim(),
            kind: 'retained-history',
        }))
        .filter(contribution => contribution.content);
}

/**
 * Collects selected retained notes across messages and assigns them to the newest selected host.
 * Each note is resolved against its original host before consolidation.
 * @param {object[]} messages
 * @param {Map<object, Set<string>>} selections
 * @param {(message: object) => ((content: string) => string)} getMacroResolver
 * @param {(message: object) => boolean} canHost
 * @returns {{ host: object|null, entries: { message: object, contribution: { identifier: string, name: string, role: string, content: string, kind: string } }[] }}
 */
export function consolidateCompanionChatHistory(messages = [], selections = new Map(), getMacroResolver = () => content => content, canHost = () => true) {
    let host = null;
    const entries = [];

    for (const message of messages) {
        const agentIds = selections.get(message);
        if (!(agentIds instanceof Set)) continue;

        const selected = getCompanionChatHistoryContributions(message, getMacroResolver(message), { agentIds });
        if (selected.length === 0) continue;

        if (canHost(message)) {
            host = message;
        }
        entries.push(...selected.map(contribution => ({ message, contribution })));
    }

    host ??= messages.findLast(message => message && !message.is_user && canHost(message)) ?? null;

    return { host, entries };
}

/**
 * Builds the prompt-only assistant message containing retained companion results.
 * @param {object} message
 * @param {(content: string) => string} resolveMacros
 * @param {{ agentIds?: Set<string>|null, includeOriginal?: boolean }} options
 * @returns {string}
 */
export function projectCompanionChatHistory(message, resolveMacros = content => content, { agentIds = null, includeOriginal = true } = {}) {
    const originalMessage = String(message?.mes ?? '');
    const retainedContent = getCompanionChatHistoryContributions(message, resolveMacros, { agentIds })
        .map(contribution => contribution.content);

    if (retainedContent.length === 0) {
        return includeOriginal ? originalMessage : '';
    }

    return [includeOriginal ? originalMessage : '', ...retainedContent].filter(Boolean).join('\n\n');
}
