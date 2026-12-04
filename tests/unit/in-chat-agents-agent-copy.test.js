import { describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => `${text}${part}${values[index] ?? ''}`, ''),
    translate: text => text,
}));

const { agentDestructiveActionCopy, agentSaveErrorCopy } = await import('../../public/scripts/extensions/in-chat-agents/ui/agent-copy.js');

describe('Agent dialog and error copy', () => {
    test('Delete and Restore Default have one heading, body and button each, for the row menu and the editor alike', () => {
        expect(agentDestructiveActionCopy('delete')).toEqual({
            heading: 'Delete Agent',
            text: 'Deleting an agent turns it off everywhere and cannot be undone.',
            confirmLabel: 'Delete',
        });
        expect(agentDestructiveActionCopy('restore-default')).toEqual({
            heading: 'Restore Default',
            text: 'The agent returns to its bundled version and keeps its connection profile and model.',
            confirmLabel: 'Restore Default',
        });
    });

    test('the editor error line has one text for a failed save and one for a failed refresh after the save', () => {
        expect(agentSaveErrorCopy('save-failed')).toBe('The agent could not be saved.');
        expect(agentSaveErrorCopy('refresh-failed')).toBe('The agent was saved, but the list could not be refreshed.');
    });
});
