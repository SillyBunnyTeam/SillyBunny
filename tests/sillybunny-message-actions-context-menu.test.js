/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const openActionMenu = jest.fn();
await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ translate: value => value }));
await jest.unstable_mockModule('../public/scripts/sillybunny-motion.js', () => ({
    animateIn: jest.fn(), stopMotion: jest.fn(), MOTION_FAST: 0, MOTION_EASE_OUT_QUAD: 'linear',
}));
await jest.unstable_mockModule('../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu,
    closeActionMenu: jest.fn(),
    getActionMenuTrigger: () => null,
    isActionMenuOpen: () => false,
}));
await jest.unstable_mockModule('../public/scripts/sillybunny-conversation/message-menu.js', () => ({
    initializeConversationMessageMenu: jest.fn(),
}));

const { initializeMessageActions } = await import('../public/scripts/sillybunny-message-actions.js');

let coarse = false;
const $ = selector => document.querySelector(selector);

function build({ editing = false } = {}) {
    document.getElementById('chat').innerHTML = `
        <div class="mes" mesid="1">
            <div class="mesAvatarWrapper"><div class="avatar"><img alt="" src="data:,"></div><div class="mesIDDisplay">#1</div></div>
            <div class="swipe_left"></div>
            <div class="mes_block">
                <div class="ch_name">
                    <span class="name_text">Seraphina</span><small class="timestamp">noon</small>
                    <div class="mes_buttons">
                        <div class="extraMesButtons"><div class="mes_button mes_narrate" title="Narrate"></div></div>
                        <div class="mes_button mes_copy" title="Copy"></div>
                        <div class="mes_button mes_edit" title="Edit"></div>
                        <div class="mes_button extraMesButtonsHint" title="Message Actions"></div>
                    </div>
                    <div class="mes_edit_buttons">
                        <div class="menu_button mes_edit_done" title="Confirm"></div>
                        <div class="menu_button sb-mes-edit-more" title="Message Actions"></div>
                        <div class="sb-mes-edit-extra"><div class="menu_button mes_edit_copy" title="Copy this message"></div></div>
                    </div>
                </div>
                <details class="mes_reasoning_details">
                    <summary>
                        <div class="mes_reasoning_header"><span class="mes_reasoning_header_title">Thought</span></div>
                        <div class="mes_reasoning_actions"><div class="mes_reasoning_copy mes_button" title="Copy reasoning"></div></div>
                    </summary>
                    <div class="mes_reasoning"><p>reasoning words</p></div>
                </details>
                <div class="mes_text">${editing ? '<textarea id="curEditTextarea">draft</textarea>' : `
                    <p id="prose">The corridor smelled of dust and <a href="https://example.test/">a link</a> and brass.</p>
                    <img class="inline-img" alt="" src="data:,">
                    <video class="inline-video"></video><audio class="inline-audio"></audio><canvas class="inline-canvas"></canvas>
                    <input class="inline-input" type="text"><textarea class="inline-textarea"></textarea>
                    <div class="inline-editable" contenteditable="true">editable</div>
                    <pre><code id="code">let a = 1;</code><i class="fa-solid fa-copy code-copy interactable"></i></pre>`}
                </div>
                <div class="mes_media_wrapper"><div class="mes_media_container"><img class="mes_img" alt="" src="data:,"></div></div>
            </div>
            <div class="swipeRightBlock"><div class="swipe_right"></div><div class="swipes-counter">1/2</div></div>
        </div>
        <div class="mes" mesid="2"><div class="mes_block"><div class="ch_name">${'<div class="mes_buttons"><div class="mes_button extraMesButtonsHint" title="Message Actions"></div></div>'}</div><div class="mes_text"><p id="other">Another message.</p></div></div></div>`;
}

/** jsdom has no PointerEvent, so the events carry the fields that the module reads. */
function fire(target, type, { pointerType = 'mouse', clientX = 40, clientY = 50, ...init } = {}) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 2, ...init });
    if (pointerType !== undefined) {
        Object.defineProperty(event, 'pointerType', { value: pointerType, configurable: true });
    }
    Object.defineProperty(event, 'pointerId', { value: 1, configurable: true });
    target.dispatchEvent(event);
    return event;
}

/** `between` runs after pointerdown and before contextmenu to simulate browser selection changes during the click. */
function rightClick(target, { between = null, press = {}, menu = {} } = {}) {
    fire(target, 'pointerdown', press);
    between?.();
    return fire(target, 'contextmenu', menu);
}

function select(node, start, end, endNode = node) {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(endNode, end);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
}

const text = () => $('#prose').firstChild;
const opened = () => openActionMenu.mock.calls.map(([{ trigger, point, keyboard }]) => ({ trigger, point, keyboard }));

beforeAll(() => {
    document.body.innerHTML = '<div id="sheld" data-selection-mode="false"><div id="chat"></div></div>';
    window.matchMedia = () => ({ get matches() { return coarse; }, addEventListener: () => {}, removeEventListener: () => {} });
    initializeMessageActions();
});

beforeEach(() => {
    coarse = false;
    openActionMenu.mockClear();
    $('#sheld').dataset.selectionMode = 'false';
    build();
});

afterEach(() => {
    getSelection().removeAllRanges();
});

describe('a secondary click with a mouse on a Roleplay message', () => {
    test('opens the message menu at the pointer on text, code, blank parts of the message and the name row', () => {
        for (const selector of ['#prose', '#code', '.mes_block', '.mes[mesid="1"]', '.mes_reasoning p', '.name_text', '.timestamp', '.ch_name', '.mesIDDisplay', '.mes_media_wrapper']) {
            openActionMenu.mockClear();
            const event = rightClick($(selector), { menu: { clientX: 120, clientY: 340 } });

            expect([selector, event.defaultPrevented]).toEqual([selector, true]);
            expect([selector, opened().length]).toEqual([selector, 1]);
            expect(opened()[0].trigger).toBe($('.mes[mesid="1"] .extraMesButtonsHint'));
            expect(opened()[0].point).toEqual({ x: 120, y: 340 });
        }
    });

    test('opens the edit menu from a message that is being edited, except inside its text field', () => {
        build({ editing: true });

        const outside = rightClick($('.mes_block'));
        expect(outside.defaultPrevented).toBe(true);
        expect(opened().at(-1).trigger).toBe($('.mes[mesid="1"] .sb-mes-edit-more'));

        openActionMenu.mockClear();
        const inField = rightClick($('#curEditTextarea'));
        expect(inField.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('keeps the browser menu on a link, an image, a video, audio, a canvas, a field, a textarea and an editable element', () => {
        for (const selector of ['#prose a', '.inline-img', '.inline-video', '.inline-audio', '.inline-canvas', '.inline-input', '.inline-textarea', '.inline-editable', '.mes_media_wrapper img']) {
            const event = rightClick($(selector));

            expect([selector, event.defaultPrevented]).toEqual([selector, false]);
        }
        expect(opened()).toHaveLength(0);
    });

    test('keeps what a control has: the swipe arrows and counter, the reasoning header and actions, the code copy button and the avatar', () => {
        for (const selector of ['.swipe_left', '.swipe_right', '.swipes-counter', '.mes_reasoning_header', '.mes_reasoning_header_title', '.mes_reasoning_actions .mes_button', '.code-copy', '.avatar', '.avatar img']) {
            const event = rightClick($(selector));

            expect([selector, event.defaultPrevented]).toEqual([selector, false]);
        }
        expect(opened()).toHaveLength(0);
    });

    test('opens the menu from the action buttons of the name row, as it did before', () => {
        for (const selector of ['.mes_copy', '.mes_edit', '.extraMesButtonsHint', '.mes_narrate']) {
            openActionMenu.mockClear();
            const event = rightClick($(`.mes[mesid="1"] ${selector}`));

            expect([selector, event.defaultPrevented]).toEqual([selector, true]);
            expect([selector, opened().length]).toEqual([selector, 1]);
        }
    });

    test('leaves Shift + secondary click to the browser', () => {
        const event = rightClick($('#prose'), { menu: { shiftKey: true } });

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('does nothing in selection mode, where the mode owns the click', () => {
        $('#sheld').dataset.selectionMode = 'true';
        const event = rightClick($('#prose'));

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });
});

describe('the name row keeps the conditions that it had before: any pointer type, with or without a press', () => {
    test.each(['pen', 'touch'])('opens the menu for a contextmenu event of a %s while the primary pointer is fine', pointerType => {
        const event = rightClick($('.name_text'), { press: { pointerType }, menu: { pointerType } });

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
    });

    test('opens the menu for a contextmenu event that no pointerdown came before', () => {
        const event = fire($('.name_text'), 'contextmenu', { pointerType: '' });

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
    });

    test('opens nothing for a coarse primary pointer, with Shift held, or in a text field', () => {
        coarse = true;
        expect(rightClick($('.name_text')).defaultPrevented).toBe(false);
        coarse = false;
        expect(rightClick($('.name_text'), { menu: { shiftKey: true } }).defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('opens nothing in selection mode, where the menu refuses after the click is taken, as before', () => {
        $('#sheld').dataset.selectionMode = 'true';
        rightClick($('.name_text'));

        expect(opened()).toHaveLength(0);
    });

    test('does not extend to the text: a contextmenu event of a pen or a touch on message text still opens nothing', () => {
        for (const pointerType of ['pen', 'touch']) {
            const event = rightClick($('#prose'), { press: { pointerType }, menu: { pointerType } });
            expect([pointerType, event.defaultPrevented]).toEqual([pointerType, false]);
        }
        expect(opened()).toHaveLength(0);
    });
});

describe('the pointer that made the contextmenu event', () => {
    test('is a mouse when the press was a mouse and the event has no pointer type of its own, and when the contextmenu event follows the release', () => {
        rightClick($('#prose'), { menu: { pointerType: undefined } });
        expect(opened()).toHaveLength(1);

        // Windows sends contextmenu after the button is released.
        openActionMenu.mockClear();
        fire($('#prose'), 'pointerdown');
        fire($('#prose'), 'pointerup');
        fire($('#prose'), 'contextmenu');
        expect(opened()).toHaveLength(1);
    });

    test.each(['touch', 'pen'])('is not a mouse when the event says %s: the press selects text and no menu opens', pointerType => {
        const event = rightClick($('#prose'), { press: { pointerType }, menu: { pointerType } });

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('is not a mouse when the event has no pointer type and the press was a finger', () => {
        const event = rightClick($('#prose'), { press: { pointerType: 'touch' }, menu: { pointerType: undefined } });

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('is not known for a contextmenu event with no press before it, such as a script\'s or a key\'s', () => {
        const event = fire($('#prose'), 'contextmenu', { pointerType: '' });

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('is a touch screen when the primary pointer is coarse, whatever the event says', () => {
        coarse = true;
        const event = rightClick($('#prose'));

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('does not carry over from one click to the next: a press that a key came after is not a mouse click', () => {
        fire($('#prose'), 'pointerdown');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
        const event = fire($('#prose'), 'contextmenu', { pointerType: undefined });

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('does not carry over from an ordinary left-click to a later bare contextmenu event', () => {
        fire($('#prose'), 'pointerdown', { button: 0 });
        fire($('#prose'), 'pointerup', { button: 0 });
        select(text(), 4, 22);
        const event = fire($('#prose'), 'contextmenu', { pointerType: '' });

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
        expect(getSelection().toString()).toBe(text().textContent.slice(4, 22));
    });

    test('supports macOS Ctrl+click as a mouse secondary click on plain text', () => {
        const event = rightClick($('#prose'), { press: { button: 0, ctrlKey: true }, menu: { button: 0, ctrlKey: true } });

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
    });

    test('preserves a dragged selection when a chorded secondary press fires pointermove with button 2', () => {
        fire($('#prose'), 'pointerdown', { button: 0 });
        select(text(), 4, 22);
        fire($('#prose'), 'pointermove', { button: 2, buttons: 3 });
        const event = fire($('#prose'), 'contextmenu', { button: 2 });

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
        expect(getSelection().toString()).toBe(text().textContent.slice(4, 22));
    });

    test('ignores chorded secondary release pointermove so it neither overwrites the press snapshot nor re-arms contextmenu state', () => {
        // Windows order: chorded button-2 release before contextmenu must keep the press-time selection snapshot.
        fire($('#prose'), 'pointerdown', { button: 0, buttons: 1 });
        fire($('#prose'), 'pointermove', { button: 2, buttons: 3 });
        select(text(), 4, 12);
        fire($('#prose'), 'pointermove', { button: 2, buttons: 1 });
        const winEvent = fire($('#prose'), 'contextmenu', { button: 2 });
        expect(winEvent.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
        expect(getSelection().isCollapsed).toBe(true);

        // Linux/macOS order: chorded button-2 release after contextmenu must not re-arm lastPointerDown for a later bare contextmenu.
        openActionMenu.mockClear();
        fire($('#prose'), 'pointerdown', { button: 0, buttons: 1 });
        fire($('#prose'), 'pointermove', { button: 2, buttons: 3 });
        fire($('#prose'), 'contextmenu', { button: 2 });
        expect(opened()).toHaveLength(1);
        openActionMenu.mockClear();
        fire($('#prose'), 'pointermove', { button: 2, buttons: 1 });
        const bareAfterRelease = fire($('#prose'), 'contextmenu', { pointerType: '' });
        expect(bareAfterRelease.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('ignores contextmenu events already handled by a descendant widget', () => {
        const prose = $('#prose');
        prose.addEventListener('contextmenu', e => e.preventDefault(), { once: true });
        select(text(), 4, 12);
        const event = rightClick(prose, { between: () => select(text(), 0, 3) });

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(0);
        expect(getSelection().toString()).toBe(text().textContent.slice(0, 3));
    });
});

describe('the selection of the user', () => {
    test('keeps the browser menu and the selection when text of the message was selected before the click and is still selected', () => {
        select(text(), 4, 22);
        const event = rightClick($('#prose'));

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
        expect(getSelection().toString()).toBe(text().textContent.slice(4, 22));
    });

    test('keeps the browser menu for a selection that starts in another message and reaches into this one', () => {
        select(text(), 3, 9, $('#other').firstChild);
        const event = rightClick($('#other'));

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('keeps the browser menu for a selection that covers the whole message', () => {
        select($('#chat'), 0, $('#chat').childNodes.length);
        const event = rightClick($('#prose'));

        expect(event.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(0);
    });

    test('opens the menu when the browser replaced the selection during the click, and takes away the one it made', () => {
        // Safari on a Mac selects the word under the pointer before it sends contextmenu.
        const event = rightClick($('#prose'), { between: () => select(text(), 4, 12) });

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
        expect(getSelection().isCollapsed).toBe(true);
    });

    test('opens the menu when the browser selected a word in place of the user\'s selection', () => {
        select(text(), 0, 3);
        const event = rightClick($('#prose'), { between: () => select(text(), 20, 24) });

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
        expect(getSelection().isCollapsed).toBe(true);
    });

    test('opens the menu when the browser cleared the selection during the click, as Chromium does outside it', () => {
        select(text(), 4, 22);
        const event = rightClick($('#prose'), { between: () => getSelection().removeAllRanges() });

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
    });

    test('opens the menu when the user\'s selection is in another message, and leaves that selection alone', () => {
        select($('#other').firstChild, 2, 9);
        const event = rightClick($('#prose'));

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
        expect(getSelection().toString()).toBe('other m');
    });

    test('opens the menu when the selection at the press was only a caret', () => {
        select(text(), 4, 4);
        const event = rightClick($('#prose'));

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
    });

    test('does not test the selection on the name row, which opens the menu as it did before and leaves the user\'s selection', () => {
        select(text(), 4, 22);
        const event = rightClick($('.name_text'));

        expect(event.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
        expect(getSelection().toString()).toBe(text().textContent.slice(4, 22));
    });

    test('takes away a word that the browser selected on the name row', () => {
        const name = $('.name_text').firstChild;
        rightClick($('.name_text'), { between: () => select(name, 0, 4) });

        expect(opened()).toHaveLength(1);
        expect(getSelection().isCollapsed).toBe(true);
    });
});

describe('the keyboard', () => {
    test('the Menu key opens the menu from the focused message and the contextmenu event that follows it opens no second one', () => {
        const edit = $('.mes[mesid="1"] .mes_edit');
        edit.tabIndex = 0;
        edit.focus();
        const keydown = new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true });
        edit.dispatchEvent(keydown);

        expect(keydown.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);
        expect(opened()[0].keyboard).toBe(true);

        const followUp = fire(edit, 'contextmenu', { pointerType: '' });
        expect(followUp.defaultPrevented).toBe(true);
        expect(opened()).toHaveLength(1);

        const second = fire($('#prose'), 'contextmenu', { pointerType: '' });
        expect(second.defaultPrevented).toBe(false);
        expect(opened()).toHaveLength(1);
    });

    test('Shift+F10 opens the menu from the focused message', () => {
        const edit = $('.mes[mesid="1"] .mes_edit');
        edit.tabIndex = 0;
        edit.focus();
        edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));

        expect(opened()).toHaveLength(1);
        expect(opened()[0].keyboard).toBe(true);
    });
});
