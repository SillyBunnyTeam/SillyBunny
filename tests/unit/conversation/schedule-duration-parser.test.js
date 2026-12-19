/** @jest-environment jsdom */
import { describe, expect, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';

const pub = rel => fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url));
const { parseDurationToMs } = await import(pub('scripts/sillybunny-conversation/schedule-utils.js'));

describe('duration parser', () => {
    test('parseDurationToMs parses prefixed and explicit duration expressions accurately', () => {
        expect(parseDurationToMs('about 1h 30m')).toBe(90 * 60 * 1000);
        expect(parseDurationToMs('about 1h30m')).toBe(90 * 60 * 1000);
        expect(parseDurationToMs('45m')).toBe(45 * 60 * 1000);
        expect(parseDurationToMs('in 45m')).toBe(45 * 60 * 1000);
        expect(parseDurationToMs('2h')).toBe(120 * 60 * 1000);
        expect(parseDurationToMs('1h 15m')).toBe(75 * 60 * 1000);
        expect(parseDurationToMs('for 1 hour and 20 minutes')).toBe(80 * 60 * 1000);
        expect(parseDurationToMs('1hello')).toBe(0);
        expect(parseDurationToMs('300ms')).toBe(0);
        expect(parseDurationToMs('not a duration')).toBe(0);
        expect(parseDurationToMs('')).toBe(0);
    });
});
