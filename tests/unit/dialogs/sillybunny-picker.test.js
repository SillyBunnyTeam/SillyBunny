/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const mockAnimateIn = jest.fn();
const mockAnimateOut = jest.fn((_element, _frames, hide) => hide());
const mockPositionPopover = jest.fn(() => '0px 0');
const mockBlockUpstreamDrawerClose = jest.fn();
const mockCreateSheetController = jest.fn(({ sheet, backdrop, getInitialFocus, onClose }) => {
    const controller = {
        open: jest.fn(() => {
            sheet.hidden = false;
            backdrop.hidden = false;
            getInitialFocus()?.focus();
        }),
        close: jest.fn(() => {
            if (sheet.hidden) return;
            sheet.hidden = true;
            backdrop.hidden = true;
            onClose();
        }),
        isOpen: () => !sheet.hidden,
    };
    backdrop.addEventListener('click', () => controller.close());
    return controller;
});

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateIn: mockAnimateIn,
    animateOut: mockAnimateOut,
    play: jest.fn(),
    stopMotion: jest.fn(),
    MOTION_FAST: 200,
    MOTION_POPOVER_CLOSE: 150,
    MOTION_EASE_OUT_CUBIC: 'cubic-bezier(0.33, 1, 0.68, 1)',
    SPRING_SHEET: {},
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    positionPopover: mockPositionPopover,
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
    blockUpstreamDrawerClose: mockBlockUpstreamDrawerClose,
    createSheetController: mockCreateSheetController,
}));

const { openPicker, closePicker, isPickerOpen } = await import('../../../public/scripts/sillybunny-editor/picker.js');
let cleanups;

beforeEach(() => {
    jest.useFakeTimers();
    closePicker({ animate: false });
    jest.clearAllMocks();
    document.body.replaceChildren();
    cleanups = [];
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: jest.fn(() => ({ matches: false })),
    });
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
        callback(0);
        return 1;
    });
});

afterEach(() => {
    closePicker({ animate: false });
    for (const cleanup of cleanups.reverse()) cleanup();
    jest.restoreAllMocks();
    jest.useRealTimers();
    document.body.replaceChildren();
});

function makePicker(options = {}) {
    const trigger = document.createElement('button');
    trigger.textContent = 'Choose';
    document.body.append(trigger);
    const onSelect = jest.fn();
    const onClose = jest.fn();
    const items = [
        { value: 'a', label: 'Alpha', subtitle: 'First book', icon: 'fa-solid fa-book' },
        { value: 'b', label: 'Beta', subtitle: 'Second book' },
        { value: 'c', label: 'Gamma' },
    ];
    const config = { trigger, title: 'Books', items, onSelect, onClose, ...options };
    const picker = openPicker(config);
    const surface = document.querySelector('.sb-picker, .sb-picker-sheet');
    const input = surface?.querySelector('.sb-picker__search');
    const list = surface?.querySelector('.sb-picker__list');
    return { picker, trigger, onSelect, onClose, config, surface, input, list };
}

function keydown(target, key, options = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
}

/** Counts the renders of a list since the last call, as the child changes that a render makes. */
function watchRenders(list) {
    const observer = new MutationObserver(() => {});
    observer.observe(list, { childList: true });
    return () => observer.takeRecords().length;
}

function filter(input, value, { settle = true } = {}) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (settle) jest.advanceTimersByTime(300);
}

describe('searchable picker', () => {
    test('opens a body-mounted desktop dialog and synchronizes trigger ARIA', () => {
        const { picker, trigger, surface, input, list } = makePicker();

        expect(picker.isOpen).toBe(true);
        expect(isPickerOpen()).toBe(true);
        expect(isPickerOpen(trigger)).toBe(true);
        expect(surface.parentElement).toBe(document.body);
        expect(surface.classList.contains('sb-action-popover')).toBe(true);
        expect(surface.getAttribute('role')).toBe('dialog');
        expect(surface.getAttribute('aria-label')).toBe('Books');
        expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(input.getAttribute('role')).toBe('combobox');
        expect(input.getAttribute('aria-controls')).toBe(list.id);
        expect(input.getAttribute('aria-autocomplete')).toBe('list');
        expect(input.getAttribute('aria-expanded')).toBe('true');
        expect(input.getAttribute('aria-label')).toBe('Search');
        expect(list.getAttribute('role')).toBe('listbox');
        expect(document.activeElement).toBe(input);
        expect(mockBlockUpstreamDrawerClose).toHaveBeenCalledWith(surface);
    });

    test('opening again on the same trigger toggles closed and returns an inert handle', () => {
        const { picker, config, trigger, onClose } = makePicker();

        const toggled = openPicker(config);

        expect(picker.isOpen).toBe(false);
        expect(toggled.isOpen).toBe(false);
        expect(isPickerOpen()).toBe(false);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(trigger);
        toggled.close();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    test('close is idempotent, removes the surface and returns focus', () => {
        const { picker, surface, trigger, onClose } = makePicker();

        picker.close();
        picker.close();
        closePicker();

        expect(picker.isOpen).toBe(false);
        expect(surface.isConnected).toBe(false);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(mockAnimateOut).toHaveBeenCalledWith(surface, expect.any(Array), expect.any(Function), expect.objectContaining({ duration: 150 }));
    });

    test('filtering searches labels and subtitles case-insensitively', () => {
        const { input, list } = makePicker();

        filter(input, 'ALP');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(1);
        expect(list.textContent).toContain('Alpha');
        filter(input, 'SECOND');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(1);
        expect(list.textContent).toContain('Beta');
        filter(input, '');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(3);
    });

    test('a query lists the items whose label matches before those that match only through their subtitle, each part in item order', () => {
        const { input, list, onSelect } = makePicker({ items: [
            { value: 'a', label: 'Alpha', subtitle: 'The navigator' },
            { value: 'b', label: 'Beta', subtitle: 'Navigator two' },
            { value: 'c', label: 'Navigator Gamma' },
            { value: 'd', label: 'Delta' },
            { value: 'e', label: 'Epsilon navigator', subtitle: 'Navigator too' },
        ] });
        const labels = () => [...list.querySelectorAll('[role="option"]')].map(option => option.querySelector('.sb-picker__label').textContent);
        expect(labels()).toEqual(['Alpha', 'Beta', 'Navigator Gamma', 'Delta', 'Epsilon navigator']);

        filter(input, 'navigator');

        expect(labels()).toEqual(['Navigator Gamma', 'Epsilon navigator', 'Alpha', 'Beta']);
        expect(input.getAttribute('aria-activedescendant')).toBe(list.querySelector('[role="option"]').id);
        keydown(input, 'ArrowDown');
        keydown(input, 'Enter');
        expect(onSelect.mock.calls[0][0]).toBe('e');
    });

    test('a picker with groups ranks the matches inside each group and keeps the groups in their order', () => {
        const { input, list } = makePicker({ items: [
            { value: 'a', label: 'One', subtitle: 'Kiwi', group: 'Fruit' },
            { value: 'b', label: 'Kiwi two', group: 'Fruit' },
            { value: 'c', label: 'Three', subtitle: 'Kiwi', group: 'Birds' },
            { value: 'd', label: 'Kiwi four', group: 'Birds' },
        ] });

        filter(input, 'kiwi');

        expect([...list.querySelectorAll('.sb-picker__group-heading')].map(heading => heading.textContent)).toEqual(['Fruit', 'Birds']);
        expect([...list.querySelectorAll('[role="option"]')].map(option => option.querySelector('.sb-picker__label').textContent))
            .toEqual(['Kiwi two', 'One', 'Kiwi four', 'Three']);
    });

    test('a list paged by pageSize shows a late name match in the first batch, with its rows in the keyboard order', () => {
        const items = Array.from({ length: 60 }, (_, index) => ({ value: `card-${index}`, label: `Card ${index}`, subtitle: 'A wood elf' }));
        items.push({ value: 'wynn', label: 'Wynn the Elf' });
        const { input, list } = makePicker({ items, pageSize: 50, searchDelay: 0 });
        const shown = () => [...list.querySelectorAll('.sb-picker__option:not(.is-hidden):not(.sb-picker__more)')];
        const labels = () => shown().map(option => option.querySelector('.sb-picker__label').textContent);

        filter(input, 'elf');

        expect(labels()).toEqual(['Wynn the Elf', ...items.slice(0, 49).map(item => item.label)]);
        expect(input.getAttribute('aria-activedescendant')).toBe(shown()[0].id);
        keydown(input, 'ArrowDown');
        expect(input.getAttribute('aria-activedescendant')).toBe(shown()[1].id);
        list.querySelector('.sb-picker__more').click();
        expect(labels()).toEqual(['Wynn the Elf', ...items.slice(0, 60).map(item => item.label)]);

        filter(input, '');

        expect(labels()).toEqual(items.slice(0, 50).map(item => item.label));
    });

    test('an empty filter result renders a presentation row and clears active descendant', () => {
        const { input, list, onSelect } = makePicker({ emptyText: 'Nothing found' });

        filter(input, 'missing');
        const empty = list.querySelector('.sb-picker__empty');
        expect(empty.textContent).toBe('Nothing foundTry a different search');
        expect(empty.getAttribute('role')).toBe('presentation');
        expect(input.hasAttribute('aria-activedescendant')).toBe(false);
        keydown(input, 'Enter');
        keydown(input, 'ArrowDown');
        expect(onSelect).not.toHaveBeenCalled();
        filter(input, 'Beta');
        expect(document.getElementById(input.getAttribute('aria-activedescendant')).textContent).toContain('Beta');
    });

    test('ArrowUp/Down, Home and End update active descendants and scroll the option', () => {
        const { input, list } = makePicker();
        const options = [...list.children];
        const scroll = jest.fn();
        for (const option of options) option.scrollIntoView = scroll;

        expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
        keydown(input, 'ArrowDown');
        expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
        expect(options[1].classList.contains('is-active')).toBe(true);
        expect(options[0].classList.contains('is-active')).toBe(false);
        keydown(input, 'End');
        expect(input.getAttribute('aria-activedescendant')).toBe(options[2].id);
        keydown(input, 'ArrowUp');
        expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
        keydown(input, 'Home');
        expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    });

    test('a search that names no item offers to create it, first, and creating clears the search', () => {
        const onCreate = jest.fn();
        const { input, list, onSelect } = makePicker({ multiple: true, create: { onCreate, label: text => `Create tag ${text}` } });
        filter(input, 'alpha');
        expect([...list.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual(['AlphaFirst book']);
        filter(input, 'Delta');
        const options = [...list.querySelectorAll('[role="option"]')];
        expect(options).toHaveLength(1);
        expect(options[0].textContent).toBe('Delta');
        expect(options[0].getAttribute('aria-label')).toBe('Create tag Delta');
        expect(options[0].querySelector('.fa-plus')).not.toBeNull();
        keydown(input, 'Enter');
        expect(onCreate).toHaveBeenCalledWith('Delta');
        expect(onSelect).not.toHaveBeenCalled();
        expect(input.value).toBe('');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(3);
    });

    test('without create, a search that names no item shows the empty page', () => {
        const { input, list } = makePicker({ multiple: true });
        filter(input, 'Delta');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(0);
        expect(list.querySelector('.sb-picker__empty')).not.toBeNull();
    });

    test('Enter selects the active filtered value and closes', () => {
        const { picker, input, onSelect } = makePicker();
        filter(input, 'book');
        keydown(input, 'ArrowDown');

        const event = keydown(input, 'Enter');

        expect(event.defaultPrevented).toBe(true);
        expect(onSelect).toHaveBeenCalledWith('b');
        expect(picker.isOpen).toBe(false);
    });

    test('clicking a nested option label selects once, then closes and returns focus', () => {
        let wasOpenDuringSelection = false;
        const onSelect = jest.fn(() => { wasOpenDuringSelection = isPickerOpen(); });
        const { picker, list, trigger, onClose } = makePicker({ onSelect });

        list.querySelector('.sb-picker__label').click();

        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith('a');
        expect(wasOpenDuringSelection).toBe(true);
        expect(picker.isOpen).toBe(false);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(trigger);
    });

    test('Escape closes without propagating to document and ignores composing Escape', () => {
        const { picker, input } = makePicker();
        const listener = jest.fn();
        document.addEventListener('keydown', listener);
        cleanups.push(() => document.removeEventListener('keydown', listener));

        keydown(input, 'Escape', { isComposing: true });
        expect(picker.isOpen).toBe(true);
        listener.mockClear();
        const event = keydown(input, 'Escape');

        expect(event.defaultPrevented).toBe(true);
        expect(picker.isOpen).toBe(false);
        expect(listener).not.toHaveBeenCalled();
    });

    test('outside pointerdown closes but pointerdown on the input or trigger does not', () => {
        const { picker, input, trigger } = makePicker();
        input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        trigger.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(picker.isOpen).toBe(true);

        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));

        expect(picker.isOpen).toBe(false);
        expect(document.activeElement).toBe(trigger);
    });

    test('footer action rows stay outside the listbox and close before invoking their action', () => {
        const footerAction = jest.fn(() => expect(isPickerOpen()).toBe(false));
        const { surface, list, input, onSelect } = makePicker({
            footer: [{ label: 'New book…', icon: 'fa-solid fa-plus', onSelect: footerAction }],
        });
        filter(input, 'missing');
        const button = surface.querySelector('.sb-picker__footer-item');

        expect(button.type).toBe('button');
        expect(list.contains(button)).toBe(false);
        expect(surface.querySelector('[role="separator"]')).not.toBeNull();
        expect(button.textContent).toBe('New book…');
        button.click();

        expect(footerAction).toHaveBeenCalledTimes(1);
        expect(onSelect).not.toHaveBeenCalled();
    });

    test('selected values have aria-selected and a trailing decorative check', () => {
        const { list } = makePicker({ selected: 'b' });
        const selected = list.querySelector('[aria-selected="true"]');

        expect(selected.textContent).toContain('Beta');
        expect(selected.lastElementChild.classList.contains('fa-check')).toBe(true);
        expect(selected.lastElementChild.getAttribute('aria-hidden')).toBe('true');
        expect(list.querySelectorAll('[aria-selected="false"]')).toHaveLength(2);
    });

    test('only one picker is open and a stale handle cannot close its replacement', () => {
        const first = makePicker();
        const second = makePicker();

        expect(first.picker.isOpen).toBe(false);
        expect(second.picker.isOpen).toBe(true);
        expect(first.trigger.getAttribute('aria-expanded')).toBe('false');
        expect(first.onClose).toHaveBeenCalledTimes(1);
        expect(document.querySelectorAll('.sb-picker')).toHaveLength(1);
        first.picker.close();
        expect(second.picker.isOpen).toBe(true);
    });

    test('resizing repositions the popover within the provided bounds', () => {
        const bounds = document.createElement('section');
        document.body.append(bounds);
        const { surface, trigger } = makePicker({ bounds });
        expect(mockPositionPopover).toHaveBeenCalledWith(surface, trigger, null, bounds);
        expect(mockAnimateIn).toHaveBeenCalledWith(surface, expect.any(Array), expect.objectContaining({
            duration: 200,
            styles: { 'transform-origin': '0px 0' },
        }));

        window.dispatchEvent(new Event('resize'));

        expect(mockPositionPopover).toHaveBeenCalledTimes(2);
    });

    test.each([[240, 320], [450, 450], [900, 560]])('trigger-width placement sizes a %ipx trigger to %ipx and aligns inline-start', (triggerWidth, expected) => {
        const trigger = document.createElement('button');
        document.body.append(trigger);
        jest.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ width: triggerWidth });
        const { surface, input } = makePicker({ trigger, matchTriggerWidth: true });
        expect(surface.style.inlineSize).toBe(`${expected}px`);
        expect(surface.style.maxInlineSize).toBe(`${expected}px`);
        expect(mockPositionPopover).toHaveBeenCalledWith(surface, trigger, null, null, 'start');
        filter(input, 'Alpha');
        expect(surface.style.inlineSize).toBe(`${expected}px`);
    });

    test.each([[480, 480], [900, 560]])('trigger-width placement widens a narrow trigger to %ipx of option content (capped at %ipx), stable while filtering', (contentWidth, expected) => {
        const trigger = document.createElement('button');
        document.body.append(trigger);
        jest.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ width: 120 });
        const scrollWidth = jest.spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
            .mockImplementation(function () { return this.classList.contains('sb-picker') ? contentWidth : 0; });
        try {
            const { surface, input } = makePicker({ trigger, matchTriggerWidth: true });
            expect(surface.style.inlineSize).toBe(`${expected}px`);
            scrollWidth.mockImplementation(() => 0);
            filter(input, 'Alpha');
            expect(surface.style.inlineSize).toBe(`${expected}px`);
        } finally {
            scrollWidth.mockRestore();
        }
    });

    test('trigger-width placement caps its width to viewport-clipped bounds on every resize', () => {
        const bounds = document.createElement('div');
        jest.spyOn(bounds, 'getBoundingClientRect').mockReturnValue({ left: -20, right: 260, width: 280 });
        const { surface } = makePicker({ bounds, matchTriggerWidth: true });
        expect(surface.style.inlineSize).toBe('244px');
        bounds.getBoundingClientRect.mockReturnValue({ left: 0, right: 200, width: 200 });
        window.dispatchEvent(new Event('resize'));
        expect(surface.style.inlineSize).toBe('184px');
    });

    test('custom search labels and text content are not interpreted as markup', () => {
        const { input, list } = makePicker({
            searchLabel: 'Find a book',
            items: [{ value: '<x>', label: '<img src=x>', subtitle: '<b>Book</b>' }],
        });

        expect(input.getAttribute('aria-label')).toBe('Find a book');
        expect(list.querySelector('img')).toBeNull();
        expect(list.textContent).toContain('<img src=x>');
        expect(list.textContent).toContain('<b>Book</b>');
    });

    test('the search field takes the placeholder form apart from its accessible name, and defaults both to the label', () => {
        const apart = makePicker({ searchLabel: 'Search Books', searchPlaceholder: 'Search books' });
        expect(apart.input.getAttribute('aria-label')).toBe('Search Books');
        expect(apart.input.placeholder).toBe('Search books');
        apart.picker.close();

        const { input } = makePicker({ searchLabel: 'Find a book' });
        expect(input.getAttribute('aria-label')).toBe('Find a book');
        expect(input.placeholder).toBe('Find a book');
    });

    test('mobile opens its own bottom sheet, filters, and closes using its header control', () => {
        window.matchMedia.mockReturnValue({ matches: true });
        const { picker, surface, input, list, trigger, onClose } = makePicker();

        expect(surface.classList.contains('sb-action-sheet')).toBe(true);
        expect(surface.classList.contains('sb-picker-sheet')).toBe(true);
        expect(surface.getAttribute('aria-modal')).toBe('true');
        expect(document.querySelector('.sb-action-sheet-backdrop').hidden).toBe(false);
        expect(surface.hidden).toBe(false);
        expect(surface.querySelector('.sb-action-sheet-title').textContent).toBe('Books');
        expect(mockCreateSheetController).toHaveBeenCalledTimes(1);
        expect(mockBlockUpstreamDrawerClose).toHaveBeenCalledWith(surface);
        filter(input, 'Second');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(1);

        surface.querySelector('.sb-action-sheet-close').click();

        expect(picker.isOpen).toBe(false);
        expect(surface.hidden).toBe(true);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);
    });

    test('mobile Escape stops propagation and backdrop dismissal synchronizes the handle', () => {
        window.matchMedia.mockReturnValue({ matches: true });
        const { picker, input, config, onClose } = makePicker();
        const listener = jest.fn();
        document.addEventListener('keydown', listener);
        cleanups.push(() => document.removeEventListener('keydown', listener));

        keydown(input, 'Escape');

        expect(picker.isOpen).toBe(false);
        expect(listener).not.toHaveBeenCalled();
        const reopened = openPicker(config);
        document.querySelector('.sb-action-sheet-backdrop').click();
        expect(reopened.isOpen).toBe(false);
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    test('mobile selection uses the same keyboard and focus-return contract', () => {
        window.matchMedia.mockReturnValue({ matches: true });
        const { picker, input, trigger, onSelect } = makePicker();
        keydown(input, 'End');

        keydown(input, 'Enter');

        expect(onSelect).toHaveBeenCalledWith('c');
        expect(picker.isOpen).toBe(false);
        expect(document.activeElement).toBe(trigger);
        expect(input.getAttribute('aria-expanded')).toBe('false');
    });
});

describe('picker review regressions', () => {
    test('keyboard focus leaving the desktop popover closes it without stealing focus', () => {
        const { picker, input, trigger } = makePicker();
        const elsewhere = document.createElement('button');
        document.body.append(elsewhere);
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: elsewhere }));
        expect(picker.isOpen).toBe(false);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).not.toBe(trigger);
    });

    test('focus moving within the popover or to the trigger keeps it open', () => {
        const { picker, input, surface, trigger } = makePicker();
        const option = surface.querySelector('[role="option"]');
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: option }));
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: trigger }));
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
        expect(picker.isOpen).toBe(true);
    });
});

describe('multi-toggle picker', () => {
    test('cycles live states without closing, moving focus, or changing query and active index', () => {
        let state = null;
        const onSelect = jest.fn(() => { state = state === null ? 'selected' : state === 'selected' ? 'excluded' : null; });
        const { picker, list, input } = makePicker({ multiple: true, getItemState: () => state, onSelect });
        expect(list.closest('.sb-picker').classList.contains('sb-picker--multiple')).toBe(true);
        expect(list.getAttribute('aria-multiselectable')).toBe('true');
        filter(input, 'book');
        keydown(input, 'ArrowDown');
        for (const expected of ['selected', 'excluded', null]) {
            keydown(input, 'Enter');
            expect(picker.isOpen).toBe(true);
            expect(document.activeElement).toBe(input);
            expect(input.value).toBe('book');
            expect(document.getElementById(input.getAttribute('aria-activedescendant')).textContent).toContain('Beta');
            const option = list.children[1];
            expect(option.getAttribute('aria-selected')).toBe(String(expected === 'selected'));
            expect(Boolean(option.querySelector('.fa-check'))).toBe(expected === 'selected');
            expect(Boolean(option.querySelector('.fa-minus'))).toBe(expected === 'excluded');
            expect(option.querySelector('.sr-only')?.textContent ?? null).toBe(expected === 'excluded' ? 'Not Selected' : null);
        }
        expect(onSelect.mock.calls).toEqual([['b'], ['b'], ['b']]);
    });

    test('muted options remain selectable and pointer down preserves combobox focus', () => {
        const { picker, list, input, onSelect } = makePicker({ multiple: true, items: [{ value: 'a', label: 'Alpha', muted: true }] });
        const option = list.firstElementChild;
        expect(option.classList.contains('is-muted')).toBe(true);
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        option.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        option.click();
        expect(onSelect).toHaveBeenCalledWith('a');
        expect(picker.isOpen).toBe(true);
        expect(document.activeElement).toBe(input);
    });

    test('refresh replaces items in place, preserving query, input and active index', () => {
        const { picker, input, list } = makePicker({ multiple: true });
        filter(input, 'a');
        keydown(input, 'ArrowDown');
        list.scrollTop = 30;
        list.closest('.sb-picker').scrollTop = 20;
        picker.refresh([{ value: 'x', label: 'Delta' }, { value: 'y', label: 'Zeta' }]);
        expect(input.value).toBe('a');
        expect(document.activeElement).toBe(input);
        expect(list.children).toHaveLength(2);
        expect(list.scrollTop).toBe(30);
        expect(list.closest('.sb-picker').scrollTop).toBe(20);
        expect(document.getElementById(input.getAttribute('aria-activedescendant')).textContent).toBe('Zeta');
        picker.refresh();
        expect(list.children).toHaveLength(2);
        picker.close();
        picker.refresh([]);
        expect(picker.isOpen).toBe(false);
    });
});

describe('picker search scroll', () => {
    test('a multiple picker returns to the first match when the query changes, and keeps its place when an item is toggled', () => {
        const { input, list, picker } = makePicker({ multiple: true });
        list.scrollTop = 40;
        list.closest('.sb-picker').scrollTop = 25;
        filter(input, 'a');
        expect(list.scrollTop).toBe(0);
        expect(list.closest('.sb-picker').scrollTop).toBe(0);
        list.scrollTop = 40;
        picker.refresh();
        expect(list.scrollTop).toBe(40);
    });
});

describe('picker search scheduling', () => {
    test.each([false, true])('search coalesces a burst for 300ms and Clear cancels pending work (mobile=%s)', mobile => {
        window.matchMedia.mockReturnValue({ matches: mobile });
        const { input, list } = makePicker();
        const renders = watchRenders(list);
        filter(input, 'a', { settle: false });
        jest.advanceTimersByTime(200);
        filter(input, 'Alpha', { settle: false });
        jest.advanceTimersByTime(299);
        expect(input.value).toBe('Alpha');
        expect(renders()).toBe(0);
        jest.advanceTimersByTime(1);
        expect(renders()).toBeGreaterThan(0);
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(1);
        filter(input, 'missing', { settle: false });
        filter(input, '', { settle: false });
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(3);
        expect(renders()).toBeGreaterThan(0);
        jest.advanceTimersByTime(300);
        expect(renders()).toBe(0);
    });

    test.each([false, true])('closing cancels pending search and cannot render into a replacement picker (mobile=%s)', mobile => {
        window.matchMedia.mockReturnValue({ matches: mobile });
        const first = makePicker();
        const renders = watchRenders(first.list);
        filter(first.input, 'missing', { settle: false });
        first.picker.close();
        expect(jest.getTimerCount()).toBe(0);
        const second = makePicker();
        const positionCalls = mockPositionPopover.mock.calls.length;
        jest.advanceTimersByTime(300);
        expect(renders()).toBe(0);
        expect(second.list.querySelectorAll('[role="option"]')).toHaveLength(3);
        expect(mockPositionPopover).toHaveBeenCalledTimes(positionCalls);
    });

    test('replacing or refreshing a picker cancels its queued search', () => {
        const first = makePicker();
        filter(first.input, 'Alpha', { settle: false });
        first.picker.refresh();
        expect(jest.getTimerCount()).toBe(0);
        expect(first.list.querySelectorAll('[role="option"]')).toHaveLength(1);
        filter(first.input, 'missing', { settle: false });
        const second = makePicker();
        expect(jest.getTimerCount()).toBe(0);
        expect(first.picker.isOpen).toBe(false);
        expect(second.picker.isOpen).toBe(true);
    });

    test('Enter applies pending filtering before choosing a value', () => {
        const { input, onSelect } = makePicker();
        filter(input, 'Beta', { settle: false });
        keydown(input, 'Enter');
        expect(onSelect).toHaveBeenCalledWith('b');
    });
});

describe('picker disabled items', () => {
    const items = [
        { value: 'a', label: 'Available' },
        { value: 'b', label: 'Unavailable', disabled: true },
        { value: 'c', label: 'Also available' },
    ];

    test('disabled items are marked, cannot be chosen by click or Enter, and keep the picker open', () => {
        const { picker, input, list, onSelect } = makePicker({ items });
        const disabled = [...list.querySelectorAll('[role="option"]')][1];
        expect(disabled.getAttribute('aria-disabled')).toBe('true');
        disabled.click();
        expect(onSelect).not.toHaveBeenCalled();
        keydown(input, 'ArrowDown');
        expect(document.getElementById(input.getAttribute('aria-activedescendant'))).toBe(disabled);
        keydown(input, 'Enter');
        expect(onSelect).not.toHaveBeenCalled();
        expect(picker.isOpen).toBe(true);
        keydown(input, 'ArrowDown');
        keydown(input, 'Enter');
        expect(onSelect).toHaveBeenCalledWith('c');
    });
});

describe('picker disabled items in a multiple picker', () => {
    const items = [
        { value: 'a', label: 'Applicable' },
        { value: 'b', label: 'Chosen but unavailable', disabled: true },
        { value: 'c', label: 'Unavailable', disabled: true },
    ];

    function makeMultiple(selected) {
        const onSelect = jest.fn(value => {
            if (selected.has(value)) selected.delete(value);
            else selected.add(value);
        });
        return { ...makePicker({ items, multiple: true, onSelect, getItemState: value => (selected.has(value) ? 'selected' : null) }), onSelect, selected };
    }

    test('a selected disabled item is removable by pointer and keyboard and is not announced as unavailable', () => {
        const { picker, input, list, onSelect, selected } = makeMultiple(new Set(['b']));
        const [, chosen, unavailable] = [...list.querySelectorAll('[role="option"]')];
        expect(chosen.hasAttribute('aria-disabled')).toBe(false);
        expect(chosen.classList.contains('is-disabled')).toBe(false);
        expect(chosen.getAttribute('aria-selected')).toBe('true');
        expect(unavailable.getAttribute('aria-disabled')).toBe('true');

        keydown(input, 'ArrowDown');
        keydown(input, 'Enter');
        expect(onSelect).toHaveBeenLastCalledWith('b');
        expect(selected.has('b')).toBe(false);
        expect(picker.isOpen).toBe(true);
    });

    test('once removed, the item is disabled again and cannot be added back', () => {
        const { list, onSelect, selected } = makeMultiple(new Set(['b']));
        list.querySelectorAll('[role="option"]')[1].click();
        expect(selected.has('b')).toBe(false);
        const removed = list.querySelectorAll('[role="option"]')[1];
        expect(removed.getAttribute('aria-disabled')).toBe('true');
        expect(removed.getAttribute('aria-selected')).toBe('false');
        onSelect.mockClear();
        removed.click();
        expect(onSelect).not.toHaveBeenCalled();
        expect(selected.has('b')).toBe(false);
    });

    test('a disabled item that is not selected still cannot be added, by pointer or keyboard', () => {
        const { input, list, onSelect } = makeMultiple(new Set());
        list.querySelectorAll('[role="option"]')[2].click();
        keydown(input, 'End');
        keydown(input, 'Enter');
        expect(onSelect).not.toHaveBeenCalled();
    });

    test('a single picker keeps a disabled selected item out of reach', () => {
        const onSelect = jest.fn();
        const { list } = makePicker({ items, selected: 'b', onSelect });
        const chosen = list.querySelectorAll('[role="option"]')[1];
        expect(chosen.getAttribute('aria-disabled')).toBe('true');
        chosen.click();
        expect(onSelect).not.toHaveBeenCalled();
    });
});

describe('picker item details', () => {
    const details = [['128000 ctx'], [{ tag: 'i', attrs: { class: 'fa-solid fa-eye', title: 'Vision', 'aria-label': 'Vision' } }]];

    test('renders details as the subtitle and keeps their plain text for search', () => {
        const { list, input } = makePicker({ items: [
            { value: 'a', label: 'Alpha', subtitle: '128000 ctx · Vision', details },
            { value: 'b', label: 'Beta' },
        ] });
        const subtitle = list.querySelector('.sb-picker__subtitle');
        expect(subtitle.classList.contains('sb-picker__subtitle--details')).toBe(true);
        expect(subtitle.textContent).toBe('128000 ctx · ');
        expect(subtitle.querySelector('i[role="img"][aria-label="Vision"]')).not.toBeNull();
        filter(input, 'vision');
        expect([...list.querySelectorAll('[role="option"]')].map(option => option.querySelector('.sb-picker__label').textContent)).toEqual(['Alpha']);
    });

    test('derives the plain text itself when an item carries only details', () => {
        const { list, input } = makePicker({ items: [{ value: 'a', label: 'Alpha', details }, { value: 'b', label: 'Beta' }] });
        filter(input, 'ctx');
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(1);
    });

    describe('a link in the details', () => {
        const withLink = [['Story'], ['Name', ' ', { tag: 'a', attrs: { href: 'https://example.com/m', class: 'fa-solid fa-circle-question', title: 'Details', 'aria-label': 'Details' }, children: [] }]];
        const items = [{ value: 'a', label: 'Alpha', subtitle: 'Story · Name', details: withLink }, { value: 'b', label: 'Beta' }];
        const noNavigation = event => event.preventDefault();

        beforeEach(() => document.addEventListener('click', noNavigation));
        afterEach(() => document.removeEventListener('click', noNavigation));

        test.each([
            ['popover', false],
            ['sheet', true],
        ])('a press on the link in the %s opens it without choosing, moving or closing', (_name, sheet) => {
            window.matchMedia.mockImplementation(() => ({ matches: sheet }));
            const { picker, input, list, onSelect } = makePicker({ items });
            const anchor = list.querySelector('a');
            expect(anchor.getAttribute('target')).toBe('_blank');
            expect(list.querySelector('.sb-picker__subtitle').classList.contains('sb-picker__subtitle--linked')).toBe(true);
            const active = input.getAttribute('aria-activedescendant');
            const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
            anchor.dispatchEvent(down);
            expect(down.defaultPrevented).toBe(true);
            const click = new MouseEvent('click', { bubbles: true, cancelable: true });
            anchor.dispatchEvent(click);
            expect(onSelect).not.toHaveBeenCalled();
            expect(picker.isOpen).toBe(true);
            expect(input.getAttribute('aria-activedescendant')).toBe(active);
            expect(list.querySelector('[aria-selected="true"]')).toBeNull();
        });

        test('a click beside the link on the same option still chooses it', () => {
            const { list, onSelect } = makePicker({ items, multiple: true });
            list.querySelector('.sb-picker__label').click();
            expect(onSelect).toHaveBeenCalledWith('a');
            onSelect.mockClear();
            list.querySelector('.sb-picker__subtitle').click();
            expect(onSelect).toHaveBeenCalledWith('a');
        });

        test('keyboard choosing is unchanged', () => {
            const { input, onSelect } = makePicker({ items });
            keydown(input, 'Enter');
            expect(onSelect).toHaveBeenCalledWith('a');
        });
    });

    test('an item with only a subtitle still renders it as text', () => {
        const { list } = makePicker({ items: [{ value: 'a', label: 'Alpha', subtitle: '<b>plain</b>' }] });
        const subtitle = list.querySelector('.sb-picker__subtitle');
        expect(subtitle.textContent).toBe('<b>plain</b>');
        expect(subtitle.classList.contains('sb-picker__subtitle--details')).toBe(false);
    });
});

describe('picker group headings', () => {
    const groupedItems = [
        { value: 'gpt', label: 'GPT-4o', group: 'OpenAI' },
        { value: 'claude', label: 'Claude Sonnet', group: 'Anthropic' },
        { value: 'mini', label: 'GPT-4o mini', group: 'OpenAI' },
        { value: 'loose', label: 'Ungrouped model' },
    ];
    const optionTexts = root => [...root.querySelectorAll('[role="option"]')].map(option => option.textContent);

    test('lists without groups keep options as direct children of the listbox', () => {
        const { list } = makePicker();
        expect([...list.children].every(child => child.getAttribute('role') === 'option')).toBe(true);
        expect(list.querySelector('[role="group"]')).toBeNull();
    });

    test('grouped items render inside labelled groups in first-appearance order', () => {
        const { list } = makePicker({ items: groupedItems });
        const groups = [...list.querySelectorAll('[role="group"]')];
        const headings = groups.map(group => document.getElementById(group.getAttribute('aria-labelledby')).textContent);
        expect(headings).toEqual(['OpenAI', 'Anthropic']);
        expect(optionTexts(groups[0])).toEqual(['GPT-4o', 'GPT-4o mini']);
        expect(optionTexts(groups[1])).toEqual(['Claude Sonnet']);
        const loose = [...list.querySelectorAll('[role="option"]')].find(option => option.textContent === 'Ungrouped model');
        expect(loose.closest('[role="group"]')).toBeNull();
    });

    test('headings are not options and cannot take focus', () => {
        const { list } = makePicker({ items: groupedItems });
        const heading = list.querySelector('.sb-picker__group-heading');
        expect(heading.getAttribute('role')).toBe('presentation');
        expect(heading.hasAttribute('tabindex')).toBe(false);
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(4);
    });

    test('keyboard order follows the grouped visual order and skips headings', () => {
        const { input, onSelect } = makePicker({ items: groupedItems });
        const active = () => document.getElementById(input.getAttribute('aria-activedescendant')).textContent;
        expect(active()).toBe('GPT-4o');
        keydown(input, 'ArrowDown');
        expect(active()).toBe('GPT-4o mini');
        keydown(input, 'ArrowDown');
        expect(active()).toBe('Claude Sonnet');
        keydown(input, 'End');
        expect(active()).toBe('Ungrouped model');
        keydown(input, 'Home');
        keydown(input, 'ArrowDown');
        keydown(input, 'Enter');
        expect(onSelect).toHaveBeenCalledWith('mini');
    });

    test('search hides groups it empties and keeps the others labelled', () => {
        const { input, list } = makePicker({ items: groupedItems });
        filter(input, 'claude');
        const groups = [...list.querySelectorAll('[role="group"]')];
        expect(groups).toHaveLength(1);
        expect(document.getElementById(groups[0].getAttribute('aria-labelledby')).textContent).toBe('Anthropic');
        expect(list.textContent).not.toContain('OpenAI');
    });

    test('a group label also matches search', () => {
        const { input, list } = makePicker({ items: groupedItems });
        filter(input, 'anthropic');
        expect(optionTexts(list)).toEqual(['Claude Sonnet']);
    });
});

describe('picker opened from inside a menu layer', () => {
    function menuLayer(className = 'sb-action-popover') {
        const layer = document.createElement('div');
        layer.className = className;
        const trigger = document.createElement('button');
        layer.append(trigger);
        document.body.append(layer);
        return { layer, trigger };
    }

    test('it is a popover that records its parent layer, even where the width would give a sheet', () => {
        window.matchMedia.mockReturnValue({ matches: true });
        const { layer, trigger } = menuLayer('sb-action-sheet');

        const { surface } = makePicker({ trigger });

        expect(surface.classList.contains('sb-picker')).toBe(true);
        expect(surface.classList.contains('sb-picker-sheet')).toBe(false);
        expect(mockCreateSheetController).not.toHaveBeenCalled();
        expect(layer.id).not.toBe('');
        expect(surface.dataset.sbParentLayer).toBe(layer.id);
    });

    test('a pick closes the picker and leaves the layer under it alone', () => {
        const { layer, trigger } = menuLayer();
        const closed = jest.fn();
        document.addEventListener('sb-menu-layer-closed', closed);
        cleanups.push(() => document.removeEventListener('sb-menu-layer-closed', closed));
        const { picker, input, onSelect } = makePicker({ trigger });

        keydown(input, 'Enter');

        expect(onSelect).toHaveBeenCalledWith('a');
        expect(picker.isOpen).toBe(false);
        expect(layer.isConnected).toBe(true);
        expect(closed).not.toHaveBeenCalled();
    });

    test('it closes without moving the focus when its parent layer closes', () => {
        const { layer, trigger } = menuLayer();
        const { picker, onClose } = makePicker({ trigger });

        document.dispatchEvent(new CustomEvent('sb-menu-layer-closed', { detail: 'another-layer' }));
        expect(picker.isOpen).toBe(true);

        document.dispatchEvent(new CustomEvent('sb-menu-layer-closed', { detail: layer.id }));

        expect(picker.isOpen).toBe(false);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    test('a picker from outside any layer keeps its width-based kind and no parent record', () => {
        const { surface } = makePicker();

        expect(surface.dataset.sbParentLayer).toBeUndefined();
    });
});

describe('picker touch focus policy', () => {
    test('does not auto-focus the search input when opening a sheet or popover on a coarse pointer', () => {
        window.matchMedia.mockImplementation(query => ({
            matches: query === '(pointer: coarse)' || query === '(max-width: 768px)',
        }));

        const sheetPicker = makePicker();
        expect(document.activeElement).not.toBe(sheetPicker.input);
        expect(sheetPicker.surface.contains(document.activeElement)).toBe(true);
        sheetPicker.picker.close({ animate: false, restoreFocus: false });

        window.matchMedia.mockImplementation(query => ({
            matches: query === '(pointer: coarse)',
        }));
        const popoverPicker = makePicker();
        expect(document.activeElement).not.toBe(popoverPicker.input);
        expect(document.activeElement).toBe(popoverPicker.surface);
    });
});
