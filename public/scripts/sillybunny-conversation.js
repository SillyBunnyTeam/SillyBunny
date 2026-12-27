import './sillybunny-conversation/init.js';
import { getConversationModePersona } from './sillybunny-persona-memory.js';
import {
    deleteConversationWelcomeChat as deleteWelcomeChat,
    renameConversationChat as renameChat,
} from './sillybunny-conversation/context.js';
import {
    disableConversationModeForCurrentCharacter,
    openConversationWorkspaceForAvatar,
    openConversationWorkspaceFromRequest,
} from './sillybunny-conversation/lazy-parts.js';

export {
    loadConversationWelcomeChats,
} from './sillybunny-conversation/settings-store.js';

const withModePersona = (options = {}) => ({ personaId: getConversationModePersona() || undefined, ...options });

export function renameConversationChat(avatar, chatId, name, options) {
    return renameChat(avatar, chatId, name, withModePersona(options));
}

export function deleteConversationWelcomeChat(avatar, chatId, options) {
    return deleteWelcomeChat(avatar, chatId, withModePersona(options));
}

export function openWelcomeConversation(avatar, { chatId = '', groupId = null, showToast = false, enable = false } = {}) {
    return openConversationWorkspaceFromRequest({ avatar, chatId, groupId, showToast, enable });
}

export {
    disableConversationModeForCurrentCharacter,
    openConversationWorkspaceForAvatar,
};
