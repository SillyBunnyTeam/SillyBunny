/* eslint-disable playwright/no-standalone-expect -- Jest unit tests for CSS diet and dynamic-styles batching. */
import { parse } from '@adobe/css-tools';
import { describe, expect, jest, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SKIPPED_EXTENSION_DIRS = new Set(['third-party', 'quick-image-gen', 'lib']);

function readPublic(...segments) {
    return readFileSync(path.join(repoRoot, 'public', ...segments), 'utf8');
}

function collectBundledExtensionStylesheets(dir = path.join(repoRoot, 'public', 'scripts', 'extensions'), relPrefix = 'scripts/extensions') {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    const sheets = [];
    for (const entry of entries) {
        if (entry.isDirectory()) {
            if (SKIPPED_EXTENSION_DIRS.has(entry.name)) continue;
            sheets.push(...collectBundledExtensionStylesheets(path.join(dir, entry.name), `${relPrefix}/${entry.name}`));
        } else if (entry.isFile() && entry.name.endsWith('.css') && !entry.name.endsWith('.min.css')) {
            const relPath = `${relPrefix}/${entry.name}`;
            sheets.push([relPath, readFileSync(path.join(dir, entry.name), 'utf8')]);
        }
    }
    return sheets;
}

function collectCorpusStylesheets(styleCss) {
    const cssDir = path.join(repoRoot, 'public', 'css');
    return [
        ['style.css', styleCss],
        ...readdirSync(cssDir).filter(name => name.endsWith('.css')).sort().map(name => [`css/${name}`, readPublic('css', name)]),
        ...collectBundledExtensionStylesheets(),
    ];
}

function stripComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractRuleBlock(css, selectorPattern) {
    const clean = stripComments(css);
    const match = clean.match(new RegExp(`${selectorPattern}\\s*\\{([^}]*)\\}`));
    return match ? match[1] : null;
}

/** Every style rule of a sheet at any depth (inside at-rules and inside another style rule), with its own declarations. */
function collectStyleRules(nodes, found = []) {
    for (const node of nodes) {
        if (node.type === 'rule') {
            const declarations = Object.fromEntries(node.declarations.filter(item => item.type === 'declaration').map(item => [item.property, item.value]));
            found.push({ selectors: node.selectors.map(selector => selector.replace(/\s+/g, ' ').trim()), declarations });
            collectStyleRules(node.declarations.filter(item => item.type !== 'declaration' && item.type !== 'comment'), found);
        } else if (Array.isArray(node.rules)) {
            collectStyleRules(node.rules, found);
        }
    }
    return found;
}

/** The compound selector that a selector styles: what follows its last combinator outside brackets and parentheses. */
function subjectOf(selector) {
    let depth = 0;
    let start = 0;
    for (let index = 0; index < selector.length; index++) {
        const char = selector[index];
        if (char === '(' || char === '[') depth++;
        else if (char === ')' || char === ']') depth--;
        else if (depth === 0 && /[\s>+~]/.test(char)) start = index + 1;
    }
    return selector.slice(start);
}

describe('CSS diet regressions', () => {
    const styleCss = readPublic('style.css');
    // The settings-only rules are in a second sheet, which the settings page loads when it opens.
    const tabsCss = readPublic('css', 'sillybunny-tabs.css') + readPublic('css', 'sillybunny-settings.css');
    const mobileShellCss = readPublic('css', 'sillybunny-mobile-shell.css');
    const bgGalleryCss = readPublic('css', 'sillybunny-background-gallery.css');
    const wiEditorCss = readPublic('css', 'sillybunny-world-info-editor.css');
    const editorShellCss = readPublic('css', 'sillybunny-editor-shell.css');
    const streamingDisplayCss = readPublic('css', 'streaming-display.css');

    test('removes universal * pointer-events: auto rules and narrows #top-bar to direct children', () => {
        const cleanTabs = stripComments(tabsCss);
        expect(cleanTabs).not.toMatch(/#top-bar\s+\*\s*\{/);
        expect(cleanTabs).not.toMatch(/\.drawer-content\s+\*/);
        expect(cleanTabs).not.toMatch(/\.popup\s+\*/);
        expect(cleanTabs).not.toMatch(/\.sb-shell-panel\s+\*/);
        expect(extractRuleBlock(tabsCss, '#top-bar\\s*>\\s*\\*')).toContain('pointer-events: auto');
    });

    test('replaces O(N^2) :has(~ ...) last-visible-row selectors with forward sibling borders', () => {
        expect(stripComments(tabsCss)).not.toMatch(/:has\(\s*~/);
        expect(stripComments(wiEditorCss)).not.toMatch(/:has\(\s*~/);
        expect(stripComments(editorShellCss)).not.toMatch(/:has\(\s*~/);

        expect(tabsCss).toContain('.sb-data-security-group > .ds-pref-group > .ds-row:not([hidden]) ~ .ds-row:not([hidden])');
        expect(tabsCss).toContain('.sb-sampling-control-card:not([hidden]) ~ .sb-sampling-control-card:not([hidden])');
        expect(tabsCss).toContain('.sb-subpage-row:not([hidden]) ~ .sb-subpage-row:not([hidden])');
        expect(wiEditorCss).toContain('.sb-wi-settings-book:not([hidden]) ~ .sb-wi-settings-book:not([hidden])');
        const propertyRow = ':is(.sb-wi-property, .sb-persona-property, .sb-prompt-property):not([hidden])';
        expect(editorShellCss).toContain(`${propertyRow} ~ ${propertyRow}`);
    });

    test('replaces body:has(...) with explicit body classes and drops :root interpolate-size', () => {
        const extensionSheets = collectBundledExtensionStylesheets();
        const extensionNames = extensionSheets.map(([name]) => name);
        expect(extensionNames).toEqual(expect.arrayContaining([
            'scripts/extensions/in-chat-agents/style.css',
            'scripts/extensions/in-chat-agents/ui/agent-editor.css',
        ]));
        expect(extensionNames.some(name => name.includes('quick-image-gen/') || name.includes('third-party/') || name.endsWith('.min.css'))).toBe(false);

        const bodyHasSheets = [
            ['style.css', styleCss],
            ['css/sillybunny-mobile-shell.css', mobileShellCss],
            ...extensionSheets,
        ];
        const bodyHasOffenders = [];
        const interpolateSizeOffenders = [];
        for (const [name, css] of bodyHasSheets) {
            const clean = stripComments(css);
            if (/body:has\(/.test(clean)) bodyHasOffenders.push(name);
            if (/interpolate-size\s*:\s*allow-keywords/.test(clean)) interpolateSizeOffenders.push(name);
        }
        expect(bodyHasOffenders).toEqual([]);
        expect(interpolateSizeOffenders).toEqual([]);

        expect(styleCss).toContain('body.sb-drawer-maximized #top-settings-holder');
        expect(styleCss).toContain('body.sb-drawer-open #top-settings-holder');
        expect(mobileShellCss).toContain('body.sb-slide-toggle-shown #send_form');
    });

    test('removes backdrop-filter from .sb-bg-cell-menu and .streaming-display', () => {
        const bgMenuRule = extractRuleBlock(bgGalleryCss, '\\.sb-bg-cell-menu');
        expect(bgMenuRule).not.toBeNull();
        expect(bgMenuRule).toContain('background: var(--sb-osd-bg)');
        expect(bgMenuRule).not.toMatch(/backdrop-filter/);

        expect(stripComments(streamingDisplayCss)).not.toMatch(/backdrop-filter/);
    });

    test('the theme blur of #chat stays when Sheld Blur is on', () => {
        // Sheld Blur blurs #sheld::before, and the theme blur of #chat adds to it, as on the base.
        const sheets = collectCorpusStylesheets(styleCss);
        const offenders = [];
        for (const [name, css] of sheets) {
            for (const [, selector, body] of stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
                if (/sb-sheld-blur[^,]*#chat\b/.test(selector) && /backdrop-filter\s*:\s*none/.test(body)) {
                    offenders.push(`${name}: ${selector.trim().replace(/\s+/g, ' ')}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    test('only the character list rows and the chat messages skip rendering when off screen', () => {
        // Other lists draw every row: a row that grows when it is first drawn moves the content below it, and WebKit has no scroll anchoring.
        const allowed = [
            /^\.sb-character-list__rows\s*>\s*\.ds-entity-row$/,
            /^#chat\s*>\s*\.mes\.sb-mes-sized:not\(\.last_mes\):not\(:nth-last-child\(-n \+ 20\)\)$/,
        ];
        const sheets = collectCorpusStylesheets(styleCss);
        const offenders = [];
        for (const [name, css] of sheets) {
            for (const [, selector, body] of stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
                if (!/content-visibility\s*:\s*auto/.test(body)) continue;
                const normalised = selector.trim().replace(/\s+/g, ' ');
                if (!allowed.some(pattern => pattern.test(normalised))) offenders.push(`${name}: ${normalised}`);
            }
        }
        expect(offenders).toEqual([]);
    });

    test('contains inactive shell panels', () => {
        const inactivePanel = extractRuleBlock(tabsCss, '\\.sb-shell-panel:not\\(\\.sb-shell-panel-active\\)');
        expect(inactivePanel).not.toBeNull();
        expect(inactivePanel).toContain('contain: content');
    });

    describe('the rendering of the chat column and of the page root', () => {
        // Chromium can leave `content-visibility: hidden` applied after the rule stops matching when a chat message was
        // added while the subtree was skipped, which leaves the chat frozen or blank.
        const rules = collectCorpusStylesheets(styleCss).flatMap(([name, css]) => collectStyleRules(parse(css, { source: name }).stylesheet.rules)
            .map(rule => ({ name, ...rule })));

        const offendersOf = (isOffender, selectorTest) => rules
            .filter(({ declarations }) => isOffender(declarations))
            .flatMap(({ name, selectors }) => selectors.filter(selectorTest).map(selector => `${name}: ${selector}`));

        test('the scan reads the subject of a selector and rules at every depth', () => {
            expect(subjectOf('#sb-settings-page[hidden] > #sb-settings-inner')).toBe('#sb-settings-inner');
            expect(subjectOf('body > #sb-settings-page:not([hidden]) ~ .a')).toBe('.a');
            expect(subjectOf('#sb-settings-page:is(.a, .b)')).toBe('#sb-settings-page:is(.a, .b)');
            expect(collectStyleRules(parse('@media print { .a { .b { content-visibility: hidden; } } }').stylesheet.rules).map(rule => rule.selectors[0])).toEqual(['.a', '.b']);
            expect(rules.some(({ declarations }) => declarations['content-visibility'] === 'hidden')).toBe(true);
        });

        test('no rule skips the rendering of the chat column or of the page root', () => {
            expect(offendersOf(
                declarations => declarations['content-visibility'] === 'hidden',
                selector => /#sheld\b|#chat\b|(^|[\s,>+~])(html|body)\b/.test(selector),
            )).toEqual([]);
        });

        test('no rule skips the rendering of the settings page itself, only of its inner part', () => {
            expect(offendersOf(
                declarations => declarations['content-visibility'] === 'hidden',
                selector => /^#sb-settings-page(?![\w-])/.test(subjectOf(selector)),
            )).toEqual([]);
        });

        test('no rule contains the layout of #sheld, which would make it the containing block of its fixed descendants', () => {
            expect(offendersOf(
                declarations => /\b(layout|strict|content)\b/.test(declarations.contain ?? ''),
                selector => /^#sheld(?![\w-])/.test(subjectOf(selector)),
            )).toEqual([]);
        });
    });

    test('ChatCompletionTabs avoids body:has() and native select mirrors skip descendant style work', () => {
        const cctCss = readPublic('scripts', 'extensions', 'third-party', 'ChatCompletionTabs', 'style.css');
        expect(stripComments(cctCss)).not.toMatch(/body:has\(/);

        const nativeSelectRule = extractRuleBlock(tabsCss, '\\.ds-select-row\\s+\\.ds-select-row__native');
        expect(nativeSelectRule).not.toBeNull();
        expect(nativeSelectRule).toContain('contain: strict');
        expect(nativeSelectRule).toContain('content-visibility: hidden');
    });
});

describe('dynamic-styles.js deferral, batching, and hover-free skipping', () => {
    function createMockBrowser() {
        class MockCSSStyleRule {
            constructor(selectorText, cssText) {
                this.selectorText = selectorText;
                this.style = { cssText };
            }
        }
        class MockCSSImportRule {}
        class MockCSSMediaRule {}
        class MockCSSSupportsRule {}

        class MockStyleElement {
            constructor() {
                this.tagName = 'STYLE';
                this.id = '';
                this.isConnected = false;
                this.textWrites = 0;
                this._textContent = '';
            }
            setAttribute(name, value) {
                if (name === 'id') this.id = value;
            }
            get textContent() {
                return this._textContent;
            }
            set textContent(val) {
                this.textWrites += 1;
                this._textContent = String(val);
            }
        }

        class MockLinkElement {
            constructor(href, sheet) {
                this.tagName = 'LINK';
                this.rel = 'stylesheet';
                this.href = href;
                this.sheet = sheet;
                this.dataset = {};
                this.listeners = new Map();
            }
            addEventListener(type, fn) {
                const list = this.listeners.get(type) ?? [];
                list.push(fn);
                this.listeners.set(type, list);
            }
            dispatch(type) {
                for (const fn of this.listeners.get(type) ?? []) fn();
            }
        }

        const idleCallbacks = new Map();
        let nextIdleId = 1;
        const docListeners = new Map();
        const headChildren = [];
        const observers = [];

        class MockMutationObserver {
            constructor(callback) {
                this.callback = callback;
                this.observeCalls = [];
                observers.push(this);
            }
            observe(target, options) {
                this.observeCalls.push({ target, options });
            }
            emit(records) {
                this.callback(records);
            }
        }

        const mockHead = {
            appendChild(el) {
                el.isConnected = true;
                headChildren.push(el);
                return el;
            },
        };

        const mockDocument = {
            baseURI: 'http://localhost:8000/',
            head: mockHead,
            styleSheets: [],
            createElement(tag) {
                if (tag === 'style') return new MockStyleElement();
                return new MockLinkElement('', null);
            },
            addEventListener(type, fn) {
                const list = docListeners.get(type) ?? [];
                list.push(fn);
                docListeners.set(type, list);
            },
            removeEventListener(type, fn) {
                const list = docListeners.get(type) ?? [];
                docListeners.set(type, list.filter(item => item !== fn));
            },
            dispatchKeydown(key) {
                for (const fn of [...(docListeners.get('keydown') ?? [])]) {
                    fn({ key });
                }
            },
        };

        const mockWindow = {
            requestIdleCallback(fn) {
                const id = nextIdleId++;
                idleCallbacks.set(id, fn);
                return id;
            },
            cancelIdleCallback(id) {
                idleCallbacks.delete(id);
            },
        };

        const runIdle = () => {
            for (const [id, fn] of [...idleCallbacks.entries()]) {
                idleCallbacks.delete(id);
                fn();
            }
        };

        return {
            MockCSSStyleRule,
            MockCSSImportRule,
            MockCSSMediaRule,
            MockCSSSupportsRule,
            MockStyleElement,
            MockLinkElement,
            MockMutationObserver,
            mockDocument,
            mockWindow,
            headChildren,
            observers,
            idleCallbacks,
            runIdle,
        };
    }

    test('defers initial scan, skips fontawesome/webfonts, batches into one style write, and coalesces tab switches', async () => {
        const env = createMockBrowser();
        const saved = {
            window: global.window,
            document: global.document,
            MutationObserver: global.MutationObserver,
            HTMLLinkElement: global.HTMLLinkElement,
            HTMLStyleElement: global.HTMLStyleElement,
            CSSStyleRule: global.CSSStyleRule,
            CSSImportRule: global.CSSImportRule,
            CSSMediaRule: global.CSSMediaRule,
            CSSSupportsRule: global.CSSSupportsRule,
        };

        Object.assign(global, {
            window: env.mockWindow,
            document: env.mockDocument,
            MutationObserver: env.MockMutationObserver,
            HTMLLinkElement: env.MockLinkElement,
            HTMLStyleElement: env.MockStyleElement,
            CSSStyleRule: env.MockCSSStyleRule,
            CSSImportRule: env.MockCSSImportRule,
            CSSMediaRule: env.MockCSSMediaRule,
            CSSSupportsRule: env.MockCSSSupportsRule,
        });

        try {
            const fontAwesomeRulesGetter = jest.fn(() => []);
            const fontAwesomeSheet = {
                href: 'http://localhost:8000/css/fontawesome.min.css',
                get cssRules() {
                    return fontAwesomeRulesGetter();
                },
            };
            const webfontRulesGetter = jest.fn(() => []);
            const webfontSheet = {
                href: 'http://localhost:8000/webfonts/AdwaitaSans/stylesheet.css',
                get cssRules() {
                    return webfontRulesGetter();
                },
            };
            const hashedWebfontRulesGetter = jest.fn(() => []);
            const hashedWebfontSheet = {
                href: 'http://localhost:8000/assets/frontend/abc123.css',
                ownerNode: { dataset: { sbSourceHref: 'webfonts/AdwaitaMono/stylesheet.css' } },
                get cssRules() {
                    return hashedWebfontRulesGetter();
                },
            };
            const appRulesGetter = jest.fn(() => [
                new env.MockCSSStyleRule('.btn:hover', 'color: red;'),
                new env.MockCSSStyleRule('.chip:hover', 'opacity: 1;'),
                new env.MockCSSStyleRule('.already:hover', 'color: blue;'),
                new env.MockCSSStyleRule('.already:focus-visible', 'color: blue;'),
            ]);
            const appSheet = {
                href: 'http://localhost:8000/css/sillybunny-theme.css',
                get cssRules() {
                    return appRulesGetter();
                },
            };

            env.mockDocument.styleSheets = [fontAwesomeSheet, webfontSheet, hashedWebfontSheet, appSheet];

            const mod = await import(`../../../public/scripts/dynamic-styles.js?test=${Date.now()}`);
            expect(typeof mod.initDynamicStyles).toBe('function');
            expect(typeof mod.loadStylesheetAsync).toBe('function');
            expect(typeof mod.prefetchAsset).toBe('function');

            mod.initDynamicStyles();

            // Observer watches direct <head> children only (no subtree thrash).
            expect(env.observers[0].observeCalls).toEqual([
                { target: env.mockDocument.head, options: { childList: true, subtree: false } },
            ]);
            // Initial scan is deferred until idle or first Tab keydown.
            expect(appRulesGetter).not.toHaveBeenCalled();
            expect(env.headChildren).toHaveLength(0);
            expect(env.idleCallbacks.size).toBe(1);

            // First Tab keydown flushes immediately in a single textContent write.
            env.mockDocument.dispatchKeydown('Tab');
            expect(fontAwesomeRulesGetter).not.toHaveBeenCalled();
            expect(webfontRulesGetter).not.toHaveBeenCalled();
            expect(hashedWebfontRulesGetter).not.toHaveBeenCalled();
            expect(appRulesGetter).toHaveBeenCalledTimes(1);
            expect(env.headChildren).toHaveLength(1);

            const styleEl = env.headChildren[0];
            expect(styleEl.id).toBe('dynamic-styles');
            expect(styleEl.textWrites).toBe(1);
            expect(styleEl.textContent).toContain('.btn:focus-visible { color: red; }');
            expect(styleEl.textContent).toContain('.chip:focus-visible { opacity: 1; }');
            expect(styleEl.textContent).not.toContain('.already:focus-visible');

            // Multiple lazy sheets added during a Settings tab switch coalesce into one write.
            const tabSheetA = {
                href: 'http://localhost:8000/css/sillybunny-prompt-editor.css',
                cssRules: [new env.MockCSSStyleRule('.row-a:hover', 'background: green;')],
            };
            const tabSheetB = {
                href: 'http://localhost:8000/css/sillybunny-world-info-editor.css',
                cssRules: [new env.MockCSSStyleRule('.row-b:hover', 'background: yellow;')],
            };
            const hashedExtSheet = {
                href: 'http://localhost:8000/assets/frontend/ext-def456.css',
                ownerNode: { dataset: { sbSourceHref: 'scripts/extensions/quick-reply/style.css' } },
                cssRules: [new env.MockCSSStyleRule('.ext-btn:hover', 'color: purple;')],
            };
            const linkA = new env.MockLinkElement(tabSheetA.href, tabSheetA);
            const linkB = new env.MockLinkElement(tabSheetB.href, tabSheetB);
            const linkExt = new env.MockLinkElement(hashedExtSheet.href, hashedExtSheet);

            env.observers[0].emit([
                { type: 'childList', target: styleEl, addedNodes: [styleEl] },
                { type: 'childList', target: env.mockDocument.head, addedNodes: [linkA, linkB, linkExt] },
            ]);
            expect(styleEl.textWrites).toBe(1);

            env.runIdle();
            expect(styleEl.textWrites).toBe(2);
            expect(styleEl.textContent).toContain('.row-a:focus-visible { background: green; }');
            expect(styleEl.textContent).toContain('.row-b:focus-visible { background: yellow; }');
            const extStyleEl = env.headChildren.find(el => el.id === 'dynamic-extension-styles');
            expect(extStyleEl).toBeDefined();
            expect(extStyleEl.textContent).toContain('.ext-btn:focus-visible { color: purple; }');
        } finally {
            Object.assign(global, saved);
        }
    });
});
