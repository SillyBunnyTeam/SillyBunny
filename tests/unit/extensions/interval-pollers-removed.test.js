import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { installI18nGlobals } from '../../support/util/i18n-globals.js';
import { captureBrowserGlobals } from '../../support/util/browser-globals.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readPublic = relPath => readFileSync(path.join(repoRoot, 'public', relPath), 'utf8');

installI18nGlobals();

const { TabManager } = await import('../../../public/scripts/extensions/third-party/ChatCompletionTabs/components/tab-manager.js');

const restoreBrowserGlobals = captureBrowserGlobals();

afterEach(() => {
    jest.clearAllMocks();
    restoreBrowserGlobals();
});

describe('cold-load pollers', () => {
    test('zero setInterval pollers remain in BunnyPresetTools, ChatCompletionTabs, and extensions.js menu watcher', () => {
        const stripComments = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

        const bptSrc = stripComments(readPublic('scripts/extensions/third-party/BunnyPresetTools/content.js'));
        expect(bptSrc).not.toMatch(/setInterval\s*\(\s*bootstrap/);
        expect(bptSrc).toContain('stopBootstrapMountObserver');

        const tabMgrSrc = stripComments(readPublic('scripts/extensions/third-party/ChatCompletionTabs/components/tab-manager.js'));
        expect(tabMgrSrc).not.toMatch(/setInterval\s*\(/);

        const extSrc = stripComments(readPublic('scripts/extensions.js'));
        expect(extSrc).not.toMatch(/setInterval\s*\(\s*showHideExtensionsMenu/);
        expect(extSrc).toContain('extensionsMenuObserver?.disconnect()');
    });

    test('TabManager uses event lifecycle hooks without creating any setInterval and tears down on destroy', () => {
        const onSpy = jest.fn();
        const removeListenerSpy = jest.fn();
        const setIntervalSpy = jest.spyOn(global, 'setInterval');
        global.SillyTavern = {
            getContext: () => ({
                eventSource: { on: onSpy, removeListener: removeListenerSpy },
                eventTypes: {
                    APP_READY: 'app_ready',
                    SETTINGS_LOADED_AFTER: 'settings_loaded_after',
                    MAIN_API_CHANGED: 'main_api_changed',
                    OAI_PRESET_CHANGED_AFTER: 'oai_preset_changed_after',
                },
            }),
        };
        global.document = {
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
            querySelector: () => null,
            querySelectorAll: () => [],
        };

        const manager = new TabManager({
            containerSelector: '#test',
            tabs: { a: { label: 'A', icon: '', contentSelectors: [] } },
            checkCondition: () => false,
        });

        expect(setIntervalSpy).not.toHaveBeenCalled();
        expect(onSpy).toHaveBeenCalledTimes(4);

        manager.destroy();
        expect(removeListenerSpy).toHaveBeenCalledTimes(4);
        expect(global.document.removeEventListener).toHaveBeenCalledTimes(1);
        setIntervalSpy.mockRestore();
        delete global.SillyTavern;
    });
});
