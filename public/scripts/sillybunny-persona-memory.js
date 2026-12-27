/**
 * Which persona belongs to the chat on screen: in Roleplay the one that last wrote in the chat, in Conversation mode the
 * one that the mode used last.
 *
 * The app has one active persona, which `personas.js` owns. Conversation mode borrows it, so the persona of Roleplay is held
 * here from the moment Conversation mode takes over until its workspace closes. `personas.js` hands in what this module needs
 * of the app, because an import of it would make an import cycle.
 */

const CONVERSATION_PERSONA_KEY = 'ConversationMode_LastPersona';
const WORKSPACE_LISTENER_KEY = Symbol.for('sillybunny.personaMemoryWorkspaceListener');

/**
 * @typedef {object} PersonaHost
 * @property {() => string} getPersona The active persona.
 * @property {(personaId: string, options: { autoLock: boolean, refreshGreeting: boolean, toastTemporaryLock?: boolean }) => Promise<void>} setPersona Changes it without a toast.
 * @property {() => Promise<unknown>} loadChatPersona Chooses the persona of the open Roleplay chat again.
 * @property {() => { id: string|undefined, messages: ChatMessage[], lockedPersona: string|undefined }} getChat The open Roleplay chat.
 * @property {(source: string) => { type: string|null, file: string }|null} parseAvatarSource
 * @property {{ personas: Record<string, string>, sb_persona_chat_memory?: boolean }} settings
 * @property {{ getItem: (key: string) => string|null, setItem: (key: string, value: string) => void }} storage
 */

/** @type {PersonaHost|null} */
let host = null;
let conversationOpen = false;
let returnGeneration = 0;
/** @type {{ personaId: string, chatId: string|undefined }|null} */
let heldRoleplay = null;

const isKnownPersona = personaId => Boolean(host && personaId) && Object.hasOwn(host.settings.personas ?? {}, personaId);

/** Missing values default to on so existing saved settings keep chat memory enabled. */
export function isPersonaMemoryOn() {
    return host?.settings?.sb_persona_chat_memory !== false;
}

/**
 * The persona of the last user message that names one which still exists.
 * @param {ChatMessage[]} messages
 * @param {(personaId: string) => boolean} [exists]
 * @returns {string} Empty when no message names one.
 */
export function findLastWrittenPersona(messages, exists = isKnownPersona) {
    if (!host || !Array.isArray(messages)) {
        return '';
    }
    for (let index = messages.length - 1; index >= 0; index--) {
        const source = messages[index]?.is_user ? host.parseAvatarSource(messages[index].force_avatar) : null;
        if (source?.type === 'persona' && exists(source.file)) {
            return source.file;
        }
    }
    return '';
}

export function findPersonaOfChat() {
    if (!host) {
        return '';
    }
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
    if (!host) {
        return;
    }
    heldRoleplay ??= { personaId: host.getPersona(), chatId: host.getChat().id };
}

/** Does nothing while the Conversation workspace is open, so exit paths can call it unconditionally. */
export function returnRoleplayPersona() {
    if (!heldRoleplay || conversationOpen || !host) {
        return;
    }
    const { personaId, chatId } = heldRoleplay;
    const { id, lockedPersona } = host.getChat();
    const generation = ++returnGeneration;
    heldRoleplay = null;
    if (!isPersonaMemoryOn()) {
        if (isKnownPersona(lockedPersona)) {
            void host.setPersona(lockedPersona, { autoLock: true, refreshGreeting: true });
        }
        return;
    }
    const sameChat = chatId === id;
    if (sameChat || !id) {
        if (isKnownPersona(personaId)) {
            void host.setPersona(personaId, { autoLock: false, refreshGreeting: false, toastTemporaryLock: false });
            return;
        }
        if (id) {
            void host.loadChatPersona();
        }
        return;
    }
    // Load the new Roleplay chat's own persona first so locked/connected greetings refresh once with no spurious fallback toast.
    void (async () => {
        try {
            const personaBeforeLoad = host.getPersona();
            const selected = await host.loadChatPersona();
            if (selected || generation !== returnGeneration || conversationOpen || heldRoleplay !== null || host.getChat().id !== id || host.getPersona() !== personaBeforeLoad) {
                return;
            }
            if (isKnownPersona(personaId)) {
                await host.setPersona(personaId, { autoLock: false, refreshGreeting: false, toastTemporaryLock: false });
            }
        } catch (error) {
            console.warn('Persona memory: failed to restore Roleplay persona', error);
        }
    })();
}

export function getConversationModePersona() {
    if (!host) {
        return '';
    }
    const personaId = isPersonaMemoryOn() ? host.storage.getItem(CONVERSATION_PERSONA_KEY) : '';
    return isKnownPersona(personaId) ? personaId : host.getPersona();
}

export function rememberConversationPersona() {
    if (host && conversationOpen && isPersonaMemoryOn()) {
        host.storage.setItem(CONVERSATION_PERSONA_KEY, host.getPersona());
    }
}

/** @param {PersonaHost} personaHost */
export function initPersonaMemory(personaHost) {
    host = personaHost;
    conversationOpen = false;
    heldRoleplay = null;
    returnGeneration = 0;
    // Every conversation that opens sends this event again; replace any prior listener so repeated mounts do not leak.
    if (typeof window === 'undefined') {
        return () => {};
    }
    const previous = window[WORKSPACE_LISTENER_KEY];
    if (previous) {
        window.removeEventListener('sb:conversation-workspace-state-changed', previous);
    }
    const onWorkspaceState = (event) => {
        conversationOpen = event.detail?.open === true;
        if (conversationOpen) {
            holdRoleplayPersona();
            rememberConversationPersona();
        } else {
            returnRoleplayPersona();
        }
    };
    window[WORKSPACE_LISTENER_KEY] = onWorkspaceState;
    window.addEventListener('sb:conversation-workspace-state-changed', onWorkspaceState);
    return () => {
        window.removeEventListener('sb:conversation-workspace-state-changed', onWorkspaceState);
        if (window[WORKSPACE_LISTENER_KEY] === onWorkspaceState) {
            delete window[WORKSPACE_LISTENER_KEY];
        }
    };
}
