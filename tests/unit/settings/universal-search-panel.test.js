/** @jest-environment jsdom */
import { describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

const openPersonaEditor = jest.fn();
jest.unstable_mockModule('../../../public/script.js', () => ({ characters: [] }));
jest.unstable_mockModule('../../../public/scripts/i18n.js', createI18nMock);
jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-editor.js', () => ({ openPersonaEditor }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-character-list-state.js', () => ({
    buildGroupMemberIndex: () => new Map(),
    resolveGroupRowData: jest.fn(),
}));

const { createUniversalSearchController } = await import('../../../public/scripts/sillybunny-tabs/universal-search-panel.js');
const { SB_CHARACTER_PANEL_TABS } = await import('../../../public/scripts/sillybunny-settings-subpage-descriptors.js');

function createSearch({ personas = {}, prepareShellSearch } = {}) {
    const state = { expanded: true, results: document.createElement('div') };
    const controller = createUniversalSearchController({
        SB_CHARACTER_PANEL_TABS,
        sbSubpageStacks: new Map(),
        getShells: () => ({}),
        getCharacterPanel: () => null,
        getSillyTavernContext: () => ({ powerUserSettings: { personas } }),
        getUniversalSearchState: () => state,
        prepareShellSearch,
        scrollElementIntoManagedView: jest.fn(),
        createElement(tag, { text = '', className = '', attrs = {} }) {
            const element = document.createElement(tag);
            element.textContent = text;
            element.className = className;
            for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
            return element;
        },
    });
    return { controller, results: state.results };
}

describe('universal search', () => {
    test('two settings with the same name in one section share the first destination', () => {
        const { controller } = createSearch();
        const searchRoot = document.createElement('div');
        searchRoot.innerHTML = '<label>Text Size</label><label>Text size</label>';
        const index = controller.buildTabSearchIndex({ id: 'appearance', label: 'Appearance', searchRoot });

        expect(index.map(entry => entry.displayText)).toEqual(['Appearance', 'Text Size']);
        expect(index[1].element).toBe(searchRoot.firstElementChild);
        expect(controller.buildTabSearchIndex({ id: 'persona', label: 'Personas', searchRoot })).toEqual([]);
    });

    test('personas that share a name remain separate and the selected action opens its own avatar', async () => {
        const { controller } = createSearch({ personas: { 'one.png': 'Morgan', 'two.png': 'Morgan' } });
        const matches = controller.collectGlobalSearchMatches('Morgan');

        expect(matches.map(entry => entry.displayText)).toEqual(['Morgan', 'Morgan']);
        expect(openPersonaEditor).not.toHaveBeenCalled();
        await matches[1].action();
        expect(openPersonaEditor.mock.calls).toEqual([[{ avatarId: 'two.png' }]]);
    });

    test('a late answer cannot replace the newer results', async () => {
        const first = Promise.withResolvers();
        const { controller, results } = createSearch({
            personas: { 'one.png': 'Morgan', 'two.png': 'Taylor' },
            prepareShellSearch: jest.fn().mockReturnValueOnce(first.promise),
        });
        const pending = controller.renderUniversalSearchResults('Morgan');
        expect(results.getAttribute('aria-busy')).toBe('true');
        await controller.renderUniversalSearchResults('Taylor');
        const row = results.querySelector('[role="option"]');
        expect(row.textContent).toContain('Taylor');

        first.resolve();
        await pending;
        expect(results.querySelector('[role="option"]')).toBe(row);
        expect(results.hasAttribute('aria-busy')).toBe(false);
    });
});
