/** What each chat mode offers in the quick switcher, and where it keeps the selection of the Scenario Notes. */

import { t } from '../i18n.js';
import { getPersonaActiveAppendixIds, getPersonaAppendixList, setPersonaAppendicesActive, user_avatar } from '../personas.js';
import { conversationState } from '../sillybunny-conversation/state.js';

async function editNotes() {
    const { openPersonaEditor } = await import('../sillybunny-persona-editor.js');
    await openPersonaEditor({ avatarId: user_avatar, section: 'notes' });
}

function reportFailure(error) {
    console.error('[SillyBunny] Could not open the Scenario Notes:', error);
    globalThis.toastr?.error(error?.message ?? String(error));
}

const edit = () => { editNotes().catch(reportFailure); };

function getRoleplayMode() {
    return {
        title: t`Quick Switcher`,
        views: ['personas', 'characters', 'groups'],
        trigger: document.getElementById('sb-persona-bubble'),
        notes: {
            list: () => getPersonaAppendixList(user_avatar),
            active: () => getPersonaActiveAppendixIds(user_avatar),
            set: ids => setPersonaAppendicesActive(user_avatar, ids),
            edit,
        },
    };
}

/** Conversation mode has a list of conversations of its own, so its switcher offers personas only. */
async function getConversationMode() {
    const [personas, context, { switchConversationPersona }, { updateUserFooter }] = await Promise.all([
        import('../sillybunny-conversation/personas.js'),
        import('../sillybunny-conversation/context.js'),
        import('../sillybunny-conversation/persona-switch.js'),
        import('../sillybunny-conversation/pickers.js'),
    ]);
    const scope = () => {
        const avatar = context.getCurrentCharAvatar();
        return { avatar, groupId: context.getConversationGroupIdForAvatar(avatar), personaId: user_avatar };
    };
    return {
        title: t`Switch Persona`,
        views: ['personas'],
        trigger: document.querySelector('[data-sb-conversation-action="open-persona-menu"]'),
        notes: {
            list: () => personas.getConversationPersonaAppendices(user_avatar),
            active: () => personas.getActiveConversationPersonaAppendixIds(user_avatar, scope()),
            set: ids => {
                personas.setActiveConversationPersonaAppendixIds(user_avatar, ids, scope());
                updateUserFooter();
            },
            edit,
        },
        pick: async item => {
            if (await switchConversationPersona(item.id)) updateUserFooter();
        },
    };
}

/** The mode of the chat that is open. */
export async function getSwitcherMode() {
    return conversationState.conversationWorkspaceOpen ? getConversationMode() : getRoleplayMode();
}
