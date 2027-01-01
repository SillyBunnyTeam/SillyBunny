/*
 * SillyBunny: the message that media from another website was kept out of a chat. It names the chat, and its button allows the media of that
 * character or group, which is what the Ext. Media button does. It loads with the first media that is blocked.
 */

import { characters, name2 } from '../script.js';
import { allowExternalMedia, getCurrentEntityId } from './chats.js';
import { groups } from './group-chats.js';
import { t } from './i18n.js';
import { describeOpenChat } from './server-generations.js';
import { getConversationGroupById, getCurrentCharAvatar } from './sillybunny-conversation/context.js';
import { scheduleTimelineRender } from './sillybunny-conversation/render-scheduler.js';
import { conversationState } from './sillybunny-conversation/state.js';
import { raiseNotice } from './sillybunny-request-errors.js';

/**
 * Who the media rule belongs to. A group of Conversation mode is no Roleplay group.
 * @param {string} entity
 * @returns {{ name: string, from: import('./sillybunny-toast-form.js').MessageSource }|null} Null once it is deleted or renamed.
 */
function findOwner(entity) {
    const character = characters.find(({ avatar }) => avatar === entity);
    if (character) return { name: character.name, from: { avatar: entity } };
    const group = groups.find(({ id }) => String(id) === entity);
    if (group) return { name: group.name, from: { group: entity } };
    const conversation = getConversationGroupById(entity, { personaId: null });
    return conversation ? { name: conversation.name, from: { conversation: entity } } : null;
}

const isOpenInConversation = entity => conversationState.conversationWorkspaceOpen
    && entity === (conversationState.conversationSelectedGroupId || getCurrentCharAvatar());

/** @param {string} entity @returns {{ run: () => void, holds: () => boolean }} What Allow does, also after a load of the page. */
export function createAllowMediaAction(entity) {
    const holds = () => findOwner(entity) !== null;
    return {
        holds,
        run() {
            // Another character can get the file name of one that was deleted.
            if (!holds()) return;
            allowExternalMedia(entity);
            if (isOpenInConversation(entity)) {
                // The timeline draws only what changed, and none of its messages did.
                conversationState.lastRenderedConversationKey = '';
                scheduleTimelineRender();
            }
        },
    };
}

/**
 * The user can have opened another chat since the media was blocked, so the names come from the owner of the rule.
 * @param {string|null} entity The avatar of the character or the id of the group whose rule blocked the media. Null in a chat without one.
 */
export function showBlockedMedia(entity) {
    const owner = entity ? findOwner(entity) : null;
    if (entity && !owner) return;
    const openChat = !isOpenInConversation(entity) && entity === getCurrentEntityId() ? describeOpenChat() : null;
    const action = entity ? createAllowMediaAction(entity) : null;
    raiseNotice(`blocked-media:${entity}`, {
        type: 'warning',
        title: t`External media in “${openChat?.name || owner?.name || name2}” was blocked`,
        text: t`Enabling Ext. Media may allow external websites to see when you open this chat`,
        ...(owner && { from: owner.from }),
        ...(owner && openChat && { chat: openChat.chat }),
        ...(action && {
            button: { label: t`Allow`, run: action.run },
            action: { name: 'allow-media', values: { entity } },
            holds: action.holds,
        }),
    });
}
