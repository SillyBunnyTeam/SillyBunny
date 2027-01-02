/*
 * SillyBunny: the chat that is open, for the notification centre: a Roleplay chat with a character or a group, or a Conversation. A page of
 * the shell or the character drawer can lie over it, and Conversation mode lies over the Roleplay chat.
 */

import { characters, event_types, eventSource, getGeneratingModel, name1, online_status, this_chid } from '../script.js';
import { groups, selected_group } from './group-chats.js';
import { CONNECTION_ATTRIBUTE } from './sillybunny-connection-state.js';
import { getConversationGroupById, getCurrentCharacter } from './sillybunny-conversation/context.js';
import { getConnectionProfiles } from './sillybunny-conversation/personas.js';
import { getSettings } from './sillybunny-conversation/settings-store.js';
import { conversationState } from './sillybunny-conversation/state.js';
import { isHomeActive } from './sillybunny-home-state.js';

const isPageOpen = () => document.documentElement.dataset.sbSettingsOpen === 'true' || Boolean(document.querySelector('#right-nav-panel.openDrawer'));

/** Whether the open Conversation is there to see. A narrow window shows its list in its place. @param {string} selector What it has to show. */
export const isShownInConversation = selector => conversationState.conversationWorkspaceOpen && !isPageOpen()
    && !document.querySelector('#sheld[data-sb-conversation-layout="pages"][data-sb-conversation-page="list"]')
    && Boolean(document.querySelector(`#sb_conversation_timeline ${selector}`)?.getClientRects().length);

/** Whether something lies over the Roleplay chat. */
export const isChatCovered = () => isPageOpen() || conversationState.conversationWorkspaceOpen;

/** Runs when something may have come over the open chat or gone from it. @param {() => void} listener */
export function followChatCover(listener) {
    const observer = new MutationObserver(listener);
    for (const [node, ...attributes] of /** @type {[Element|null, ...string[]][]} */ ([
        [document.documentElement, 'data-sb-settings-open'],
        [document.getElementById('sheld'), 'data-sb-conversation-mode', 'data-sb-conversation-page', 'data-sb-conversation-layout'],
        [document.getElementById('right-nav-panel'), 'class'],
    ])) {
        if (node) observer.observe(node, { attributes: true, attributeFilter: attributes });
    }
}

/**
 * Whose chat is open, or null on Home and without a chat.
 * @returns {{ name: string, from: import('./sillybunny-toast-form.js').MessageSource, model: string }|null}
 */
function readOwner() {
    if (conversationState.conversationWorkspaceOpen) {
        const group = getConversationGroupById(conversationState.conversationSelectedGroupId);
        const character = getCurrentCharacter();
        if (!character) return null;
        const profileName = getSettings(character.avatar, { groupId: group?.id ?? null })?.connection_profile;
        const profile = profileName ? getConnectionProfiles().find(({ name }) => name === profileName) : null;
        const model = profile?.model || getGeneratingModel();
        return group ? { name: group.name, from: { conversation: group.id }, model } : { name: character.name, from: { avatar: character.avatar }, model };
    }
    if (isHomeActive()) return null;
    const group = selected_group ? groups.find(({ id }) => id === selected_group) : null;
    const owner = group ?? characters[this_chid];
    if (!owner) return null;
    return { name: owner.name, from: group ? { group: group.id } : { avatar: owner.avatar }, model: getGeneratingModel() };
}

/**
 * @typedef {object} OpenChat
 * @property {string} name
 * @property {import('./sillybunny-toast-form.js').MessageSource} from
 * @property {string} persona Who the user is in it.
 * @property {string} model Which model answers, by the whole name that the API uses. Empty without a connection.
 * @property {'connecting'|'offline'|'online'} connection
 * @property {boolean} isCovered A page lies over it.
 */

/** @returns {OpenChat|null} */
export function readOpenChat() {
    const owner = readOwner();
    if (!owner) return null;
    const connection = /** @type {OpenChat['connection']} */ (document.documentElement.getAttribute(CONNECTION_ATTRIBUTE) ?? 'offline');
    return { ...owner, model: online_status === 'no_connection' ? '' : String(owner.model ?? ''), persona: name1, connection, isCovered: isPageOpen() };
}

/** Closes the pages that lie over the open chat. Conversation mode stays when the open chat is a Conversation. */
export function showOpenChat() {
    const shell = globalThis.SillyBunnyShell;
    if (conversationState.conversationWorkspaceOpen) shell?.closePages();
    else shell?.showChat();
}

/** Runs when `readOpenChat()` may answer something else. @param {() => void} listener */
export function followOpenChat(listener) {
    followChatCover(listener);
    new MutationObserver(listener).observe(document.documentElement, { attributes: true, attributeFilter: [CONNECTION_ATTRIBUTE] });
    const { CHAT_CHANGED, CHARACTER_RENAMED, GROUP_UPDATED, PERSONA_CHANGED, PERSONA_RENAMED, MAIN_API_CHANGED, CHATCOMPLETION_SOURCE_CHANGED, CHATCOMPLETION_MODEL_CHANGED, CONNECTION_PROFILE_LOADED, SETTINGS_UPDATED } = event_types;
    for (const event of [CHAT_CHANGED, CHARACTER_RENAMED, GROUP_UPDATED, PERSONA_CHANGED, PERSONA_RENAMED, MAIN_API_CHANGED, CHATCOMPLETION_SOURCE_CHANGED, CHATCOMPLETION_MODEL_CHANGED, CONNECTION_PROFILE_LOADED, SETTINGS_UPDATED]) {
        eventSource.on(event, listener);
    }
    for (const event of ['sb:conversation-workspace-state-changed', 'sb:conversation-opened']) window.addEventListener(event, listener);
}
