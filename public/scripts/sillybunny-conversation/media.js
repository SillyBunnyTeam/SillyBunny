import { characters, default_user_avatar, getThumbnailUrl } from '../../script.js';
import { extension_settings, modules } from '../extensions.js';
import { DEFAULT_SETTINGS, MAX_STACKED_PARTICIPANT_AVATARS } from './constants.js';
import {
    getConversationGroupById,
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
    getConversationRecord,
    getCharacterForAvatar,
    getCurrentCharAvatar,
    getCurrentCharName,
} from './context.js';
import { resolveConversationName } from './conversation-list-model.js';
import { parseAvatarList } from './members.js';
import { getExtensionCapability } from './extension-capabilities.js';
import { reportImageProgress, withImageWork } from './character-work.js';
import { formatPromptText } from './shared-helpers.js';
import { getCharacterStatus } from './schedule.js';
import { getSettings } from './settings-store.js';
import { imageWorks } from './state.js';
import { getConversationMessages } from './conversation-store.js';

export { getCharacterForAvatar };

function isAbortError(error, signal) {
    return signal?.aborted || error?.name === 'AbortError';
}

/**
 * @param {string} prompt
 * @param {string} [negative]
 * @param {object} [options]
 * @param {string} [options.avatar]
 * @param {object} [options.character]
 * @param {boolean} [options.notify] The user asked for the picture, so they hear why there is none.
 * @param {import('./character-work.js').ImageWork|null} [options.work] The work that the picture is a part of. Without it the picture is the work, for
 *     the conversation that `anchorAvatar`, `chatId`, `groupId` and `personaId` name.
 */
export async function generateConversationImage(prompt, negative = '', { avatar = '', character = null, notify = false, work = null, ...address } = {}) {
    const runAvatar = String(avatar || character?.avatar || '').trim();
    if (!runAvatar && !character) {
        return null;
    }
    if (!work) {
        const name = (character || getCharacterForAvatar(runAvatar))?.name;
        return withImageWork({ avatar: runAvatar, name, isAsked: notify, ...address }, own => generateConversationImage(prompt, negative, { avatar, character, notify, work: own }));
    }

    if (work.signal.aborted) {
        return null;
    }
    if ([...imageWorks].some(other => other !== work && other.isDrawing)) {
        if (notify) {
            globalThis.toastr?.warning?.('Image generation is already running');
        }
        return null;
    }

    const source = extension_settings.sd?.source;
    // The default Extras source is unconfigured until an SD module connects.
    const useImageGeneration = source && (source !== 'extras' || modules.includes('sd'));
    const generator = getExtensionCapability(useImageGeneration ? 'stable-diffusion' : 'quick-image-gen');
    const generatorName = useImageGeneration ? 'Image Generation' : 'Quick Image Gen';
    if (!generator) {
        return null;
    }

    const runContext = {
        avatar: runAvatar,
        character: character || getCharacterForAvatar(runAvatar),
    };
    const { signal } = work;
    work.isDrawing = true;
    try {
        await generator.ensureReady?.();
        signal.throwIfAborted();

        const entry = await generator.generateScopedImage(prompt, negative, {
            ...runContext,
            signal,
            onProgress: progress => reportImageProgress(work, progress),
        });

        // Image Generation has said itself why there is none.
        if (!entry?.url && notify && !useImageGeneration) {
            globalThis.toastr?.warning?.(`${generatorName} did not return an image`);
        }
        return entry?.url ?? null;
    } catch (error) {
        if (!isAbortError(error, signal)) {
            console.warn('Conversation Mode: image generation failed', error);
            if (notify) {
                globalThis.toastr?.warning?.(`${generatorName} failed: ${error?.message || 'check Image Gen settings'}`);
            }
        }
        return null;
    } finally {
        work.isDrawing = false;
        reportImageProgress(work);
    }
}

export function getCharacterIndexForAvatar(avatar) {
    return (Array.isArray(characters) ? characters : []).findIndex(character => character?.avatar === avatar);
}

function addUniqueAvatar(avatars, avatar, currentAvatar = '') {
    if (!avatar || avatar === currentAvatar || avatars.includes(avatar)) {
        return;
    }

    avatars.push(avatar);
}

function getConversationMemberAvatars(avatar = getCurrentCharAvatar(), settings = null, { chatId = '', includeConversationMembers = true, groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = {}) {
    const resolvedSettings = settings || getSettings(avatar, { groupId, personaId });
    const memberAvatars = [];
    parseAvatarList(resolvedSettings?.multi_char_names).forEach(memberAvatar => addUniqueAvatar(memberAvatars, memberAvatar, avatar));

    const group = getConversationGroupById(groupId, { personaId });
    if (group?.members?.length) {
        group.members
            .filter(memberAvatar => !group.disabled_members?.includes(memberAvatar))
            .forEach(memberAvatar => addUniqueAvatar(memberAvatars, memberAvatar, avatar));
    }

    if (includeConversationMembers) {
        getConversationMessages(avatar, { chatId, create: false, groupId, personaId }).forEach((message) => {
            if (message?.role !== 'member') {
                return;
            }

            addUniqueAvatar(memberAvatars, message.extra?.member_avatar, avatar);
        });
    }

    return memberAvatars.filter(memberAvatar => getCharacterForAvatar(memberAvatar));
}

export function getConversationParticipants(avatar = getCurrentCharAvatar(), settings = null, options = {}) {
    const { groupId = getConversationGroupIdForAvatar(avatar), personaId = getConversationPersonaId() } = options;
    const resolvedSettings = settings || getSettings(avatar, { groupId, personaId });
    const participants = [];
    const primary = getCharacterForAvatar(avatar);
    if (primary?.avatar) {
        participants.push(primary);
    }

    getConversationMemberAvatars(avatar, resolvedSettings, options).forEach((memberAvatar) => {
        const member = getCharacterForAvatar(memberAvatar);
        if (member?.avatar && !participants.some(participant => participant.avatar === member.avatar)) {
            participants.push(member);
        }
    });

    return participants;
}

export function getEffectiveConversationStatus(avatar = getCurrentCharAvatar()) {
    return getCharacterStatus(avatar).status;
}

export function getParticipantNamesForDisplay(participants) {
    return participants
        .map(participant => participant?.name || 'Character')
        .filter(Boolean);
}

export function renderConversationParticipantStack(container, participants, {
    status = 'online',
    max = MAX_STACKED_PARTICIPANT_AVATARS,
    groupId = getConversationGroupIdForAvatar(getCurrentCharAvatar()),
    onAvatarClick = null,
    zoomable = false,
} = {}) {
    if (!(container instanceof HTMLElement)) {
        return;
    }

    const participantList = Array.isArray(participants) ? participants : [];
    const visibleParticipants = participantList.filter(participant => participant?.avatar).slice(0, max);
    container.textContent = '';
    container.title = getParticipantNamesForDisplay(participantList).join(', ');

    if (!visibleParticipants.length) {
        const fallbackItem = document.createElement('span');
        fallbackItem.className = 'sb-conversation-participant-avatar';
        fallbackItem.dataset.primary = 'true';
        const fallbackImage = document.createElement('img');
        fallbackImage.alt = '';
        fallbackImage.loading = 'lazy';
        fallbackImage.src = default_user_avatar;
        fallbackItem.appendChild(fallbackImage);
        container.appendChild(fallbackItem);
        return;
    }

    visibleParticipants.forEach((participant, index) => {
        const avatarItem = document.createElement('span');
        avatarItem.className = 'sb-conversation-participant-avatar';
        avatarItem.dataset.primary = String(index === 0);
        avatarItem.title = participant.name || 'Character';

        if (typeof onAvatarClick === 'function') {
            avatarItem.classList.add('is-interactive');
            avatarItem.tabIndex = 0;
            avatarItem.role = 'button';
            avatarItem.setAttribute('aria-label', `Open Conversation With ${participant.name || 'Character'}`);
            avatarItem.addEventListener('click', (event) => {
                event.stopPropagation();
                onAvatarClick(participant);
            });
            avatarItem.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onAvatarClick(participant);
                }
            });
        } else if (zoomable) {
            avatarItem.classList.add('is-interactive');
            avatarItem.dataset.sbConversationAction = 'zoom-avatar';
            avatarItem.dataset.avatarFile = participant.avatar;
            avatarItem.tabIndex = 0;
            avatarItem.role = 'button';
            avatarItem.setAttribute('aria-label', `Show Full Picture for ${participant.name || 'Character'}`);
        }

        const image = document.createElement('img');
        image.alt = '';
        image.loading = index > 0 ? 'lazy' : 'eager';
        image.src = getThumbnailUrl('avatar', participant.avatar) || default_user_avatar;
        avatarItem.appendChild(image);

        const statusDot = document.createElement('span');
        statusDot.className = 'sb-conversation-status-dot';
        statusDot.dataset.status = participant.avatar
            ? getEffectiveConversationStatus(participant.avatar)
            : status;
        statusDot.setAttribute('aria-hidden', 'true');
        avatarItem.appendChild(statusDot);

        container.appendChild(avatarItem);
    });

    if (participantList.length > visibleParticipants.length) {
        const overflow = document.createElement('span');
        overflow.className = 'sb-conversation-participant-overflow';
        overflow.textContent = `+${participantList.length - visibleParticipants.length}`;
        overflow.setAttribute('aria-hidden', 'true');
        container.appendChild(overflow);
    }
}

export function getCharacterImageDetails(avatar = getCurrentCharAvatar()) {
    const character = getCharacterForAvatar(avatar);
    if (!character) {
        return '';
    }

    return [
        character.description ? `Description: ${character.description}` : '',
        character.personality ? `Personality: ${character.personality}` : '',
        character.scenario ? `Context: ${character.scenario}` : '',
        character.data?.creator_notes ? `Creator notes: ${character.data.creator_notes}` : '',
    ].filter(Boolean).map(value => formatPromptText(value, 900)).join('\n');
}

export function getCharacterAuthorNote(avatar = getCurrentCharAvatar()) {
    const character = getCharacterForAvatar(avatar);
    return String(character?.data?.extensions?.depth_prompt?.prompt || '').trim();
}

/**
 * The name that the list and the header both show for a conversation. `name` is the one the conversation was given; it is
 * read from the conversation when the caller does not have it.
 */
export function getConversationDisplayName(avatar = getCurrentCharAvatar(), settings = getSettings(avatar), {
    groupId = getConversationGroupIdForAvatar(avatar),
    personaId = getConversationPersonaId(),
    name = getConversationRecord(avatar, { groupId, personaId })?.name ?? '',
} = {}) {
    return resolveConversationName({
        name,
        isGroup: Boolean(groupId),
        memberNames: getParticipantNamesForDisplay(getConversationParticipants(avatar, settings, { groupId, personaId })),
        characterName: getCharacterForAvatar(avatar)?.name || '',
    });
}

export function buildCharacterImagePrompt(template, scene = 'the current conversation', avatar = getCurrentCharAvatar()) {
    const character = getCharacterForAvatar(avatar);
    const charName = character?.name || getCurrentCharName();
    const details = getCharacterImageDetails(avatar);
    const basePrompt = String(template || DEFAULT_SETTINGS.image_gen_prompt_template)
        .replace(/\{\{char\}\}/g, charName)
        .replace(/\{\{scene\}\}/g, scene)
        .replace(/\{\{appearance\}\}/g, details || `${charName}'s established appearance`);

    return details ? [
        basePrompt,
        `Depict ${charName} specifically, not a generic person. Use these character-card details: ${details}`,
    ].join('\n') : basePrompt;
}
