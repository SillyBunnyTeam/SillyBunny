import { describe, expect, test } from '@jest/globals';
import { KINDS } from '../../support/helpers/keyboard-baseline.js';
import { SURFACES } from '../../support/helpers/surfaces/index.js';
import { INTENDED, intendedFor } from '../../support/helpers/surfaces/intended-gaps.js';

const units = new Set(SURFACES.flatMap(surface => [surface.id, ...(surface.states ?? []).map(state => `${surface.id}~${state.id}`)]));

describe('the keyboard gaps that a decision makes intended', () => {
    test('every key names a surface of the registry, or a state of one', () => {
        expect(Object.keys(INTENDED).filter(key => !units.has(key))).toEqual([]);
    });

    test('every entry names a check and a kind that the audit has, and the decision that makes it so', () => {
        const bad = Object.entries(INTENDED).flatMap(([key, entries]) => entries
            .filter(entry => !KINDS[entry.check]?.includes(entry.kind) || entry.decision.trim().length <= 40)
            .map(entry => `${key}: ${entry.check}/${entry.kind}`));
        expect(bad).toEqual([]);
    });

    test('the list is sorted, so that a diff shows one change for one surface', () => {
        const keys = Object.keys(INTENDED);
        expect(keys).toEqual([...keys].sort());
    });

    test('an entry covers its check and kind on its own unit, and nothing else', () => {
        expect(intendedFor({ surface: 'home.welcome.first-run', check: 'escape', kind: 'no-close' })?.decision).toMatch(/Cancel/);
        expect(intendedFor({ surface: 'home.welcome.first-run', stateId: 'persona-page', check: 'escape', kind: 'no-close' })).toBeDefined();
        expect(intendedFor({ surface: 'home.welcome.first-run', check: 'escape', kind: 'focus-lost' })).toBeUndefined();
        expect(intendedFor({ surface: 'home.welcome.reopened', check: 'escape', kind: 'no-close' })).toBeUndefined();
    });
});
