/* eslint-disable playwright/no-standalone-expect -- Jest contracts for pure functions. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const { SHELL_TARGETS } = await import('../../../public/scripts/sillybunny-home/shell-targets.js');
const { HELP_TARGETS, getTargetPageName, isHelpTarget, openHelpTarget, rememberHelpReturn, takeHelpReturn } = await import('../../../public/scripts/sillybunny-help/help-targets.js');
const { getHelpSections } = await import('../../../public/scripts/sillybunny-help/topics.js');

describe('Help targets', () => {
    test('are the shell targets and the two Home windows', () => {
        expect(HELP_TARGETS).toEqual([...SHELL_TARGETS, 'shortcuts', 'bundled-extras']);
        expect(isHelpTarget('shortcuts')).toBe(true);
        expect(isHelpTarget('no-such-place')).toBe(false);
    });

    test('include the target of every topic', () => {
        const targets = getHelpSections().flatMap(section => section.topics.map(topic => topic.target)).filter(Boolean);

        expect(targets.filter(target => !isHelpTarget(target))).toEqual([]);
    });

    test('have a page name each, as the app shows it', () => {
        expect(Object.fromEntries(HELP_TARGETS.map(target => [target, getTargetPageName(target)]))).toEqual({
            connections: 'Connections',
            presets: 'Presets',
            characters: 'Characters',
            personas: 'Persona',
            'mode-menu': 'Mode Menu',
            'ui-theme': 'UI Theme',
            customize: 'Customize',
            groups: 'Groups',
            sampling: 'Sampling',
            'prompt-editor': 'Prompt Editor',
            formatting: 'Formatting',
            'world-info': 'World Info',
            agents: 'Agents',
            extensions: 'Extensions',
            'chat-style': 'Chat Style',
            backgrounds: 'Backgrounds & Effects',
            server: 'Server',
            appearance: 'Appearance',
            interface: 'Interface',
            'data-security': 'Data',
            shortcuts: 'Keyboard Shortcuts',
            'bundled-extras': 'Bundled Extras',
        });
        expect(() => getTargetPageName('no-such-place')).toThrow(/no-such-place/);
    });
});

describe('opening a Help target', () => {
    test('sends a shell target to the shell and returns what it returns', () => {
        const openShell = jest.fn(() => 'shown');
        const windows = { shortcuts: jest.fn(), 'bundled-extras': jest.fn() };

        expect(openHelpTarget('sampling', { openShell, windows })).toBe('shown');

        expect(openShell).toHaveBeenCalledWith('sampling');
        expect(windows.shortcuts).not.toHaveBeenCalled();
    });

    test('sends a Home window target to its window and not to the shell', () => {
        const openShell = jest.fn();
        const windows = { shortcuts: jest.fn(), 'bundled-extras': jest.fn() };

        openHelpTarget('shortcuts', { openShell, windows });
        openHelpTarget('bundled-extras', { openShell, windows });

        expect(windows.shortcuts).toHaveBeenCalledTimes(1);
        expect(windows['bundled-extras']).toHaveBeenCalledTimes(1);
        expect(openShell).not.toHaveBeenCalled();
    });

    test('refuses a target that is neither', () => {
        expect(() => openHelpTarget('no-such-place', { openShell: jest.fn(), windows: {} })).toThrow(/no-such-place/);
    });
});

describe('returning to a topic once', () => {
    beforeEach(() => {
        takeHelpReturn();
    });

    test('holds nothing before a topic is remembered', () => {
        expect(takeHelpReturn()).toBeNull();
    });

    test('gives the remembered topic to the next opening and to no other', () => {
        rememberHelpReturn('connect-to-a-model');

        expect(takeHelpReturn()).toBe('connect-to-a-model');
        expect(takeHelpReturn()).toBeNull();
    });

    test('keeps only the topic that was remembered last', () => {
        rememberHelpReturn('connect-to-a-model');
        rememberHelpReturn('choose-a-preset');

        expect(takeHelpReturn()).toBe('choose-a-preset');
    });
});
