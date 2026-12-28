/**
 * @jest-environment jsdom
 */
/* eslint-disable playwright/no-standalone-expect -- Jest unit tests for shared settings descriptors and DOM helpers. */
import fs from 'node:fs';
import { afterEach, describe, expect, test } from '@jest/globals';
import {
    SB_EDITOR_GROUPS,
    SB_FORMATTING_GROUPS,
    SB_OPENAI_PROMPTING_ORDER,
    SB_PROMPTING_BASE_GROUPS,
    SB_PROMPTING_REASONING_GROUP,
    SB_PROMPTING_TC_GROUPS,
} from '../../../public/scripts/sillybunny-settings-content.js';
import {
    adoptHeadingLinks,
    createSettingsGroup,
    getExtensionAreas,
    isBuiltInExtensionContainer,
    migrateTabId,
    readSettingsText,
    retireSettingsNode,
    SB_CHARACTER_PANEL_DEFAULT_TAB,
    SB_CHARACTER_PANEL_TABS,
    SB_COLLAPSIBLE_DRAWER_TAB_IDS,
    SB_CUSTOMIZE_TABS,
    SB_DRAWER_ROUTES,
    SB_EXTENSION_TITLED_BY_TOOLTIP,
    SB_EXTENSION_TOGGLED_SELECTS,
    SB_PANEL_STYLESHEETS,
    SB_SEARCH_ENTRY_TABS,
    SB_SEARCH_NO_ROW_TABS,
    SB_SHELLS,
    SB_SUBPAGE_TAB_IDS,
} from '../../../public/scripts/sillybunny-settings-subpage-descriptors.js';

afterEach(() => {
    document.body.replaceChildren();
});

describe('unified system extension descriptors', () => {
    test('exposes built-in flags, areas, toggled selects, and tooltip-titled controls from one registry', () => {
        expect(isBuiltInExtensionContainer('qr_container')).toBe(true);
        expect(isBuiltInExtensionContainer('translation_container')).toBe(true);
        expect(isBuiltInExtensionContainer('bpt-settings')).toBe(false);
        expect(isBuiltInExtensionContainer('ChatCompletionTabs-container')).toBe(false);
        expect(isBuiltInExtensionContainer('qig-settings')).toBe(false);
        expect(isBuiltInExtensionContainer('extension_settings_in_chat_agents_pathfinder')).toBe(false);
        expect(isBuiltInExtensionContainer('unknown-third-party')).toBe(false);

        expect(getExtensionAreas('qr_container').left).toContain('#qr--global');
        expect(getExtensionAreas('regex_container').left).toContain('.regex-script-label');
        expect(getExtensionAreas('unknown')).toEqual({});

        expect(SB_EXTENSION_TOGGLED_SELECTS.has('deepl_api_endpoint')).toBe(true);
        expect(SB_EXTENSION_TITLED_BY_TOOLTIP.has('deepl_api_endpoint')).toBe(true);
    });
});

describe('shared settings DOM helpers', () => {
    test('readSettingsText collapses whitespace safely', () => {
        const node = document.createElement('div');
        node.innerHTML = '  Hello\n   <span>World</span>  ';
        expect(readSettingsText(node)).toBe('Hello World');
        expect(readSettingsText(null)).toBe('');
    });

    test('retireSettingsNode hides nodes and optionally clears provider attrs and leaves prompting bodies', () => {
        const section = document.createElement('section');
        section.className = 'sb-prompting-group';
        const body = document.createElement('div');
        body.className = 'sb-prompting-group-body';
        const block = document.createElement('div');
        block.setAttribute('data-source', 'openai');
        block.setAttribute('data-source-mode', 'chat');
        body.append(block);
        section.append(body);

        retireSettingsNode(block, { clearProviderAttrs: true, moveToGroupSection: true });
        expect(block.hidden).toBe(true);
        expect(block.dataset.sbEmptiedByOrder).toBe('true');
        expect(block.hasAttribute('data-source')).toBe(false);
        expect(block.hasAttribute('data-source-mode')).toBe(false);
        expect(block.parentElement).toBe(section);
    });

    test('createSettingsGroup sets manual presentation, category, aliases, and caption i18n keys', () => {
        const sourceTitle = document.createElement('span');
        sourceTitle.textContent = 'Source Title';
        sourceTitle.dataset.i18n = 'source_title_key';

        const fromSource = createSettingsGroup({
            id: 'sb-test-group',
            field: 'test-group',
            title: 'Fallback Title',
            description: 'Group description',
            className: 'sb-appearance-group',
            category: 'test-group',
            source: { title: sourceTitle },
            searchAliases: ['Old Group'],
        });
        expect(fromSource.section.id).toBe('sb-test-group');
        expect(fromSource.section.classList.contains('sb-appearance-group')).toBe(true);
        expect(fromSource.section.dataset.sbPresentation).toBe('manual');
        expect(fromSource.section.dataset.sbCategory).toBe('test-group');
        expect(fromSource.section.getAttribute('data-sb-search-aliases')).toBe('Old Group');
        expect(fromSource.section.querySelector('.ds-pref-group-heading').dataset.i18n).toBe('source_title_key');
        expect(fromSource.section.querySelector('.ds-pref-group-subtitle').dataset.i18n).toBe('Group description');

        const translated = createSettingsGroup({
            field: 'export',
            title: 'Export',
            description: 'Backups',
            className: 'sb-data-security-group',
            translated: true,
        });
        expect(translated.section.querySelector('.ds-pref-group-heading').dataset.i18n).toBe('Export');
        expect(translated.section.querySelector('.ds-pref-group-subtitle').dataset.i18n).toBe('Backups');
    });

    test('adoptHeadingLinks moves links and gives icon-only links the provided help label', () => {
        const source = document.createElement('h4');
        source.innerHTML = 'Title <a href="https://example.com"><i class="fa-solid fa-circle-question"></i></a> <a href="https://example.org">Docs</a>';
        const target = document.createElement('span');
        target.textContent = 'Title';

        adoptHeadingLinks(target, source, 'Help');
        const links = target.querySelectorAll('a[href]');
        expect(links).toHaveLength(2);
        expect(links[0].getAttribute('aria-label')).toBe('Help');
        expect(links[1].hasAttribute('aria-label')).toBe(false);
    });
});

describe('unified shell, tab, route, and stylesheet descriptors', () => {
    test('the section markers in the page have the names and the order of the Characters tabs', () => {
        const page = new DOMParser().parseFromString(fs.readFileSync(new URL('../../../public/index.html', import.meta.url), 'utf8'), 'text/html');
        const markers = [...page.querySelectorAll('[data-sb-character-tab]')].map(marker => [marker.dataset.sbCharacterTab, marker.textContent.trim()]);
        expect(markers).toEqual(SB_CHARACTER_PANEL_TABS.map(({ id, label }) => [id, label]));
    });

    test('derives capability sets and tab migrations from SB_SHELLS', () => {
        expect(SB_SHELLS.left.defaultTabId).toBe('connections');
        expect(SB_SHELLS.right.defaultTabId).toBe('appearance');
        expect(SB_CHARACTER_PANEL_DEFAULT_TAB).toBe('characters');
        expect(SB_CHARACTER_PANEL_TABS.map(tab => tab.id)).toEqual(['characters', 'groups', 'persona', 'editor', 'world-info', 'import']);

        expect([...SB_COLLAPSIBLE_DRAWER_TAB_IDS].sort()).toEqual(['connections', 'extensions']);
        expect([...SB_SUBPAGE_TAB_IDS]).toEqual(['extensions']);
        expect([...SB_SEARCH_NO_ROW_TABS].sort()).toEqual(['agents', 'editor', 'extensions']);
        expect([...SB_SEARCH_ENTRY_TABS].sort()).toEqual(['agents', 'extensions']);
        const pages = [SB_SHELLS.right.baseTab, ...SB_SHELLS.right.customTabs];
        const remedy = 'See docs/FEATURE-DESIGN-RULES.md § Settings Pages. Use a page of the same subject with room, move an occasional group to a subpage, merge two short pages of the category, or ask the maintainers about a separate system section.';
        if (pages.length > 13) throw new Error(`Customize has ${pages.length} pages (limit 13). ${remedy}`);
        const categories = [...new Set(pages.map(page => page.category))];
        for (const category of categories) {
            const count = pages.filter(page => page.category === category).length;
            if (count > 5) throw new Error(`${category} has ${count} pages (limit 5). ${remedy}`);
        }
        expect(categories).toEqual(['app', 'chat', 'system']);
        expect(pages.map(page => page.category)).toEqual(categories.flatMap(category => pages.filter(page => page.category === category).map(page => page.category)));
        expect([...SB_CUSTOMIZE_TABS].sort()).toEqual(['appearance', 'backgrounds', 'bars', 'characters-prompts', 'chat-style', 'data-security', 'interface', 'logs', 'messages', 'replies', 'server', 'thumbnails']);
        expect(SB_CUSTOMIZE_TABS.has('console-logs')).toBe(false);

        expect(migrateTabId('left', 'presets')).toBe('prompting');
        expect(migrateTabId('left', 'api')).toBe('connections');
        expect(migrateTabId('left', 'advanced-formatting')).toBe('context');
        expect(migrateTabId('right', 'settings')).toBe('appearance');
        expect(migrateTabId('right', 'background')).toBe('backgrounds');
        expect(migrateTabId('right', 'server')).toBe('server');
        expect(migrateTabId('right', 'console-logs')).toBe('logs');
        expect(migrateTabId('left', 'sampling')).toBe('sampling');

        expect(SB_DRAWER_ROUTES['advanced-formatting-button']).toEqual({ shell: 'left', tab: 'context' });
        expect(SB_PANEL_STYLESHEETS['left:context']).toEqual([expect.objectContaining({ id: 'deferred-macros-css' })]);
        expect(SB_PANEL_STYLESHEETS['left:advanced-formatting']).toBeUndefined();
    });

    test('exposes unified Backend group descriptors and OpenAI prompting reading order', () => {
        expect(SB_FORMATTING_GROUPS.map(group => group.id)).toEqual([
            'sb-af-tokenizer',
            'sb-af-stopping',
            'sb-af-reply-prefix',
            'sb-af-cleanup',
            'sb-af-reasoning',
            'sb-af-reasoning-prompts',
            'sb-af-rendering',
            'sb-af-advanced',
        ]);
        expect(SB_PROMPTING_BASE_GROUPS.map(group => group.id)).toEqual([
            'respective-presets-block',
            'common-gen-settings-block',
        ]);
        expect(SB_PROMPTING_TC_GROUPS.map(group => group.id)).toEqual([
            'sb-tc-sysprompt',
            'sb-tc-instruct',
            'sb-tc-context',
            'sb-tc-names',
        ]);
        expect(SB_PROMPTING_REASONING_GROUP.id).toBe('sb-reasoning-template');
        expect(SB_EDITOR_GROUPS.map(group => [group.id, group.mode])).toEqual([
            ['sb-editor-utility', 'chat'],
            ['sb-editor-sysprompt', 'text'],
            ['sb-editor-instruct', 'text'],
            ['sb-editor-context', 'text'],
        ]);
        expect(SB_OPENAI_PROMPTING_ORDER).toContain('sb-openai-prompt-caching');
        expect(SB_OPENAI_PROMPTING_ORDER.at(-1)).toBe('sb-openai-prompt-caching');
    });
});
