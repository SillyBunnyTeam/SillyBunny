/** @jest-environment jsdom */
import { expect, test } from '@jest/globals';

import { parseLegacySamplingExclusions, resolveEffectiveParameterDecision } from '../../../public/scripts/sampling-parameter-policy.js';
import { samplingWireSubtitle } from '../../../public/scripts/sillybunny-sampling-wire.js';

test.each([
    [{ storedState: 'inherit' }, '', '', ''],
    [{ storedState: 'include' }, '', 'Sent', ''],
    [{ storedState: 'omit' }, '', '', 'Omitted'],
    [{ storedState: 'inherit', reason: 'capability-forbidden' }, '(Omitted: provider restriction)', '', ''],
])('shows the sampler policy state in its closed-row subtitle', (view, restriction, sent, omitted) => {
    expect(samplingWireSubtitle(view, restriction, { sent, omitted })).toBe(restriction || sent || omitted);
});

test('shows a legacy preset exclusion as omitted while keeping its inherited stored state', () => {
    const preset = { custom_exclude_body: '- temperature' };
    const view = resolveEffectiveParameterDecision('temperature', {
        backend: 'chat',
        source: 'custom',
        policy: { parameters: {} },
        legacyExclusions: parseLegacySamplingExclusions(preset.custom_exclude_body),
    });

    expect(view).toMatchObject({ storedState: 'inherit', action: 'omit', reason: 'legacy-exclusion' });
    expect(samplingWireSubtitle(view, '', { omitted: 'Omitted' })).toBe('Omitted');
});
