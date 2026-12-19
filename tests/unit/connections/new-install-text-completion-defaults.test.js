import { readFileSync } from 'node:fs';
import { expect, test } from '@jest/globals';

const shipped = JSON.parse(readFileSync(new URL('../../../default/content/settings.json', import.meta.url), 'utf8'));

test('a new install starts Text Completion at a 32k context and a 2048-token response', () => {
    expect(shipped).toMatchObject({ max_context: 32768, amount_gen: 2048 });
});

test('a new install fits the 32k context to the backend where SillyBunny can read its limit', () => {
    expect(shipped.horde_settings.auto_adjust_context_length).toBe(true);
    expect(shipped.power_user.context_size_derived).toBe(true);
});
