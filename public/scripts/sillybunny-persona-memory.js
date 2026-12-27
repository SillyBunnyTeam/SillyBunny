/**
 * Which persona belongs to the chat on screen: in Roleplay the one that last wrote in the chat, in Conversation mode the
 * one that the mode used last.
 *
 * The app has one active persona, which `personas.js` owns. Conversation mode borrows it, so the persona of Roleplay is held
 * here from the moment Conversation mode takes over until its workspace closes. `personas.js` hands in what this module needs
 * of the app, because an import of it would make an import cycle.
 */

const CONVERSATION_PERSONA_KEY = 'ConversationMode_LastPersona';

/**
 * @typedef {object} PersonaHost
 * @property {() => string} getPersona The active persona.
 * @property {(personaId: string, options: { autoLock: boolean, refreshGreeting: boolean }) => Promise<void>} setPersona Changes it without a toast.
 * @property {() => Promise<unknown>} loadChatPersona Chooses the persona of the open Roleplay chat again.
 * @property {() => { id: string|undefined, messages: ChatMessage[], lockedPersona: string|undefined }} getChat The open Roleplay chat.
 * @property {(source: string) => { type: string|null, file: string }|null} parseAvatarSource
 * @property {{ personas: Record<string, string>, sb_persona_chat_memory?: boolean }} settings
 * @property {{ getItem: (key: string) => string|null, setItem: (key: string, value: string) => void }} storage
 */

/** @type {PersonaHost|null} */
let host = null;
let conversationOpen = false;
/** @type {{ personaId: string, chatId: string|undefined }|null} */
let heldRoleplay = null;

const isKnownPersona = personaId => Boolean(personaId) && Object.hasOwn(host.settings.personas ?? {}, personaId);

/** Settings from before the switch existed have no value, which means on. */
export function isPersonaMemoryOn() {
    return host.settings.sb_persona_chat_memory !== false;
}

/**
 * The persona of the last user message that names one which still exists.
 * @param {ChatMessage[]} messages
 * @param {(personaId: string) => boolean} [exists]
 * @returns {string} Empty when no message names one.
 */
export function findLastWrittenPersona(messages, exists = isKnownPersona) {
    for (let index = messages.length - 1; index >= 0; index--) {
        const source = messages[index]?.is_user ? host.parseAvatarSource(messages[index].force_avatar) : null;
        if (source?.type === 'persona' && exists(source.file)) {
            return source.file;
        }
    }
    return '';
}

/** The persona that the open chat names itself: the one that is locked to it, or else the one that it remembers. */
export function findPersonaOfChat() {
    const { lockedPersona, messages } = host.getChat();
    if (isKnownPersona(lockedPersona)) {
        return lockedPersona;
    }
    return isPersonaMemoryOn() ? findLastWrittenPersona(messages) : '';
}

/** Whether Conversation mode has the active persona, so that a change of it says nothing about the Roleplay chat. */
export function isRoleplayPersonaHeld() {
    return heldRoleplay !== null;
}

/** Whether the Roleplay chat gets its persona back whatever Conversation mode does. */
export function isRoleplayPersonaKept() {
    return isRoleplayPersonaHeld() && isPersonaMemoryOn();
}

/** Call before Conversation mode changes the active persona. */
export function holdRoleplayPersona() {
    heldRoleplay ??= { personaId: host.getPersona(), chatId: host.getChat().id };
}

/** Gives Roleplay its persona back. Does nothing while the workspace is open. */
export function returnRoleplayPersona() {
    if (!heldRoleplay || conversationOpen) {
        return;
    }
    const { personaId, chatId } = heldRoleplay;
    const { id, lockedPersona } = host.getChat();
    heldRoleplay = null;
    if (!isPersonaMemoryOn()) {
        if (isKnownPersona(lockedPersona)) {
            void host.setPersona(lockedPersona, { autoLock: true, refreshGreeting: true });
        }
        return;
    }
    const sameChat = chatId === id;
    if (isKnownPersona(personaId)) {
        void host.setPersona(personaId, { autoLock: false, refreshGreeting: !sameChat });
        if (sameChat) {
            return;
        }
    }
    void host.loadChatPersona();
}

/** The persona that Conversation mode opens with when nothing names one. */
export function getConversationModePersona() {
    const personaId = isPersonaMemoryOn() ? host.storage.getItem(CONVERSATION_PERSONA_KEY) : '';
    return isKnownPersona(personaId) ? personaId : host.getPersona();
}

/** Call when the active persona has changed. */
export function rememberConversationPersona() {
    if (conversationOpen && isPersonaMemoryOn()) {
        host.storage.setItem(CONVERSATION_PERSONA_KEY, host.getPersona());
    }
}

/** @param {PersonaHost} personaHost */
export function initPersonaMemory(personaHost) {
    host = personaHost;
    // Every conversation that opens sends this event again.
    window.addEventListener('sb:conversation-workspace-state-changed', (event) => {
        conversationOpen = event.detail?.open === true;
        if (conversationOpen) {
            holdRoleplayPersona();
            rememberConversationPersona();
        } else {
            returnRoleplayPersona();
        }
    });
}
