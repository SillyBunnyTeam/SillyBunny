/* eslint-disable playwright/no-standalone-expect -- Jest label contracts do not use a browser. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const { agentDestructiveActionCopy, agentSaveErrorCopy, companionLabels, companionSummary } = await import('../../../public/scripts/extensions/in-chat-agents/ui/agent-labels.js');

describe('companion editor and overview labels', () => {
    const config = { trigger: 'auto', displayMode: 'panel', format: 'markdown' };
    test.each([
        ['trigger', 'auto', 'Auto'], ['trigger', 'manual', 'Manual'],
        ['displayMode', 'card', 'Note card'], ['displayMode', 'panel', 'Tracker panel only'],
        ['displayMode', 'hidden', 'Hidden feedback note'],
        ['format', 'markdown', 'Markdown'], ['format', 'html', 'HTML'], ['format', 'text', 'Text'],
    ])('%s %s uses the editor label', (key, value, label) => {
        expect(companionLabels()[key]).toContainEqual([value, label]);
        expect(companionSummary({ ...config, [key]: value }, true).split(' · ')).toContain(label);
    });
    test.each(['trigger', 'displayMode', 'format'])('unknown %s falls back to raw, not another option', key => {
        expect(companionSummary({ ...config, [key]: 'future-value' }, false)).toContain('future-value');
    });
    test('optional batching and feedback reuse the editor labels only when enabled', () => {
        expect(companionSummary(config, true)).toBe('On · Auto · Tracker panel only · Markdown');
        expect(companionSummary({ ...config, batch: true, feedback: { enabled: true, depth: 3 } }, false))
            .toBe('Off · Auto · Tracker panel only · Markdown · Batch · Feed Recent Notes ×3');
    });
});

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
