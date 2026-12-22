/** @jest-environment jsdom */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { parse, stringify } from '@adobe/css-tools';
import { describe, expect, jest, test } from '@jest/globals';
import createDOMPurify from 'dompurify';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { renderOocBlock } from '../../../public/scripts/ooc-blocks.js';
import { removeUnscopableCss } from '../../../public/scripts/sillybunny-style-tag-scope.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';

const part = readFileSync(new URL('../../../public/css/sillybunny-theme/150-bubbles-and-reasoning.css', import.meta.url), 'utf8');
const oocRules = parse(part).stylesheet.rules.filter(rule => rule.type === 'rule' && rule.selectors.some(selector => selector.includes('ooc_')));

/** The message sanitizer of the app: DOMPurify with the hooks of public/scripts/chats.js, run as messages are rendered. */
function createMessageSanitizer() {
    const DOMPurify = createDOMPurify(window);
    const context = vm.createContext({
        URL,
        css: { parse, stringify },
        removeUnscopableCss,
        isExternalMediaAllowed: () => false,
        DOMPurify,
        HTMLUnknownElement: window.HTMLUnknownElement,
        HTMLMediaElement: window.HTMLMediaElement,
        Element: window.Element,
        NodeFilter: window.NodeFilter,
        document,
        window,
        console: { warn: jest.fn() },
        getCurrentEntityId: () => 'char-1',
        accountStorage: { getItem: () => 'shown', setItem: () => {} },
        toastr: { warning: jest.fn(), clear: jest.fn() },
        t: (strings, ...values) => String.raw({ raw: strings }, ...values),
    });
    context.globalThis = context;
    loadDeclarations(context, 'scripts/chats.js', [
        'STYLE_ENCODE_REGEX', 'STYLE_DECODE_REGEX', 'PSEUDO_SELECTOR_REGEX', 'CLASS_SELECTOR_REGEX', 'SANITIZED_STYLE_CACHE_LIMIT',
        'sanitizedStyleCache', 'EXTERNAL_MEDIA_TAG_NAMES', 'sanitizeSimpleSelector', 'sanitizeSelector', 'isExternalUrl', 'unescapeCss',
        'getCssStrings', 'hasExternalCssReference', 'encodeStyleTags', 'decodeStyleTags', 'addDOMPurifyHooks',
    ]);
    vm.runInContext('addDOMPurifyHooks', context)();
    return html => DOMPurify.sanitize(html, { MESSAGE_SANITIZE: true });
}

const sanitizeMessage = createMessageSanitizer();

/**
 * The OOC block inside a message, as it reaches the page: a rendered message goes through the message sanitizer after the block
 * is restored; the phone's streaming preview adds the block after its sanitizer pass, so it keeps the bare classes.
 */
function mountBlock({ sanitised }) {
    const markup = renderOocBlock('A note to the player.');
    const html = sanitised ? sanitizeMessage(markup) : markup;
    document.body.innerHTML = `<div id="chat"><div class="mes"><div class="mes_text">${html}</div></div></div>`;
    const block = document.querySelector('details');
    block.open = true;
    return block;
}

// A pseudo-element and a state that needs the user (focus) are left out, so the selector is matched against the element itself.
const restingSelector = selector => selector.replace(/::[a-z-]+$/, '').replace(/:focus-visible$/, '');

describe('OOC block rules', () => {
    test('cover the block, its summary and its content', () => {
        const selectors = oocRules.flatMap(rule => rule.selectors).join('\n');
        expect(selectors).toMatch(/\) > summary$/m);
        expect(selectors).toMatch(/> summary::after$/m);
        expect(selectors).toMatch(/ooc_content/);
    });

    test('meet the block that the message sanitizer writes', () => {
        expect(mountBlock({ sanitised: true }).className).toBe('custom-ooc_block');
    });

    for (const sanitised of [true, false]) {
        test(`reach the block of a ${sanitised ? 'rendered message' : 'streaming preview'}`, () => {
            const block = mountBlock({ sanitised });
            const parts = [block, block.querySelector('summary'), block.querySelector('details > div')];
            for (const rule of oocRules) {
                for (const selector of rule.selectors) {
                    expect({ selector, matched: parts.some(node => node.matches(restingSelector(selector))) }).toEqual({ selector, matched: true });
                }
            }
        });
    }

    test('draw the expander chevron after the label: dimmed at rest, Accent while open, 3px from the label', () => {
        const declarations = selectorEnd => Object.fromEntries(oocRules.find(rule => rule.selectors.some(selector => selector.endsWith(selectorEnd))).declarations
            .filter(declaration => declaration.type === 'declaration').map(({ property, value }) => [property, value]));
        const rest = declarations(') > summary::after');
        expect(rest).toMatchObject({ 'color': 'var(--sb-muted-fg)', 'margin-inline-start': '3px', 'transform': 'rotate(45deg)' });
        expect(rest.transition).toContain('var(--sb-transition-fast)');
        expect(declarations('[open] > summary::after')).toMatchObject({ 'color': 'var(--sb-accent)', 'transform': 'rotate(225deg)' });
        expect(declarations(') > summary::-webkit-details-marker')).toMatchObject({ display: 'none' });
        expect(declarations(') > summary')).toMatchObject({ 'display': 'flex', 'align-items': 'center', 'list-style': 'none' });
    });
});
