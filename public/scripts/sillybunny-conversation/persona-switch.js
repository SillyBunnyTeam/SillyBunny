import { setUserAvatar } from '../personas.js';
import { holdRoleplayPersona } from '../sillybunny-persona-memory.js';
import { getConversationPersonaId } from './context.js';

export async function switchConversationPersona(personaId) {
    const targetPersonaId = getConversationPersonaId(personaId);
    if (!targetPersonaId) {
        return false;
    }

    if (targetPersonaId !== getConversationPersonaId()) {
        holdRoleplayPersona();
        await setUserAvatar(targetPersonaId, { toastPersonaNameChange: false });
    }
    return targetPersonaId === getConversationPersonaId();
}
