/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Playwright does not recognize Jest test callbacks. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const { bindTranscriptFocus } = await import('../../public/scripts/sillybunny-editor/list-focus.js');

// The binder reads no layout that jsdom lacks: a message counts as shown unless it is `hidden`, and the frame work (labels, the
// current message after a scroll) runs when the test steps the frames.
let handle;
let frames;

beforeEach(() => {
    document.body.replaceChildren();
    frames = [];
    window.requestAnimationFrame = callback => frames.push(callback);
    // jsdom has no scrolling.
    Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
    handle?.destroy();
    handle = null;
});

const stepFrames = () => {
    while (frames.length) frames.shift()(0);
};

function build(count, { withLink = -1 } = {}) {
    document.body.innerHTML = '<div id="sheld"><div id="chat"></div><textarea id="field"></textarea></div>';
    const container = document.getElementById('chat');
    for (let index = 0; index < count; index++) {
        const message = document.createElement('div');
        message.className = 'mes';
        message.setAttribute('mesid', String(index));
        message.innerHTML = `<div class="ch_name"><span class="name_text">Name ${index}</span><div class="mes_buttons"><div class="mes_copy" tabindex="0"></div><div class="mes_edit" tabindex="0"></div></div></div><div class="mes_text">Text ${index}${index === withLink ? ' <a href="#x">link</a>' : ''}</div>`;
        container.append(message);
    }
    return container;
}

function bind(container, extra = {}) {
    handle = bindTranscriptFocus(container, {
        itemSelector: '.mes',
        isEditing: mes => Boolean(mes.querySelector('.editor')),
        editControl: mes => mes.querySelector('.mes_edit'),
        reasoning: mes => mes.querySelector('details'),
        nameOf: mes => mes.querySelector('.name_text'),
        textOf: mes => mes.querySelector('.mes_text'),
        position: mes => Number(mes.getAttribute('mesid')) + 1,
        total: () => 0,
        composer: () => document.getElementById('field'),
        label: 'Chat transcript',
        role: 'feed',
        ...extra,
    });
    stepFrames();
    return handle;
}

const press = (target, key, init = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
};
const tabbable = container => [...container.querySelectorAll('.mes, .mes *')].filter(element => element.tabIndex >= 0);
const messages = container => [...container.querySelectorAll('.mes')];

describe('bindTranscriptFocus', () => {
    test('makes the container a feed and each message an article with a place, a size, a name and a description', () => {
        const container = build(3);
        bind(container);

        expect(container.getAttribute('role')).toBe('feed');
        expect(container.getAttribute('aria-label')).toBe('Chat transcript');
        messages(container).forEach((message, index) => {
            expect(message.getAttribute('role')).toBe('article');
            expect(message.getAttribute('aria-posinset')).toBe(String(index + 1));
            expect(message.getAttribute('aria-setsize')).toBe('3');
            expect(document.getElementById(message.getAttribute('aria-labelledby')).textContent).toBe(`Name ${index}`);
            expect(document.getElementById(message.getAttribute('aria-describedby')).textContent).toBe(`Text ${index}`);
        });
    });

    test('takes the size from the whole chat when the caller knows it, so a drawn window counts from its true place', () => {
        const container = build(2);
        bind(container, { total: () => 500, position: mes => 498 + Number(mes.getAttribute('mesid')) });

        expect(messages(container).map(message => [message.getAttribute('aria-posinset'), message.getAttribute('aria-setsize')])).toEqual([['498', '500'], ['499', '500']]);
    });

    test('names a line that has no sender as a group, and gives it no place', () => {
        const container = build(2);
        container.firstElementChild.innerHTML = '<span class="line">You pinned a message.</span>';
        bind(container, { nameOf: mes => mes.querySelector('.name_text'), textOf: mes => mes.querySelector('.line, .mes_text') });

        const [line, message] = messages(container);
        expect(line.getAttribute('role')).toBe('group');
        expect(line.hasAttribute('aria-posinset')).toBe(false);
        expect(document.getElementById(line.getAttribute('aria-labelledby')).textContent).toBe('You pinned a message.');
        expect(message.getAttribute('role')).toBe('article');
    });

    test('leaves one Tab stop: the newest message with its own controls, and nothing in the others', () => {
        const container = build(4);
        bind(container);
        const all = messages(container);

        expect(tabbable(container)).toEqual([all[3], ...all[3].querySelectorAll('.mes_copy, .mes_edit')]);
        expect(container.tabIndex).toBe(-1);
    });

    test('a control gets its tabindex back when its message becomes the current one, and loses it when another does', () => {
        const container = build(3);
        bind(container);
        const all = messages(container);

        all[0].focus();

        expect(tabbable(container)).toEqual([all[0], ...all[0].querySelectorAll('.mes_copy, .mes_edit')]);
        expect(all[2].querySelector('.mes_edit').getAttribute('tabindex')).toBe('-1');
    });

    test('takes the tabindex that keyboard.js gives a control made later', async () => {
        const container = build(3);
        bind(container);
        const stranger = document.createElement('div');
        stranger.className = 'mes_button';
        messages(container)[0].querySelector('.mes_buttons').append(stranger);
        stranger.setAttribute('tabindex', '0');
        await Promise.resolve();

        expect(stranger.getAttribute('tabindex')).toBe('-1');
    });

    test('keeps every control of a message that is being edited as a Tab stop', () => {
        const container = build(3);
        bind(container);
        const first = messages(container)[0];
        const field = document.createElement('textarea');
        field.className = 'editor';
        first.append(field);

        first.focus();
        field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

        expect(field.tabIndex).toBe(0);
        expect(first.querySelector('.mes_edit').tabIndex).toBe(0);
        expect(first.tabIndex).toBe(-1);
    });

    test('moves with the arrow keys, Home and End, and does not wrap', () => {
        const container = build(4);
        bind(container);
        const all = messages(container);
        all[3].focus();

        press(all[3], 'ArrowUp');
        expect(document.activeElement).toBe(all[2]);
        press(all[2], 'Home');
        expect(document.activeElement).toBe(all[0]);
        press(all[0], 'ArrowUp');
        expect(document.activeElement).toBe(all[0]);
        press(all[0], 'End');
        expect(document.activeElement).toBe(all[3]);
        press(all[3], 'ArrowDown');
        expect(document.activeElement).toBe(all[3]);
        expect(all[3].tabIndex).toBe(0);
        expect(all[2].tabIndex).toBe(-1);
    });

    test('skips a message that is hidden', () => {
        const container = build(3);
        bind(container);
        const all = messages(container);
        all[1].hidden = true;
        all[2].focus();

        press(all[2], 'ArrowUp');

        expect(document.activeElement).toBe(all[0]);
    });

    test('presses the edit control on Enter, and a key with a modifier does nothing', () => {
        const container = build(2);
        bind(container);
        const all = messages(container);
        const clicks = jest.fn();
        all[1].querySelector('.mes_edit').addEventListener('click', clicks);
        all[1].focus();

        press(all[1], 'Enter', { ctrlKey: true });
        press(all[1], 'ArrowUp', { shiftKey: true });
        expect(clicks).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(all[1]);

        press(all[1], 'Enter');
        expect(clicks).toHaveBeenCalledTimes(1);
    });

    test('Escape on a control inside a message returns to the message, and not from a field', () => {
        const container = build(2, { withLink: 1 });
        bind(container);
        const message = messages(container)[1];
        const link = message.querySelector('a');
        link.focus();

        press(link, 'Escape');
        expect(document.activeElement).toBe(message);

        const field = document.createElement('input');
        message.append(field);
        field.focus();
        press(field, 'Escape');
        expect(document.activeElement).toBe(field);
    });

    test('opens and closes the reasoning on Right and Left, and keeps those keys from the swipe handler', () => {
        const container = build(2);
        const first = messages(container)[0];
        first.insertAdjacentHTML('beforeend', '<details><summary>Thought</summary>x</details>');
        bind(container);
        const swipes = jest.fn();
        document.addEventListener('keydown', swipes);
        first.focus();

        press(first, 'ArrowRight');
        expect(first.querySelector('details').open).toBe(true);
        press(first, 'ArrowLeft');
        expect(first.querySelector('details').open).toBe(false);
        expect(swipes).not.toHaveBeenCalled();
        document.removeEventListener('keydown', swipes);
    });

    test('a printable key moves focus to the composer, and Space does not', () => {
        const container = build(2);
        bind(container);
        const message = messages(container)[1];
        message.focus();

        press(message, ' ');
        expect(document.activeElement).toBe(message);
        press(message, 'h');
        expect(document.activeElement).toBe(document.getElementById('field'));
    });

    test('a message that is removed while it has focus gives focus to the one that takes its place', async () => {
        const container = build(4);
        bind(container);
        const all = messages(container);
        all[2].focus();

        all[2].remove();
        await Promise.resolve();
        stepFrames();

        expect(document.activeElement).toBe(all[3]);
    });

    test('a message that arrives takes no focus, and the sizes follow', async () => {
        const container = build(2);
        bind(container);
        const all = messages(container);
        all[0].focus();

        const added = all[0].cloneNode(true);
        added.setAttribute('mesid', '2');
        added.removeAttribute('tabindex');
        container.append(added);
        await Promise.resolve();
        stepFrames();

        expect(document.activeElement).toBe(all[0]);
        expect(added.getAttribute('aria-posinset')).toBe('3');
        expect(all[0].getAttribute('aria-setsize')).toBe('3');
    });

    test('stands down while selection mode is on, and takes its labels back when it ends', async () => {
        const container = build(2);
        bind(container);
        const all = messages(container);
        document.getElementById('sheld').dataset.selectionMode = 'true';

        all[0].focus();
        press(all[0], 'ArrowDown');
        expect(document.activeElement).toBe(all[0]);

        document.getElementById('sheld').dataset.selectionMode = 'false';
        await Promise.resolve();
        stepFrames();
        press(all[0], 'ArrowDown');
        expect(document.activeElement).toBe(all[1]);
    });

    test('reaches the Show More buttons with the arrow keys and presses them with Enter', () => {
        const container = build(2);
        const older = document.createElement('div');
        older.id = 'show_more_messages';
        container.prepend(older);
        const released = jest.fn();
        older.addEventListener('mouseup', released);
        bind(container, { edgeButtons: () => ({ older, newer: null }) });
        const first = messages(container)[0];
        first.focus();

        press(first, 'ArrowUp');
        expect(document.activeElement).toBe(older);
        press(older, 'Enter');
        expect(released).toHaveBeenCalledTimes(1);
        press(older, 'ArrowDown');
        expect(document.activeElement).toBe(first);
    });

    test('destroy gives every control its own tabindex back', () => {
        const container = build(2);
        bind(container);
        const all = messages(container);

        handle.destroy();
        handle = null;

        expect(all[0].querySelector('.mes_edit').getAttribute('tabindex')).toBe('0');
        expect(all[0].hasAttribute('tabindex')).toBe(false);
    });
});
