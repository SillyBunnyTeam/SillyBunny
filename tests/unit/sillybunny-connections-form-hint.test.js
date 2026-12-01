/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { jest, describe, test, expect, afterEach } from '@jest/globals';
import { readFileSync } from 'node:fs';

await jest.unstable_mockModule('../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));
await jest.unstable_mockModule('../../public/scripts/sillybunny-motion.js', () => ({
    animateHeightFrom: jest.fn(), animateIn: jest.fn(), animateOut: jest.fn(), play: jest.fn(), stopMotion: jest.fn(), MOTION_SLOW: 250,
    MOTION_FAST: 200, MOTION_POPOVER_CLOSE: 150, MOTION_EASE_OUT_CUBIC: 'ease', SPRING_SHEET: {},
}));
await jest.unstable_mockModule('../../public/scripts/sillybunny-action-menu.js', () => ({ MOBILE_QUERY: '(max-width: 768px)', positionPopover: jest.fn(() => '0px 0') }));
await jest.unstable_mockModule('../../public/scripts/sillybunny-sheet.js', () => ({ blockUpstreamDrawerClose: jest.fn(), createSheetController: jest.fn() }));

const { applyConnectionsFormPass } = await import('../../public/scripts/sillybunny-connections-form.js');
const { applyConnectionsGroups } = await import('../../public/scripts/sillybunny-connections-groups.js');

const t = (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), '');

globalThis.CSS ??= { escape: value => String(value).replace(/([^\w-])/g, '\\$1') };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

/** Runs the form pass over upstream's KoboldCpp model markup, with the hint wrapper in the given state. */
function adoptModelRow(hintClasses) {
    const block = document.createElement('div');
    block.innerHTML = `
        <div class="flex1">
            <h4 id="koboldcpp_model_heading"><span>KoboldCpp Model</span></h4>
            <select id="koboldcpp_model" aria-labelledby="koboldcpp_model_heading"><option value="">-- Connect to the API --</option></select>
            <div class="marginTopBot5 ${hintClasses}" data-for="koboldcpp_model"><small id="koboldcpp_model_hint">Models load with KoboldCpp's default settings.</small></div>
        </div>`;
    document.body.append(block);
    applyConnectionsFormPass(block, {
        moveNode: (node, parent) => parent.append(node),
        snapshotAttributes: () => {},
        addLegacyClass: (node, className) => node.classList.add(className),
        controllers: [],
        generated: [],
        t,
    });
    const hint = document.getElementById('koboldcpp_model_hint').parentElement;
    return { row: document.querySelector('.ds-select-row'), hint, select: document.getElementById('koboldcpp_model') };
}

afterEach(() => {
    delete globalThis.jQuery;
    document.body.replaceChildren();
});

describe('applyConnectionsFormPass and the KoboldCpp model hint', () => {
    test.each([
        ['hidden when the panel is built', 'displayNone'],
        ['already shown when the panel is built', ''],
    ])('the hint stays below its row and describes the select, %s', (_name, hintClasses) => {
        const { row, hint, select } = adoptModelRow(hintClasses);

        expect(row).not.toBeNull();
        expect(row.contains(hint)).toBe(false);
        expect(row.parentElement.contains(hint)).toBe(true);
        expect(row.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(select.getAttribute('aria-describedby').split(' ')).toContain(hint.id);
    });
});

describe('the Connections build places script-shown nodes the same whenever it runs', () => {
    // The panel builds when Connections first opens. A script that shows or fills a node after start (a status line, a
    // warning) has usually done so by then, and a build at start sees the node as the markup has it. Both builds must
    // give the same placement, so every node that the markup hides or leaves empty is built twice and compared.
    const panelSource = readFileSync(new URL('../../public/scripts/sillybunny-connections-panel.js', import.meta.url), 'utf8');
    const providerBlocks = [...panelSource.matchAll(/block: '([^']+)'/g)].map(match => match[1]);
    const markup = new DOMParser().parseFromString(readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8'), 'text/html');

    const hiddenInMarkup = node => node.classList.contains('displayNone') || /display:\s*none/.test(node.getAttribute('style') ?? '');
    // A script reaches a node by id, so an empty node without one is not something that a script fills.
    const emptyWithId = node => Boolean(node.id) && node.matches('div, small, span, p') && !node.children.length && !node.textContent.trim()
        && !node.closest('select, button') && !node.matches('.online_status_indicator');
    const firstLeaf = node => (node.children.length ? firstLeaf(node.children[0]) : node);

    /** The state a script leaves: the node shown and, when it is empty, filled in its innermost element. */
    function show(node) {
        node.classList.remove('displayNone');
        if (/display:\s*none/.test(node.getAttribute('style') ?? '')) node.style.removeProperty('display');
        if (!node.textContent.trim()) firstLeaf(node).textContent = 'filled';
    }

    function structure(node, depth = 0) {
        const classes = [...node.classList].filter(name => name !== 'displayNone').sort().join('.');
        const id = node.id.replace(/\d+/g, 'N');
        return `${'  '.repeat(depth)}${node.tagName.toLowerCase()}${id ? `#${id}` : ''}${classes ? `.${classes}` : ''}\n`
            + [...node.children].map(child => structure(child, depth + 1)).join('');
    }

    /** Runs both passes over a copy of one provider block, the way the panel does, and returns where everything ended up. */
    function build(selector, prepare = null) {
        const block = document.importNode(markup.querySelector(selector), true);
        document.body.append(block);
        prepare?.(block);
        block.style.removeProperty('display');
        const body = document.createElement('div');
        body.className = 'sb-connections-provider-body';
        body.append(...block.children);
        block.append(body);
        const context = {
            moveNode: (node, parent) => parent.append(node),
            snapshotAttributes: () => {},
            addLegacyClass: (node, className) => node.classList.add(className),
            controllers: [],
            generated: [],
            t,
        };
        try {
            applyConnectionsFormPass(block, context);
            applyConnectionsGroups(block, context);
            return structure(block);
        } finally {
            for (const controller of context.controllers) controller.destroy?.();
            block.remove();
        }
    }

    /** The nodes of one block that the markup hides or leaves empty, with their position in the block. */
    function scriptShownCandidates(selector) {
        return [...markup.querySelector(selector).querySelectorAll('*')]
            .map((node, index) => ({ node, index }))
            .filter(({ node }) => hiddenInMarkup(node) || emptyWithId(node));
    }

    // The build of an unchanged block is the same for every candidate node, so it is made once per block.
    const hiddenBuilds = new Map();
    function hiddenBuild(selector) {
        if (!hiddenBuilds.has(selector)) hiddenBuilds.set(selector, build(selector));
        return hiddenBuilds.get(selector);
    }

    function placementDiffers(selector, index) {
        return hiddenBuild(selector) !== build(selector, block => show(block.querySelectorAll('*')[index]));
    }

    test('the five provider blocks are found in the panel', () => {
        expect(providerBlocks).toEqual(['#openai_api', '#textgenerationwebui_api', '#novel_api', '#kobold_horde', '#kobold_api']);
        for (const selector of providerBlocks) expect(markup.querySelector(selector)).not.toBeNull();
    });

    test('every node that the markup hides or leaves empty is placed the same built hidden and built shown', () => {
        const differing = [];
        let candidates = 0;
        for (const selector of providerBlocks) {
            for (const { node, index } of scriptShownCandidates(selector)) {
                candidates++;
                if (placementDiffers(selector, index)) differing.push(`${selector} ${node.tagName.toLowerCase()}#${node.id || '(no id)'}`);
            }
        }
        expect(candidates).toBeGreaterThan(10);
        expect(differing).toEqual([]);
    }, 300_000);

    test('the comparison notices a script-shown node that the passes do not know', () => {
        const scratch = '<small id="sb_scratch_line" class="displayNone">A line that a script shows</small>';
        const original = markup.querySelector('#kobold_api');
        const holder = original.querySelector('#api_url_text').parentElement;
        holder.insertAdjacentHTML('beforeend', scratch);
        hiddenBuilds.delete('#kobold_api');
        try {
            const index = [...original.querySelectorAll('*')].findIndex(node => node.id === 'sb_scratch_line');
            expect(placementDiffers('#kobold_api', index)).toBe(true);
        } finally {
            markup.querySelector('#sb_scratch_line')?.remove();
            hiddenBuilds.delete('#kobold_api');
        }
    }, 120_000);
});
