import { characters, doNewChat, getPastCharacterChats, selectCharacterById } from '../../script.js';
import { t } from '../i18n.js';
import { getLastChatMode } from '../sillybunny-chat-mode-memory.js';
import { conversationState } from '../sillybunny-conversation/state.js';
import { startTemporaryChat } from '../sillybunny-temporary-chat.js';
import { createAssistantActions } from './assistant-actions.js';

function reportFailure() {
    globalThis.toastr?.error(t`This chat couldn't open. Try again, or reload SillyBunny.`);
}

/** The same event that the Conversation workspace listens to for every other way out of it. */
function closeConversationWorkspace() {
    if (conversationState.conversationWorkspaceOpen) {
        window.dispatchEvent(new CustomEvent('sb:close-conversation-workspace'));
    }
}

function findCharacterId(avatar) {
    const characterId = characters.findIndex(character => character.avatar === avatar);
    if (characterId === -1) {
        throw new Error(`The library has no character with the avatar "${avatar}".`);
    }
    return characterId;
}

/**
 * Selecting another character and starting a new chat both leave a temporary chat through the same seam, which asks
 * first when the chat was written in. Conversation closes only once the selection is accepted, so a Cancel leaves the
 * user where they were.
 * A character with no chat file gets its first chat from the selection itself, so a second one is not started on top
 * of it. The list is read before the selection, because the selection is what creates that first file.
 * @param {string} avatar
 * @returns {Promise<boolean>}
 */
async function openRoleplayChat(avatar) {
    const characterId = findCharacterId(avatar);
    const hadChat = (await getPastCharacterChats(characterId)).length > 0;
    const selected = await selectCharacterById(characterId, { switchMenu: false, onAccepted: closeConversationWorkspace });
    if (!selected) {
        return false;
    }
    if (hadChat) {
        await doNewChat({ deleteCurrentChat: false });
    }
    return true;
}

/**
 * @param {string} avatar
 * @returns {Promise<boolean>}
 */
function openTemporaryChat(avatar) {
    return startTemporaryChat(findCharacterId(avatar));
}

/**
 * The actions of the assistant cards over the app.
 * @param {object} options
 * @param {(avatar: string, options: { chatId: string, groupId: string, enable: boolean }) => Promise<void>} options.openConversation
 *   Opens a Conversation thread from Home, which hides the panel while the workspace comes up.
 */
export function createAppAssistantActions({ openConversation }) {
    // A new Conversation is a new chat of the character's direct conversation, which Recent Chats lists.
    async function openConversationChat(avatar) {
        const [{ createConversationChat, ensureDirectConversation, getConversationChats, getConversationGroupIdForAvatar }, { getConversationModePersona }] = await Promise.all([
            import('../sillybunny-conversation/context.js'),
            import('../sillybunny-persona-memory.js'),
        ]);
        const personaId = getConversationModePersona() || undefined;
        const groupId = getConversationGroupIdForAvatar(avatar, { personaId });
        if (!groupId) {
            await ensureDirectConversation(avatar, { personaId });
        }
        const chat = createConversationChat(avatar, `Chat ${getConversationChats(avatar, { groupId, personaId }).length + 1}`, { groupId, personaId });
        if (!chat) {
            throw new Error(`No Conversation chat could be made for "${avatar}".`);
        }
        await openConversation(avatar, { chatId: chat.id, groupId: groupId || '', enable: true });
        return true;
    }

    return createAssistantActions({
        getLastMode: getLastChatMode,
        openRoleplayChat,
        openTemporaryChat,
        openConversationChat,
        reportFailure,
    });
}
