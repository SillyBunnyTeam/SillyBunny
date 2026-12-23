/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom DOM assertions. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const ENTITY_LIST_ID = 'deferred-entity-list-css';
const ENTITY_LIST_HREF = /^css\/sillybunny-entity-list\.css\?v=[\w.-]+$/;

// The modules below pull in the app core (popup, script.js, the tokenizers); the list reads none of them before it connects.
jest.unstable_mockModule('../../../public/scripts/tokenizers.js', () => ({ getTokenCountAsync: async () => 0, getTokenizerModel: () => '' }));
jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({ accountStorage: { getItem: () => null, setItem: () => {} } }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmDestructiveAction: async () => true }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/leave-dialog.js', () => ({ askLeaveEditor: async () => 'stay' }));
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (parts, ...values) => parts.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate: value => value,
}));
jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/ui/agent-editor.js', () => ({ mountAgentDetail: () => ({}) }));

const { mountAgentsPanel, registerAgentsPanelAdapter } = await import('../../../public/scripts/extensions/in-chat-agents/ui/agent-list.js');

const index = fs.readFileSync(fileURLToPath(new URL('../../../public/index.html', import.meta.url)), 'utf8');
const agentStyles = fs.readFileSync(fileURLToPath(new URL('../../../public/scripts/extensions/in-chat-agents/style.css', import.meta.url)), 'utf8');

const adapter = {
    categories: {},
    subcategories: {},
    settings: { fields: [] },
    state: () => ({ enabledKeys: [], enabled: true, running: false, fixRunning: false, updates: 0, tokens: 0 }),
    getEntries: () => [],
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

/** A loader whose entity list sheet is the one request that this test holds; every other sheet applies at once. */
function holdEntityListSheet() {
    const sheet = deferred();
    const requested = [];
    window.SillyBunnyAssets = {
        loadStylesheetAsync: jest.fn((href, { id } = {}) => {
            requested.push({ href, id });
            return id === ENTITY_LIST_ID ? sheet.promise : Promise.resolve({});
        }),
    };
    return { sheet, requested };
}

/** Mounts the Agents panel and connects it to the adapter, as the Quick Access tab does. */
function connectPanel() {
    const column = document.createElement('div');
    document.body.append(column);
    const controller = mountAgentsPanel(column);
    registerAgentsPanelAdapter(adapter);
    const root = column.querySelector('.ica-agents-editor');
    return { controller, root, body: column.querySelector('.ica-agents-body') };
}

describe('the entity list sheet of the Agents list', () => {
    beforeEach(() => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        window.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
        window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    });

    afterEach(() => {
        registerAgentsPanelAdapter(null);
        delete window.SillyBunnyAssets;
        document.body.replaceChildren();
        jest.restoreAllMocks();
    });

    test('is a panel sheet, which the idle activation skips', () => {
        expect(index).toMatch(/<link data-sb-deferred-style data-sb-panel-style data-sb-href="css\/sillybunny-entity-list\.css\?v=[\w.-]+"/);
    });

    test('has to apply before the list shows its rows, whichever sheets came first', async () => {
        const { sheet, requested } = holdEntityListSheet();
        const { controller, root, body } = connectPanel();
        expect(root.querySelector('.sb-list-header .ica-agents-filter')).not.toBeNull();
        expect(root.querySelector('.ica-agents-search .ica-agents-filter')).toBeNull();
        expect(agentStyles).not.toMatch(/\.ica-agents-search\s*>\s*\.sb-search-entry/);
        await flush();

        const entityList = requested.filter(request => request.id === ENTITY_LIST_ID);
        expect(entityList).toHaveLength(1);
        expect(entityList[0].href).toMatch(ENTITY_LIST_HREF);
        // The shell sheets have applied by now, so only the entity list sheet is holding the list back.
        expect(requested.length).toBeGreaterThan(2);
        expect(root.hidden).toBe(true);
        expect(body.children).toHaveLength(0);

        sheet.resolve({});
        await flush();

        expect(root.hidden).toBe(false);
        expect(body.children.length).toBeGreaterThan(0);
        controller.destroy();
    });

    test('waits for the editor sheets too, and shows the list unstyled with a warning when one fails', async () => {
        const sheet = deferred();
        window.SillyBunnyAssets = {
            loadStylesheetAsync: jest.fn(href => (href.endsWith('agent-editor.css') ? sheet.promise : Promise.resolve({}))),
        };
        const { controller, root, body } = connectPanel();
        await flush();
        expect(root.hidden).toBe(true);

        const failure = new Error('stylesheet failed');
        sheet.reject(failure);
        await flush();

        expect(root.hidden).toBe(false);
        expect(body.children.length).toBeGreaterThan(0);
        expect(console.warn).toHaveBeenCalledWith('Failed to load an agent editor stylesheet:', failure);
        controller.destroy();
    });

    test('a failed load shows the list unstyled and warns instead of rejecting', async () => {
        const { sheet } = holdEntityListSheet();
        const { controller, root, body } = connectPanel();
        await flush();
        expect(root.hidden).toBe(true);

        const failure = new Error('stylesheet failed');
        sheet.reject(failure);
        await flush();

        expect(root.hidden).toBe(false);
        expect(body.children.length).toBeGreaterThan(0);
        expect(console.warn).toHaveBeenCalledWith('Failed to load the entity list stylesheet:', failure);
        controller.destroy();
    });
});
