/** @jest-environment jsdom */
import { parse } from '@adobe/css-tools';
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MENU_SHEET_QUERY } from '../../../public/scripts/sillybunny-editor/breakpoints.js';

const pub = rel => fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url));

const css = readFileSync(fileURLToPath(new URL('../../../public/css/sillybunny-conversation.css', import.meta.url)), 'utf8');
const ast = parse(css, { source: 'sillybunny-conversation.css' });

function findMediaRule(predicate) {
    return ast.stylesheet.rules.find(rule => rule.type === 'media' && predicate(rule.media));
}

function getDeclarations(media, selector) {
    const rule = media.rules.find(candidate => candidate.type === 'rule' && candidate.selectors.includes(selector));
    expect(rule).toBeDefined();
    return Object.fromEntries(rule.declarations
        .filter(declaration => declaration.type === 'declaration')
        .map(declaration => [declaration.property, declaration.value]));
}

function getRuleDeclarations(selector) {
    return getDeclarations(ast.stylesheet, selector);
}

function findContainerRule(query) {
    return ast.stylesheet.rules.find(rule => rule.type === 'container' && rule.container === query);
}

const PAGES = '#sheld[data-sb-conversation-layout=\'pages\']';
const pagesSelectors = ast.stylesheet.rules
    .filter(rule => rule.type === 'rule')
    .flatMap(rule => rule.selectors)
    .filter(selector => selector.includes('data-sb-conversation-layout=\'pages\''));

describe('Conversation mobile controls', () => {
    test('44px touch targets follow the pointer, not a width', () => {
        const media = findMediaRule(query => query === '(pointer: coarse)');
        expect(media).toBeDefined();

        expect(getDeclarations(media, '.sb-conversation-selfie-action')).toMatchObject({
            'min-block-size': 'var(--sb-mobile-touch-target, 44px)',
        });
        // A coarse pointer has no hover, so the toolbar gives way to the trigger whatever the width.
        expect(getDeclarations(media, '.sb-conversation-message-actions')).toMatchObject({ display: 'none' });
        expect(getDeclarations(media, '.sb-conversation-mobile-menu-trigger')).toMatchObject({
            display: 'inline-flex',
            position: 'relative',
            inset: 'auto',
            transform: 'none',
        });
        expect(pagesSelectors.join(' ')).not.toContain('.sb-conversation-mobile-menu-trigger');
        expect(getDeclarations(media, '.sb-conversation-reply-cancel')).toMatchObject({
            'inline-size': 'var(--sb-mobile-touch-target, 44px)',
            'block-size': 'var(--sb-mobile-touch-target, 44px)',
            'min-inline-size': 'var(--sb-mobile-touch-target, 44px)',
            'min-block-size': 'var(--sb-mobile-touch-target, 44px)',
        });
    });

    test('touch-target sizing is not confined to the pages layout', () => {
        expect(pagesSelectors.length).toBeGreaterThan(0);
        expect(pagesSelectors).not.toContain(`${PAGES} .sb-conversation-selfie-action`);
        expect(pagesSelectors).not.toContain(`${PAGES} .sb-conversation-reply-cancel`);
    });

    test('the pages layout follows the layout attribute, not a viewport media query', () => {
        // The layout is decided from the #sheld width in conversation-pages.js, so a viewport query here would disagree with it.
        const viewportRules = findMediaRule(query => query.includes('max-width: 768px') && !query.includes('max-height'))?.rules ?? [];
        expect(viewportRules.flatMap(rule => rule.selectors ?? []).filter(selector => selector.includes('#sb_conversation_list'))).toEqual([]);
        expect(css).not.toMatch(/@media \(max-width: 450px\)/);
    });

    test('mobile pages are driven by data-sb-conversation-page', () => {
        const media = ast.stylesheet;
        expect(getDeclarations(media, `${PAGES} #sb_conversation_list`)).toMatchObject({
            position: 'absolute',
            inset: '0',
            'grid-area': 'unset',
            transform: 'translateX(-100%)',
        });
        expect(getDeclarations(media, `${PAGES}[data-sb-conversation-page='list'] #sb_conversation_list`)).toMatchObject({
            visibility: 'visible',
            transform: 'none',
        });
        expect(getDeclarations(media, `${PAGES}[data-sb-conversation-page='list'] :is(#sb_conversation_header, #sb_conversation_stage)`)).toMatchObject({
            visibility: 'hidden',
        });
        expect(getDeclarations(media, `${PAGES} .sb-conversation-header-back`)).toMatchObject({ display: 'inline-grid' });
        expect(getDeclarations(media, `${PAGES} .sb-conversation-header-title`)).toMatchObject({ flex: '1 1 auto' });
        // Attach and the "+" menu show in every layout, so the pages layout has no rule that hides or shows either.
        expect(pagesSelectors.join(' ')).not.toMatch(/composer-(more|attach|actions)/);
        expect(getDeclarations(media, PAGES)).toMatchObject({
            border: '0',
            '--sb-conv-viewport-height': 'var(--sb-keyboard-viewport-height, 100dvh)',
            height: 'calc(var(--sb-conv-viewport-height) - var(--sb-topbar-layout-offset, var(--topBarBlockSize))) !important',
        });
        expect(getDeclarations(media, `body:not(.movingUI) ${PAGES}`)).toMatchObject({
            border: '0',
            '--sb-conv-viewport-height': 'var(--sb-keyboard-viewport-height, 100dvh)',
            height: 'calc(var(--sb-conv-viewport-height) - var(--sb-topbar-layout-offset, var(--topBarBlockSize))) !important',
        });
        const mobilePagesMedia = findMediaRule(query => query === '(max-width: 768px), (pointer: coarse) and (max-height: 450px)');
        expect(mobilePagesMedia).toBeDefined();
        expect(getDeclarations(mobilePagesMedia, PAGES)).toMatchObject({
            '--sb-conv-viewport-height': 'var(--sb-shell-viewport-height, 100dvh)',
        });
        expect(getDeclarations(mobilePagesMedia, `body:not(.movingUI) ${PAGES}`)).toMatchObject({
            '--sb-conv-viewport-height': 'var(--sb-shell-viewport-height, 100dvh)',
        });
        expect(getDeclarations(media, PAGES)).not.toHaveProperty('position');
        expect(getDeclarations(media, `${PAGES} .sb-conversation-composer`)).toMatchObject({
            'padding-block-end': 'max(8px, env(safe-area-inset-bottom, 0px))',
        });
        // Three rules stay in :where() so the layout selector does not outrank the rules they sat beside as media rules.
        expect(getDeclarations(media, `:where(${PAGES}) .sb-conversation-message-meta`)).toMatchObject({ 'padding-inline-end': '0' });
    });

    test('pickers are bottom sheets under the menu rule: the mobile width or a window too short for a popover', async () => {
        const sheet = findMediaRule(query => query === '(max-width: 768px), (max-height: 360px)');
        expect(sheet).toBeDefined();
        expect(getDeclarations(sheet, '#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-picker:not([hidden])')).toMatchObject({
            inset: 'auto 0 0',
        });
        expect(MENU_SHEET_QUERY).toBe('(max-width: 768px), (max-height: 360px)');

        const matchedQueries = [];
        let sheetMatches = true;
        const originalMatchMedia = window.matchMedia;
        window.matchMedia = jest.fn(query => {
            matchedQueries.push(query);
            return {
                matches: query === MENU_SHEET_QUERY ? sheetMatches : false,
                media: query,
                addEventListener: () => {},
                removeEventListener: () => {},
            };
        });

        await jest.unstable_mockModule(pub('script.js'), () => ({
            characters: [],
            default_user_avatar: 'user.png',
            getThumbnailUrl: (_t, u) => u,
            name1: 'User',
        }));
        await jest.unstable_mockModule(pub('scripts/personas.js'), () => ({ user_avatar: 'user.png' }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/chrome.js'), () => ({
            runConversationAction: jest.fn(),
            selectConversation: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/screen-target.js'), () => ({
            withConversationSwitch: fn => fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-motion.js'), () => ({
            MOTION_EASE_OUT_CUBIC: 'ease',
            MOTION_FAST: 0,
            SPRING_SHEET: 'ease',
            play: jest.fn(() => ({ finished: Promise.resolve() })),
            stopMotion: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/picker.js'), () => ({
            closePicker: jest.fn(),
            openPicker: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/lazy-image.js'), () => ({
            createLazyImage: () => document.createElement('img'),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/dialogs.js'), () => ({
            promptConversationText: jest.fn(async () => null),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/context.js'), () => ({
            getConversationGroupById: jest.fn(() => null),
            getConversationGroupIdForAvatar: jest.fn(() => ''),
            getConversationRecord: jest.fn(() => null),
            getCurrentCharAvatar: jest.fn(() => ''),
            makeConversationGroup: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-data-browser.js'), () => ({
            conversationData: { list: jest.fn(() => []) },
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/media.js'), () => ({
            getCharacterForAvatar: jest.fn(() => null),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/personas.js'), () => ({
            getActiveConversationPersonaAppendixIds: jest.fn(() => []),
            getConversationPersonaAppendices: jest.fn(() => []),
            getPersonaOptions: jest.fn(() => [{ id: 'user.png', name: 'User', avatar: 'user.png' }]),
            getUserPersonaStatus: jest.fn(() => 'online'),
            getUserStatus: jest.fn(() => 'online'),
            setUserPersonaStatus: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/render-scheduler.js'), () => ({
            scheduleConversationListRender: jest.fn(),
            scheduleInterfaceRefresh: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/conversation-pages.js'), () => ({
            closeConversationList: jest.fn(),
        }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-conversation/character-picker-options.js'), () => ({
            getCharacterPickerOptions: jest.fn(() => []),
        }));

        try {
            const { CHROME_IDS } = await import(pub('scripts/sillybunny-conversation/constants.js'));
            const { togglePersonaPicker, hideConversationPickers } = await import(pub('scripts/sillybunny-conversation/pickers.js'));
            document.body.innerHTML = `
                <div id="sheld" data-sb-conversation-mode="on">
                    <button id="anchor" type="button">Persona</button>
                    <div id="${CHROME_IDS.pickerBackdrop}" hidden></div>
                    <div id="${CHROME_IDS.personaPicker}" class="sb-conversation-picker" hidden></div>
                </div>
            `;
            const sheld = document.getElementById('sheld');
            const anchor = document.getElementById('anchor');
            const picker = document.getElementById(CHROME_IDS.personaPicker);
            Object.defineProperty(picker, 'offsetParent', { configurable: true, get: () => sheld });
            Object.defineProperty(picker, 'offsetWidth', { configurable: true, get: () => 240 });
            sheld.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 });
            anchor.getBoundingClientRect = () => ({ left: 40, top: 20, right: 120, bottom: 56, width: 80, height: 36 });

            sheetMatches = true;
            togglePersonaPicker(anchor);
            expect(matchedQueries).toContain(MENU_SHEET_QUERY);
            expect(picker.style.left).toBe('');
            hideConversationPickers({ restoreFocus: false, animate: false });

            sheetMatches = false;
            togglePersonaPicker(anchor);
            expect(picker.style.left).not.toBe('');
            hideConversationPickers({ restoreFocus: false, animate: false });
        } finally {
            window.matchMedia = originalMatchMedia;
            document.body.innerHTML = '';
        }
    });

    test('surfaces are opaque layers without backdrop-filter', () => {
        expect(css).not.toMatch(/backdrop-filter\s*:/);
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] #sb_conversation_header').background).toBe('var(--sb-layer-view)');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] #sb_conversation_list').background).toBe('var(--sb-conv-sidebar-bg)');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-search-bar').background).toBe('var(--sb-conv-sidebar-bg)');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer').padding).toBe('8px 12px');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\']')['border-radius']).toBe('0');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\']').height).toBe('calc(var(--sb-keyboard-viewport-height, 100dvh) - var(--sb-topbar-layout-offset, var(--topBarBlockSize)))');
        expect(css).not.toMatch(/\.sb-conversation-message\[data-role='user'\] \.sb-conversation-message-actions/);
        expect(getRuleDeclarations('.sb-conversation-message-actions').transform).toBe('translate(0, calc(6px - 100%))');
        expect(getRuleDeclarations('.sb-conversation-message-actions')).toMatchObject({
            'grid-area': '1 / 1',
            'align-self': 'start',
            'justify-self': 'end',
            'max-inline-size': '100%',
            'flex-wrap': 'wrap',
        });
        expect(getRuleDeclarations('.sb-conversation-message-content')).toMatchObject({
            display: 'grid',
            'grid-template-columns': 'minmax(0, 1fr)',
            'max-inline-size': '100%',
        });
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] #sb_conversation_stage').background).toBe('var(--sb-layer-view)');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-header-back').display).toBe('none');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-header-title').flex).toBe('0 1 auto');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\']')['--sb-conv-column-gutter']).toBe('20px');
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\']')['--sb-conv-column-width']).toBe('100%');
        expect(getRuleDeclarations('.sb-conversation-message[data-role=\'user\']').justifyContent || getRuleDeclarations('.sb-conversation-message[data-role=\'user\']')['justify-content']).toBe('flex-end');
        expect(css).not.toMatch(/\.sb-conversation-message\[data-role='user'\] \{\s*flex-direction:\s*row-reverse/);
        expect(getRuleDeclarations('.sb-conversation-message-body')['max-inline-size']).toBe('min(80%, 840px)');
    });

    test('inline editor uses libadwaita pill buttons, not legacy menu buttons', () => {
        expect(getRuleDeclarations('.sb-conversation-message-edit-control')).toMatchObject({
            'border-radius': 'var(--sb-radius-pill)',
            background: 'var(--sb-raised-bg)',
        });
        expect(getRuleDeclarations('.sb-conversation-message-edit-save')).toMatchObject({
            background: 'var(--sb-accent)',
            color: 'var(--sb-on-solid-accent)',
        });
        expect(getRuleDeclarations('.sb-conversation-message-edit-delete')).toMatchObject({
            background: 'transparent',
            color: 'var(--sb-color-danger)',
            'margin-inline-end': 'auto',
        });
        expect(css).not.toContain('.sb-conversation-message-edit-control.menu_button');
    });

    test('mobile composer shares the Roleplay composer size tokens', () => {
        const mobileShell = readFileSync(fileURLToPath(new URL('../../../public/css/sillybunny-mobile-shell.css', import.meta.url)), 'utf8');
        expect(mobileShell).toMatch(/:root\s*\{\s*--sb-mobile-composer-action-size:/);
        expect(mobileShell).toMatch(/:root\[data-sb-compact-mode='true'\]\s*\{\s*--sb-mobile-composer-action-size:/);
        expect(mobileShell).toMatch(/#nonQRFormItems\s*\{[^}]*--sb-composer-action-size:\s*var\(--sb-mobile-composer-action-size\);/);
        expect(css).toMatch(/\.sb-conversation-composer\s*\{[^}]*--sb-conv-button-size:\s*var\(--sb-mobile-composer-action-size/);
        expect(css).toMatch(/\.sb-conversation-composer\s*\{[^}]*--sb-composer-action-icon-size:\s*var\(--sb-mobile-composer-action-icon-size/);
    });

    test('keeps no pane, filter tab, quick button or local copy of the shared row looks', () => {
        // The details window and the composer menu replaced them; a leftover rule would style nothing.
        expect(css).not.toMatch(/settings_drawer|settings_backdrop|sb-conversation-settings-|channel-tab|composer-actions|composer-quick|header-settings|header-caret/);
        expect(css).not.toMatch(/data-sb-conversation-layout='(?:split|overlay)'/);
        expect(css).not.toMatch(/\.sb-settings-group|\.sb-conversation-pref-|\.sb-conversation-switch|\.sb-conversation-idle-actions/);
    });

    test('the message toolbar is an OSD overlay above the bubble, with no border or shadow of its own', () => {
        const toolbar = getRuleDeclarations('.sb-conversation-message-actions');
        expect(toolbar).toMatchObject({
            background: 'var(--sb-osd-bg)',
            color: 'var(--sb-osd-ink)',
            'border-radius': 'var(--sb-radius-control)',
        });
        expect(toolbar).not.toHaveProperty('border');
        expect(toolbar).not.toHaveProperty('box-shadow');
        expect(getRuleDeclarations('.sb-conversation-message-action')['border-radius']).toBe('var(--sb-radius-inner)');
        // The timeline is a container, so the toolbar follows the width it has, not the viewport's.
        expect(getRuleDeclarations('.sb-conversation-timeline')).toMatchObject({ container: 'sb-conv-timeline / inline-size' });
        const wide = findContainerRule('sb-conv-timeline (min-width: 512px)');
        expect(getDeclarations(wide, '.sb-conversation-message-actions')).toEqual({ 'max-inline-size': 'max(100%, 30rem)' });
        // Narrower, the secondary actions leave the toolbar (the menu keeps them) so it never wraps onto the message above.
        const narrow = findContainerRule('sb-conv-timeline (max-width: 511px)');
        expect(getDeclarations(narrow, '.sb-conversation-message-actions > [data-sb-secondary]')).toEqual({ display: 'none' });
        const narrowest = findContainerRule('sb-conv-timeline (max-width: 339px)');
        expect(Object.keys(getDeclarations(narrowest, '.sb-conversation-message-actions > :is(.sb-conversation-reaction-button, .sb-conversation-message-divider:not([data-sb-secondary]))'))).toEqual(['display']);
        expect(toolbar['--sb-osd-contrast-ring']).toBe('0 0 0 1px var(--sb-osd-ink)');
        const contrast = ast.stylesheet.rules.find(rule => rule.type === 'media' && rule.media === '(prefers-contrast: more)'
            && rule.rules.some(inner => inner.selectors?.includes('.sb-conversation-message-actions')));
        expect(getDeclarations(contrast, '.sb-conversation-message-actions')).toEqual({ 'box-shadow': 'var(--sb-osd-contrast-ring)' });
    });

    test('a narrow composer uses a two-row grid with full-width entry above split controls, keeping Emoji visible', () => {
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer')).toMatchObject({ container: 'sb-conv-composer / inline-size' });
        // 450px less the 8px of padding on each side in the pages layout, matching Roleplay's 450px phone breakpoint.
        const stacked = findContainerRule('sb-conv-composer (max-width: 434px)');
        expect(stacked).toBeDefined();
        expect(getDeclarations(stacked, '#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer-row')).toMatchObject({
            display: 'grid',
            'grid-template-columns': 'auto auto minmax(0, 1fr) auto auto',
            'grid-template-rows': 'auto auto',
            'align-items': 'center',
            'column-gap': '6px',
            'row-gap': '6px',
        });
        expect(getDeclarations(stacked, ':root[data-sb-compact-mode=\'true\'] #sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer-row')).toEqual({
            'row-gap': '3px',
        });
        expect(getDeclarations(stacked, '#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer textarea')).toMatchObject({
            'grid-column': '1 / -1',
            'grid-row': '1',
            'inline-size': '100%',
            'padding-inline': '12px',
            'border-radius': 'var(--sb-radius-card)',
        });
        expect(getDeclarations(stacked, ':root[data-sb-compact-mode=\'true\'] #sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer textarea')).toEqual({
            'border-radius': 'var(--sb-radius-control)',
        });
        expect(getDeclarations(stacked, '#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer-attach')).toEqual({ 'grid-column': '1', 'grid-row': '2' });
        expect(getDeclarations(stacked, '#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer-more')).toEqual({ 'grid-column': '2', 'grid-row': '2' });
        expect(getDeclarations(stacked, '#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-composer-emoji')).toEqual({ 'grid-column': '4', 'grid-row': '2' });
        expect(getDeclarations(stacked, '#sheld[data-sb-conversation-mode=\'on\'] #sb_conversation_send')).toEqual({ 'grid-column': '5', 'grid-row': '2' });
        expect(findContainerRule('sb-conv-composer (max-width: 343px)')).toBeUndefined();
        expect(findContainerRule('sb-conv-composer (max-width: 359px)')).toBeUndefined();

        const paperTheme = readFileSync(fileURLToPath(new URL('../../../public/css/sillybunny-paper-theme.css', import.meta.url)), 'utf8');
        expect(paperTheme).toContain('textarea:not(.sb-dialog__entry):not(#sheld[data-sb-conversation-mode=\'on\'] *),');
    });

    test('the drop hint is an accent ring inside a tonal fill, without a dashed border or an outer shadow', () => {
        const hint = getRuleDeclarations('.sb-conversation-drop-hint');
        expect(hint).toMatchObject({
            'border-radius': 'var(--sb-radius-card)',
            background: 'color-mix(in srgb, var(--sb-accent) 10%, var(--sb-layer-window))',
            'box-shadow': 'var(--sb-drop-hint-ring)',
            '--sb-drop-hint-ring': 'inset 0 0 0 2px color-mix(in srgb, var(--sb-accent) 40%, transparent)',
        });
        expect(hint).not.toHaveProperty('border');
    });

    test('the header avatars reach the touch floor with a real box', () => {
        const media = findMediaRule(query => query === '(pointer: coarse)');
        expect(getDeclarations(media, '.sb-conversation-header-avatar .sb-conversation-participant-avatar')).toMatchObject({
            'inline-size': 'var(--sb-density-floor)',
            'block-size': 'var(--sb-density-floor)',
        });
    });

    test('desktop pickers use auto inset so JS can park them on the trigger', () => {
        expect(getRuleDeclarations('#sheld[data-sb-conversation-mode=\'on\'] .sb-conversation-picker:not([hidden])')).toMatchObject({
            position: 'absolute',
            inset: 'auto',
            background: 'var(--sb-layer-popover)',
        });
    });
});
