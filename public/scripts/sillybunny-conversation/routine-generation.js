import { t } from '../i18n.js';
import { StatedError } from '../sillybunny-request-errors.js';
import { SCHEDULE_GENERATION_MIN_RESPONSE_TOKENS, SCHEDULE_GENERATION_RESPONSE_TOKENS } from './constants.js';
import {
    getConversationGroupIdForAvatar,
    getConversationPersonaId,
} from './context.js';
import { conversationData } from './conversation-data-browser.js';
import { generateConversationRaw } from './generation.js';
import { formatPromptText } from './shared-helpers.js';
import { getRoutine, storeRoutineDays } from './schedule.js';
import { getSettings } from './settings-store.js';
import { parseScheduleResponse } from './schedule-utils.js';

/**
 * Makes a new routine for a character from its card, and turns the routine on. The old routine stays when the model
 * answers no schedule.
 * @param {string} avatar
 * @param {{ character: object, groupId?: string, personaId?: string }} options `character` is the card to make it from.
 * @throws {Error} When there is no card, or the model answers no schedule.
 */
export async function regenerateRoutine(avatar, { character, groupId, personaId } = {}) {
    if (!avatar || !character) {
        throw new Error('A routine is made from the card of the character, and no card was given.');
    }

    const schedule = await generateCharacterSchedule(character, { groupId, personaId });
    if (!schedule) {
        throw new StatedError(t`The model returned no routine. Try again`);
    }
    storeRoutineDays(avatar, schedule.days, { enabled: true, generatedAt: Date.now() });
}

/**
 * Turns the routine of a character on or off. The first time it is turned on the routine is made from the card; after
 * that the text that is stored is used again, also after it was turned off, so that a switch costs no request.
 * @param {string} avatar
 * @param {boolean} enabled
 * @param {{ character?: object, groupId?: string, personaId?: string }} [options] `character` is the card, needed when there is no routine text yet.
 * @throws {Error} When the routine has to be made and cannot be.
 */
export async function setRoutineEnabled(avatar, enabled, options = {}) {
    if (!avatar) {
        return;
    }

    const routine = getRoutine(avatar);
    if (!enabled) {
        if (routine) {
            conversationData.patchCharacter(avatar, { routine: { enabled: false } });
        }
        return;
    }
    if (routine?.text) {
        conversationData.patchCharacter(avatar, { routine: { enabled: true } });
        return;
    }
    await regenerateRoutine(avatar, options);
}

export async function generateCharacterSchedule(character, { groupId = getConversationGroupIdForAvatar(character?.avatar), personaId = getConversationPersonaId() } = {}) {
    if (!character) {
        return null;
    }

    const name = character.name || 'The character';
    const description = formatPromptText(character.description || '', 1800);
    const personality = formatPromptText(character.personality || '', 1200);

    const systemPrompt = [
        'You are a schedule generator. Create a realistic weekly schedule for a character based on their personality and description.',
        'Each time block must include a "status" field indicating availability:',
        '- "online": awake and available (free time, socializing, casual activities)',
        '- "idle": semi-available (eating, commuting, showering, cooking)',
        '- "dnd": busy / do not disturb (working, studying, training, in a meeting, focused tasks)',
        '- "offline": unavailable (sleeping, passed out, unconscious)',
        'RESPOND IN EXACTLY THIS JSON FORMAT (no markdown, no code blocks, just raw JSON):',
        '{"days":{"0":[{"time":"08:00-12:00","activity":"working","status":"dnd"}],"1":[],"2":[],"3":[],"4":[],"5":[],"6":[]}}',
        'Days are keyed 0=Sunday through 6=Saturday. Cover each day with several blocks spanning a full 24 hours including sleep.',
    ].join('\n');

    const promptParts = [`Character name: ${name}`];
    if (description) {
        promptParts.push(`Description: ${description}`);
    }
    if (personality) {
        promptParts.push(`Personality: ${personality}`);
    }
    promptParts.push('Generate the weekly schedule JSON now.');

    const settings = getSettings(character.avatar, { groupId, personaId });
    const response = await generateConversationRaw({
        prompt: promptParts.join('\n\n'),
        systemPrompt,
        responseLengthCeiling: SCHEDULE_GENERATION_RESPONSE_TOKENS,
        responseLengthFloor: SCHEDULE_GENERATION_MIN_RESPONSE_TOKENS,
        trimNames: false,
        cacheScope: 'conversation-mode-schedule',
    }, settings);

    return parseScheduleResponse(response);
}
