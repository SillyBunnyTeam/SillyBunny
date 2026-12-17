/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../../../public/lib.js', () => ({
    moment: () => ({ format: () => '' }),
    DOMPurify: { sanitize: value => value },
    Readability: class {},
    isProbablyReaderable: () => false,
    lodash: {},
}));
await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
    getContext: () => ({}),
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    animation_duration: 0,
    characters: [],
    getRequestHeaders: () => ({}),
    processDroppedFiles: jest.fn(),
    this_chid: undefined,
    user_avatar: '',
}));
await jest.unstable_mockModule('../../../public/scripts/RossAscends-mods.js', () => ({
    isMobile: () => false,
}));
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    collapseNewlines: value => value,
    power_user: {},
}));
await jest.unstable_mockModule('../../../public/scripts/constants.js', () => ({
    debounce_timeout: { quick: 0, relaxed: 0 },
}));
await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    Popup: class {},
    POPUP_RESULT: {},
    POPUP_TYPE: {},
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({
    confirmVerb: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/slash-commands/SlashCommandClosure.js', () => ({
    SlashCommandClosure: class {},
}));
await jest.unstable_mockModule('../../../public/scripts/tags.js', () => ({
    getTagsList: () => [],
}));
await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    groups: [],
    selected_group: null,
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    getCurrentLocale: () => 'en',
    t: (strings, ...values) => strings.reduce((out, part, i) => out + part + (values[i] ?? ''), ''),
}));
await jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({
    importWorldInfo: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-version-map.js', () => ({
    mapSillyBunnyVersionToStEquivalent: value => value,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/adapters/utility-dialogs.js', () => ({
    iconPickerOptions: () => ({}),
}));

const { runAfterAnimation } = await import('../../../public/scripts/utils.js');

/** jsdom does not compute `animation-name`, so the control reports whatever the test sets. */
function stubAnimationName(name) {
    return jest.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ 'animation-name': name }));
}

/** @returns {{ control: HTMLElement, child: HTMLElement }} */
function buildControl() {
    document.body.innerHTML = '<dialog id="control"><div id="child"></div></dialog>';
    return { control: document.getElementById('control'), child: document.getElementById('child') };
}

const animationEnd = () => new Event('animationend', { bubbles: true });

describe('runAfterAnimation', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        document.body.innerHTML = '';
    });

    test('runs the callback at once when the control has no animation', () => {
        stubAnimationName('none');
        const { control } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback);

        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith(control);
    });

    test('runs the callback when the control\'s own animation ends', async () => {
        stubAnimationName('pop-in');
        const { control } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback);
        control.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(0);

        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('ignores an animationend that bubbles up from a descendant', async () => {
        stubAnimationName('pop-in');
        const { control, child } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback);
        child.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(100);

        expect(callback).not.toHaveBeenCalled();
    });

    test('still runs on the control\'s own animationend after a descendant\'s ended first', async () => {
        stubAnimationName('pop-in');
        const { control, child } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback);
        child.dispatchEvent(animationEnd());
        control.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(0);

        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('runs once at the timeout when only a descendant\'s animation ended', async () => {
        stubAnimationName('pop-in');
        const { control, child } = buildControl();
        const callback = jest.fn();

        runAfterAnimation(control, callback, 300);
        child.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(299);
        expect(callback).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(1);
        expect(callback).toHaveBeenCalledTimes(1);

        control.dispatchEvent(animationEnd());
        await jest.advanceTimersByTimeAsync(0);
        expect(callback).toHaveBeenCalledTimes(1);
    });

    test('stops listening once the callback ran at the timeout', async () => {
        stubAnimationName('pop-in');
        const { control } = buildControl();
        const addSpy = jest.spyOn(control, 'addEventListener');
        const removeSpy = jest.spyOn(control, 'removeEventListener');

        runAfterAnimation(control, jest.fn(), 100);
        await jest.advanceTimersByTimeAsync(100);

        const [, handler] = addSpy.mock.calls.find(([type]) => type === 'animationend');
        expect(removeSpy).toHaveBeenCalledWith('animationend', handler);
    });
});
