/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { importTabsModule } from '../../support/util/tabs-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const indexHtml = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
const loginHtml = readFileSync(path.join(repoRoot, 'public', 'login.html'), 'utf8');
const mobileShellCss = readFileSync(path.join(repoRoot, 'public', 'css', 'sillybunny-mobile-shell.css'), 'utf8');

let loaded = null;

// Queue rAF callbacks instead of running synchronously so tests flush ViewportCoordinator frames on demand.
function installQueuedRaf() {
    const queue = [];
    let nextId = 1;
    window.requestAnimationFrame = callback => {
        const id = nextId++;
        queue.push({ id, callback });
        return id;
    };
    window.cancelAnimationFrame = id => {
        const idx = queue.findIndex(item => item.id === id);
        if (idx >= 0) queue.splice(idx, 1);
    };
    return () => {
        while (queue.length) {
            const { callback } = queue.shift();
            callback(0);
        }
    };
}

afterEach(() => {
    jest.useRealTimers();
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

describe('mobile keyboard focused-input scroll wiring', () => {
    test('keeps virtual keyboards from resizing the layout viewport and applies iOS inset CSS', () => {
        for (const html of [indexHtml, loginHtml]) {
            expect(html).toContain('interactive-widget=resizes-visual');
            expect(html).not.toContain('interactive-widget=resizes-content');
            expect(html).not.toContain('interactive-widget=overlays-content');
        }
        expect(mobileShellCss).toContain('var(--sb-ios-keyboard-bottom-inset, 0px)');
        expect(mobileShellCss).toContain('html.sb-ios-keyboard-inset-active #right-nav-panel.openDrawer > .scrollableInner,');
        expect(mobileShellCss).toContain('html.sb-ios-keyboard-inset-active .sb-shell-root.openDrawer .sb-shell-panel-scroller,');
        expect(mobileShellCss).not.toContain('body.sb-ios-keyboard-locked');
    });

    test('adds iOS keyboard bottom inset on iPad/legacy iOS without locking document scroll', async () => {
        const scrollToSpy = jest.fn();
        window.scrollTo = scrollToSpy;

        loaded = await importTabsModule({
            width: 1024,
            height: 768,
            mocks: {
                'scripts/mobile-send-button.js': {
                    isIOSWebKitPlatform: () => true,
                    isLegacyIOSWebKitPlatform: () => false,
                },
            },
        });

        const input = document.createElement('input');
        document.body.append(input);
        input.focus();
        loaded.setViewport({ width: 1024, height: 768, vvHeight: 420, vvTop: 28 });
        input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

        expect(document.documentElement.style.getPropertyValue('--sb-ios-keyboard-bottom-inset')).toBe('320px');
        expect(document.documentElement.classList.contains('sb-ios-keyboard-inset-active')).toBe(true);
        expect(document.body.classList.contains('sb-ios-keyboard-locked')).toBe(false);
        expect(scrollToSpy).not.toHaveBeenCalled();

        loaded.setViewport({ width: 1024, height: 768, vvHeight: 768, vvTop: 0 });
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        expect(document.documentElement.style.getPropertyValue('--sb-ios-keyboard-bottom-inset')).toBe('0px');
        expect(document.documentElement.classList.contains('sb-ios-keyboard-inset-active')).toBe(false);
    });

    test('scrolls the shell panel scroller ahead of compatibility wrappers on mobile so a focused input clears the keyboard', async () => {
        jest.useFakeTimers();
        loaded = await importTabsModule({ mobile: true, width: 390, height: 844 });
        const flushRaf = installQueuedRaf();

        const shellScroller = document.createElement('div');
        shellScroller.className = 'sb-shell-panel-scroller';
        const innerScroller = document.createElement('div');
        innerScroller.className = 'scrollableInner';
        const input = document.createElement('input');
        input.type = 'text';
        innerScroller.append(input);
        shellScroller.append(innerScroller);
        document.body.append(shellScroller);

        let rectBottom = 600;
        input.getBoundingClientRect = () => ({ top: rectBottom - 40, bottom: rectBottom, left: 0, right: 200, width: 200, height: 40 });

        loaded.setViewport({ width: 390, height: 844, vvHeight: 460, vvTop: 20 });
        input.focus();
        flushRaf();

        expect(shellScroller.scrollTop).toBe(136);
        expect(innerScroller.scrollTop).toBe(0);

        const { getViewportCoordinator } = await import('../../../public/scripts/viewport-coordinator.js');
        expect(getViewportCoordinator().isAttached()).toBe(true);
        expect(getViewportCoordinator().getSubscriberCount()).toBe(1);

        rectBottom = 520;
        loaded.setViewport({ width: 390, height: 844, vvHeight: 420, vvTop: 20 });
        loaded.visualViewport.dispatchEvent(new Event('resize'));
        flushRaf();
        expect(shellScroller.scrollTop).toBe(136 + (520 - 440 + 16));

        rectBottom = 490;
        loaded.setViewport({ width: 390, height: 844, vvHeight: 420, vvTop: 10 });
        loaded.visualViewport.dispatchEvent(new Event('scroll'));
        flushRaf();
        expect(shellScroller.scrollTop).toBe(136 + 96 + (490 - 430 + 16));

        rectBottom = 460;
        jest.advanceTimersByTime(360);
        expect(shellScroller.scrollTop).toBe(136 + 96 + 76 + (460 - 430 + 16));
    });

    test('scrolls the sheet of the character editor, not the drawer around it, which cannot scroll', async () => {
        loaded = await importTabsModule({ mobile: true, width: 390, height: 844 });
        const flushRaf = installQueuedRaf();
        const drawer = document.createElement('div');
        drawer.className = 'scrollableInner';
        const sheet = document.createElement('div');
        sheet.className = 'sb-editor-sheet__content';
        const input = document.createElement('input');
        sheet.append(input);
        drawer.append(sheet);
        document.body.append(drawer);
        input.getBoundingClientRect = () => ({ top: 560, bottom: 600, left: 0, right: 200, width: 200, height: 40 });

        loaded.setViewport({ width: 390, height: 844, vvHeight: 460, vvTop: 20 });
        input.focus();
        flushRaf();

        expect(sheet.scrollTop).toBe(600 - 480 + 16);
        expect(drawer.scrollTop).toBe(0);
    });

    test('scrolls an inner scrollable editor pane ahead of a clipped panel wrapper, and ignores chat and dialogs', async () => {
        loaded = await importTabsModule({ mobile: true, width: 390, height: 844 });
        const flushRaf = installQueuedRaf();

        const shellScroller = document.createElement('div');
        shellScroller.className = 'sb-shell-panel-scroller';
        shellScroller.style.overflowY = 'hidden';
        Object.defineProperties(shellScroller, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
        const subpageDetail = document.createElement('div');
        subpageDetail.className = 'sb-subpage-detail';
        subpageDetail.style.overflowY = 'auto';
        Object.defineProperties(subpageDetail, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
        const input = document.createElement('input');
        subpageDetail.append(input);
        shellScroller.append(subpageDetail);
        document.body.append(shellScroller);
        input.getBoundingClientRect = () => ({ top: 560, bottom: 600, left: 0, right: 200, width: 200, height: 40 });

        loaded.setViewport({ width: 390, height: 844, vvHeight: 460, vvTop: 20 });
        input.focus();
        flushRaf();

        expect(subpageDetail.scrollTop).toBe(600 - 480 + 16);
        expect(shellScroller.scrollTop).toBe(0);

        subpageDetail.scrollTop = 580;
        input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        flushRaf();
        expect(subpageDetail.scrollTop).toBe(600);
        expect(shellScroller.scrollTop).toBe(0);

        const outerPanel = document.createElement('div');
        outerPanel.className = 'sb-shell-panel-scroller';
        outerPanel.style.overflowY = 'auto';
        Object.defineProperties(outerPanel, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
        const shallowBox = document.createElement('div');
        shallowBox.style.overflowY = 'auto';
        Object.defineProperties(shallowBox, { scrollHeight: { value: 320 }, clientHeight: { value: 300 } });
        const nestedInput = document.createElement('input');
        shallowBox.append(nestedInput);
        outerPanel.append(shallowBox);
        document.body.append(outerPanel);
        nestedInput.getBoundingClientRect = () => ({ top: 560, bottom: 600, left: 0, right: 200, width: 200, height: 40 });
        nestedInput.focus();
        flushRaf();
        expect(shallowBox.scrollTop).toBe(20);
        expect(outerPanel.scrollTop).toBe(600 - 480 + 16 - 20);

        const sheld = document.createElement('div');
        sheld.id = 'sheld';
        const chat = document.createElement('div');
        chat.id = 'chat';
        chat.style.overflowY = 'auto';
        Object.defineProperties(chat, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
        const editBox = document.createElement('textarea');
        chat.append(editBox);
        const timeline = document.createElement('div');
        timeline.className = 'sb-conversation-timeline';
        timeline.style.overflowY = 'auto';
        Object.defineProperties(timeline, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
        const convEditBox = document.createElement('textarea');
        convEditBox.className = 'sb-conversation-message-edit-textarea';
        timeline.append(convEditBox);
        sheld.append(chat, timeline);
        const agentDetail = document.createElement('section');
        agentDetail.className = 'sb-persona-entry ica-agent-detail';
        const agentBody = document.createElement('div');
        agentBody.className = 'sb-persona-entry-body';
        agentBody.style.overflowY = 'auto';
        Object.defineProperties(agentBody, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
        const agentPrompt = document.createElement('textarea');
        agentBody.append(agentPrompt);
        agentDetail.append(agentBody);
        document.body.append(sheld, agentDetail);

        for (const [node, scroller] of [[editBox, chat], [convEditBox, timeline], [agentPrompt, agentBody]]) {
            node.getBoundingClientRect = () => ({ top: 560, bottom: 600, left: 0, right: 200, width: 200, height: 40 });
            node.focus();
            flushRaf();
            expect(scroller.scrollTop).toBe(0);
        }
    });

    test('does not scroll focused inputs when on a desktop viewport or when no keyboard is open', async () => {
        loaded = await importTabsModule({ mobile: false, width: 1440, height: 900 });

        const scroller = document.createElement('div');
        scroller.className = 'scrollableInner';
        const input = document.createElement('input');
        scroller.append(input);
        document.body.append(scroller);
        input.getBoundingClientRect = () => ({ top: 700, bottom: 740, left: 0, right: 200, width: 200, height: 40 });

        loaded.setViewport({ width: 1440, height: 900, vvHeight: 500, vvTop: 0 });
        input.focus();
        input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(scroller.scrollTop).toBe(0);

        loaded.setViewport({ width: 390, height: 844, vvHeight: 844, vvTop: 0 });
        input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(scroller.scrollTop).toBe(0);
    });
});

describe('the keyboard viewport of the layout above 768px', () => {
    const readViewport = () => ['--sb-keyboard-viewport-height', '--sb-keyboard-viewport-top']
        .map(name => document.documentElement.style.getPropertyValue(name));

    async function loadTablet({ mocks = {} } = {}) {
        loaded = await importTabsModule({ width: 1024, height: 768, mocks });
        const flushRaf = installQueuedRaf();
        const resize = ({ height, top = 0, scale = 1 }) => {
            loaded.setViewport({ width: 1024, height: 768, vvHeight: height, vvTop: top });
            loaded.visualViewport.scale = scale;
            loaded.visualViewport.dispatchEvent(new Event('resize'));
            flushRaf();
        };
        return { flushRaf, resize };
    }

    test('holds the visible part of the window while a browser keyboard is open, and nothing before and after', async () => {
        const { resize } = await loadTablet();
        expect(readViewport()).toEqual(['', '']);

        document.getElementById('send_textarea').focus();
        resize({ height: 420, top: 28 });
        expect(readViewport()).toEqual(['420px', '28px']);

        resize({ height: 768 });
        expect(readViewport()).toEqual(['', '']);
    });

    test('updates on focusin after a browser resize and clears on blur without a resize', async () => {
        const { flushRaf, resize } = await loadTablet();
        resize({ height: 420, top: 28 });
        expect(readViewport()).toEqual(['', '']);

        const composer = document.getElementById('send_textarea');
        composer.focus();
        flushRaf();
        expect(readViewport()).toEqual(['420px', '28px']);

        composer.blur();
        flushRaf();
        expect(readViewport()).toEqual(['', '']);
    });

    test('follows the keyboard that the Android host reports, which leaves visualViewport as it is', async () => {
        const { flushRaf } = await loadTablet();
        const { setHostKeyboardInset } = await import('../../../public/scripts/viewport-coordinator.js');

        setHostKeyboardInset(266);
        flushRaf();
        expect(readViewport()).toEqual(['502px', '0px']);

        setHostKeyboardInset(0);
        flushRaf();
        expect(readViewport()).toEqual(['', '']);
    });

    test('a pinch-zoom, or a shorter viewport without a text field in focus, is not a keyboard', async () => {
        const { resize } = await loadTablet();
        resize({ height: 420 });
        expect(readViewport()).toEqual(['', '']);

        document.getElementById('send_textarea').focus();
        resize({ height: 384, scale: 2 });
        expect(readViewport()).toEqual(['', '']);
    });

    test('an iPad panel keeps the whole window, and the iPad composer follows the keyboard', async () => {
        const { resize } = await loadTablet({
            mocks: {
                'scripts/mobile-send-button.js': {
                    isIOSWebKitPlatform: () => true,
                    isLegacyIOSWebKitPlatform: () => false,
                },
            },
        });
        const shell = document.createElement('div');
        shell.className = 'sb-shell-root';
        const field = document.createElement('input');
        shell.append(field);
        document.body.append(shell);

        field.focus();
        resize({ height: 420 });
        expect(readViewport()).toEqual(['', '']);

        document.getElementById('send_textarea').focus();
        resize({ height: 419 });
        expect(readViewport()).toEqual(['419px', '0px']);
    });

    describe('and the focused field', () => {
        async function loadFieldInScroller({ fieldTop = 420, fieldHeight = 80 } = {}) {
            const { resize } = await loadTablet();
            jest.useFakeTimers();
            const outerHost = document.createElement('div');
            outerHost.className = 'sb-shell-panel-scroller';
            outerHost.style.overflowY = 'auto';
            Object.defineProperties(outerHost, { scrollHeight: { value: 1200 }, clientHeight: { value: 300 } });
            const scroller = document.createElement('div');
            scroller.style.overflowY = 'auto';
            const field = document.createElement('textarea');
            scroller.append(field);
            outerHost.append(scroller);
            document.body.append(outerHost);
            Object.defineProperties(scroller, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
            Object.defineProperty(field, 'offsetHeight', { configurable: true, value: fieldHeight });
            scroller.getBoundingClientRect = () => ({ top: 48, bottom: 348, left: 0, right: 400, width: 400, height: 300 });
            field.getBoundingClientRect = () => ({ top: fieldTop, bottom: fieldTop + fieldHeight, left: 0, right: 360, width: 360, height: fieldHeight });
            field.focus();
            return { field, outerHost, scroller, resize };
        }

        test('is shown once, after the keyboard has stopped moving, without scrolling outer hosts', async () => {
            const { outerHost, scroller, resize } = await loadFieldInScroller();
            for (const height of [700, 560, 420]) {
                resize({ height });
                jest.advanceTimersByTime(16);
            }
            expect(scroller.scrollTop).toBe(0);

            jest.advanceTimersByTime(1000);
            expect(scroller.scrollTop).toBe(500 - 348);
            expect(outerHost.scrollTop).toBe(0);
        });

        test('is shown when a docked panel follows the shell later than the timer', async () => {
            const { scroller, resize } = await loadFieldInScroller();
            let bottom = 648;
            scroller.getBoundingClientRect = () => ({ top: 48, bottom, left: 0, right: 400, width: 400, height: bottom - 48 });
            resize({ height: 420 });
            const flushFrames = installQueuedRaf();
            window.requestAnimationFrame(() => { bottom = 348; });

            jest.advanceTimersByTime(1000);
            flushFrames();

            expect(scroller.scrollTop).toBe(500 - 348);
        });

        test('shows its end when it is taller than its scroller', async () => {
            const { scroller, resize } = await loadFieldInScroller({ fieldTop: 20, fieldHeight: 500 });
            resize({ height: 400 });
            jest.advanceTimersByTime(1000);
            expect(scroller.scrollTop).toBe(520 - 348);
        });

        test('stays where it is on a pan, such as the drag of a selection handle, and when the keyboard closes at once', async () => {
            const { scroller, resize } = await loadFieldInScroller();
            resize({ height: 420 });
            jest.advanceTimersByTime(1000);
            expect(scroller.scrollTop).toBe(500 - 348);
            scroller.scrollTop = 0;

            resize({ height: 420, top: 60 });
            jest.advanceTimersByTime(1000);
            expect(scroller.scrollTop).toBe(0);

            resize({ height: 400 });
            resize({ height: 768 });
            jest.advanceTimersByTime(1000);
            expect(scroller.scrollTop).toBe(0);
        });

        test('leaves framed dialogs and coarse-touch inline message editors to their own keyboard handlers', async () => {
            const { resize } = await loadTablet();
            const originalMatchMedia = window.matchMedia;
            jest.spyOn(window, 'matchMedia').mockImplementation(query => (
                query === '(pointer: coarse)'
                    ? { matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }
                    : originalMatchMedia(query)
            ));
            jest.useFakeTimers();

            const dialog = document.createElement('dialog');
            dialog.className = 'sb-dialog';
            const dialogScroller = document.createElement('div');
            dialogScroller.style.overflowY = 'auto';
            Object.defineProperties(dialogScroller, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
            dialogScroller.getBoundingClientRect = () => ({ top: 48, bottom: 348, left: 0, right: 400, width: 400, height: 300 });
            const dialogField = document.createElement('textarea');
            dialogField.getBoundingClientRect = () => ({ top: 420, bottom: 500, left: 0, right: 360, width: 360, height: 80 });
            dialogScroller.append(dialogField);
            dialog.append(dialogScroller);
            document.body.append(dialog);
            dialogField.focus();

            resize({ height: 420 });
            jest.advanceTimersByTime(1000);
            expect(dialogScroller.scrollTop).toBe(0);

            const chatScroller = document.createElement('div');
            chatScroller.style.overflowY = 'auto';
            Object.defineProperties(chatScroller, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
            chatScroller.getBoundingClientRect = () => ({ top: 48, bottom: 348, left: 0, right: 400, width: 400, height: 300 });
            const inlineEdit = document.createElement('textarea');
            inlineEdit.className = 'edit_textarea';
            inlineEdit.getBoundingClientRect = () => ({ top: 420, bottom: 500, left: 0, right: 360, width: 360, height: 80 });
            chatScroller.append(inlineEdit);
            document.body.append(chatScroller);
            inlineEdit.focus();

            resize({ height: 390 });
            jest.advanceTimersByTime(1000);
            expect(chatScroller.scrollTop).toBe(0);
        });
    });
});

describe('mobile popup keyboard shift wiring', () => {
    test('anchors open legacy popup dialogs to the visual viewport safe area and restores styles on blur/close', async () => {
        jest.useFakeTimers();
        loaded = await importTabsModule({ mobile: true, width: 390, height: 844 });
        const flushRaf = installQueuedRaf();

        const dialog = document.createElement('dialog');
        dialog.className = 'popup';
        dialog.open = true;
        dialog.style.opacity = '0.95';
        const body = document.createElement('div');
        body.className = 'popup-body';
        const input = document.createElement('input');
        input.type = 'text';
        body.append(input);
        dialog.append(body);
        document.body.append(dialog);

        input.getBoundingClientRect = () => ({ top: 520, bottom: 560, left: 10, right: 200, width: 190, height: 40 });
        const setPropertySpy = jest.spyOn(dialog.style, 'setProperty');
        const removeBodyPropSpy = jest.spyOn(body.style, 'removeProperty');

        loaded.setViewport({ width: 390, height: 844, vvHeight: 450, vvTop: 10 });
        input.focus();
        flushRaf();

        expect(dialog.dataset.sbKeyboardAdjusted).toBe('true');
        expect(setPropertySpy).toHaveBeenCalledWith('min-height', '0', 'important');
        expect(setPropertySpy).toHaveBeenCalledWith('bottom', 'auto', 'important');
        expect(setPropertySpy).toHaveBeenCalledWith('top', 'calc(10px + max(16px, env(safe-area-inset-top, 0px)))', 'important');
        expect(setPropertySpy).toHaveBeenCalledWith(
            'max-height',
            'calc(450px - max(16px, env(safe-area-inset-top, 0px)) - max(16px, env(safe-area-inset-bottom, 0px)))',
            'important',
        );
        expect(body.scrollTop).toBe(116);

        setPropertySpy.mockClear();
        loaded.setViewport({ width: 390, height: 844, vvHeight: 450, vvTop: 24 });
        loaded.visualViewport.dispatchEvent(new Event('scroll'));
        flushRaf();
        expect(setPropertySpy).toHaveBeenCalledWith('top', 'calc(24px + max(16px, env(safe-area-inset-top, 0px)))', 'important');

        loaded.setViewport({ width: 390, height: 844, vvHeight: 844, vvTop: 0 });
        loaded.visualViewport.dispatchEvent(new Event('resize'));
        flushRaf();
        expect(dialog.dataset.sbKeyboardAdjusted).toBeUndefined();
        expect(dialog.dataset.sbKeyboardStyle).toBeUndefined();
        expect(dialog.style.opacity).toBe('0.95');
        expect(removeBodyPropSpy).toHaveBeenCalledWith('max-height');
    });

    test('ignores framed .sb-dialog popups and closed dialogs', async () => {
        loaded = await importTabsModule({ mobile: true, width: 390, height: 844 });

        const framed = document.createElement('dialog');
        framed.className = 'popup sb-dialog';
        framed.open = true;
        const framedInput = document.createElement('input');
        framed.append(framedInput);

        const closed = document.createElement('dialog');
        closed.className = 'popup';
        closed.open = false;
        const closedInput = document.createElement('input');
        closed.append(closedInput);

        document.body.append(framed, closed);
        loaded.setViewport({ width: 390, height: 844, vvHeight: 450, vvTop: 0 });

        framedInput.focus();
        framedInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(framed.dataset.sbKeyboardAdjusted).toBeUndefined();

        closedInput.focus();
        closedInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(closed.dataset.sbKeyboardAdjusted).toBeUndefined();
    });
});
