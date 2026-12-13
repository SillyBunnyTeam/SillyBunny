/**
 * @jest-environment jsdom
 */
/* eslint-disable playwright/no-standalone-expect -- Jest unit tests for shared settings descriptors and DOM helpers. */
import { afterEach, describe, expect, test } from '@jest/globals';
import {
    adoptHeadingLinks,
    createSettingsGroup,
    getExtensionAreas,
    isBuiltInExtensionContainer,
    readSettingsText,
    retireSettingsNode,
    SB_EXTENSION_TITLED_BY_TOOLTIP,
    SB_EXTENSION_TOGGLED_SELECTS,
} from '../../public/scripts/sillybunny-settings-subpage-descriptors.js';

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
