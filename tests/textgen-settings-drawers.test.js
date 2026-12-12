/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { importStoryModeRuntime } from './util/story-mode-harness.js';

let loaded = null;

beforeEach(() => {
    jest.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

const SETTINGS_MARKUP = `
    <div id="textgenerationwebui_api-settings">
        <div class="flex-container justifyCenter" id="tg-toolbar"></div>
        <div class="flex-container gap10h5v justifyCenter" id="tg-sampler-grid">
            <div data-tg-samplers="temp" id="tg-temp"></div>
            <div data-tg-samplers="top_p" id="tg-top-p"></div>
            <div data-tg-samplers="rep_pen" id="tg-rep-pen"></div>
            <div data-tg-samplers="seed" id="tg-seed"></div>
        </div>
        <div id="dynatemp_block_ooba"></div>
        <div id="grammar_block_ooba"></div>
        <div class="flex-container justifyCenter"><input id="do_sample_textgenerationwebui" type="checkbox"></div>
    </div>`;

async function loadDrawers() {
    loaded = await importStoryModeRuntime({
        keepReal: ['scripts/textgen-settings.js'],
        fetch: jest.fn(async () => ({ ok: true, status: 200, json: async () => [] })),
    });
    document.body.innerHTML = SETTINGS_MARKUP;
    const nodes = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
    const textgen = await import('../public/scripts/textgen-settings.js');
    await textgen.loadTextGenSettings({}, {});
    return { nodes, block: document.getElementById('textgenerationwebui_api-settings') };
}

describe('the Text Completion settings drawers', () => {
    test('are built after the toolbar, one per group that holds a block, in reading order', async () => {
        const { nodes, block } = await loadDrawers();

        expect([...block.children].map(child => child.id || child.className)).toEqual(['tg-toolbar', 'sb-textgen-drawers']);
        const drawers = [...block.querySelectorAll(':scope > .sb-textgen-drawers > .inline-drawer')];
        expect(drawers.map(drawer => drawer.id)).toEqual(['sb-textgen-sampling', 'sb-textgen-penalties', 'sb-textgen-advanced-algorithms', 'sb-textgen-token-control', 'sb-textgen-output']);
        expect(nodes['tg-temp'].closest('#sb-textgen-sampling')).not.toBeNull();
        expect(nodes['tg-rep-pen'].closest('#sb-textgen-penalties')).not.toBeNull();
        expect(nodes['dynatemp_block_ooba'].closest('#sb-textgen-advanced-algorithms')).not.toBeNull();
        expect(nodes['grammar_block_ooba'].closest('#sb-textgen-output')).not.toBeNull();
        expect(nodes['do_sample_textgenerationwebui'].closest('#sb-textgen-token-control > .inline-drawer-content')).not.toBeNull();
    });

    test('keep the plain heading, the class and the closed look that the drawers had', async () => {
        const { block } = await loadDrawers();

        const drawer = block.querySelector('#sb-textgen-penalties');
        expect(drawer.className).toBe('inline-drawer wide100p flexFlowColumn sb-textgen-settings-drawer');
        const header = drawer.querySelector(':scope > .inline-drawer-header');
        expect(header.classList.contains('inline-drawer-toggle')).toBe(true);
        expect(header.querySelector('b').textContent).toBe('Penalties & Repetition');
        expect(header.querySelector('b').className).toBe('');
        expect(header.querySelector('.sb-group-meta').textContent).toBe('Repetition, frequency, and presence penalties');
        expect(header.querySelector('.sb-group-meta').hasAttribute('data-i18n')).toBe(false);
        expect(header.querySelector('.inline-drawer-icon').className).toBe('fa-solid fa-circle-chevron-down inline-drawer-icon down');
        expect(drawer.querySelector(':scope > .inline-drawer-content').style.display).toBe('none');
    });

    test('give the Sampling drawer the documentation link and no other drawer', async () => {
        const { block } = await loadDrawers();

        expect(block.querySelectorAll('.sb-sampling-docs-link')).toHaveLength(1);
        expect(block.querySelector('#sb-textgen-sampling .sb-sampling-title-row .sb-sampling-docs-link')).not.toBeNull();
    });

    test('keep no expanded state, so a stored Chat Completion value opens nothing and a toggle writes nothing', async () => {
        loaded = await importStoryModeRuntime({
            keepReal: ['scripts/textgen-settings.js'],
            fetch: jest.fn(async () => ({ ok: true, status: 200, json: async () => [] })),
        });
        const { accountStorage } = loaded.state;
        accountStorage.setItem('OpenAIDrawerState:sb-textgen-sampling', 'true');
        accountStorage.setItem('sb-textgen-sampling', 'true');
        accountStorage.getItem.mockClear();
        accountStorage.setItem.mockClear();
        document.body.innerHTML = SETTINGS_MARKUP;
        const textgen = await import('../public/scripts/textgen-settings.js');
        await textgen.loadTextGenSettings({}, {});

        const drawer = document.getElementById('sb-textgen-sampling');
        expect(drawer.querySelector(':scope > .inline-drawer-content').style.display).toBe('none');
        expect(drawer.querySelector('.inline-drawer-icon').classList.contains('down')).toBe(true);

        drawer.querySelector('.inline-drawer-icon').classList.replace('down', 'up');
        $(drawer).trigger('inline-drawer-toggle');

        expect(accountStorage.getItem).not.toHaveBeenCalled();
        expect(accountStorage.setItem).not.toHaveBeenCalled();
        expect($(drawer).data('sbDrawerPersistenceBound')).toBeUndefined();
    });

    test('are built once', async () => {
        const { block } = await loadDrawers();
        const textgen = await import('../public/scripts/textgen-settings.js');

        await textgen.loadTextGenSettings({}, {});

        expect(block.querySelectorAll('.sb-textgen-drawers')).toHaveLength(1);
    });
});
