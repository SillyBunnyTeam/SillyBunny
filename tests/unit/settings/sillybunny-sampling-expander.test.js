/** @jest-environment jsdom */
import { expect, test } from '@jest/globals';

import { samplingWireSubtitle } from '../../../public/scripts/sillybunny-sampling-wire.js';

test.each([
    [{ storedState: 'inherit' }, '', '', ''],
    [{ storedState: 'include' }, '', 'Sent', ''],
    [{ storedState: 'omit' }, '', '', 'Omitted'],
    [{ storedState: 'inherit', reason: 'capability-forbidden' }, '(Omitted: provider restriction)', '', ''],
])('shows the sampler policy state in its closed-row subtitle', (view, restriction, sent, omitted) => {
    expect(samplingWireSubtitle(view, restriction, { sent, omitted })).toBe(restriction || sent || omitted);
});
