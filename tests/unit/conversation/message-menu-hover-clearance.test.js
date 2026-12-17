/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

const originalMatchMedia = window.matchMedia;
const originalRequestAnimationFrame = window.requestAnimationFrame;
const originalMutationObserver = globalThis.MutationObserver;
const originalDollar = globalThis.$;

afterEach(() => {
    jest.restoreAllMocks();
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRequestAnimationFrame;
    globalThis.MutationObserver = originalMutationObserver;
    if (originalDollar === undefined) {
        delete globalThis.$;
    } else {
        globalThis.$ = originalDollar;
    }
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('style');
    document.body.className = '';
});

describe('message-menu.js hover clearance and replaced-node cleanup', () => {
    test('ignores touch pointerover, re-measures Shift/Escape/expandMessageActions/resize, and clears has-open-menu on replaced nodes', async () => {
        jest.resetModules();
        let lastOpenArgs = null;
        await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
            translate: value => value,
        }));
        await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
            openActionMenu: jest.fn((args) => { lastOpenArgs = args; }),
        }));

        window.matchMedia = jest.fn(() => ({ matches: false }));
        const rafQueue = [];
        window.requestAnimationFrame = cb => { rafQueue.push(cb); return rafQueue.length; };
        const flushRaf = () => {
            while (rafQueue.length) rafQueue.shift()();
        };

        const {
            initializeConversationMessageMenu,
            registerMessageMenuReactions,
        } = await import('../../../public/scripts/sillybunny-conversation/message-menu.js');

        const syncToolbarReactions = jest.fn();
        registerMessageMenuReactions({
            buildMenuReactions: () => [],
            syncToolbarReactions,
            bindReactionChips: jest.fn(),
        });

        const timeline = document.createElement('div');
        timeline.id = 'sb_conversation_timeline';
        document.body.append(timeline);

        const makeItem = (id, barLeft) => {
            const item = document.createElement('article');
            item.className = 'sb-conversation-message';
            item.dataset.messageId = id;
            item.dataset.showHeader = 'true';
            const meta = document.createElement('div');
            meta.className = 'sb-conversation-message-meta';
            const name = document.createElement('span');
            name.className = 'sb-conversation-message-name';
            name.textContent = 'Aster';
            name.getBoundingClientRect = () => ({ left: 10, right: 120, width: 110 });
            meta.append(name);
            const actions = document.createElement('div');
            actions.className = 'sb-conversation-message-actions';
            actions.getBoundingClientRect = () => ({ left: barLeft.current, right: 300, width: 300 - barLeft.current });
            const menuBtn = document.createElement('button');
            menuBtn.className = 'sb-conversation-message-menu';
            menuBtn.setAttribute('data-sb-conversation-menu', '');
            actions.append(menuBtn);
            item.append(meta, actions);
            return { item, menuBtn };
        };

        const barLeft = { current: 200 };
        const { item: msg1, menuBtn } = makeItem('m1', barLeft);
        timeline.append(msg1);

        initializeConversationMessageMenu();

        const touchOver = Object.assign(new Event('pointerover', { bubbles: true }), { pointerType: 'touch' });
        msg1.dispatchEvent(touchOver);
        expect(syncToolbarReactions).not.toHaveBeenCalled();

        const shiftOver = Object.assign(new Event('pointerover', { bubbles: true }), { pointerType: 'mouse', shiftKey: true });
        msg1.dispatchEvent(shiftOver);
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(false);
        barLeft.current = 100;
        flushRaf();
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(true);

        barLeft.current = 200;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        flushRaf();
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(false);

        msg1.setAttribute('data-sb-actions-expanded', '');
        barLeft.current = 90;
        document.body.classList.add('expandMessageActions');
        await new Promise(resolve => setTimeout(resolve, 0));
        flushRaf();
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(true);

        msg1.removeAttribute('data-sb-actions-expanded');
        msg1.removeAttribute('data-sb-meta-covered');
        menuBtn.click();
        expect(msg1.classList.contains('has-open-menu')).toBe(true);
        barLeft.current = 95;
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('resize'));
        expect(rafQueue).toHaveLength(1);
        flushRaf();
        expect(msg1.hasAttribute('data-sb-meta-covered')).toBe(true);

        const { item: msg1Replacement } = makeItem('m1', { current: 200 });
        msg1Replacement.classList.add('has-open-menu');
        msg1.replaceWith(msg1Replacement);

        lastOpenArgs.onClose();
        expect(msg1.classList.contains('has-open-menu')).toBe(false);
        expect(msg1Replacement.classList.contains('has-open-menu')).toBe(false);
        expect(msg1Replacement.hasAttribute('data-sb-meta-covered')).toBe(false);
    });
});
