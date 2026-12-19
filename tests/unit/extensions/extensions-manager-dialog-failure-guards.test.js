/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';
import v8 from 'node:v8';

if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => v8.deserialize(v8.serialize(value));
}
if (typeof globalThis.TextEncoder === 'undefined') {
    globalThis.TextEncoder = TextEncoder;
}
if (typeof globalThis.CSS === 'undefined' || typeof globalThis.CSS.escape !== 'function') {
    globalThis.CSS = {
        ...(globalThis.CSS ?? {}),
        escape: value => String(value).replace(/([^\w-])/g, '\\$1'),
    };
}

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

beforeEach(() => {
    Object.defineProperty(globalThis.navigator, 'connection', { value: {}, configurable: true });
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    window.jQuery?.(document).off();
    delete globalThis.__sbBootPrefetch;
    delete globalThis.SillyBunnyShell;
    document.body.replaceChildren();
    document.head.replaceChildren();
});

describe('extensions-manager-dialog.js fixes', () => {
    test('toggle-closing a header action menu leaves aria-expanded false and failed stylesheet load retries on next call', async () => {
        jest.resetModules();
        window.matchMedia = jest.fn(() => ({
            matches: false,
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        }));
        window.requestAnimationFrame = cb => { cb(); return 1; };

        const loadStylesheetAsync = jest.fn()
            .mockRejectedValueOnce(new Error('network blip'))
            .mockResolvedValueOnce(undefined);

        await jest.unstable_mockModule(pub('scripts/dynamic-styles.js'), () => ({ loadStylesheetAsync }));
        await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
            t: s => (Array.isArray(s) ? s.join('') : String(s ?? '')),
            translate: v => String(v ?? ''),
        }));

        const { adaptExtensionsManager, loadExtensionsManagerStyles } = await import('../../../public/scripts/sillybunny-editor/adapters/extensions-manager-dialog.js');

        await expect(loadExtensionsManagerStyles()).rejects.toThrow('network blip');
        await expect(loadExtensionsManagerStyles()).resolves.toBeUndefined();
        expect(loadStylesheetAsync).toHaveBeenCalledTimes(2);
        await expect(loadExtensionsManagerStyles()).resolves.toBeUndefined();
        expect(loadStylesheetAsync).toHaveBeenCalledTimes(2);

        const dialog = document.createElement('div');
        dialog.className = 'sb-dialog';
        const header = document.createElement('div');
        header.className = 'sb-dialog__header';
        const root = document.createElement('div');
        root.innerHTML = `
            <div class="marginBot10"><h3>Built-in:</h3><div class="extension_block"></div></div>
            <div class="marginBot10"><div><h3>Installed:</h3><div class="third_party_toolbar"></div></div><div class="extension_block"></div></div>
        `;
        dialog.append(header, root);
        document.body.append(dialog);

        const mkBtn = text => {
            const btn = document.createElement('button');
            btn.textContent = text;
            return btn;
        };
        const hooks = adaptExtensionsManager(root, {
            updateAllButton: mkBtn('Update all'),
            updateEnabledOnlyButton: mkBtn('Update enabled'),
            sortOrderButton: mkBtn('Sort'),
            sortByName: true,
            toggleAllExtensionsButton: mkBtn('Toggle all'),
            restoreBulkToggledExtensionsButton: mkBtn('Restore'),
        });
        hooks.onOpening({ dlg: dialog });

        const menuButton = header.querySelector('button[aria-label="Menu"]');
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');

        menuButton.click();
        expect(menuButton.getAttribute('aria-expanded')).toBe('true');

        menuButton.click();
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');
    });
});
