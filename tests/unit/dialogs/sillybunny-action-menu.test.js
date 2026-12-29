/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({ translate: value => value }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateIn: jest.fn(), animateOut: (_node, _frames, hide) => hide(), play: jest.fn(), stopMotion: jest.fn(),
    MOTION_FAST: 0, MOTION_POPOVER_CLOSE: 0, MOTION_EASE_OUT_CUBIC: 'linear', SPRING_SHEET: {},
}));
const createSheetController = jest.fn(options => ({
    open() {
        options.sheet.hidden = false;
        options.backdrop.hidden = false;
        options.getInitialFocus()?.focus();
    },
    close({ restoreFocus = true } = {}) {
        options.sheet.hidden = true;
        options.backdrop.hidden = true;
        if (restoreFocus) options.getReturnFocus()?.focus();
        options.onClose();
        // The real controller calls onHidden once the exit motion has ended, which is at once without motion.
        if (exitMotion) {
            pendingExits.push(options.onHidden);
        } else {
            options.onHidden?.();
        }
    },
}));
let exitMotion = false;
const pendingExits = [];
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
    blockUpstreamDrawerClose: jest.fn(), createSheetController,
}));
const { openActionMenu, openPopover, closeActionMenu, isActionMenuOpen, positionPopover, getRevealScrollTop } = await import('../../../public/scripts/sillybunny-action-menu.js');
let mobileMatches = false;
let coarseMatches = false;

beforeEach(() => {
    document.body.replaceChildren();
    mobileMatches = false;
    coarseMatches = false;
    exitMotion = false;
    pendingExits.length = 0;
    window.matchMedia = query => ({
        get matches() { return query.includes('pointer: coarse') ? coarseMatches : mobileMatches; },
        addEventListener: jest.fn(),
    });
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { callback(); return 1; });
});
afterEach(() => {
    closeActionMenu({ animate: false });
    jest.restoreAllMocks();
});

function trigger() {
    const button = document.createElement('button');
    document.body.append(button);
    return button;
}

describe('action menu optional sections', () => {
    test('opens custom content in the anchored shared popover host', () => {
        const button = trigger();
        const content = document.createElement('form');
        const label = document.createElement('strong');
        label.textContent = 'Create';
        const input = document.createElement('input');
        content.append(label, input);
        openPopover({ trigger: button, content, title: 'Create', titleLabel: label, titleInput: input, initialFocus: () => input });

        const popover = document.querySelector('.sb-custom-popover');
        expect(popover.contains(content)).toBe(true);
        expect(popover.getAttribute('role')).toBe('dialog');
        expect(document.activeElement).toBe(input);
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(label.id).toBe('sb-custom-popover-title');
        expect(input.getAttribute('aria-labelledby')).toBe(label.id);
    });

    test('a popover titled by its own field focuses that field on a touch device, in the call that opens it', () => {
        mobileMatches = true;
        const button = trigger();
        const content = document.createElement('form');
        const label = document.createElement('strong');
        const input = document.createElement('input');
        content.append(label, input);
        window.requestAnimationFrame.mockImplementation(() => 1);

        openPopover({ trigger: button, content, title: 'Create', titleLabel: label, titleInput: input, initialFocus: () => input });

        expect(document.querySelector('.sb-action-sheet')).not.toBeNull();
        expect(document.activeElement).toBe(input);
    });

    test('a trigger that is not tracked keeps its own aria-expanded and gets no aria-controls, while a menu and a popover are open and after', () => {
        const heading = trigger();
        heading.setAttribute('aria-expanded', 'true');

        openActionMenu({ trigger: heading, title: 'Folder', trackTrigger: false, sections: [{ items: [{ label: 'Rename', onSelect: () => {} }] }] });
        expect(isActionMenuOpen(heading)).toBe(true);
        expect(heading.getAttribute('aria-expanded')).toBe('true');
        expect(heading.hasAttribute('aria-controls')).toBe(false);
        closeActionMenu({ animate: false, restoreFocus: true });
        expect(heading.getAttribute('aria-expanded')).toBe('true');

        openPopover({ trigger: heading, content: document.createElement('div'), trackTrigger: false });
        expect(heading.getAttribute('aria-expanded')).toBe('true');
        expect(heading.hasAttribute('aria-controls')).toBe(false);
        closeActionMenu({ animate: false });
        expect(heading.getAttribute('aria-expanded')).toBe('true');
    });

    test('a trigger that is tracked, the default, gets aria-expanded and aria-controls while the menu is open and aria-expanded false after', () => {
        const button = trigger();

        openActionMenu({ trigger: button, title: 'Menu', sections: [{ items: [{ label: 'Item', onSelect: () => {} }] }] });
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(button.hasAttribute('aria-controls')).toBe(true);
        closeActionMenu({ animate: false });

        expect(button.getAttribute('aria-expanded')).toBe('false');
        expect(button.hasAttribute('aria-controls')).toBe(false);
    });

    test('the same trigger closes an open custom popover', () => {
        const button = trigger();
        const firstContent = document.createElement('div');
        openPopover({ trigger: button, content: firstContent });
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(button.hasAttribute('aria-controls')).toBe(false);

        const secondContent = document.createElement('div');
        const second = openPopover({ trigger: button, content: secondContent });

        expect(second.isOpen).toBe(false);
        expect(isActionMenuOpen(button)).toBe(false);
        expect(button.getAttribute('aria-expanded')).toBe('false');
        expect(document.querySelector('.sb-custom-popover')).toBeNull();
    });

    test('openPopover replaces an open action menu on the same trigger instead of only toggling it closed', () => {
        const button = trigger();
        openActionMenu({ trigger: button, title: 'Status', sections: [{ items: [{ label: 'Online', onSelect: () => {} }] }] });
        expect(document.querySelector('[role="menu"]')).not.toBeNull();

        const content = document.createElement('div');
        const handle = openPopover({ trigger: button, content, title: 'Switch' });

        expect(handle.isOpen).toBe(true);
        expect(document.querySelector('[role="menu"]')).toBeNull();
        expect(document.querySelector('.sb-custom-popover')?.contains(content)).toBe(true);
        expect(button.getAttribute('aria-expanded')).toBe('true');
        expect(button.hasAttribute('aria-controls')).toBe(false);
    });

    test('mobile openPopover sheet replaces an open action sheet on the same trigger and toggles closed on a second popover call', () => {
        mobileMatches = true;
        const button = trigger();
        openActionMenu({ trigger: button, title: 'Status', sections: [{ items: [{ label: 'Online', onSelect: () => {} }] }] });
        expect(document.querySelector('.sb-action-sheet [role="menu"]')).not.toBeNull();

        const content = document.createElement('div');
        const first = openPopover({ trigger: button, content, title: 'Switch' });
        expect(first.isOpen).toBe(true);
        expect(document.querySelector('.sb-action-sheet')?.contains(content)).toBe(true);

        const second = openPopover({ trigger: button, content: document.createElement('div'), title: 'Switch' });
        expect(second.isOpen).toBe(false);
        expect(first.isOpen).toBe(false);
    });

    test('a press on the trigger leaves the focus in the popover, so that the click closes it where a press moves the focus to the host (Safari)', () => {
        const host = document.createElement('div');
        host.tabIndex = -1;
        const button = document.createElement('button');
        host.append(button);
        document.body.append(host);
        const content = document.createElement('form');
        const input = document.createElement('input');
        const outside = document.createElement('button');
        content.append(input);
        host.append(outside);
        const show = () => openPopover({ trigger: button, content, titleInput: input, initialFocus: () => input });
        show();
        // Safari does not focus a button that is pressed. The press moves the focus to the nearest focusable ancestor, unless mousedown is cancelled.
        const press = (target) => {
            target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
            target.dispatchEvent(down);
            if (!down.defaultPrevented && target !== input) {
                input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: host }));
            }
            return down;
        };

        expect(press(input).defaultPrevented).toBe(false);
        expect(isActionMenuOpen(button)).toBe(true);
        press(button);
        expect(isActionMenuOpen(button)).toBe(true);
        show();

        expect(isActionMenuOpen(button)).toBe(false);
        expect(button.getAttribute('aria-expanded')).toBe('false');

        show();
        expect(press(outside).defaultPrevented).toBe(false);
        expect(isActionMenuOpen(button)).toBe(false);
    });

    test('Tab stops once at a radio group, at its chosen radio, and passes a control that cannot take the focus', () => {
        const content = document.createElement('div');
        content.innerHTML = '<input type="radio" name="view" id="one"><input type="radio" name="view" id="two" checked><input id="field"><button type="button" id="clear">Clear</button><button type="button" id="last">Last</button>';
        // A stylesheet hides the clear button of an empty search field, which jsdom does not know.
        content.querySelector('#clear').focus = () => {};
        const button = document.createElement('button');
        document.body.replaceChildren(button);
        openPopover({ trigger: button, content, title: 'Switcher', initialFocus: () => content.querySelector('#field') });
        content.querySelector('#field').focus();
        const press = shiftKey => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }));
        const visited = [false, false, false, true, true].map(shiftKey => { press(shiftKey); return document.activeElement.id; });
        expect(visited).toEqual(['last', 'two', 'field', 'two', 'last']);
    });

    test('custom popovers cycle Tab and Shift+Tab through enabled controls', () => {
        const button = trigger();
        const content = document.createElement('div');
        const input = document.createElement('input');
        const create = document.createElement('button');
        create.textContent = 'Create';
        content.append(input, create);
        openPopover({ trigger: button, content, initialFocus: () => input });

        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(create);
        create.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(input);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(create);
    });

    test('popover sheets focus the surface, expose the shared grab handle, and allow a handle swipe', () => {
        mobileMatches = true;
        const button = trigger();
        const content = document.createElement('form');
        const input = document.createElement('input');
        content.append(input);
        openPopover({ trigger: button, content, title: 'Create' });

        const sheet = document.querySelector('.sb-action-sheet');
        const title = sheet.querySelector('.sb-action-sheet-title');
        const handle = sheet.querySelector('.sb-dialog__handle');
        expect(sheet).not.toBeNull();
        expect(document.activeElement).toBe(sheet);
        expect(document.activeElement).not.toBe(title);
        expect(handle).not.toBeNull();
        const down = new Event('pointerdown', { bubbles: true });
        const up = new Event('pointerup', { bubbles: true });
        for (const [event, clientY] of [[down, 0], [up, 120]]) {
            Object.defineProperties(event, { pointerId: { value: 1 }, clientY: { value: clientY }, button: { value: 0 } });
        }
        handle.dispatchEvent(down);
        handle.dispatchEvent(up);
        expect(sheet.hidden).toBe(true);
        expect(document.activeElement).toBe(button);
    });

    test('can keep a nested action menu as a popover on mobile', () => {
        mobileMatches = true;
        openActionMenu({
            trigger: trigger(),
            forcePopover: true,
            sections: [{ items: [{ label: 'Delete', onSelect() {} }] }],
        });

        expect(document.querySelector('.sb-action-popover')).not.toBeNull();
        expect(document.querySelector('.sb-action-sheet')).toBeNull();
    });

    test('radio and checkbox items render state indicators instead of caller icons', () => {
        openActionMenu({
            trigger: trigger(),
            sections: [{ items: [
                { label: 'Selected sort', icon: 'fa-solid fa-check', kind: 'radio', checked: true, onSelect() {} },
                { label: 'Other sort', icon: 'fa-solid fa-check', kind: 'radio', checked: false, onSelect() {} },
                { label: 'Favorite', icon: 'fa-solid fa-star', kind: 'check', checked: true, onSelect() {} },
                { label: 'Not favorite', icon: 'fa-solid fa-star', kind: 'check', checked: false, onSelect() {} },
            ] }],
        });

        const menu = document.querySelector('[role="menu"]');
        const radioItems = [...menu.querySelectorAll('[role="menuitemradio"]')];
        const checkboxItems = [...menu.querySelectorAll('[role="menuitemcheckbox"]')];
        expect(radioItems.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false']);
        expect(checkboxItems.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false']);
        expect(radioItems.map(item => item.querySelector('.sb-action-menu-indicator').dataset.kind)).toEqual(['radio', 'radio']);
        expect(radioItems[0].querySelector('.sb-action-menu-indicator-dot')).not.toBeNull();
        expect(radioItems[1].querySelector('.sb-action-menu-indicator-dot')).toBeNull();
        expect(checkboxItems[0].querySelector('.sb-action-menu-indicator-check')).not.toBeNull();
        expect(checkboxItems[1].querySelector('.sb-action-menu-indicator-check')).toBeNull();
        expect(radioItems[0].querySelector('.sb-action-menu-indicator')).not.toBeNull();
        expect(menu.querySelectorAll('.sb-action-menu-item > .fa-check, .sb-action-menu-item > .fa-star')).toHaveLength(0);
    });

    test('titles label groups without becoming keyboard stops and radio items expose checked state', () => {
        openActionMenu({
            trigger: trigger(), title: 'Entries', keyboard: true,
            sections: [
                { title: 'Show', items: [{ label: 'All', checked: true, onSelect() {} }, { label: 'Active', checked: false, onSelect() {} }] },
                { title: 'Sort by', items: [{ label: 'Title', onSelect() {} }] },
                { title: 'Empty', items: [] },
            ],
        });
        const menu = document.querySelector('[role="menu"]');
        const headings = [...menu.querySelectorAll('.sb-action-menu-section-title')];
        expect(headings.map(node => node.textContent)).toEqual(['Show', 'Sort by']);
        // A heading role inside a group fails aria-required-children on the menu.
        expect(headings.every(node => node.getAttribute('role') === 'presentation')).toBe(true);
        expect(menu.querySelectorAll('[role="heading"]')).toHaveLength(0);
        expect(headings.every(node => node.tabIndex === -1)).toBe(true);
        expect(menu.querySelector('[role="group"]').getAttribute('aria-labelledby')).toBe(headings[0].id);
        expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(1);
        const radios = menu.querySelectorAll('[role="menuitemradio"]');
        expect([...radios].map(node => node.getAttribute('aria-checked'))).toEqual(['true', 'false']);
        expect(document.activeElement).toBe(radios[0]);
        radios[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(document.activeElement).toBe(radios[1]);
        radios[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(document.activeElement.textContent).toContain('Title');
    });

    test('untitled sections retain direct items and the same trigger toggles closed after pointerdown', () => {
        const button = trigger();
        const options = { trigger: button, sections: [{ items: [{ label: 'Edit', onSelect() {} }] }] };
        openActionMenu(options);
        expect(document.querySelector('[role="menu"]').firstElementChild.getAttribute('role')).toBe('menuitem');
        button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(isActionMenuOpen(button)).toBe(true);
        openActionMenu(options);
        expect(isActionMenuOpen()).toBe(false);
        expect(button.getAttribute('aria-expanded')).toBe('false');
    });

    test('disabled items expose their state, reject activation and are skipped by arrow navigation', () => {
        const disabledAction = jest.fn();
        const button = trigger();
        openActionMenu({
            trigger: button, keyboard: true,
            sections: [{ items: [
                { label: 'Settings', onSelect() {} },
                { label: 'Rename', disabled: true, onSelect: disabledAction },
                { label: 'Import', onSelect() {} },
            ] }],
        });
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        expect(items[1].getAttribute('aria-disabled')).toBe('true');
        items[1].click();
        expect(disabledAction).not.toHaveBeenCalled();
        expect(isActionMenuOpen(button)).toBe(true);
        items[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(document.activeElement).toBe(items[2]);
    });

    test('writes an item\'s data entries to its dataset and leaves other items alone', () => {
        openActionMenu({
            trigger: trigger(), keyboard: true,
            sections: [{ items: [
                { label: 'Marked', data: { sbStub: 'true' }, onSelect() {} },
                { label: 'Plain', onSelect() {} },
            ] }],
        });
        const [marked, plain] = [...document.querySelectorAll('[role="menuitem"]')];
        expect(marked.dataset.sbStub).toBe('true');
        expect('sbStub' in plain.dataset).toBe(false);
    });

    test.each([['ltr', '300px'], ['rtl', '780px']])('explicit inline-start placement supports %s triggers in the trailing half', (direction, expectedLeft) => {
        const button = trigger();
        button.style.direction = direction;
        jest.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 300, right: 1000, top: 100, bottom: 140 });
        const surface = document.createElement('div');
        Object.defineProperty(surface, 'offsetWidth', { value: 220 });
        Object.defineProperty(surface, 'scrollHeight', { value: 120 });
        positionPopover(surface, button, null, null, 'start');
        expect(surface.style.left).toBe(expectedLeft);
    });
});

describe('a closed bottom sheet leaves nothing behind', () => {
    const itemSections = [{ items: [{ label: 'One', onSelect() {} }, { label: 'Two', onSelect() {} }] }];

    test('removes the sheet, its backdrop and its menu once the sheet has hidden', () => {
        mobileMatches = true;
        const button = trigger();
        openActionMenu({ trigger: button, sections: itemSections });
        expect(document.querySelectorAll('.sb-action-sheet, .sb-action-sheet-backdrop, #sb-action-menu')).toHaveLength(3);

        closeActionMenu({ restoreFocus: true });

        expect(document.querySelectorAll('.sb-action-sheet, .sb-action-sheet-backdrop, #sb-action-menu')).toHaveLength(0);
        expect(button.hasAttribute('aria-controls')).toBe(false);
    });

    test('closing by choosing an item removes it too, and the next menu opens in a fresh sheet', () => {
        mobileMatches = true;
        const onSelect = jest.fn();
        openActionMenu({ trigger: trigger(), sections: [{ items: [{ label: 'Pick', onSelect }] }] });
        const first = document.querySelector('.sb-action-sheet');
        document.querySelector('[role="menuitem"]').click();
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(document.querySelector('.sb-action-sheet')).toBeNull();

        openActionMenu({ trigger: trigger(), sections: itemSections });

        expect(document.querySelectorAll('.sb-action-sheet')).toHaveLength(1);
        expect(document.querySelector('.sb-action-sheet')).not.toBe(first);
        expect(document.querySelectorAll('#sb-action-menu')).toHaveLength(1);
        expect(document.querySelector('.sb-action-sheet').hidden).toBe(false);
    });

    test('the sheet does not carry a caller marker over to the next menu', () => {
        mobileMatches = true;
        openActionMenu({ trigger: trigger(), sections: itemSections });
        document.querySelector('.sb-action-sheet').dataset.sbPromptMenu = 'true';
        closeActionMenu();

        openActionMenu({ trigger: trigger(), sections: itemSections });

        expect(document.querySelector('.sb-action-sheet').dataset.sbPromptMenu).toBeUndefined();
    });

    test('opening a different menu while a sheet is open replaces the sheet', () => {
        mobileMatches = true;
        openActionMenu({ trigger: trigger(), sections: itemSections });
        openActionMenu({ trigger: trigger(), sections: itemSections });

        expect(document.querySelectorAll('.sb-action-sheet')).toHaveLength(1);
        expect(document.querySelectorAll('.sb-action-sheet-backdrop')).toHaveLength(1);
        expect(document.querySelectorAll('#sb-action-menu')).toHaveLength(1);
    });

    test('a popover opened after a sheet is the only menu with the id its trigger controls', () => {
        mobileMatches = true;
        openActionMenu({ trigger: trigger(), sections: itemSections });
        closeActionMenu();

        mobileMatches = false;
        const button = trigger();
        openActionMenu({ trigger: button, sections: itemSections });

        expect(document.querySelectorAll('#sb-action-menu')).toHaveLength(1);
        expect(document.getElementById(button.getAttribute('aria-controls')).closest('.sb-action-popover')).not.toBeNull();
    });

    test('a sheet that is still leaving does not share its ids with the menu that opens next', () => {
        mobileMatches = true;
        exitMotion = true;
        openActionMenu({ trigger: trigger(), sections: itemSections });
        const leaving = document.querySelector('.sb-action-sheet');
        closeActionMenu();
        expect(document.querySelector('.sb-action-sheet')).toBe(leaving);

        openActionMenu({ trigger: trigger(), sections: itemSections });

        expect(document.querySelectorAll('.sb-action-sheet')).toHaveLength(2);
        expect(document.querySelectorAll('#sb-action-menu')).toHaveLength(1);
        expect(document.querySelectorAll('#sb-action-sheet-title')).toHaveLength(1);
        expect(document.querySelector('#sb-action-menu').closest('.sb-action-sheet')).not.toBe(leaving);
        expect(leaving.hasAttribute('aria-labelledby')).toBe(false);
        for (const hidden of pendingExits.splice(0)) hidden();
        expect(document.querySelectorAll('.sb-action-sheet')).toHaveLength(1);
    });

    test('a custom popover sheet releases the caller content when it closes', () => {
        mobileMatches = true;
        const content = document.createElement('form');
        openPopover({ trigger: trigger(), content, title: 'Create' });
        expect(content.isConnected).toBe(true);

        closeActionMenu();

        expect(document.querySelector('.sb-action-sheet')).toBeNull();
        expect(content.isConnected).toBe(false);
    });
});

describe('openPopover initialFocus', () => {
    test('defers initialFocus until the frame on a fine pointer and calls it once', () => {
        const frames = [];
        window.requestAnimationFrame.mockImplementation(callback => { frames.push(callback); return frames.length; });
        const content = document.createElement('form');
        const input = document.createElement('input');
        content.append(input);
        const initialFocus = jest.fn(() => input);

        openPopover({ trigger: trigger(), content, title: 'Create', initialFocus });

        expect(initialFocus).not.toHaveBeenCalled();
        for (const runFrame of frames.splice(0)) runFrame();
        expect(initialFocus).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(input);
    });

    test.each([
        ['popover', false],
        ['sheet', true],
    ])('calls initialFocus once on a coarse pointer in %s layout even when it returns undefined', (_label, isMobile) => {
        const frames = [];
        window.requestAnimationFrame.mockImplementation(callback => { frames.push(callback); return frames.length; });
        mobileMatches = isMobile;
        coarseMatches = true;
        const content = document.createElement('form');
        const first = document.createElement('input');
        const second = document.createElement('input');
        content.append(first, second);
        const initialFocus = jest.fn(() => undefined);

        openPopover({ trigger: trigger(), content, title: 'Create', initialFocus });
        for (const runFrame of frames.splice(0)) runFrame();

        const surface = document.querySelector(isMobile ? '.sb-action-sheet' : '.sb-custom-popover');
        expect(surface).not.toBeNull();
        expect(document.activeElement).toBe(surface);
        expect(initialFocus).toHaveBeenCalledTimes(1);
    });

    test('leaves focus inside the popover alone when its frame runs', () => {
        const frames = [];
        window.requestAnimationFrame.mockImplementation(callback => { frames.push(callback); return frames.length; });
        const content = document.createElement('form');
        const first = document.createElement('input');
        const second = document.createElement('button');
        second.type = 'button';
        content.append(first, second);

        openPopover({ trigger: trigger(), content, title: 'Create', initialFocus: () => first });
        second.focus();
        expect(document.activeElement).toBe(second);

        for (const runFrame of frames.splice(0)) runFrame();
        expect(document.activeElement).toBe(second);
    });

    test.each([false, true])('openActionMenu leaves focus inside the popover alone when its frame runs (keyboard: %s)', (keyboard) => {
        const frames = [];
        window.requestAnimationFrame.mockImplementation(callback => { frames.push(callback); return frames.length; });

        openActionMenu({
            trigger: trigger(),
            title: 'Actions',
            keyboard,
            sections: [{ items: [{ label: 'First', onSelect() {} }, { label: 'Second', onSelect() {} }] }],
        });
        const items = [...document.querySelectorAll('.sb-action-popover [role="menuitem"]')];
        items[1].focus();
        expect(document.activeElement).toBe(items[1]);

        for (const runFrame of frames.splice(0)) runFrame();
        expect(document.activeElement).toBe(items[1]);
    });

    test('openActionMenu falls back to the popover on keyboard open when every item is disabled', () => {
        openActionMenu({
            trigger: trigger(),
            title: 'Actions',
            keyboard: true,
            sections: [{ items: [{ label: 'Disabled', disabled: true, onSelect() {} }] }],
        });

        expect(document.activeElement).toBe(document.querySelector('.sb-action-popover'));
    });
});

describe('popover placement inside its bounds', () => {
    function place({ anchor, bounds, scrollHeight = 335 }) {
        const button = trigger();
        jest.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 700, right: 740, ...anchor });
        const surface = document.createElement('div');
        Object.defineProperty(surface, 'offsetWidth', { value: 220 });
        Object.defineProperty(surface, 'scrollHeight', { value: scrollHeight });
        const boundsElement = { getBoundingClientRect: () => ({ left: 0, right: 800, width: 800, ...bounds }) };
        positionPopover(surface, button, null, boundsElement);
        const top = Number.parseInt(surface.style.top, 10);
        return { top, bottom: top + Number.parseInt(surface.style.maxBlockSize, 10), maxBlockSize: Number.parseInt(surface.style.maxBlockSize, 10) };
    }

    test('opens below the trigger and caps its height to the room that is left', () => {
        const placed = place({ anchor: { top: 20, bottom: 60 }, bounds: { top: 0, bottom: 300 } });

        expect(placed.top).toBe(66);
        expect(placed.maxBlockSize).toBe(226);
        expect(placed.bottom).toBeLessThanOrEqual(292);
    });

    test('flips above the trigger when that side has more room', () => {
        const placed = place({ anchor: { top: 340, bottom: 380 }, bounds: { top: 0, bottom: 390 } });

        expect(placed.bottom).toBeLessThanOrEqual(340);
        expect(placed.top).toBeGreaterThanOrEqual(8);
    });

    test('stays inside bounds that are shorter than the minimum height on both sides of the trigger', () => {
        const placed = place({ anchor: { top: 70, bottom: 110 }, bounds: { top: 0, bottom: 200 } });

        expect(placed.top).toBeGreaterThanOrEqual(8);
        expect(placed.bottom).toBeLessThanOrEqual(192);
    });

    test('stays inside bounds that do not start at the top of the window', () => {
        const placed = place({ anchor: { top: 260, bottom: 300 }, bounds: { top: 200, bottom: 330 } });

        expect(placed.top).toBeGreaterThanOrEqual(208);
        expect(placed.bottom).toBeLessThanOrEqual(322);
    });
});

describe('revealing a focused row in a scrolling menu', () => {
    const view = { scrollTop: 100, viewTop: 50, viewBottom: 300 };

    test.each([
        ['leaves a row that is fully visible where it is', { itemTop: 120, itemBottom: 152 }, 100],
        ['scrolls up by the part of the row that is above the view', { itemTop: 20, itemBottom: 52 }, 70],
        ['scrolls down by the part of the row that is below the view', { itemTop: 290, itemBottom: 322 }, 122],
    ])('%s', (_name, item, expected) => {
        expect(getRevealScrollTop({ ...view, ...item })).toBe(expected);
    });
});

describe('popover placement inside the visual viewport', () => {
    const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    afterEach(() => {
        if (originalVisualViewport) Object.defineProperty(window, 'visualViewport', originalVisualViewport);
        else delete window.visualViewport;
    });

    function placeIn(viewport, { anchor, bounds = null, scrollHeight = 335 }) {
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
        const button = trigger();
        jest.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 700, right: 740, ...anchor });
        const surface = document.createElement('div');
        Object.defineProperty(surface, 'offsetWidth', { value: 220 });
        Object.defineProperty(surface, 'scrollHeight', { value: scrollHeight });
        const boundsElement = bounds && { getBoundingClientRect: () => ({ left: 0, right: 800, width: 800, ...bounds }) };
        positionPopover(surface, button, null, boundsElement);
        const top = Number.parseInt(surface.style.top, 10);
        const height = Math.min(scrollHeight, Number.parseInt(surface.style.maxBlockSize, 10));
        return { top, left: Number.parseInt(surface.style.left, 10), height, bottom: top + height };
    }

    test('caps the menu to a visual viewport that is shorter than the window, with no bounds element', () => {
        const placed = placeIn({ width: 1024, height: 200, offsetLeft: 0, offsetTop: 0 }, { anchor: { top: 20, bottom: 60 } });

        expect(placed.bottom).toBeLessThanOrEqual(192);
    });

    test('caps the menu to the part of tall bounds that the visual viewport shows', () => {
        const placed = placeIn({ width: 1024, height: 200, offsetLeft: 0, offsetTop: 0 }, { anchor: { top: 20, bottom: 60 }, bounds: { top: -400, bottom: 1700 } });

        expect(placed.top).toBeGreaterThanOrEqual(8);
        expect(placed.bottom).toBeLessThanOrEqual(192);
    });

    test('keeps the menu below the top of a visual viewport that is scrolled down inside the window', () => {
        const placed = placeIn({ width: 1024, height: 300, offsetLeft: 0, offsetTop: 100 }, { anchor: { top: 120, bottom: 160 } });

        expect(placed.top).toBeGreaterThanOrEqual(108);
        expect(placed.bottom).toBeLessThanOrEqual(392);
    });

    test('places the menu in a zoomed and panned visual viewport whose size WebKit reports as the window size', () => {
        const original = { width: window.innerWidth, height: window.innerHeight };
        const reportWindowSize = (width, height) => {
            Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
            Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
        };
        try {
            reportWindowSize(422, 300);
            const placed = placeIn({ width: 422, height: 300, offsetLeft: 422, offsetTop: 200 }, { anchor: { top: 220, bottom: 260, left: 450, right: 490 } });

            expect(placed.left).toBeGreaterThanOrEqual(430);
            expect(placed.left + 220).toBeLessThanOrEqual(836);
            expect(placed.top).toBeGreaterThanOrEqual(208);
            expect(placed.bottom).toBeLessThanOrEqual(492);
            expect(placed.height).toBeGreaterThan(0);
        } finally {
            reportWindowSize(original.width, original.height);
        }
    });

    test('uses the window when the browser has no visual viewport', () => {
        const placed = placeIn(undefined, { anchor: { top: 20, bottom: 60 } });

        expect(placed.top).toBe(66);
        expect(placed.bottom).toBe(401);
    });
});

describe('popover inline alignment', () => {
    function placeAt(direction, alignment, anchor = { left: 300, right: 340 }) {
        const button = trigger();
        button.style.direction = direction;
        jest.spyOn(button, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 140, ...anchor });
        const surface = document.createElement('div');
        Object.defineProperty(surface, 'offsetWidth', { value: 220 });
        Object.defineProperty(surface, 'scrollHeight', { value: 120 });
        positionPopover(surface, button, null, null, alignment);
        return Number.parseInt(surface.style.left, 10);
    }

    test.each([['ltr', 120], ['rtl', 300]])('aligns the inline end of the menu with the inline end of a %s trigger', (direction, expectedLeft) => {
        expect(placeAt(direction, 'end')).toBe(expectedLeft);
    });

    test('still keeps an end-aligned menu inside the bounds of the window', () => {
        expect(placeAt('ltr', 'end', { left: 10, right: 50 })).toBe(8);
    });

    test('an action menu keeps its alignment when the page scrolls under it', () => {
        const button = trigger();
        const rect = jest.spyOn(button, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 140, left: 700, right: 740 });
        jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(220);
        openActionMenu({ trigger: button, alignment: 'end', sections: [{ items: [{ label: 'One', onSelect() {} }] }] });
        const popover = document.querySelector('.sb-action-popover');
        const placedAtOpen = popover.style.left;

        // A trigger in the start half would align to its start edge on its own, so only the stored alignment gives 20px.
        rect.mockReturnValue({ top: 100, bottom: 140, left: 200, right: 240 });
        document.dispatchEvent(new Event('scroll'));

        expect(placedAtOpen).toBe('520px');
        expect(popover.style.left).toBe('20px');
    });
});

describe('an open popover follows the visual viewport', () => {
    const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    let visual;
    let frames;
    let rect;

    beforeEach(() => {
        visual = Object.assign(new EventTarget(), { width: 1024, height: 768, offsetLeft: 0, offsetTop: 0 });
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: visual });
        frames = [];
        jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
        jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames[id - 1] = null; });
        jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(220);
    });
    afterEach(() => {
        if (originalVisualViewport) Object.defineProperty(window, 'visualViewport', originalVisualViewport);
        else delete window.visualViewport;
    });

    function openAt(options = {}) {
        const button = trigger();
        rect = jest.spyOn(button, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 140, left: 700, right: 740 });
        openActionMenu({ trigger: button, sections: [{ items: [{ label: 'One', onSelect() {} }] }], ...options });
        flushFrames();
        rect.mockClear();
        return button;
    }
    function flushFrames() {
        const due = frames.splice(0);
        for (const callback of due) callback?.();
    }

    test('moves once per frame however many resize and scroll events arrive', () => {
        openAt({ alignment: 'end' });
        const popover = document.querySelector('.sb-action-popover');
        expect(popover.style.left).toBe('520px');

        visual.height = 200;
        visual.dispatchEvent(new Event('resize'));
        visual.dispatchEvent(new Event('scroll'));
        visual.dispatchEvent(new Event('resize'));

        expect(rect).not.toHaveBeenCalled();
        flushFrames();
        expect(rect).toHaveBeenCalledTimes(1);
        expect(Number.parseInt(popover.style.maxBlockSize, 10)).toBeLessThanOrEqual(200);
        expect(popover.style.left).toBe('520px');

        visual.dispatchEvent(new Event('scroll'));
        flushFrames();
        expect(rect).toHaveBeenCalledTimes(2);
    });

    test('follows the Android host keyboard, which never resizes the visual viewport, and stays inside the visible part', async () => {
        const { HOST_KEYBOARD_INSET_EVENT, resetDefaultViewportCoordinator, setHostKeyboardInset } = await import('../../../public/scripts/viewport-coordinator.js');
        try {
            openAt({ alignment: 'end' });
            const popover = document.querySelector('.sb-action-popover');
            expect(Number.parseInt(popover.style.maxBlockSize, 10)).toBeGreaterThan(300);

            setHostKeyboardInset(560, { doc: null });
            window.dispatchEvent(new CustomEvent(HOST_KEYBOARD_INSET_EVENT, { detail: { insetPx: 560 } }));
            window.dispatchEvent(new CustomEvent(HOST_KEYBOARD_INSET_EVENT, { detail: { insetPx: 560 } }));
            expect(rect).not.toHaveBeenCalled();
            flushFrames();

            expect(rect).toHaveBeenCalledTimes(1);
            expect(Number.parseInt(popover.style.maxBlockSize, 10)).toBeLessThanOrEqual(768 - 560);

            closeActionMenu({ animate: false });
            flushFrames();
            window.dispatchEvent(new CustomEvent(HOST_KEYBOARD_INSET_EVENT, { detail: { insetPx: 0 } }));
            flushFrames();
            expect(rect).toHaveBeenCalledTimes(1);
        } finally {
            resetDefaultViewportCoordinator();
        }
    });

    test('stops following when the menu closes, whichever way it closes', () => {
        const button = openAt();
        visual.dispatchEvent(new Event('resize'));
        closeActionMenu({ animate: false });
        flushFrames();
        expect(rect).not.toHaveBeenCalled();

        openActionMenu({ trigger: button, sections: [{ items: [{ label: 'One', onSelect() {} }] }] });
        flushFrames();
        rect.mockClear();
        openActionMenu({ trigger: trigger(), sections: [{ items: [{ label: 'Two', onSelect() {} }] }] });
        closeActionMenu({ animate: false });
        flushFrames();
        visual.dispatchEvent(new Event('resize'));
        flushFrames();

        expect(rect).not.toHaveBeenCalled();
    });

    test('a custom popover follows too, and a sheet does not listen', () => {
        const custom = trigger();
        const customRect = jest.spyOn(custom, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 140, left: 700, right: 740 });
        openPopover({ trigger: custom, content: document.createElement('form') });
        flushFrames();
        customRect.mockClear();
        visual.dispatchEvent(new Event('resize'));
        flushFrames();
        expect(customRect).toHaveBeenCalledTimes(1);
        closeActionMenu({ animate: false });

        mobileMatches = true;
        const sheetTrigger = trigger();
        const sheetRect = jest.spyOn(sheetTrigger, 'getBoundingClientRect');
        openActionMenu({ trigger: sheetTrigger, sections: [{ items: [{ label: 'One', onSelect() {} }] }] });
        visual.dispatchEvent(new Event('resize'));
        flushFrames();
        expect(sheetRect).not.toHaveBeenCalled();
    });

    test('a pending move is dropped when the menu closes first', () => {
        openAt();
        visual.dispatchEvent(new Event('resize'));
        closeActionMenu({ animate: false });
        flushFrames();

        expect(rect).not.toHaveBeenCalled();
    });
});

describe('a menu that is open while the focus is elsewhere', () => {
    const key = (target, name) => {
        const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event;
    };

    test('Escape closes it and gives the focus back to its trigger', () => {
        const button = trigger();
        const outside = document.createElement('textarea');
        document.body.append(outside);
        openActionMenu({ trigger: button, sections: [{ items: [{ label: 'One', onSelect() {} }] }] });
        expect(isActionMenuOpen(button)).toBe(true);

        const event = key(outside, 'Escape');

        expect(isActionMenuOpen()).toBe(false);
        expect(document.activeElement).toBe(button);
        expect(event.defaultPrevented).toBe(true);
    });

    test('Escape inside the menu is left to the menu, which closes itself once', () => {
        const button = trigger();
        openActionMenu({ trigger: button, keyboard: true, sections: [{ items: [{ label: 'One', onSelect() {} }] }] });

        key(document.activeElement, 'Escape');

        expect(isActionMenuOpen()).toBe(false);
        expect(document.activeElement).toBe(button);
    });

    test('a picker that opened from inside it is a child layer: its focus, presses, scrolls and Escape leave the menu open, and it goes with the menu', () => {
        const button = trigger();
        const content = document.createElement('div');
        const inner = document.createElement('button');
        content.append(inner);
        openPopover({ trigger: button, content });
        const popover = document.querySelector('.sb-action-popover');
        popover.id = 'sb-menu-layer-test';
        const layer = document.createElement('div');
        layer.dataset.sbParentLayer = 'sb-menu-layer-test';
        const search = document.createElement('input');
        layer.append(search);
        document.body.append(layer);
        const closed = jest.fn();
        document.addEventListener('sb-menu-layer-closed', closed);

        search.focus();
        popover.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: search }));
        search.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        search.dispatchEvent(new Event('wheel', { bubbles: true }));
        key(search, 'Escape');
        expect(isActionMenuOpen(button)).toBe(true);
        expect(closed).not.toHaveBeenCalled();

        const stranger = document.createElement('div');
        document.body.append(stranger);
        stranger.dispatchEvent(new Event('pointerdown', { bubbles: true }));

        expect(isActionMenuOpen()).toBe(false);
        expect(closed).toHaveBeenCalledTimes(1);
        expect(closed.mock.calls[0][0].detail).toBe('sb-menu-layer-test');
        document.removeEventListener('sb-menu-layer-closed', closed);
    });

    test('ignores a detached trigger so async menu callers cannot open an orphaned popover', () => {
        const detached = document.createElement('button');

        openActionMenu({ trigger: detached, title: 'Orphan', sections: [{ items: [{ label: 'One', onSelect() {} }] }] });

        expect(isActionMenuOpen()).toBe(false);
        expect(document.querySelector('.sb-action-popover')).toBeNull();
    });
});

describe('the arrow keys of a popover that opts in with arrowKeys', () => {
    function press(target, key, init = {}) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        target.dispatchEvent(event);
        return event;
    }

    function openControls({ arrowKeys = true } = {}) {
        // jsdom lays nothing out, so every element counts as rendered.
        jest.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}]);
        const content = document.createElement('div');
        const [one, two, three] = ['One', 'Two', 'Three'].map(text => Object.assign(document.createElement('button'), { type: 'button', textContent: text }));
        const link = Object.assign(document.createElement('a'), { href: 'https://example.invalid/', textContent: 'Link' });
        content.append(one, link, two, three);
        openPopover({ trigger: trigger(), content, title: 'Controls', arrowKeys, initialFocus: () => one });
        return { one, link, two, three };
    }

    test('Down, Up, Home and End move between the controls, a link among them, and wrap', () => {
        const { one, link, two, three } = openControls();

        expect(document.activeElement).toBe(one);
        expect(press(one, 'ArrowDown').defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(link);
        press(link, 'ArrowDown');
        expect(document.activeElement).toBe(two);
        press(two, 'End');
        expect(document.activeElement).toBe(three);
        press(three, 'ArrowDown');
        expect(document.activeElement).toBe(one);
        press(one, 'ArrowUp');
        expect(document.activeElement).toBe(three);
        press(three, 'Home');
        expect(document.activeElement).toBe(one);
    });

    test('Tab walks the same controls, so a link is not skipped', () => {
        const { one, link } = openControls();

        expect(press(one, 'Tab').defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(link);
    });

    test('a key of a text composition does nothing', () => {
        const { one } = openControls();

        expect(press(one, 'ArrowDown', { isComposing: true }).defaultPrevented).toBe(false);
        expect(press(one, 'ArrowDown', { keyCode: 229 }).defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(one);
    });

    test('a popover that does not opt in leaves the keys alone', () => {
        const { one } = openControls({ arrowKeys: false });

        expect(press(one, 'ArrowDown').defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(one);
    });
});

describe('mobile sheet section headings', () => {
    test('hides a single section heading that repeats the sheet title and clears aria-labelledby', () => {
        mobileMatches = true;
        openActionMenu({
            trigger: trigger(),
            title: 'Rows Shown',
            sections: [{ title: 'Rows Shown', items: [{ label: '25', kind: 'radio', checked: true, onSelect() {} }] }],
        });

        const heading = document.querySelector('.sb-action-menu-section-title');
        expect(heading.hidden).toBe(true);
        expect(heading.parentElement.hasAttribute('aria-labelledby')).toBe(false);
    });

    test('keeps section headings and aria-labelledby in a multi-section sheet', () => {
        mobileMatches = true;
        openActionMenu({
            trigger: trigger(),
            title: 'View Options',
            sections: [
                { title: 'View Options', items: [{ label: 'List', kind: 'radio', checked: true, onSelect() {} }] },
                { title: 'Sort', items: [{ label: 'A-Z', kind: 'radio', checked: true, onSelect() {} }] },
            ],
        });

        const headings = [...document.querySelectorAll('.sb-action-menu-section-title')];
        expect(headings.map(heading => heading.hidden)).toEqual([false, false]);
        expect(headings.every(heading => heading.parentElement.getAttribute('aria-labelledby') === heading.id)).toBe(true);
    });
});
