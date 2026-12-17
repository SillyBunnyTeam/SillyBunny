import { jest, describe, test, expect } from '@jest/globals';
import { HAPTIC_KINDS, VIBRATION_MS, haptic } from '../../../public/scripts/sillybunny-haptics.js';

function fakeWindow({ host = null } = {}) {
    return { SillyBunnyShell: host ? { triggerHaptic: host } : undefined };
}

describe('haptic', () => {
    test('uses the native host and leaves the vibration API alone when the host takes the cue', () => {
        const triggerHaptic = jest.fn(() => true);
        const vibrate = jest.fn();

        const result = haptic('longPress', { win: fakeWindow({ host: triggerHaptic }), nav: { vibrate } });

        expect(result).toBe(true);
        expect(triggerHaptic).toHaveBeenCalledWith('longPress');
        expect(vibrate).not.toHaveBeenCalled();
    });

    test.each(HAPTIC_KINDS)('falls back to a short vibration for %s when there is no host', (kind) => {
        const vibrate = jest.fn(() => true);

        const result = haptic(kind, { win: fakeWindow(), nav: { vibrate } });

        expect(result).toBe(true);
        expect(vibrate).toHaveBeenCalledWith(VIBRATION_MS);
    });

    test('falls back to vibration when the shell exists but has no native host, as in a browser', () => {
        const vibrate = jest.fn(() => true);

        haptic('tap', { win: fakeWindow({ host: () => false }), nav: { vibrate } });

        expect(vibrate).toHaveBeenCalledWith(VIBRATION_MS);
    });

    test('keeps the 10 ms pulse that the vibrate-only callers used before', () => {
        expect(VIBRATION_MS).toBe(10);
    });

    test('does nothing in a browser without the vibration API', () => {
        expect(haptic('tap', { win: fakeWindow(), nav: {} })).toBe(false);
        expect(haptic('tap', { win: fakeWindow(), nav: undefined })).toBe(false);
        expect(haptic('tap', { win: undefined, nav: undefined })).toBe(false);
    });

    test('does not call vibrate before the page has had a user activation, which would log a browser intervention', () => {
        const vibrate = jest.fn();

        const result = haptic('tap', { win: fakeWindow(), nav: { vibrate, userActivation: { hasBeenActive: false } } });

        expect(result).toBe(false);
        expect(vibrate).not.toHaveBeenCalled();
    });

    test('vibrates once the page has had a user activation', () => {
        const vibrate = jest.fn(() => true);

        haptic('tap', { win: fakeWindow(), nav: { vibrate, userActivation: { hasBeenActive: true } } });

        expect(vibrate).toHaveBeenCalledWith(VIBRATION_MS);
    });

    test('never throws, whether the host or the vibration API throws', () => {
        const throwing = () => { throw new Error('refused'); };

        expect(() => haptic('tap', { win: fakeWindow({ host: throwing }), nav: { vibrate: throwing } })).not.toThrow();
        expect(haptic('tap', { win: fakeWindow({ host: throwing }), nav: { vibrate: throwing } })).toBe(false);
    });

    test('a kind that the host does not accept is sent as a tap', () => {
        const triggerHaptic = jest.fn(() => true);

        haptic('thump', { win: fakeWindow({ host: triggerHaptic }), nav: {} });
        haptic(undefined, { win: fakeWindow({ host: triggerHaptic }), nav: {} });

        expect(triggerHaptic).toHaveBeenNthCalledWith(1, 'tap');
        expect(triggerHaptic).toHaveBeenNthCalledWith(2, 'tap');
    });
});
