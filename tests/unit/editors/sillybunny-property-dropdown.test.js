/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { jest, describe, test, expect, afterEach } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({ animateIn: jest.fn(), MOTION_FAST: 0 }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({ blockUpstreamDrawerClose: jest.fn() }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/overlay-host.js', () => ({ hostOverlayLayer: node => document.body.append(node) }));
const { attachPropertyDropdown } = await import('../../../public/scripts/sillybunny-editor/property-dropdown.js');

const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' ', 'Escape'];
const handles = [];

function setup({ surfaceClass = 'sb-wi-property-popover', optionClass = 'sb-wi-property-option', current = 'b', matches = Object.is, options } = {}) {
    const trigger = document.createElement('button');
    trigger.setAttribute('aria-expanded', 'false');
    document.body.append(trigger);
    const values = current === 2 ? ['1', '2', '3'] : ['a', 'b', 'c'];
    const writes = jest.fn();
    const labels = new Map();
    const handle = attachPropertyDropdown({
        trigger,
        id: `${surfaceClass}-id`,
        label: 'Property',
        surfaceClass,
        optionClass,
        options: options ?? values.map(value => ({ value, label: value.toUpperCase() })),
        labelOf: option => labels.get(option.value) ?? option.label,
        getValue: () => current,
        matches,
        onSelect: writes,
        renderValue: (value, option) => { trigger.textContent = option?.label ?? value; },
    });
    handles.push(handle);
    return { trigger, handle, writes, labels, list: () => document.querySelector(`.${surfaceClass}`) };
}

function keydown(target, key) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
}

afterEach(() => {
    for (const handle of handles.splice(0)) handle.destroy();
    document.body.replaceChildren();
});

describe('attachPropertyDropdown', () => {
    test('opens by click and closes on a second click with trigger ARIA restored', () => {
        const { trigger, list } = setup();
        trigger.click();
        expect(list()).not.toBeNull();
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(trigger.getAttribute('aria-controls')).toBe(list().id);
        trigger.click();
        expect(list()).toBeNull();
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(trigger.hasAttribute('aria-controls')).toBe(false);
        expect(document.activeElement).toBe(trigger);
    });

    test.each(['ArrowDown', 'ArrowUp'])('opens from trigger %s', key => {
        const { trigger, list } = setup();
        const event = keydown(trigger, key);
        expect(event.defaultPrevented).toBe(true);
        expect(list()).not.toBeNull();
    });

    test.each([
        ['World Info', 'sb-wi-property-popover', 'sb-wi-property-option', 'b', Object.is],
        ['Persona numeric match', 'sb-persona-property-popover', 'sb-persona-property-option', 2, (option, value) => Number(option) === value],
    ])('%s list roles, active descendant, selected option and handled key containment', (_name, surfaceClass, optionClass, current, matches) => {
        const { trigger, list } = setup({ surfaceClass, optionClass, current, matches });
        const ancestor = jest.fn();
        document.body.addEventListener('keydown', ancestor);
        trigger.click();
        const node = list();
        const options = [...node.querySelectorAll('[role="option"]')];
        expect(node.getAttribute('role')).toBe('listbox');
        expect(options.map(option => option.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
        expect(node.getAttribute('aria-activedescendant')).toBe(options[1].id);
        expect(options.every(option => option.classList.contains(optionClass))).toBe(true);
        for (const key of keys) {
            if (!list()) trigger.click();
            const openNode = list();
            expect(openNode.isConnected).toBe(true);
            ancestor.mockClear();
            keydown(openNode, key);
            expect(ancestor).not.toHaveBeenCalled();
        }
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(trigger.hasAttribute('aria-controls')).toBe(false);
        document.body.removeEventListener('keydown', ancestor);
    });

    test('arrows wrap, Home and End move the active descendant', () => {
        const { trigger, list } = setup();
        trigger.click();
        const node = list();
        const options = [...node.querySelectorAll('[role="option"]')];
        keydown(node, 'ArrowDown');
        expect(node.getAttribute('aria-activedescendant')).toBe(options[2].id);
        keydown(node, 'ArrowDown');
        expect(node.getAttribute('aria-activedescendant')).toBe(options[0].id);
        keydown(node, 'ArrowUp');
        expect(node.getAttribute('aria-activedescendant')).toBe(options[2].id);
        keydown(node, 'Home');
        expect(node.getAttribute('aria-activedescendant')).toBe(options[0].id);
        keydown(node, 'End');
        expect(node.getAttribute('aria-activedescendant')).toBe(options[2].id);
    });

    test.each(['Enter', ' '])('%s writes active value once, closes, and returns focus', key => {
        const { trigger, list, writes } = setup();
        trigger.click();
        keydown(list(), 'ArrowDown');
        keydown(list(), key);
        expect(writes).toHaveBeenCalledTimes(1);
        expect(writes).toHaveBeenCalledWith('c');
        expect(list()).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });

    test('Escape closes without writing and returns focus', () => {
        const { trigger, list, writes } = setup();
        trigger.click();
        keydown(list(), 'Escape');
        expect(writes).not.toHaveBeenCalled();
        expect(list()).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });

    test('Tab closes and returns focus without preventing default', () => {
        const { trigger, list } = setup();
        trigger.click();
        const event = keydown(list(), 'Tab');
        expect(event.defaultPrevented).toBe(false);
        expect(list()).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });

    test('outside press closes without moving focus', () => {
        const { trigger, list } = setup();
        const outside = document.createElement('button');
        document.body.append(outside);
        trigger.click();
        outside.focus();
        outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(list()).toBeNull();
        expect(document.activeElement).toBe(outside);
    });

    test('opening another dropdown closes the first and destroy closes and unbinds', () => {
        const first = setup();
        const second = setup({ surfaceClass: 'sb-persona-property-popover', optionClass: 'sb-persona-property-option' });
        first.trigger.click();
        second.trigger.click();
        expect(first.list()).toBeNull();
        expect(second.list()).not.toBeNull();
        second.handle.destroy();
        expect(second.list()).toBeNull();
        second.trigger.click();
        expect(second.list()).toBeNull();
    });

    test('pointer movement activates an option and a pointer click writes it', () => {
        const { trigger, list, writes } = setup();
        trigger.click();
        const node = list();
        const options = [...node.querySelectorAll('[role="option"]')];
        options[0].dispatchEvent(new Event('pointermove', { bubbles: true }));
        expect(node.getAttribute('aria-activedescendant')).toBe(options[0].id);
        expect(options.map(option => option.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
        options[2].click();
        expect(writes).toHaveBeenCalledTimes(1);
        expect(writes).toHaveBeenCalledWith('c');
        expect(list()).toBeNull();
    });

    test('an option is labelled when the list opens, so a label follows a language that loaded after the editor was made', () => {
        const { trigger, labels, list } = setup();
        trigger.click();
        expect([...list().querySelectorAll('[role="option"] span')].map(node => node.textContent)).toEqual(['A', 'B', 'C']);
        trigger.click();

        labels.set('b', 'Bé');
        trigger.click();

        expect([...list().querySelectorAll('[role="option"] span')].map(node => node.textContent)).toEqual(['A', 'Bé', 'C']);
    });

    test('outside press closes even when the outside control stops pointerdown propagation', () => {
        const { trigger, list } = setup();
        const outside = document.createElement('button');
        outside.addEventListener('pointerdown', event => event.stopPropagation());
        document.body.append(outside);
        trigger.click();
        outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(list()).toBeNull();
    });

    test('overlay host closing closes the list without restoring focus', () => {
        const { trigger, list } = setup();
        const outside = document.createElement('button');
        document.body.append(outside);
        trigger.click();
        outside.focus();
        list().dispatchEvent(new Event('sb-overlay-host-closing'));
        expect(list()).toBeNull();
        expect(document.activeElement).toBe(outside);
    });

    test('events on a closed list do not invoke onSelect again and empty options stay closed', () => {
        const { trigger, list, writes } = setup();
        trigger.click();
        const closedNode = list();
        keydown(closedNode, 'Enter');
        expect(writes).toHaveBeenCalledTimes(1);
        keydown(closedNode, ' ');
        closedNode.querySelector('[role="option"]').click();
        expect(writes).toHaveBeenCalledTimes(1);

        const empty = setup({ surfaceClass: 'sb-empty-property-popover', options: [] });
        empty.trigger.click();
        expect(empty.list()).toBeNull();
        expect(empty.trigger.getAttribute('aria-expanded')).toBe('false');
    });
});
