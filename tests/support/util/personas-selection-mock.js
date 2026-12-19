/**
 * Minimal `personas.js` mock double for Conversation Mode unit tests that only
 * exercise object-form appendix selections (array-form migration is tested
 * against the real `personas.js` module).
 * @param {Record<string, unknown>} [overrides]
 */
export function createPersonasSelectionMock(overrides = {}) {
    return {
        user_avatar: 'active.png',
        normalizePersonaAppendixSelections: descriptor => descriptor?.activeAppendices ?? {},
        ...overrides,
    };
}
