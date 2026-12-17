import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAYOUT_MOBILE_QUERY, MENU_SHEET_QUERY, OVERLAY_SHEET_QUERY } from '../../../public/scripts/sillybunny-editor/breakpoints.js';
import { checkSites, findSites, walkScript } from '../../support/helpers/script-scan.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = relative => fs.readFileSync(path.join(repoRoot, relative), 'utf8');
const upstreamOrigin = new Set(JSON.parse(read('tests/support/fixtures/upstream-origin-public-files.json')));

/** Modules that decide a layout with the shell breakpoint and must take it from `breakpoints.js`. */
const LAYOUT_MODULES = [
    'public/scripts/sillybunny-prompt-editor.js',
    'public/scripts/sillybunny-search-entities.js',
    'public/scripts/sillybunny-world-info-editor.js',
    'public/scripts/sillybunny-tabs.js',
    'public/scripts/sillybunny-conversation/conversation-pages.js',
    'public/scripts/extensions/in-chat-agents/ui/agent-editor.js',
];

function listScripts(directory) {
    return fs.readdirSync(path.join(repoRoot, directory), { withFileTypes: true }).flatMap(entry => {
        const relative = `${directory}/${entry.name}`;
        if (entry.isDirectory()) {
            return ['lib', 'third-party', 'quick-image-gen', 'node_modules'].includes(entry.name) ? [] : listScripts(relative);
        }
        return entry.name.endsWith('.js') && !entry.name.endsWith('.min.js') ? [relative] : [];
    });
}

describe('shared breakpoints', () => {
    test('the shell layout query is 768px and the overlay sheet query is the AdwDialog condition', () => {
        expect(LAYOUT_MOBILE_QUERY).toBe('(max-width: 768px)');
        expect(OVERLAY_SHEET_QUERY).toBe('(max-width: 450px), (max-height: 360px)');
    });

    test('menus and pickers become sheets in the mobile layout, dialogs under the AdwDialog condition', () => {
        expect(MENU_SHEET_QUERY).toBe(`${LAYOUT_MOBILE_QUERY}, (max-height: 360px)`);
        expect(MENU_SHEET_QUERY).not.toBe(OVERLAY_SHEET_QUERY);
    });

    test.each([
        'public/scripts/sillybunny-action-menu.js',
        'public/scripts/sillybunny-editor/picker.js',
    ])('%s decides its sheet with the menu query, not the dialog one', relative => {
        const source = read(relative);
        expect(source).toMatch(/\bMENU_SHEET_QUERY\b/);
        expect(source).not.toMatch(/\bOVERLAY_SHEET_QUERY\b/);
    });

    test.each(LAYOUT_MODULES)('%s takes the layout query from breakpoints.js', relative => {
        const source = read(relative);
        expect(source).toMatch(/import \{[^}]*\bLAYOUT_MOBILE_QUERY\b[^}]*\} from '[./]*(?:sillybunny-editor\/)?breakpoints\.js';/);
        expect(source).not.toMatch(/\(max-width: ?(?:768|620)px\)/);
    });

    test('no SillyBunny script writes a width query as a literal', () => {
        const offenders = listScripts('public/scripts')
            .filter(relative => !upstreamOrigin.has(`public/${relative.replace(/^public\//, '')}`) && !upstreamOrigin.has(relative))
            .filter(relative => !relative.endsWith('sillybunny-editor/breakpoints.js'))
            .filter(relative => /matchMedia\(\s*['"`]\((?:max|min)-width: ?\d+px/.test(read(relative)));
        expect(offenders).toEqual([]);
    });
});

const COMPARISONS = new Set(['<', '>', '<=', '>=']);
const isNamedProperty = (node, ...names) => node?.type === 'MemberExpression' && !node.computed && names.includes(node.property.name);

const VIEWPORT_SIZE_WORDS = /innerWidth|innerHeight|outerWidth|outerHeight|clientWidth|clientHeight|screen|visualViewport|\(window\)/;

/** A read of the size of the viewport (the window, the screen, the visual viewport or the document element), not of an element. */
function isViewportSize(node) {
    if (node?.type === 'CallExpression') {
        // jQuery: $(window).width()
        return isNamedProperty(node.callee, 'width', 'height') && node.callee.object.type === 'CallExpression'
            && node.callee.object.arguments[0]?.type === 'Identifier' && node.callee.object.arguments[0].name === 'window';
    }
    if (node?.type === 'Identifier') return ['innerWidth', 'innerHeight', 'outerWidth', 'outerHeight'].includes(node.name);
    if (isNamedProperty(node, 'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight')) return true;
    if (isNamedProperty(node, 'width', 'height')) {
        const holder = node.object.type === 'MemberExpression' ? node.object.property.name : node.object.name;
        return holder === 'screen' || holder === 'visualViewport';
    }
    if (isNamedProperty(node, 'clientWidth', 'clientHeight')) {
        const holder = node.object.type === 'MemberExpression' ? node.object.property.name : node.object.name;
        return holder === 'documentElement' || holder === 'body';
    }
    return false;
}

/** The constants of the file that hold a pixel number, and the names that hold a viewport size, so that `const wide = innerWidth; wide < 768` is found as well. */
function prepareFile(ast) {
    const numbers = new Map();
    const sizes = new Set();
    walkScript(ast, node => {
        if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier' || !node.init) return;
        if (node.init.type === 'Literal' && typeof node.init.value === 'number') numbers.set(node.id.name, node.init.value);
        if (isViewportSize(node.init)) sizes.add(node.id.name);
    });
    return { numbers, sizes };
}

/** A comparison of a viewport size with a number of three digits or more, written as a literal or as a constant of the file. */
function matchWidthComparison(node, source, _ancestors, { numbers, sizes }) {
    if (node.type !== 'BinaryExpression' || !COMPARISONS.has(node.operator)) return null;
    const isSize = side => isViewportSize(side) || (side.type === 'Identifier' && sizes.has(side.name));
    const pixels = side => (side.type === 'Literal' && typeof side.value === 'number' ? side.value : side.type === 'Identifier' ? numbers.get(side.name) : undefined);
    const compared = [[node.left, node.right], [node.right, node.left]].find(([size, other]) => isSize(size) && pixels(other) >= 100);
    return compared ? source.slice(node.start, node.end).replace(/\s+/g, ' ') : null;
}

/** Comparisons that are allowed, each with its reason: none stands today. A comparison that mirrors a stylesheet breakpoint is never one. */
const WIDTH_COMPARISONS = [];

describe('a script compares no viewport size with a pixel value', () => {
    test('no script writes a breakpoint as a number against innerWidth, the screen or the document element', () => {
        const { unlisted, stale } = checkSites(findSites(VIEWPORT_SIZE_WORDS, matchWidthComparison, { prepare: prepareFile }), WIDTH_COMPARISONS);

        expect({
            use: 'Take the step from public/scripts/sillybunny-editor/breakpoints.js (LAYOUT_MOBILE_QUERY, MENU_SHEET_QUERY, BOTTOM_BAR_COMPACT_QUERY) and ask matchMedia(), so that the script and the stylesheet move together.',
            unlisted,
        }).toEqual({ use: expect.any(String), unlisted: [] });
        expect({ removeFromTheList: stale }).toEqual({ removeFromTheList: [] });
    });

    test.each([
        ['window.innerWidth < 768', 'a literal'],
        ['768 >= window.innerWidth', 'a literal on the left'],
        ['document.documentElement.clientWidth <= 600', 'the document element'],
        ['screen.width < 500', 'the screen'],
        ['$(window).width() > 1000', 'jQuery'],
        ['const MOBILE_MAX = 768; if (innerWidth < MOBILE_MAX) {}', 'a constant of the file'],
        ['const wide = window.innerWidth; if (wide > 900) {}', 'a name that holds the width'],
    ])('finds %s (%s)', code => {
        const sites = findSites(VIEWPORT_SIZE_WORDS, matchWidthComparison, { files: ['virtual'], source: code, prepare: prepareFile });

        expect(sites).toHaveLength(1);
    });

    test.each([
        'window.innerWidth > 0',
        'sheld.offsetWidth < 670',
        'if (matchMedia(LAYOUT_MOBILE_QUERY).matches) {}',
        '// window.innerWidth < 768',
    ])('does not find %s', code => {
        expect(findSites(VIEWPORT_SIZE_WORDS, matchWidthComparison, { files: ['virtual'], source: code, prepare: prepareFile })).toEqual([]);
    });
});
