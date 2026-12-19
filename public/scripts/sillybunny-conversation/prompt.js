import { MEDIA_DISPLAY } from '../constants.js';
import { user_avatar } from '../personas.js';
import { power_user } from '../power-user.js';
import {
    GEECHAN_DEFAULT_PROMPT,
    MEMORY_SUMMARY_INTERVAL_MESSAGES,
    MEMORY_SUMMARY_MIN_MESSAGES,
    MEMORY_SUMMARY_MIN_RESPONSE_TOKENS,
    MEMORY_SUMMARY_RECENT_MESSAGES,
    MEMORY_SUMMARY_RESPONSE_TOKENS,
    TRANSCRIPT_MESSAGE_LIMIT,
} from './constants.js';
import {
    getActiveConversationChat,
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationRecord,
    getConversationKey,
    getCurrentCharAvatar,
    getCurrentCharName,
    parsePositiveInt,
} from './context.js';
import { conversationData } from './conversation-data-browser.js';
import { generateConversationRaw } from './generation.js';
import { getConversationMessagesRevision } from './message-identity-utils.js';
import { isPendingServerReply } from './pending-reply.js';
import { buildReactionsContext } from './reaction-prompt.js';
import { getCharacterAuthorNote, getCharacterForAvatar, getConversationParticipants, getParticipantNamesForDisplay } from './media.js';
import {
    composeConversationPersonaDescription,
    getAvailabilityCopy,
    getConversationPersonaName,
    getUserPersonaStatus,
    getUserStatus,
} from './personas.js';
import { getCharacterStatus } from './schedule.js';
import {
    buildConversationGroupReferenceContext,
    compileGeechanPrompt,
    formatPromptText,
    getGroundedDialogueRulesPrompt,
} from './shared-helpers.js';
import {
    getConversationMemorySummary,
    getSettings,
    saveConversationMemorySummary,
} from './settings-store.js';
import { memorySummaryBusyAvatars, memorySummaryTimers } from './state.js';
import { toSafeAttachmentUrl } from './safe-url.js';
import {
    getConversationAttachmentSummary,
    getConversationFileAttachments,
    getConversationGroupMemorySummaries,
    getConversationMediaAttachments,
    getConversationMediaDisplay,
    getConversationMediaIndex,
    getConversationPromptMediaAttachments,
    getConversationSoloMemorySummary,
    hasConversationMessageContent,
} from './conversation-store.js';

export function formatConversationFileSize(size) {
    const bytes = Number(size);
    if (!Number.isFinite(bytes) || bytes <= 0) {
        return '';
    }

    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }

    const precision = value >= 10 || unitIndex === 0 ? 0 : 1;
    return `${value.toFixed(precision)} ${units[unitIndex]}`;
}

export function renderConversationAttachments(container, message) {
    const media = getConversationMediaAttachments(message);
    const files = getConversationFileAttachments(message);
    if (!media.length && !files.length) {
        return;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'sb-conversation-attachments';

    media.forEach((attachment) => {
        const title = String(attachment.title || '').trim();
        const type = String(attachment.type || 'image');
        const safeUrl = toSafeAttachmentUrl(attachment.url, { allowDataImage: type !== 'video' && type !== 'audio' });
        if (!safeUrl) {
            return;
        }
        const figure = document.createElement('figure');
        figure.className = 'sb-conversation-media-attachment';

        if (type === 'video') {
            const video = document.createElement('video');
            video.src = safeUrl;
            video.controls = true;
            video.preload = 'metadata';
            video.title = title;
            figure.appendChild(video);
        } else if (type === 'audio') {
            const audio = document.createElement('audio');
            audio.src = safeUrl;
            audio.controls = true;
            audio.preload = 'metadata';
            audio.title = title;
            figure.appendChild(audio);
        } else {
            const img = document.createElement('img');
            img.src = safeUrl;
            img.alt = title || 'Uploaded image';
            img.loading = 'lazy';
            figure.appendChild(img);
        }

        if (title) {
            const caption = document.createElement('figcaption');
            caption.textContent = title;
            figure.appendChild(caption);
        }

        wrapper.appendChild(figure);
    });

    files.forEach((file) => {
        const safeUrl = toSafeAttachmentUrl(file.url);
        if (!safeUrl) {
            return;
        }
        const link = document.createElement('a');
        link.className = 'sb-conversation-file-attachment';
        link.href = safeUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.download = file.name || '';

        const icon = document.createElement('span');
        icon.className = 'fa-solid fa-file-lines';
        icon.setAttribute('aria-hidden', 'true');

        const copy = document.createElement('span');
        copy.className = 'sb-conversation-file-copy';
        const name = document.createElement('span');
        name.className = 'sb-conversation-file-name';
        name.textContent = file.name || 'Attached file';
        const size = document.createElement('span');
        size.className = 'sb-conversation-file-size';
        size.textContent = formatConversationFileSize(file.size);
        copy.append(name, size);

        link.append(icon, copy);
        wrapper.appendChild(link);
    });

    if (wrapper.childElementCount > 0) {
        container.appendChild(wrapper);
    }
}

function getConversationLocalTimeContext(now = new Date()) {
    const resolvedTimeZone = (() => {
        try {
            return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        } catch {
            return '';
        }
    })();
    const dateTimeLabel = (() => {
        try {
            return now.toLocaleString([], {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                timeZoneName: 'short',
            });
        } catch {
            return now.toString();
        }
    })();

    return [
        `Current device time context: ${dateTimeLabel}.`,
        resolvedTimeZone ? `Timezone: ${resolvedTimeZone}.` : '',
        'Use this as the user\'s current computer/phone time for day of week, time of day, dates, timezones, reminders, scheduling, and natural chat timing.',
    ].filter(Boolean).join(' ');
}

export function formatConversationTranscript(messages) {
    return messages
        .slice(-TRANSCRIPT_MESSAGE_LIMIT)
        .map(message => {
            const parts = [
                formatPromptText(message.mes, 1800),
                getConversationAttachmentSummary(message),
            ].filter(Boolean);
            return parts.length ? `${message.name || 'Speaker'}: ${parts.join(' ')}` : '';
        })
        .filter(Boolean)
        .join('\n');
}

export async function convertImageUrlToBase64(imageUrl) {
    if (typeof imageUrl !== 'string' || !imageUrl) {
        return '';
    }
    if (imageUrl.startsWith('data:')) {
        return imageUrl;
    }

    try {
        const response = await fetch(imageUrl, { method: 'GET', cache: 'force-cache' });
        if (!response.ok) {
            throw new Error(`Failed to fetch image: status ${response.status}`);
        }
        const blob = await response.blob();
        return await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    } catch (error) {
        console.error('Conversation Mode: failed to convert image to base64', error);
        return imageUrl;
    }
}

export async function convertImageUrlsToBase64(imageUrls, concurrency = 3) {
    const urls = Array.isArray(imageUrls) ? imageUrls : [];
    if (!urls.length) {
        return [];
    }

    const results = new Array(urls.length).fill('');
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(parsePositiveInt(concurrency, 3, 1), urls.length));
    const workers = Array.from({ length: workerCount }, async () => {
        while (nextIndex < urls.length) {
            const index = nextIndex;
            nextIndex += 1;
            results[index] = await convertImageUrlToBase64(urls[index]);
        }
    });

    await Promise.all(workers);
    return results;
}

export async function buildConversationPromptMessages(messages, directive, speakerName = getCurrentCharName(), { groupId = '', personaId = getConversationPersonaId(), worldInfo = null } = {}) {
    const promptMessages = [{
        role: 'user',
        content: 'Conversation transcript:',
        identifier: 'conversation-transcript-header',
    }];

    const sliceMessages = messages.filter(message => !isPendingServerReply(message)).slice(-TRANSCRIPT_MESSAGE_LIMIT);
    const convertedMessages = await Promise.all(sliceMessages.map(async (message, index) => {
        const parts = [
            formatPromptText(message.mes, 1800),
            getConversationAttachmentSummary(message),
        ].filter(Boolean);
        const media = getConversationPromptMediaAttachments(message);
        if (!parts.length && !media.length) {
            return null;
        }

        const role = message.role === 'user' ? 'user' : message.role === 'system' ? 'system' : 'assistant';
        const textContent = parts.length ? `${message.name || 'Speaker'}: ${parts.join(' ')}` : `${message.name || 'Speaker'} sent an attachment.`;

        if (!media.length) {
            return {
                role,
                content: textContent,
                identifier: `conversation-message-${message.id || index}`,
            };
        }

        const contentParts = [
            { type: 'text', text: textContent },
        ];

        const mediaDisplay = getConversationMediaDisplay(message);
        const mediaIndex = getConversationMediaIndex(message, media);
        const mediaToInline = mediaDisplay === MEDIA_DISPLAY.GALLERY
            ? [media[mediaIndex]]
            : media;

        const base64Urls = await convertImageUrlsToBase64(mediaToInline.map(item => item?.url).filter(Boolean));
        for (const base64Url of base64Urls) {
            if (base64Url) {
                contentParts.push({
                    type: 'image_url',
                    image_url: {
                        url: base64Url,
                        detail: 'high',
                    },
                });
            }
        }

        return {
            role,
            content: contentParts,
            identifier: `conversation-message-${message.id || index}`,
        };
    }));

    convertedMessages.filter(Boolean).forEach(msg => promptMessages.push(msg));

    if (promptMessages.length === 1) {
        promptMessages.push({
            role: 'user',
            content: '(No prior DM messages.)',
            identifier: 'conversation-empty-transcript',
        });
    }

    // Depth counts back from the newest transcript message, as Roleplay counts chat messages.
    // Inserting the deepest entries first keeps the entries already inserted out of that count.
    const depthEntries = [...(worldInfo?.depth ?? [])].sort((first, second) => second.depth - first.depth);
    for (const { depth, role, content } of depthEntries) {
        promptMessages.splice(Math.max(1, promptMessages.length - depth), 0, {
            role,
            content,
            identifier: `conversation-world-info-depth-${depth}-${role}`,
        });
    }

    const groupReferenceContext = buildConversationGroupReferenceContext(messages, {
        groupId,
        speakerName,
        userName: getConversationPersonaName(personaId, 'User'),
    });
    if (groupReferenceContext) {
        promptMessages.push({
            role: 'system',
            content: groupReferenceContext,
            identifier: 'conversation-group-reference-context',
        });
    }

    const reactionsContext = buildReactionsContext(sliceMessages, {
        speakerName,
        userName: getConversationPersonaName(personaId, 'User'),
        getCharacterName: avatar => getCharacterForAvatar(avatar)?.name || '',
    });
    if (reactionsContext) {
        promptMessages.push({
            role: 'system',
            content: reactionsContext,
            identifier: 'conversation-reactions-context',
        });
    }

    promptMessages.push({
        role: 'user',
        content: [directive, `${speakerName}:`].filter(Boolean).join('\n\n'),
        identifier: 'conversation-reply-directive',
    });

    return promptMessages;
}

export function buildConversationMemoryPrompt(avatar, messages, { groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const character = getCharacterForAvatar(avatar);
    const participants = getParticipantNamesForDisplay(getConversationParticipants(avatar, getSettings(avatar, { groupId, personaId }), { groupId, personaId }));
    return [
        `Main DM: ${character?.name || 'Character'} with ${getConversationPersonaName(personaId, 'User')}.`,
        participants.length > 1 ? `Other possible participants: ${participants.slice(1).join(', ')}.` : '',
        'Summarize durable DM memory only: relationship tone, promises, unresolved topics, preferences, private jokes, boundaries, and emotionally important beats.',
        'Ignore filler small talk unless it changes the relationship. Keep it compact and useful for future replies.',
        '',
        formatConversationTranscript(messages.slice(-MEMORY_SUMMARY_RECENT_MESSAGES)),
    ].filter(Boolean).join('\n');
}

export async function updateConversationMemorySummary(avatar = getCurrentCharAvatar(), { chatId = '', force = false, groupId = getConversationGroupIdForAvatar(avatar), notify = false, personaId = getConversationPersonaId() } = {}) {
    const memoryKey = `${getConversationKey(avatar, groupId, { personaId })}:${chatId}`;
    if (!avatar || !memoryKey || memorySummaryBusyAvatars.has(memoryKey)) {
        return false;
    }

    const chat = getActiveConversationChat(avatar, { chatId, create: false, groupId, personaId });
    const messages = Array.isArray(chat?.messages) ? chat.messages.filter(message => hasConversationMessageContent(message) && message.role !== 'system' && !isPendingServerReply(message)) : [];
    if (!messages.length || (!force && messages.length < MEMORY_SUMMARY_MIN_MESSAGES)) {
        if (notify) {
            toastr.info(`Memory appears after at least ${MEMORY_SUMMARY_MIN_MESSAGES} messages, or when there is enough chat to summarize`);
        }
        return false;
    }

    const conversationRecord = getConversationRecord(avatar, { create: false, groupId, personaId });
    const lastSummarizedCount = parsePositiveInt(chat?.memoryMessageCount ?? conversationRecord?.memoryMessageCount, 0, 0);
    if (!force && messages.length - lastSummarizedCount < MEMORY_SUMMARY_INTERVAL_MESSAGES) {
        return false;
    }
    const sourceRevision = getConversationMessagesRevision(messages);

    memorySummaryBusyAvatars.add(memoryKey);
    try {
        const previousSummary = getConversationMemorySummary(avatar, { chatId, groupId, personaId });
        const prompt = [
            previousSummary ? `Existing DM memory summary:\n${previousSummary}` : '',
            buildConversationMemoryPrompt(avatar, messages, { groupId, personaId }),
            'Return the updated memory summary in concise bullets. No preamble.',
        ].filter(Boolean).join('\n\n');
        const settings = getSettings(avatar, { groupId, personaId });
        const response = await generateConversationRaw({
            prompt,
            systemPrompt: 'You maintain a concise private DM memory summary for realistic ongoing chat continuity.',
            responseLengthCeiling: MEMORY_SUMMARY_RESPONSE_TOKENS,
            responseLengthFloor: MEMORY_SUMMARY_MIN_RESPONSE_TOKENS,
            trimNames: false,
            cacheScope: 'conversation-mode-memory',
        }, settings);

        if (response?.trim()) {
            const currentChat = getActiveConversationChat(avatar, { chatId, create: false, groupId, personaId });
            const currentMessages = Array.isArray(currentChat?.messages)
                ? currentChat.messages.filter(message => hasConversationMessageContent(message) && message.role !== 'system' && !isPendingServerReply(message))
                : [];
            if (getConversationMessagesRevision(currentMessages) !== sourceRevision) {
                return false;
            }
            saveConversationMemorySummary(avatar, response.trim(), messages.length, { chatId, groupId, personaId });
            if (notify) {
                toastr.success('Conversation memory refreshed');
            }
            return true;
        }
    } catch (error) {
        console.warn('Conversation Mode: memory summary update failed', error);
        if (notify) {
            toastr.warning('Conversation memory refresh failed. Check console for details.');
        }
    } finally {
        memorySummaryBusyAvatars.delete(memoryKey);
    }

    return false;
}

let memorySummaryTeardownBound = false;
let subscribedMemoryRemoval = null;
let unsubscribeMemoryRemoval = null;

function getMemorySummaryTimerApi() {
    const schedule = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const cancel = typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    return { schedule, cancel };
}

function bindMemorySummaryTeardown() {
    const onRemoval = conversationData?.onRemoval;
    if (typeof onRemoval === 'function' && subscribedMemoryRemoval !== onRemoval) {
        unsubscribeMemoryRemoval?.();
        subscribedMemoryRemoval = onRemoval;
        unsubscribeMemoryRemoval = onRemoval((removed) => {
            clearConversationMemorySummaryTimers(removed);
        });
    }
    if (memorySummaryTeardownBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return;
    }
    memorySummaryTeardownBound = true;
    window.addEventListener('pagehide', () => clearConversationMemorySummaryTimers());
}

function clearConversationMemorySummaryTimers(target = null) {
    const { cancel } = getMemorySummaryTimerApi();
    const conversationId = target?.conversationId ? String(target.conversationId) : '';
    const chatId = target?.chatId ? String(target.chatId) : '';
    for (const [memoryKey, timer] of [...memorySummaryTimers.entries()]) {
        if (conversationId) {
            const matches = chatId
                ? memoryKey === `${conversationId}:${chatId}`
                : memoryKey.startsWith(`${conversationId}:`);
            if (!matches) {
                continue;
            }
        }
        cancel(timer);
        memorySummaryTimers.delete(memoryKey);
    }
}

export function scheduleConversationMemorySummary(avatar = getCurrentCharAvatar(), { chatId = '', groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    if (!avatar) {
        return;
    }

    const { schedule, cancel } = getMemorySummaryTimerApi();
    const capturedChatId = chatId || getConversationRecord(avatar, { create: false, groupId, personaId })?.activeChatId || '';
    const memoryKey = `${getConversationKey(avatar, groupId, { personaId })}:${capturedChatId}`;
    const existingTimer = memorySummaryTimers.get(memoryKey);
    if (existingTimer) {
        cancel(existingTimer);
    }

    bindMemorySummaryTeardown();
    const timer = schedule(() => {
        memorySummaryTimers.delete(memoryKey);
        void updateConversationMemorySummary(avatar, { chatId: capturedChatId, groupId, personaId });
    }, 2500);
    memorySummaryTimers.set(memoryKey, timer);
}

export function buildConversationSystemPrompt(settings, avatar = getCurrentCharAvatar(), { anchorAvatar = avatar, chatId = '', groupId = getConversationGroupIdForAvatar(anchorAvatar), personaId = getConversationPersonaId(), worldInfo = null } = {}) {
    const character = getCharacterForAvatar(avatar);
    const charName = character?.name || getCurrentCharName();
    const userName = getConversationPersonaName(personaId, 'User');
    const conversationSettings = anchorAvatar === avatar ? settings : getSettings(anchorAvatar, { groupId, personaId });
    const conversationCharacter = anchorAvatar !== avatar ? getCharacterForAvatar(anchorAvatar) : null;
    const members = getConversationParticipants(anchorAvatar, conversationSettings, { chatId, groupId, personaId }).filter(participant => participant?.avatar && participant.avatar !== avatar);
    const memberNames = getParticipantNamesForDisplay(members);
    let conversationOpening = `You are ${charName} in a private direct-message conversation with ${userName}.`;
    if (groupId) {
        conversationOpening = `You are ${charName} in a private group direct-message conversation with ${[userName, ...memberNames].join(', ')}. You are one equal participant in this group DM and should reply only as ${charName}.`;
    } else if (conversationCharacter) {
        conversationOpening = `You are ${charName} in a private group direct-message conversation with ${userName} and ${conversationCharacter.name || 'another character'}.`;
    }
    const fields = [
        conversationOpening,
        'This Conversation Mode transcript is separate from the roleplay/story chat. Do not continue roleplay scenes unless the user explicitly asks about them.',
        'Formatting: write plain chat text. Do not start with a speaker/name label. Do not wrap words or phrases in double quotation marks or smart quotes for emphasis. If sending multiple chat bubbles, put each bubble on its own line.',
    ];
    const now = new Date();
    fields.push(getConversationLocalTimeContext(now));
    fields.push(compileGeechanPrompt(settings, charName, userName, GEECHAN_DEFAULT_PROMPT));

    const groundedRules = getGroundedDialogueRulesPrompt(settings);
    if (groundedRules) {
        fields.push(groundedRules);
    }

    // Lorebook entries take the places that Roleplay gives them: around the character fields and the author's note.
    if (worldInfo?.before) {
        fields.push(worldInfo.before);
    }
    if (character?.description) {
        fields.push(`Character description:\n${formatPromptText(character.description, 2400)}`);
    }
    if (character?.personality) {
        fields.push(`Personality:\n${formatPromptText(character.personality, 1600)}`);
    }
    if (character?.scenario) {
        fields.push(`Background context:\n${formatPromptText(character.scenario, 1200)}`);
    }
    if (worldInfo?.after) {
        fields.push(worldInfo.after);
    }
    if (worldInfo?.authorsNoteBefore) {
        fields.push(worldInfo.authorsNoteBefore);
    }
    const authorNote = settings.authors_note || getCharacterAuthorNote(avatar);
    if (authorNote) {
        const renderedNote = authorNote.replace(/\{\{(char|user)\}\}/gi, (_match, token) => (token.toLowerCase() === 'char' ? charName : userName));
        fields.push(`Conversation author's note:\n${renderedNote}`);
    }
    if (worldInfo?.authorsNoteAfter) {
        fields.push(worldInfo.authorsNoteAfter);
    }
    if (settings.lorebook_override) {
        fields.push(`Conversation lorebook focus: ${settings.lorebook_override}. Prefer this lore/context over roleplay scene continuity.`);
    }

    const userAvailability = getAvailabilityCopy(getUserStatus());
    const userPersonaStatus = getUserPersonaStatus();
    fields.push(userPersonaStatus
        ? `User presence: ${userName} is ${userAvailability.label.toLowerCase()}. Their Conversation status: ${userPersonaStatus}.`
        : `User presence: ${userName} is ${userAvailability.label.toLowerCase()}.`);
    const personaContext = composeConversationPersonaDescription(personaId || user_avatar, {
        avatar: anchorAvatar,
        groupId,
        personaId,
    }).trim() || (personaId === getConversationPersonaId() ? String(power_user?.persona_description ?? '').trim() : '');
    if (personaContext) {
        fields.push(`User persona and active Scenario Notes:\n${formatPromptText(personaContext, 2600)}`);
    }

    if (members.length) {
        fields.push(`${groupId ? 'Other group DM participants' : 'Group DM participants who may chime in'}: ${memberNames.join(', ')}. Treat them as independent people in the chat. Do not speak for them unless specifically generating their message.`);
    }

    const memorySummary = getConversationMemorySummary(anchorAvatar, { chatId, groupId, personaId });
    if (memorySummary) {
        fields.push(`Long-term DM memory summary:\n${memorySummary}`);
    }
    if (settings.include_related_memory && groupId) {
        const soloMemory = getConversationSoloMemorySummary(avatar, { personaId });
        if (soloMemory?.summary) {
            fields.push(`Relevant solo DM memory for ${charName}:\n${formatPromptText(soloMemory.summary, 1200)}\nUse this as remembered private context for ${charName}, but do not reveal private solo DM details unless they naturally belong in this group Conversation.`);
        }
    } else if (settings.include_related_memory) {
        const groupMemories = getConversationGroupMemorySummaries(avatar, { max: 4, personaId });
        if (groupMemories.length) {
            const formattedMemories = groupMemories
                .map(item => `- ${item.groupName || `Group ${item.groupId}`}: ${formatPromptText(item.summary, 900)}`)
                .join('\n');
            fields.push(`Relevant group Conversation memories for ${charName}:\n${formattedMemories}\nUse these as remembered context from group DMs, but keep this solo DM private and do not act as if other group participants are present.`);
        }
    }

    const current = getCharacterStatus(avatar, now, { personaId });
    if (current.source !== 'manual') {
        const timeLabel = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        fields.push(`Current life context: It is ${timeLabel} for ${charName}, who is currently ${current.activity} (status: ${current.status}). Let this naturally color your availability, mood, and what you mention. Stay in this moment of your day.`);
    }

    const commandHints = [];
    if (settings.selfie_command_enabled) {
        commandHints.push('To send a selfie or photo, embed [selfie] (optionally [selfie: context="what the photo shows"]) anywhere in your reply. It is stripped from the visible message and turned into a real image.');
    }
    if (settings.schedule_command_enabled) {
        commandHints.push('To change what you are doing right now, embed [schedule_update: status="online|idle|dnd|offline", activity="short description", duration="1h30m"]. Use this when your situation shifts (you got off work, went to sleep, etc.).');
    }
    if (settings.characters_react) {
        commandHints.push('To react to the user\'s latest message with an emoji, embed [react: <emoji>] once anywhere in your reply, for example [react: 😂]. It is stripped from the visible message and shown as a reaction on their message. Use one standard emoji, and only when a real person would react that way.');
    }
    commandHints.push('To schedule a reminder for the user at their request, embed [reminder: delay_or_time | memo] anywhere in your reply. delay_or_time can be durations (e.g. "2h", "15m", "30s") or explicit clock times (e.g. "14:30"). memo is what you are reminding them about (e.g. "wash the dishes"). This command is stripped from the visible message.');
    if (commandHints.length) {
        fields.push(`Available commands (use sparingly and only when natural):\n${commandHints.join('\n')}`);
    }

    return fields.join('\n\n');
}
