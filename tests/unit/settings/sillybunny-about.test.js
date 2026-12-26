/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for a plain function. */
import { describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

jest.unstable_mockModule('../../../public/script.js', () => ({ displayVersion: 'SillyBunny 0.0.0' }));
jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings: {}, extensionNames: [] }));
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const openDialog = jest.fn();
const ensureWindowStyles = jest.fn(async () => {});
// The window shell is not under test; mocking it keeps its dependency tree out of this contract.
jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/dialog.js', () => ({ openDialog }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-window-styles.js', () => ({ ensureWindowStyles }));
jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({ copyText: jest.fn(), download: jest.fn() }));

const { formatDebugInfo, openAboutWindow } = await import('../../../public/scripts/sillybunny-about.js');

const BASE = {
    version: '2.0.0',
    branch: 'main',
    commit: 'abc1234',
    userAgent: 'Agent/1.0',
    viewport: '1440×900',
    extensionCount: 3,
};

describe('the debug information', () => {
    test('keeps its English labels, one per line', () => {
        expect(formatDebugInfo(BASE).split('\n').slice(0, 6)).toEqual([
            'Version: 2.0.0',
            'Branch: main',
            'Commit: abc1234',
            'User agent: Agent/1.0',
            'Viewport: 1440×900',
            'Enabled extensions: 3',
        ]);
    });

    test('lists each boot mark with its time in milliseconds, in the order given', () => {
        const text = formatDebugInfo({
            ...BASE,
            bootMarks: [
                { name: 'sb-boot-inline', startTime: 12.3456 },
                { name: 'sb-app-ready', startTime: 1840.5 },
            ],
        });

        expect(text.split('\n').slice(6)).toEqual([
            'Boot mark sb-boot-inline: 12 ms',
            'Boot mark sb-app-ready: 1841 ms',
        ]);
    });

    test('says no boot mark was recorded, rather than leave the report silent', () => {
        expect(formatDebugInfo({ ...BASE, bootMarks: [] }).split('\n').slice(6)).toEqual(['Boot marks: not recorded']);
        expect(formatDebugInfo(BASE).split('\n').slice(6)).toEqual(['Boot marks: not recorded']);
    });
});

describe('About window code face preloading and Troubleshooting refit', () => {
    test('preloads the code face before opening and refits Troubleshooting debug text once document.fonts.ready settles', async () => {
        ensureWindowStyles.mockClear();
        openDialog.mockClear();
        const originalFetch = globalThis.fetch;
        const originalResizeObserver = globalThis.ResizeObserver;
        const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');

        let resolveFontsReady;
        const fontsReady = new Promise(resolve => { resolveFontsReady = resolve; });
        Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: fontsReady } });
        globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ gitBranch: 'staging', gitRevision: 'abc1234' }) }));
        let resizeCallback = null;
        globalThis.ResizeObserver = class {
            constructor(cb) {
                resizeCallback = cb;
            }
            observe() {}
            unobserve() {}
            disconnect() {}
        };

        const pushed = [];
        let mainFill = null;
        openDialog.mockImplementation(({ content }) => {
            mainFill = content;
            return {
                push: jest.fn(page => { pushed.push(page); }),
            };
        });

        try {
            let resolveWindowStyles;
            ensureWindowStyles.mockImplementationOnce(() => new Promise(resolve => { resolveWindowStyles = resolve; }));
            const opening = openAboutWindow();
            await Promise.resolve();
            await Promise.resolve();
            expect(ensureWindowStyles).toHaveBeenCalledWith({ codeFace: true });
            expect(openDialog).not.toHaveBeenCalled();

            resolveWindowStyles();
            await opening;
            expect(openDialog).toHaveBeenCalledTimes(1);

            const host = document.createElement('div');
            document.body.append(host);
            mainFill(host);
            const troubleshootingRow = host.querySelector('[data-sb-editor-field="about-troubleshooting-row"]');
            expect(troubleshootingRow).not.toBeNull();
            troubleshootingRow.click();
            expect(pushed).toHaveLength(1);

            const pageBody = document.createElement('div');
            document.body.append(pageBody);
            let measuredHeight = 140;
            const origCreateElement = document.createElement.bind(document);
            const createSpy = jest.spyOn(document, 'createElement').mockImplementation((tag, options) => {
                const el = origCreateElement(tag, options);
                if (String(tag).toLowerCase() === 'textarea') {
                    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => measuredHeight });
                    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => measuredHeight + 4 });
                    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => measuredHeight });
                }
                return el;
            });

            try {
                pushed[0].content(pageBody);
            } finally {
                createSpy.mockRestore();
            }

            const block = pageBody.querySelector('textarea.sbDebugInfo');
            expect(block).not.toBeNull();
            resizeCallback?.([{ contentRect: { width: 320 } }]);
            expect(block.style.blockSize).toBe('144px');

            measuredHeight = 196;
            resolveFontsReady();
            await fontsReady;
            await Promise.resolve();
            expect(block.style.blockSize).toBe('200px');
            host.remove();
            pageBody.remove();
        } finally {
            globalThis.fetch = originalFetch;
            globalThis.ResizeObserver = originalResizeObserver;
            if (originalFonts) {
                Object.defineProperty(document, 'fonts', originalFonts);
            } else {
                delete document.fonts;
            }
        }
    });
});
