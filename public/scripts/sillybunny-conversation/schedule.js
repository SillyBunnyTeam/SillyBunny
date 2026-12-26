import { SCHEDULE_STATUSES } from './constants.js';
import {
    getConversationPersonaId,
    getCurrentCharAvatar,
} from './context.js';
import { conversationData } from './conversation-data-browser.js';
import { runtimeStatusOverrides } from './state.js';
import {
    getCurrentActivityFromSchedule as getCurrentActivityFromScheduleBase,
    parseScheduleResponse,
} from './schedule-utils.js';

export {
    parseDurationToMs,
} from './schedule-utils.js';

export function getConversationRuntimeStatusKey(avatar, personaId = getConversationPersonaId()) {
    return `${getConversationPersonaId(personaId)}\u001f${String(avatar || '').trim()}`;
}

export function getCurrentActivityFromSchedule(schedule, avatar = getCurrentCharAvatar(), now = new Date(), { personaId = getConversationPersonaId() } = {}) {
    return getCurrentActivityFromScheduleBase(schedule, getConversationRuntimeStatusKey(avatar, personaId), now, runtimeStatusOverrides);
}

/**
 * The routine of a character, as `characters.json` holds it: `enabled`, `text` (the schedule as JSON, `{ "days": ... }`,
 * so that its form can change without a change of the file) and `generatedAt`. A character has one routine for every
 * persona and every conversation, and it is off until the user turns it on.
 * @returns {{ enabled: boolean, text: string, generatedAt: number }|null} Null for a character that has never had one.
 */
export function getRoutine(avatar) {
    const routine = avatar ? conversationData.characterState(avatar).routine : null;
    if (!routine) {
        return null;
    }
    return {
        enabled: routine.enabled === true,
        text: typeof routine.text === 'string' ? routine.text : '',
        generatedAt: routine.generatedAt ?? 0,
    };
}

/** The schedule of a character that has its routine on; a routine that is off or whose text does not parse is no schedule. */
export function getStoredSchedule(avatar = getCurrentCharAvatar()) {
    const routine = getRoutine(avatar);
    if (!routine?.enabled || !routine.text) {
        return null;
    }

    try {
        const schedule = JSON.parse(routine.text);
        return schedule && typeof schedule === 'object' && !Array.isArray(schedule) ? { ...schedule, generatedAt: routine.generatedAt } : null;
    } catch {
        return null;
    }
}

function createMissingScheduleError(subject) {
    return new Error(`${subject} holds no schedule: it needs a time range and an activity in at least one day.`);
}

export function storeRoutineDays(avatar, days, extra) {
    const text = JSON.stringify({ days });
    conversationData.patchCharacter(avatar, { routine: { ...extra, text } });
}

/**
 * Replaces the text of the routine with one that the user wrote. A text that reads as a schedule is stored in the form
 * of a generated routine; any other text is refused and the old one stays. The switch of the routine is not touched.
 * @throws {Error} When the text holds no schedule.
 */
export function setRoutineText(avatar, text) {
    const schedule = parseScheduleResponse(text);
    if (!avatar || !schedule) {
        throw createMissingScheduleError('This text');
    }
    storeRoutineDays(avatar, schedule.days, getRoutine(avatar) ? {} : { generatedAt: Date.now() });
}

/** The status that the user set for a character, or null while it follows its routine. */
export function getStatusOverride(avatar) {
    const status = avatar ? conversationData.characterState(avatar).statusOverride : null;
    return SCHEDULE_STATUSES.includes(status) ? status : null;
}

/**
 * What a character is doing now. The status that the user set wins; without one the character follows what it set for
 * itself with `[schedule_update]` while that lasts, then its routine, and a character with neither is online.
 * @returns {{ status: string, activity: string|null, source: 'manual'|'override'|'schedule'|'default' }} `source` is
 * `manual` for a status that needs no activity text (the user's status, and a character without a routine), so
 * `activity` is null there; the caller words it.
 */
export function getCharacterStatus(avatar, now = new Date(), { personaId = getConversationPersonaId() } = {}) {
    const override = getStatusOverride(avatar);
    if (override) {
        return { status: override, activity: null, source: 'manual' };
    }

    const schedule = getStoredSchedule(avatar);
    const current = getCurrentActivityFromSchedule(schedule, avatar, now, { personaId });
    return !schedule && current.source === 'default' ? { status: 'online', activity: null, source: 'manual' } : current;
}

/**
 * @param {string} avatar
 * @param {string|null} status One of the four statuses, or null to follow the routine again.
 * @throws {Error} For any other value.
 */
export function setStatusOverride(avatar, status) {
    if (status !== null && !SCHEDULE_STATUSES.includes(status)) {
        throw new Error(`"${status}" is not a status. Use one of ${SCHEDULE_STATUSES.join(', ')}, or null.`);
    }
    conversationData.patchCharacter(avatar, { statusOverride: status });
}

