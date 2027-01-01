import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const scriptSource = read('../../../public/script.js');

const NOOP_PROXY_SNIPPET = `
const __noop = () => {
    const fn = function () { return proxy; };
    const proxy = new Proxy(fn, {
        get: (_t, prop) => {
            if (prop === Symbol.iterator) return function* () {};
            if (prop === Symbol.toPrimitive) return () => '';
            if (prop === 'then') return undefined;
            return proxy;
        },
        construct: () => proxy,
    });
    return proxy;
};
const __stub = __noop();
`;

function collectAutoStubs(realFiles, overrides) {
    const importsByPath = new Map();
    const realPaths = new Set(realFiles.keys());
    for (const [importerPath, source] of realFiles) {
        if (importerPath === '/morphdom.js' || importerPath === '/jquery.js') continue;
        const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
        for (const node of ast.body) {
            if (node.type !== 'ImportDeclaration') continue;
            const target = new URL(node.source.value, `http://stream-render.test${importerPath}`).pathname;
            if (realPaths.has(target)) continue;
            if (!importsByPath.has(target)) importsByPath.set(target, { hasDefault: false, named: new Set() });
            const entry = importsByPath.get(target);
            for (const spec of node.specifiers) {
                if (spec.type === 'ImportDefaultSpecifier') entry.hasDefault = true;
                else if (spec.type === 'ImportSpecifier') {
                    if (spec.imported.name === 'default') entry.hasDefault = true;
                    else entry.named.add(spec.imported.name);
                }
            }
        }
    }
    const stubs = new Map();
    for (const [pathname, { hasDefault, named }] of importsByPath) {
        const extra = overrides.get(pathname) ?? {};
        const lines = [NOOP_PROXY_SNIPPET];
        if (extra.__preamble) lines.push(extra.__preamble);
        for (const name of named) {
            if (extra.__raw?.has(name)) continue;
            lines.push(`export const ${name} = ${extra[name] ?? '__stub'};`);
        }
        if (hasDefault && !extra.__raw?.has('default')) {
            lines.push(`export default ${extra.default ?? '__stub'};`);
        }
        stubs.set(pathname, lines.join('\n'));
    }
    return stubs;
}

const realModules = new Map([
    ['/script.js', scriptSource],
    ['/scripts/util/stream-fadein.js', read('../../../public/scripts/util/stream-fadein.js')],
    ['/scripts/auto-fix-markdown.js', read('../../../public/scripts/auto-fix-markdown.js')],
    ['/scripts/ooc-blocks.js', read('../../../public/scripts/ooc-blocks.js')],
    ['/scripts/a11y.js', read('../../../public/scripts/a11y.js')],
    ['/morphdom.js', read('../../../node_modules/morphdom/dist/morphdom-esm.js')],
    ['/jquery.js', read('../../../public/lib/jquery-3.5.1.min.js')],
]);

const stubModules = collectAutoStubs(realModules, new Map([
    ['/lib.js', {
        __preamble: 'export { default as morphdom } from \'/morphdom.js\';',
        __raw: new Set(['morphdom']),
        hljs: '{ highlightElement: (...args) => window.hljs?.highlightElement?.(...args), highlightAuto: (...args) => window.hljs?.highlightAuto?.(...args), getLanguage: (...args) => window.hljs?.getLanguage?.(...args) }',
    }],
    ['/scripts/utils.js', { copyText: '(...args) => window.copyText(...args)' }],
    ['/scripts/i18n.js', { t: '(...args) => window.t(...args)' }],
]));

const modules = new Map([...stubModules, ...realModules]);

test.beforeEach(async ({ page }) => {
    // Isolated browser fixture: no running server, provider, account, or persisted chat data.
    await page.route('http://stream-render.test/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        await route.fulfill({
            status: 200,
            contentType: pathname === '/' ? 'text/html' : 'text/javascript',
            body: pathname === '/' ? '<!doctype html><html><body></body></html>' : modules.get(pathname) ?? '',
        });
    });
    await page.goto('http://stream-render.test/');
});

for (const mode of ['plain', 'fade', 'bypass']) {
    test(`preserves unchanged blocks and still revises earlier formatting with ${mode}`, async ({ page }) => {
        const result = await page.evaluate(async mode => {
            const { applyStreamDomPatch, applyStreamFadeIn } = await import('/scripts/util/stream-fadein.js');
            const element = document.createElement('div');
            document.body.append(element);
            const update = html => mode === 'plain' ? applyStreamDomPatch(element, html)
                : applyStreamFadeIn(element, html, { bypassFadeIn: mode === 'bypass' });
            update('<p>Finished <em>paragraph</em>.</p><p>Beginning</p>');
            const firstBlock = element.firstChild;
            const emphasis = element.querySelector('em');
            let clicks = 0;
            emphasis.addEventListener('click', () => clicks++);
            const observer = new MutationObserver(() => {});
            observer.observe(firstBlock, { childList: true, subtree: true, attributes: true, characterData: true });
            update('<p>Finished <em>paragraph</em>.</p><p>Beginning and more</p>');
            const unchangedMutations = observer.takeRecords().length;
            const sameBlock = firstBlock === element.firstChild;
            const sameEmphasis = emphasis === element.querySelector('em');
            emphasis.click();

            // A late Markdown reference or a whole-message regex can revise a previously complete block.
            update('<p>Revised <a href="/reference">paragraph</a>.</p><p>Beginning and more</p>');
            const revised = element.querySelector('a')?.getAttribute('href');
            const extensionNode = document.createElement('aside');
            extensionNode.textContent = 'extension replacement';
            element.firstChild.append(extensionNode);
            update('<p>Revised <a href="/reference">paragraph</a>.</p><p>Final text</p>');
            observer.disconnect();
            return { unchangedMutations, sameBlock, sameEmphasis, clicks, revised, extensionStillPresent: element.contains(extensionNode), finalText: element.textContent };
        }, mode);
        expect(result).toEqual({
            unchangedMutations: 0, sameBlock: true, sameEmphasis: true, clicks: 1,
            revised: '/reference', extensionStillPresent: false, finalText: 'Revised paragraph.Final text',
        });
    });
}

test('initializes accessibility once and scans nested additions only once', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const OriginalObserver = window.MutationObserver;
        let observers = 0;
        window.MutationObserver = class extends OriginalObserver {
            constructor(callback) { super(callback); observers++; }
        };
        const { initAccessibility } = await import('/scripts/a11y.js');
        initAccessibility();
        initAccessibility();
        window.MutationObserver = OriginalObserver;

        const parent = document.createElement('div');
        let parentScans = 0;
        let childScans = 0;
        const parentQuery = parent.querySelectorAll.bind(parent);
        parent.querySelectorAll = selector => { parentScans++; return parentQuery(selector); };
        document.body.append(parent);
        const child = document.createElement('div');
        child.className = 'mes_button';
        child.innerHTML = '<span class="menu_button">Extension control</span>';
        const childQuery = child.querySelectorAll.bind(child);
        child.querySelectorAll = selector => { childScans++; return childQuery(selector); };
        parent.append(child);
        await new Promise(resolve => queueMicrotask(resolve));
        return { observers, parentScans, childScans, roles: [child.getAttribute('role'), child.firstChild.getAttribute('role')] };
    });
    expect(result).toEqual({ observers: 1, parentScans: 1, childScans: 0, roles: ['button', 'button'] });
});

test('repeated message refreshes keep one working copy button per code block', async ({ page }) => {
    await page.addScriptTag({ url: 'http://stream-render.test/jquery.js' });
    const result = await page.evaluate(async () => {
        let highlights = 0;
        const copied = [];
        window.hljs = { highlightElement: () => highlights++ };
        window.copyText = async text => copied.push(text);
        window.toastr = { info() {}, subscribe() {}, options: {} };
        window.t = strings => strings.join('');
        const realDollar = window.$;
        // Skip script.js ready boot so this isolated page tests addCopyToCodeBlocks directly.
        window.$ = new Proxy(realDollar, {
            apply(target, thisArg, args) {
                if (args.length === 1 && typeof args[0] === 'function') return target(document);
                return Reflect.apply(target, thisArg, args);
            },
        });
        window.jQuery = window.$;
        const { addCopyToCodeBlocks } = await import('/script.js');
        window.$ = realDollar;
        window.jQuery = realDollar;
        const message = document.createElement('div');
        message.innerHTML = '<pre><code>const answer = 42;</code></pre>';
        document.body.append(message);
        addCopyToCodeBlocks(message);
        const button = message.querySelector('.code-copy');
        addCopyToCodeBlocks(message);
        addCopyToCodeBlocks(message);
        button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        await Promise.resolve();
        // A visible block is highlighted when the observer reports it, a frame or more after the refreshes.
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        for (let waited = 0; highlights === 0 && waited < 120; waited++) await frame();
        addCopyToCodeBlocks(message);
        await frame();
        await frame();
        return { highlights, copies: message.querySelectorAll('.code-copy').length, sameButton: button === message.querySelector('.code-copy'), copied };
    });
    expect(result).toEqual({ highlights: 1, copies: 1, sameButton: true, copied: ['const answer = 42;'] });
});
