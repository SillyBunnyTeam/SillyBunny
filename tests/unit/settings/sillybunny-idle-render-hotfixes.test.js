/** @jest-environment jsdom */
/* global globalThis */
import { parse as parseCss } from '@adobe/css-tools';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadExpressionsModule } from '../../support/util/expressions-module-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const readRepoFile = (...segments) => readFileSync(path.join(repoRoot, ...segments), 'utf8').replace(/\r\n/g, '\n');

function collectCssRules(cssText) {
    const rules = [];
    const visit = (nodes = []) => {
        for (const node of nodes) {
            if (node.type === 'rule') {
                rules.push(node);
            } else if (Array.isArray(node.rules)) {
                visit(node.rules);
            }
        }
    };
    visit(parseCss(cssText).stylesheet?.rules);
    return rules;
}

function declarationsForSelector(rules, selector) {
    const matched = new Map();
    for (const rule of rules) {
        if (rule.selectors?.some(item => item.trim() === selector)) {
            for (const decl of rule.declarations ?? []) {
                if (decl.type === 'declaration') {
                    matched.set(decl.property.toLowerCase(), decl.value.trim());
                }
            }
        }
    }
    return matched;
}

let activeExpressionsCleanup = null;
const originalImageCompleteDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete');

afterEach(() => {
    activeExpressionsCleanup?.();
    activeExpressionsCleanup = null;
    if (originalImageCompleteDesc) {
        Object.defineProperty(HTMLImageElement.prototype, 'complete', originalImageCompleteDesc);
    } else {
        delete HTMLImageElement.prototype.complete;
    }
    jest.restoreAllMocks();
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});

describe('idle rendering and GPU layer hotfix contracts', () => {
    test('isolates pixel art figure frame swaps with CSS layout, style and paint containment', () => {
        const rules = collectCssRules(readRepoFile('public', 'css', 'sillybunny-home.css'));
        const figureDecls = declarationsForSelector(rules, '.sbArtFigure');

        expect(figureDecls.get('contain')).toBe('layout style paint');
        expect(figureDecls.get('isolation')).toBe('isolate');
    });

    test('scopes settings page will-change to transitions and skips hidden inner rendering', () => {
        const rules = collectCssRules(readRepoFile('public', 'css', 'sillybunny-tabs.css'));
        const pageDecls = declarationsForSelector(rules, '#sb-settings-page');
        const openingDecls = declarationsForSelector(rules, '#sb-settings-page.sb-settings-page--opening');
        const closingDecls = declarationsForSelector(rules, '#sb-settings-page.sb-settings-page--closing');
        const hiddenInnerDecls = declarationsForSelector(rules, '#sb-settings-page[hidden] > #sb-settings-inner');

        expect(pageDecls.has('will-change')).toBe(false);
        expect(openingDecls.get('will-change')).toBe('transform, opacity');
        expect(closingDecls.get('will-change')).toBe('transform, opacity');
        expect(hiddenInnerDecls.get('content-visibility')).toBe('hidden');
    });

    test('does not force optimizeLegibility text shaping across the whole document body', () => {
        const rules = collectCssRules(readRepoFile('public', 'css', 'sillybunny-theme.css'));
        const bodyDecls = declarationsForSelector(rules, 'body');

        expect([...bodyDecls.values()].some(value => value.includes('optimizeLegibility'))).toBe(false);
    });

    test('guards the expressions 2s poll against hidden tabs, preserves pendingNewChat, and avoids repeated empty-chat style queries', async () => {
        const intervalCallbacks = [];
        const originalSetInterval = globalThis.setInterval;
        jest.spyOn(globalThis, 'setInterval').mockImplementation((fn, delay) => {
            intervalCallbacks.push({ fn, delay });
            return originalSetInterval(() => {}, delay);
        });

        const fetchMock = jest.fn(async (url) => {
            if (String(url).includes('/api/sprites/get')) {
                return {
                    ok: true,
                    json: async () => [{ label: 'joy', path: '/characters/Bunny/joy.png' }],
                };
            }
            return { ok: true, json: async () => [] };
        });

        let hidden = false;
        Object.defineProperty(document, 'hidden', {
            configurable: true,
            get: () => hidden,
        });

        const loaded = await loadExpressionsModule({
            this_chid: undefined,
            selected_group: null,
            characters: [{ name: 'Bunny', avatar: 'Bunny.png' }],
            powerUser: { waifuMode: true, movingUIState: {} },
            expressionsSettings: { api: 99, showDefault: false },
            modules: [],
            fetch: fetchMock,
        });
        activeExpressionsCleanup = loaded.cleanup;
        // jsdom does not fire image load events or run jQuery animation timers reliably.
        Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
        if (globalThis.$?.fx) {
            globalThis.$.fx.off = true;
        }

        document.body.innerHTML += `
            <div id="expression-wrapper">
                <div id="expression-holder" class="expression-holder"><div class="drag-grabber"></div><img id="expression-image" src="" /></div>
            </div>
            <div id="visual-novel-wrapper"></div>
            <div class="expression_settings">
                <div id="open_chat_expressions"></div>
                <div id="no_chat_expressions"></div>
                <div class="offline_mode"></div>
            </div>
        `;

        await loaded.expressionsModule.init();
        await new Promise(resolve => setTimeout(resolve, 0));
        const poll = intervalCallbacks.find(entry => entry.delay === 2000)?.fn;
        expect(typeof poll).toBe('function');

        const rawShow = globalThis.$.fn.show;
        const rawHide = globalThis.$.fn.hide;
        const isSpy = jest.spyOn(globalThis.$.fn, 'is');
        const showSpy = jest.spyOn(globalThis.$.fn, 'show');
        const hideSpy = jest.spyOn(globalThis.$.fn, 'hide');
        const cssSpy = jest.spyOn(globalThis.$.fn, 'css');

        await poll();
        await poll();
        expect(isSpy).not.toHaveBeenCalledWith(':visible');
        expect(showSpy).not.toHaveBeenCalled();
        expect(hideSpy).not.toHaveBeenCalled();

        const group = { id: 'group-1', members: ['Bunny.png'], disabled_members: [] };
        loaded.state.selected_group = 'group-1';
        loaded.state.this_chid = undefined;
        loaded.state.chat = [{ name: 'Bunny', original_avatar: 'Bunny.png', mes: 'Hello!' }];
        loaded.power_user.waifuMode = true;
        const origGetContext = (await import('../../../public/scripts/extensions.js')).getContext;
        origGetContext.mockImplementation(() => ({
            characters: loaded.state.characters,
            characterId: loaded.state.this_chid,
            groupId: loaded.state.selected_group,
            groups: [group],
            chat: loaded.state.chat,
            chatMetadata: {},
            name1: 'User',
            name2: 'Bunny',
        }));

        hidden = true;
        fetchMock.mockClear();
        await loaded.eventSource.emit(loaded.event_types.CHAT_CHANGED);
        await poll();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(document.querySelectorAll('#visual-novel-wrapper .expression-holder')).toHaveLength(0);

        hidden = false;
        isSpy.mockClear();
        cssSpy.mockClear();
        showSpy.mockClear();
        hideSpy.mockClear();
        await poll();
        expect(fetchMock).toHaveBeenCalled();
        expect(document.querySelectorAll('#visual-novel-wrapper .expression-holder')).toHaveLength(1);
        expect(isSpy).not.toHaveBeenCalledWith(':visible');

        const toggledIds = [];
        showSpy.mockImplementation(function (...args) {
            this.each((_, el) => { if (el?.id) toggledIds.push(el.id); });
            return rawShow.apply(this, args);
        });
        hideSpy.mockImplementation(function (...args) {
            this.each((_, el) => { if (el?.id) toggledIds.push(el.id); });
            return rawHide.apply(this, args);
        });

        loaded.extension_settings.expressions.api = 1;
        await poll();
        expect(document.querySelector('.expression_settings .offline_mode').style.display).toBe('block');

        toggledIds.length = 0;
        cssSpy.mockClear();
        isSpy.mockClear();
        await poll();
        expect(isSpy).not.toHaveBeenCalledWith(':visible');
        expect(toggledIds).not.toContain('visual-novel-wrapper');
        expect(toggledIds).not.toContain('expression-wrapper');
        expect(cssSpy.mock.calls.filter(([prop]) => prop === 'display')).toHaveLength(0);
    });

    test('mobile icon-control rule uses collapsed :has() selectors and excludes text-labelled controls', () => {
        const rules = collectCssRules(readRepoFile('public', 'css', 'mobile-styles.css'));
        const iconRule = rules.find(rule => rule.selectors?.some(sel => sel.includes('.menu_button_icon:has(')));
        expect(iconRule).toBeDefined();

        const decls = new Map(
            (iconRule.declarations ?? [])
                .filter(decl => decl.type === 'declaration')
                .map(decl => [decl.property.toLowerCase(), decl.value.trim()]),
        );
        expect(decls.get('width')).toBe('auto');
        expect(decls.get('height')).toBe('auto');
        expect(decls.get('min-width')).toContain('--sb-control-icon-physical-size');
        expect(decls.get('min-height')).toContain('--sb-control-icon-physical-size');

        const hasSelectors = iconRule.selectors.filter(sel => sel.includes(':has('));
        expect(hasSelectors.length).toBeGreaterThanOrEqual(3);
        for (const selector of hasSelectors) {
            const excludesTextLabels = selector.includes(':not(span, small, b, strong)')
                || selector.includes(':not(:has(> :is(span, small, b, strong)))');
            expect(excludesTextLabels).toBe(true);
            const positiveHasCount = (selector.replace(/:not\(:has\([^)]*(?:\([^)]*\)[^)]*)*\)\)/g, '').match(/:has\(/g) ?? []).length;
            expect(positiveHasCount).toBe(1);
        }
    });
});
