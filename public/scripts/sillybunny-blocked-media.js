/*
 * SillyBunny: the message that media from another website was kept out of a chat. It names the chat, and its button allows the media of that
 * character or group, which is what the Ext. Media button does. It loads with the first media that is blocked.
 */

import { allowExternalMedia } from './chats.js';
import { t } from './i18n.js';
import { describeOpenChat } from './server-generations.js';
import { scheduleTimelineRender } from './sillybunny-conversation/render-scheduler.js';
import { conversationState } from './sillybunny-conversation/state.js';
import { readOpenChat } from './sillybunny-open-chat.js';
import { raiseNotice } from './sillybunny-request-errors.js';

/** What Allow does, also after a load of the page. @param {string} entity */
export function allowBlockedMedia(entity) {
    allowExternalMedia(entity);
    if (conversationState.conversationWorkspaceOpen) {
        // The timeline draws only what changed, and none of its messages did.
        conversationState.lastRenderedConversationKey = '';
        scheduleTimelineRender();
    }
}

/** @param {string|null} entity The avatar of the character or the id of the group whose setting blocked the media. Null without one. */
export function showBlockedMedia(entity) {
    const openChat = readOpenChat();
    const name = conversationState.conversationWorkspaceOpen ? openChat?.name : describeOpenChat().name;
    raiseNotice(`blocked-media:${entity}`, {
        type: 'warning',
        title: t`External media in “${name ?? ''}” was blocked`,
        text: t`Enabling Ext. Media may allow external websites to see when you open this chat`,
        from: openChat?.from,
        ...(entity && {
            button: { label: t`Allow`, run: () => allowBlockedMedia(entity) },
            action: { name: 'allow-media', values: { entity } },
        }),
    });
}
