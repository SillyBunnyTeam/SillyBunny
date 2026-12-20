/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));

await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateIn: jest.fn(),
    animateOut: jest.fn((_element, _frames, hide) => hide()),
    play: jest.fn(),
    stopMotion: jest.fn(),
    prefersReducedMotion: () => true,
    MOTION_SLOW: 300,
}));

const { createSelectionMode } = await import('../../../public/scripts/sillybunny-editor/selection-mode.js');
const { bindListFocus } = await import('../../../public/scripts/sillybunny-editor/list-focus.js');
const { createListSearch } = await import('../../../public/scripts/sillybunny-editor/list-search.js');
let cleanups;

beforeEach(() => {
    jest.clearAllMocks();
    document.body.replaceChildren();
    cleanups = [];
});

afterEach(() => {
    for (const cleanup of cleanups.reverse()) cleanup();
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

function createRow(key) {
    const row = document.createElement('div');
    row.tabIndex = 0;
    row.dataset.sbListKey = key;
    const label = document.createElement('span');
    label.textContent = `Row ${key}`;
    row.append(label);
    return row;
}

function makeSelection(options = {}) {
    const root = document.createElement('section');
    const header = document.createElement('header');
    const list = document.createElement('div');
    list.tabIndex = 0;
    const rows = ['a', 'b', 'c'].map(createRow);
    list.append(...rows);
    const actionBar = document.createElement('div');
    root.append(header, list, actionBar);
    document.body.append(root);
    const onActivate = jest.fn();
    const onChange = jest.fn();
    const onExit = jest.fn();
    const selection = createSelectionMode({
        root,
        list,
        header,
        actionBar,
        actions: [{ id: 'remove', label: 'Remove', icon: 'fa-solid fa-trash', danger: true, onActivate }],
        onChange,
        onExit,
        ...options,
    });
    cleanups.push(() => selection.destroy());
    return { selection, root, list, header, actionBar, rows, onActivate, onChange, onExit };
}

function keydown(target, key, options = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
}

function pointer(target, type, options = {}) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    for (const [property, value] of Object.entries({ pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10, ...options })) {
        Object.defineProperty(event, property, { value });
    }
    target.dispatchEvent(event);
    return event;
}

describe('selection mode', () => {
    test('header slots hide and restore header controls and search state, then return focus', () => {
        const dialogHeader = document.createElement('header');
        const start = document.createElement('div');
        const end = document.createElement('div');
        const titleNode = document.createElement('h2');
        titleNode.textContent = 'Chats';
        const searchToggle = document.createElement('button');
        const menuButton = document.createElement('button');
        const closeButton = document.createElement('button');
        start.append(searchToggle);
        end.append(menuButton, closeButton);
        dialogHeader.append(start, titleNode, end);
        document.body.append(dialogHeader);
        const search = { query: 'term', suspend: jest.fn(), resume: jest.fn(), setQuery: jest.fn() };
        const { selection, list } = makeSelection({ headerSlots: { header: dialogHeader, headerStart: start, headerEnd: end, titleNode, search, menuButton, closeButton } });
        const originalFocus = document.createElement('button');
        document.body.append(originalFocus);
        originalFocus.focus();

        selection.enter();
        expect(search.suspend).toHaveBeenCalledTimes(1);
        expect(search.resume).not.toHaveBeenCalled();
        expect([searchToggle.hidden, menuButton.hidden, closeButton.hidden]).toEqual([true, true, false]);
        expect(dialogHeader.classList.contains('is-selection-mode')).toBe(true);
        expect(start.querySelector('.sb-selection-cancel')).not.toBeNull();
        expect(end.querySelector('.sb-selection-select-all')).not.toBeNull();
        selection.exit();
        expect([searchToggle.hidden, menuButton.hidden, closeButton.hidden]).toEqual([false, false, false]);
        expect(search.resume).toHaveBeenCalledTimes(1);
        expect(search.setQuery).not.toHaveBeenCalled();
        expect(dialogHeader.classList.contains('is-selection-mode')).toBe(false);
        expect(document.activeElement).toBe(originalFocus);
        expect(list).toBeTruthy();
    });

    describe('header slots without a standalone header', () => {
        function makeSlots() {
            const dialogHeader = document.createElement('header');
            const start = document.createElement('div');
            const end = document.createElement('div');
            const titleNode = document.createElement('h2');
            titleNode.textContent = 'Chats';
            const closeButton = document.createElement('button');
            end.append(closeButton);
            dialogHeader.append(start, titleNode, end);
            document.body.append(dialogHeader);
            return { header: dialogHeader, headerStart: start, headerEnd: end, titleNode, closeButton };
        }

        function makeSlotted(slots = makeSlots()) {
            const root = document.createElement('section');
            const list = document.createElement('div');
            list.tabIndex = 0;
            list.append(createRow('a'), createRow('b'));
            const actionBar = document.createElement('div');
            root.append(list, actionBar);
            document.body.append(root);
            const selection = createSelectionMode({ root, list, actionBar, headerSlots: slots });
            cleanups.push(() => selection.destroy());
            return { selection, slots, root, actionBar };
        }

        test('needs no header element, and does not hide the real header', () => {
            const { selection, slots } = makeSlotted();

            expect(slots.header.hidden).toBe(false);
            selection.enter('a');
            expect(slots.header.hidden).toBe(false);
            expect(slots.header.classList.contains('is-selection-mode')).toBe(true);
            selection.exit();
            expect(slots.header.hidden).toBe(false);
            expect(slots.header.classList.contains('is-selection-mode')).toBe(false);
        });

        test('a header passed beside the slots is left alone', () => {
            const { header } = makeSelection({ headerSlots: makeSlots() });

            expect(header.hidden).toBe(false);
        });

        test('rejects a mode with neither a header nor slots', () => {
            const root = document.createElement('section');
            const list = document.createElement('div');
            const actionBar = document.createElement('div');

            expect(() => createSelectionMode({ root, list, actionBar })).toThrow(TypeError);
        });

        test('rejects slots that lack a header part when selection starts', () => {
            const slots = makeSlots();
            delete slots.headerEnd;
            const { selection } = makeSlotted(slots);

            expect(() => selection.enter('a')).toThrow(TypeError);
            expect(selection.isActive).toBe(false);
            expect(slots.header.classList.contains('is-selection-mode')).toBe(false);
        });

        test('exposes its header controls on the handle and leaves the slots object as given', () => {
            const slots = makeSlots();
            const given = Object.keys(slots);
            const { selection } = makeSlotted(slots);

            expect([selection.cancelButton, selection.selectAllButton, selection.selectionTitle]).toEqual([null, null, null]);
            selection.enter('a');
            expect(selection.cancelButton).toBe(slots.headerStart.querySelector('.sb-selection-cancel'));
            expect(selection.selectAllButton).toBe(slots.headerEnd.querySelector('.sb-selection-select-all'));
            expect(selection.selectionTitle).toBe(slots.titleNode);
            expect(selection.selectionTitle.textContent).toBe('1 selected');
            expect(Object.keys(slots)).toEqual(given);
            selection.exit();
            expect([selection.cancelButton, selection.selectAllButton, selection.selectionTitle]).toEqual([null, null, null]);
            expect(Object.keys(slots)).toEqual(given);
        });

        test('restores the header it entered when the caller points the slots elsewhere meanwhile', () => {
            const slots = makeSlots();
            const other = makeSlots();
            const { selection } = makeSlotted(slots);

            selection.enter('a');
            slots.titleNode.textContent = '1 selected';
            const entered = { ...slots };
            Object.assign(slots, other);
            selection.exit();

            expect(entered.header.classList.contains('is-selection-mode')).toBe(false);
            expect(entered.headerStart.querySelector('.sb-selection-cancel')).toBeNull();
            expect(entered.headerEnd.querySelector('.sb-selection-select-all')).toBeNull();
            expect(entered.titleNode.textContent).toBe('Chats');
            expect(other.titleNode.textContent).toBe('Chats');
            expect(selection.cancelButton).toBeNull();
        });

        test('survives a dialog search that re-renders the list while it closes', () => {
            const slots = makeSlots();
            let selection;
            slots.search = { query: 'needle', resume: jest.fn(), setQuery: jest.fn(), suspend: jest.fn(() => selection.decorate()) };
            ({ selection } = makeSlotted(slots));

            expect(() => selection.enter('a')).not.toThrow();

            expect(selection.cancelButton).not.toBeNull();
            expect(selection.selectionTitle.textContent).toBe('1 selected');
            expect(selection.selectAllButton.getAttribute('aria-pressed')).toBe('false');
        });

        test('a change handler that leaves selection mode during enter ends it cleanly', () => {
            const slots = makeSlots();
            const onExit = jest.fn();
            const root = document.createElement('section');
            const list = document.createElement('div');
            list.append(createRow('a'));
            const actionBar = document.createElement('div');
            root.append(list, actionBar);
            document.body.append(root);
            const selection = createSelectionMode({ root, list, actionBar, headerSlots: slots, onExit, onChange: () => selection.exit() });
            cleanups.push(() => selection.destroy());

            expect(() => selection.enter('a')).not.toThrow();

            expect(selection.isActive).toBe(false);
            expect(onExit).toHaveBeenCalledTimes(1);
            expect(slots.header.classList.contains('is-selection-mode')).toBe(false);
            expect(slots.headerStart.querySelector('.sb-selection-cancel')).toBeNull();
            expect(slots.titleNode.textContent).toBe('Chats');
        });

        test('a dialog search that fails to close leaves the mode inactive with the header restored', () => {
            const slots = makeSlots();
            const toggle = document.createElement('button');
            slots.headerStart.append(toggle);
            slots.search = { query: 'needle', resume: jest.fn(), setQuery: jest.fn(), suspend: jest.fn(() => { throw new Error('search failed'); }) };
            const { selection, actionBar } = makeSlotted(slots);

            expect(() => selection.enter('a')).toThrow('search failed');

            expect(selection.isActive).toBe(false);
            expect(toggle.hidden).toBe(false);
            expect(slots.header.classList.contains('is-selection-mode')).toBe(false);
            expect(slots.titleNode.textContent).toBe('Chats');
            expect(slots.headerStart.querySelector('.sb-selection-cancel')).toBeNull();
            expect(actionBar.hidden).toBe(true);
            expect(() => selection.exit()).not.toThrow();
            expect(() => selection.enter('a')).toThrow('search failed');
        });

        describe('a search in the header', () => {
            /** A window whose list draws only the rows that match its search, and takes the rows that went out of the selection. */
            function makeSearched(keys, { debounce = 0 } = {}) {
                const slots = makeSlots();
                const field = document.createElement('label');
                const input = document.createElement('input');
                field.append(input);
                field.hidden = true;
                const root = document.createElement('section');
                const list = document.createElement('div');
                const rows = keys.map(createRow);
                list.append(...rows);
                const actionBar = document.createElement('div');
                root.append(field, list, actionBar);
                document.body.append(root);
                let selection = null;
                const search = createListSearch({ field, input, debounce, onChange: query => {
                    list.replaceChildren(...rows.filter(row => row.dataset.sbListKey.includes(query)));
                    selection?.decorate({ prune: true });
                } });
                cleanups.push(() => search.destroy());
                slots.search = search;
                selection = createSelectionMode({ root, list, actionBar, headerSlots: slots });
                cleanups.push(() => selection.destroy());
                const shown = () => [...list.children].map(row => row.dataset.sbListKey);
                return { selection, search, field, input, list, rows, shown };
            }

            test('stays in force while the mode is on, so Select All and Ctrl+A take only the rows that it shows', () => {
                const { selection, search, field, input, rows, shown } = makeSearched(['apple', 'bear', 'apricot', 'bat']);
                search.open();
                search.setQuery('ap');

                selection.enter();
                expect(field.hidden).toBe(true);
                expect(shown()).toEqual(['apple', 'apricot']);
                selection.selectAllButton.click();
                expect(selection.selectedKeys).toEqual(['apple', 'apricot']);
                selection.clear();
                keydown(rows[0], 'a', { ctrlKey: true });
                expect(selection.selectedKeys).toEqual(['apple', 'apricot']);

                selection.exit();
                expect([field.hidden, input.value, search.query]).toEqual([false, 'ap', 'ap']);
                expect(shown()).toEqual(['apple', 'apricot']);
            });

            test('keeps select() to the rows that it shows, and leaves select() alone when nothing is searched for', () => {
                const { selection, search } = makeSearched(['apple', 'bear', 'apricot', 'bat']);
                search.open();
                search.setQuery('ap');
                selection.enter();

                selection.select(['bear', 'apricot', 'not-drawn']);
                expect(selection.selectedKeys).toEqual(['apricot']);

                selection.exit();
                search.setQuery('');
                selection.enter();
                selection.select(['bear', 'not-drawn']);
                expect(selection.selectedKeys).toEqual(['bear', 'not-drawn']);
            });

            test('comes back with its query when the list was drawn again without it meanwhile', () => {
                const { selection, search, field, shown } = makeSearched(['apple', 'bear']);
                search.open();
                search.setQuery('ap');
                selection.enter();

                search.setQuery('');
                expect(shown()).toEqual(['apple', 'bear']);
                selection.exit();

                expect([field.hidden, search.query]).toEqual([false, 'ap']);
                expect(shown()).toEqual(['apple']);
            });

            test('keeps the text that came into force after the mode had started', () => {
                jest.useFakeTimers();
                const { selection, search, input, shown } = makeSearched(['apple', 'apricot', 'bear'], { debounce: 300 });
                search.open();
                search.setQuery('ap');
                input.value = 'apr';
                input.dispatchEvent(new Event('input', { bubbles: true }));

                selection.enter();
                jest.advanceTimersByTime(300);
                selection.exit();

                expect([input.value, search.query]).toEqual(['apr', 'apr']);
                expect(shown()).toEqual(['apricot']);
            });

            test('that was closed stays closed when the mode ends', () => {
                const { selection, field } = makeSearched(['apple', 'bear']);
                selection.enter();
                selection.exit();
                expect(field.hidden).toBe(true);
            });
        });

        test('uses Select All as the default label', () => {
            const { selection, slots } = makeSlotted();

            selection.enter('a');
            expect(slots.headerEnd.querySelector('.sb-selection-select-all').textContent).toBe('Select All');
        });

        test('the dialog header keeps Cancel and Select All as the same kind of menu button', () => {
            const { selection, slots } = makeSlotted();

            selection.enter('a');
            const cancel = slots.headerStart.querySelector('.sb-selection-cancel');
            const selectAll = slots.headerEnd.querySelector('.sb-selection-select-all');
            expect(cancel.classList.contains('menu_button')).toBe(true);
            expect(selectAll.classList.contains('menu_button')).toBe(true);
            expect(selectAll.className).not.toMatch(/sb-editor-action--primary/);
        });

        test('Ctrl+A works from Cancel inside a slotted header', () => {
            const slots = makeSlots();
            const root = document.createElement('section');
            const list = document.createElement('div');
            list.tabIndex = 0;
            list.append(createRow('a'), createRow('b'));
            const actionBar = document.createElement('div');
            root.append(slots.header, list, actionBar);
            document.body.append(root);
            const selection = createSelectionMode({ root, list, actionBar, headerSlots: slots });
            cleanups.push(() => selection.destroy());

            selection.enter();
            const event = keydown(slots.headerStart.querySelector('.sb-selection-cancel'), 'a', { ctrlKey: true });
            expect(event.defaultPrevented).toBe(true);
            expect(selection.selectedKeys).toEqual(['a', 'b']);
        });
    });

    test('the standalone header is marked as the shared selection header host, and a slotted header is not', () => {
        const { header } = makeSelection();
        expect(header.classList.contains('sb-selection-header-host')).toBe(true);
        const root = document.createElement('div');
        const slotHeader = document.createElement('header');
        const [headerStart, headerEnd] = [document.createElement('div'), document.createElement('div')];
        const titleNode = document.createElement('h2');
        slotHeader.append(headerStart, titleNode, headerEnd);
        createSelectionMode({
            root, list: document.createElement('div'), actionBar: document.createElement('div'),
            headerSlots: { header: slotHeader, headerStart, headerEnd, titleNode },
        });
        expect(slotHeader.classList.contains('sb-selection-header-host')).toBe(false);
    });

    test('the standalone header uses Select All as the default label', () => {
        const { selection, header } = makeSelection();

        selection.enter('a');
        expect(header.querySelector('.sb-selection-select-all').textContent).toBe('Select All');
        expect(selection.selectAllButton).toBe(header.querySelector('.sb-selection-select-all'));
        expect(selection.cancelButton).toBe(header.querySelector('.sb-selection-cancel'));
        expect(selection.selectionTitle).toBe(header.querySelector('.sb-selection-title'));
    });

    test('the standalone header gives Select All the style of Cancel, as a text button and never as the suggested action', () => {
        const { selection, header } = makeSelection();

        selection.enter('a');
        const cancel = header.querySelector('.sb-selection-cancel');
        const selectAll = header.querySelector('.sb-selection-select-all');
        expect([...cancel.classList].filter(name => name.startsWith('sb-editor-action'))).toEqual(['sb-editor-action', 'sb-editor-action--secondary']);
        expect([...selectAll.classList].filter(name => name.startsWith('sb-editor-action'))).toEqual(['sb-editor-action', 'sb-editor-action--secondary']);
        expect(selectAll.classList.contains('sb-editor-action--primary')).toBe(false);
        expect(selectAll.type).toBe('button');
        expect([...header.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Cancel', 'Select All']);
    });

    test('starts inactive without filling the header or action bar', () => {
        const { selection, root, header, actionBar } = makeSelection();

        expect(selection.isActive).toBe(false);
        expect(selection.count).toBe(0);
        expect(selection.selectedKeys).toEqual([]);
        expect(root.dataset.selectionMode).toBe('false');
        expect(header.hidden).toBe(true);
        expect(actionBar.hidden).toBe(true);
        expect(header.children).toHaveLength(0);
        expect(actionBar.children).toHaveLength(0);
    });

    test('enter shows a Cancel header, live title, select-all toggle and action toolbar', () => {
        const { selection, root, header, actionBar } = makeSelection();

        selection.enter('a');

        expect(selection.isActive).toBe(true);
        expect(selection.selectedKeys).toEqual(['a']);
        expect(root.dataset.selectionMode).toBe('true');
        expect(header.hidden).toBe(false);
        expect(actionBar.hidden).toBe(false);
        expect(header.querySelector('.sb-selection-cancel').textContent).toBe('Cancel');
        expect(header.querySelector('.sb-selection-title').textContent).toBe('1 selected');
        expect(header.querySelector('.sb-selection-title').getAttribute('aria-live')).toBe('polite');
        expect(header.querySelector('.sb-selection-select-all').getAttribute('aria-pressed')).toBe('false');
        expect(actionBar.getAttribute('role')).toBe('toolbar');
        expect(actionBar.getAttribute('aria-label')).toBe('Selection Actions');
        expect(actionBar.classList.contains('sb-selection-action-bar')).toBe(true);
        expect(document.activeElement).toBe(header.querySelector('.sb-selection-cancel'));
    });

    test('decoration is idempotent and selected rows expose a checked decorative prefix', () => {
        const { selection, rows } = makeSelection();
        selection.enter('b');
        selection.decorate();
        selection.decorate();

        expect(rows[0].querySelectorAll('.sb-selection-check')).toHaveLength(1);
        expect(rows[1].querySelectorAll('.sb-selection-check')).toHaveLength(1);
        const check = rows[1].firstElementChild;
        expect(check.type).toBe('checkbox');
        expect(check.tabIndex).toBe(-1);
        expect(check.hasAttribute('aria-hidden')).toBe(false);
        expect(check.checked).toBe(true);
        expect(rows[1].hasAttribute('aria-selected')).toBe(false);
        expect(rows[1].classList.contains('is-selection-selected')).toBe(true);
        expect(rows[0].firstElementChild.checked).toBe(false);
    });

    test('decoration moves an existing check back to the prefix rather than duplicating it', () => {
        const { selection, rows } = makeSelection();
        selection.enter('a');
        const check = rows[0].firstElementChild;
        rows[0].prepend(document.createElement('span'));

        selection.decorate();

        expect(rows[0].firstElementChild).toBe(check);
        expect(rows[0].querySelectorAll('.sb-selection-check')).toHaveLength(1);
        selection.exit();
        expect(rows[0].querySelector('.sb-selection-check')).toBeNull();
    });

    test('a bar that opts in to icon-only actions under the overlay breakpoint carries the icon beside the label', () => {
        const { selection, actionBar } = makeSelection({ iconOnlyAtNarrow: true });
        selection.enter();
        const button = actionBar.querySelector('.sb-selection-action');

        expect(actionBar.classList.contains('sb-selection-action-bar--icon-only-narrow')).toBe(true);
        expect(button.querySelector('i.sb-selection-action__icon').getAttribute('aria-hidden')).toBe('true');
        expect(button.querySelector('span').textContent).toBe('Remove');
        expect(button.getAttribute('aria-label')).toBe('Remove');
        expect(button.title).toBe('Remove');
    });

    test('actions are disabled with zero selected and receive a copy of selected keys', () => {
        const { selection, actionBar, onActivate } = makeSelection();
        selection.enter();
        const button = actionBar.querySelector('.sb-selection-action');

        expect(button.disabled).toBe(true);
        expect(button.classList.contains('is-danger')).toBe(true);
        expect(button.dataset.actionId).toBe('remove');
        expect(button.getAttribute('aria-label')).toBe('Remove');
        expect(button.title).toBe('Remove');
        // The base bar is label-only: an action shows its label, and the icon exists only for a bar that opts in.
        expect(button.querySelector('i')).toBeNull();
        expect(button.querySelector('span').textContent).toBe('Remove');
        button.click();
        expect(onActivate).not.toHaveBeenCalled();
        selection.select(['a', 'b']);
        expect(button.disabled).toBe(false);
        button.click();

        expect(onActivate).toHaveBeenCalledWith(['a', 'b']);
        onActivate.mock.calls[0][0].push('untrusted mutation');
        expect(selection.selectedKeys).toEqual(['a', 'b']);
        selection.clear();
        expect(button.disabled).toBe(true);
    });

    test('clicking anywhere in a row toggles it and suppresses normal bubble handlers', () => {
        const { selection, list, rows } = makeSelection();
        const onOpen = jest.fn();
        list.addEventListener('click', onOpen);
        selection.enter();

        rows[0].querySelector('span').click();

        expect(selection.selectedKeys).toEqual(['a']);
        expect(onOpen).not.toHaveBeenCalled();
        rows[0].click();
        expect(selection.selectedKeys).toEqual([]);
        expect(onOpen).not.toHaveBeenCalled();
        selection.exit();
        rows[0].click();
        expect(onOpen).toHaveBeenCalledTimes(1);
    });

    test('clicking the decorative checkbox toggles the row exactly once', () => {
        const { selection, rows } = makeSelection();
        selection.enter();
        const check = rows[0].firstElementChild;

        check.click();

        expect(selection.selectedKeys).toEqual(['a']);
        expect(check.checked).toBe(true);
        check.click();
        expect(selection.selectedKeys).toEqual([]);
        expect(check.checked).toBe(false);
    });

    test.each([' ', 'Enter'])('%j on a focused row toggles and stops normal keyboard handlers', key => {
        const { selection, rows, list } = makeSelection();
        const onOpen = jest.fn();
        list.addEventListener('keydown', onOpen);
        selection.enter();
        rows[0].focus();

        const event = keydown(rows[0], key);

        expect(selection.selectedKeys).toEqual(['a']);
        expect(event.defaultPrevented).toBe(true);
        expect(onOpen).not.toHaveBeenCalled();
    });

    test('modified keys, composing keys and keys from nested inputs do not toggle rows', () => {
        const { selection, rows } = makeSelection();
        selection.enter();
        keydown(rows[0], 'Enter', { ctrlKey: true });
        keydown(rows[0], ' ', { isComposing: true });
        const input = document.createElement('input');
        rows[0].append(input);
        keydown(input, ' ');

        expect(selection.count).toBe(0);
    });

    describe('the row menu', () => {
        const contextmenu = (target, { pointerType, ...init } = {}) => {
            const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 31, clientY: 47, ...init });
            if (pointerType !== undefined) Object.defineProperty(event, 'pointerType', { value: pointerType });
            target.dispatchEvent(event);
            return event;
        };

        test('a secondary click opens the row menu at the pointer and starts no selection', () => {
            const openRowMenu = jest.fn();
            const { selection, rows } = makeSelection({ openRowMenu });

            const event = contextmenu(rows[1].querySelector('span'));

            expect(event.defaultPrevented).toBe(true);
            expect(openRowMenu).toHaveBeenCalledTimes(1);
            expect(openRowMenu).toHaveBeenCalledWith(rows[1], { point: { x: 31, y: 47 }, keyboard: false, trigger: rows[1], trackTrigger: false });
            expect(selection.isActive).toBe(false);
        });

        test('the Menu key and Shift+F10 open the row menu for the focused row, and the contextmenu event that follows opens nothing', () => {
            const openRowMenu = jest.fn();
            const { selection, rows } = makeSelection({ openRowMenu });

            const menuKey = keydown(rows[0], 'ContextMenu');
            const following = contextmenu(rows[0]);
            const shiftF10 = keydown(rows[2], 'F10', { shiftKey: true });

            expect(menuKey.defaultPrevented).toBe(true);
            expect(shiftF10.defaultPrevented).toBe(true);
            expect(following.defaultPrevented).toBe(true);
            expect(openRowMenu.mock.calls).toEqual([
                [rows[0], { point: null, keyboard: true, trigger: rows[0], trackTrigger: false }],
                [rows[2], { point: null, keyboard: true, trigger: rows[2], trackTrigger: false }],
            ]);
            expect(selection.isActive).toBe(false);
        });

        test('a secondary click right after the Menu key opens the menu, because a pointer press shows that the contextmenu event is the pointer\'s', () => {
            const openRowMenu = jest.fn();
            const { rows } = makeSelection({ openRowMenu });

            keydown(rows[0], 'ContextMenu');
            expect(openRowMenu).toHaveBeenCalledTimes(1);
            pointer(rows[1], 'pointerdown', { pointerType: 'mouse', button: 2 });
            const event = contextmenu(rows[1], { pointerType: 'mouse' });

            expect(event.defaultPrevented).toBe(true);
            expect(openRowMenu).toHaveBeenCalledTimes(2);
            expect(openRowMenu.mock.calls[1]).toEqual([rows[1], { point: { x: 31, y: 47 }, keyboard: false, trigger: rows[1], trackTrigger: false }]);
        });

        test('a key from a text field in the row, a modified key and a composing key keep their own meaning', () => {
            const openRowMenu = jest.fn();
            const { rows } = makeSelection({ openRowMenu });
            const input = document.createElement('input');
            rows[0].append(input);

            const fromField = keydown(input, 'ContextMenu');
            const withCtrl = keydown(rows[0], 'F10', { shiftKey: true, ctrlKey: true });
            const plainF10 = keydown(rows[0], 'F10');
            const composing = keydown(rows[0], 'ContextMenu', { isComposing: true });

            expect([fromField, withCtrl, plainF10, composing].map(event => event.defaultPrevented)).toEqual([false, false, false, false]);
            expect(openRowMenu).not.toHaveBeenCalled();
        });

        test('the menu opens from the row\'s menu button while it is shown, and marks only a button as expanded', () => {
            const openRowMenu = jest.fn();
            const { rows } = makeSelection({ openRowMenu, rowMenuSelector: '.more' });
            const more = document.createElement('button');
            more.className = 'more';
            rows[1].append(more);
            // A hidden button (a list beside an open detail pane) has no box, and the row stands in for it.
            contextmenu(rows[1]);
            expect(openRowMenu.mock.calls[0][1].trigger).toBe(rows[1]);
            expect(openRowMenu.mock.calls[0][1].trackTrigger).toBe(false);
            jest.spyOn(more, 'getClientRects').mockReturnValue([{}]);
            contextmenu(rows[1]);
            expect(openRowMenu.mock.calls[1][1].trigger).toBe(more);
            expect(openRowMenu.mock.calls[1][1].trackTrigger).toBe(true);
        });

        test('a button in the row opens the row menu from the keyboard', () => {
            const openRowMenu = jest.fn();
            const { rows } = makeSelection({ openRowMenu });
            const button = document.createElement('button');
            rows[1].append(button);

            keydown(button, 'ContextMenu');

            expect(openRowMenu).toHaveBeenCalledWith(rows[1], { point: null, keyboard: true, trigger: rows[1], trackTrigger: false });
        });

        test('while selection is active a secondary click and the menu keys open nothing', () => {
            const openRowMenu = jest.fn();
            const { selection, rows } = makeSelection({ openRowMenu });
            selection.enter('a');

            const event = contextmenu(rows[1]);
            const key = keydown(rows[1], 'ContextMenu');

            expect(event.defaultPrevented).toBe(true);
            expect(key.defaultPrevented).toBe(false);
            expect(openRowMenu).not.toHaveBeenCalled();
            expect(selection.selectedKeys).toEqual(['a']);
        });

        test('the secondary click that ends a touch long press leaves the selection to the long press', () => {
            jest.useFakeTimers();
            const openRowMenu = jest.fn();
            const { selection, rows } = makeSelection({ openRowMenu });

            pointer(rows[1], 'pointerdown');
            const event = contextmenu(rows[1]);
            jest.advanceTimersByTime(500);

            expect(event.defaultPrevented).toBe(true);
            expect(openRowMenu).not.toHaveBeenCalled();
            expect(selection.selectedKeys).toEqual(['b']);
        });

        test('a list without a row menu starts selection with that row on the secondary click, the Menu key and Shift+F10', () => {
            const { selection, rows } = makeSelection();

            const event = contextmenu(rows[1]);
            expect(event.defaultPrevented).toBe(true);
            expect(selection.selectedKeys).toEqual(['b']);
            selection.exit();

            const menuKey = keydown(rows[2], 'ContextMenu');
            expect(menuKey.defaultPrevented).toBe(true);
            expect(selection.selectedKeys).toEqual(['c']);
            // The contextmenu event that follows the key opens nothing and changes nothing.
            contextmenu(rows[2]);
            expect(selection.selectedKeys).toEqual(['c']);
            selection.exit();

            keydown(rows[0], 'F10', { shiftKey: true });
            expect(selection.selectedKeys).toEqual(['a']);
        });

        test('a list without a row menu leaves the browser its menu where the mode cannot start, and in a text field', () => {
            const { selection, rows } = makeSelection({ canEnter: () => false });
            const refused = contextmenu(rows[1]);
            const refusedKey = keydown(rows[1], 'ContextMenu');
            expect([refused.defaultPrevented, refusedKey.defaultPrevented, selection.isActive]).toEqual([false, false, false]);

            const field = makeSelection();
            const input = document.createElement('input');
            field.rows[0].append(input);
            expect(contextmenu(input).defaultPrevented).toBe(false);
            expect(keydown(input, 'ContextMenu').defaultPrevented).toBe(false);
            expect(field.selection.isActive).toBe(false);
        });

        test('a mouse secondary click right after a touch opens the menu, and the click that ends a touch press does not', () => {
            const openRowMenu = jest.fn();
            const { rows } = makeSelection({ openRowMenu });
            pointer(rows[0], 'pointerdown');

            contextmenu(rows[1], { pointerType: 'mouse' });
            expect(openRowMenu).toHaveBeenCalledTimes(1);
            contextmenu(rows[1], { pointerType: 'touch' });
            expect(openRowMenu).toHaveBeenCalledTimes(1);
            // An engine that does not name the device is judged by the time since the touch.
            contextmenu(rows[1]);
            expect(openRowMenu).toHaveBeenCalledTimes(1);
        });

        test('menuItem() is the Select item of the row menu: it starts selection with that row and returns the focus to it', () => {
            const { selection, rows } = makeSelection();

            const item = selection.menuItem(rows[1]);
            expect(item).toMatchObject({ label: 'Select', icon: 'fa-solid fa-check-double' });
            item.onSelect();

            expect(selection.selectedKeys).toEqual(['b']);
            selection.cancelButton.click();
            expect(document.activeElement).toBe(rows[1]);
        });

        test('menuItem() is null while the mode cannot start or has started', () => {
            let allowed = false;
            const { selection, rows } = makeSelection({ canEnter: () => allowed });
            expect(selection.menuItem(rows[0])).toBeNull();

            allowed = true;
            expect(selection.menuItem(rows[0])).not.toBeNull();
            selection.enter('a');
            expect(selection.menuItem(rows[0])).toBeNull();
        });
    });

    test('touch long press enters after 500 ms, vibrates and suppresses the following click', () => {
        jest.useFakeTimers();
        const vibrate = jest.fn();
        Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
        cleanups.push(() => { delete navigator.vibrate; });
        const { selection, rows, list } = makeSelection();
        const onOpen = jest.fn();
        list.addEventListener('click', onOpen);

        pointer(rows[1], 'pointerdown');
        jest.advanceTimersByTime(499);
        expect(selection.isActive).toBe(false);
        jest.advanceTimersByTime(1);
        expect(selection.selectedKeys).toEqual(['b']);
        expect(vibrate).toHaveBeenCalledWith(10);
        rows[1].click();
        expect(selection.selectedKeys).toEqual(['b']);
        expect(onOpen).not.toHaveBeenCalled();
        rows[1].click();
        expect(selection.selectedKeys).toEqual([]);
    });

    test('moving more than 8px cancels touch long press', () => {
        jest.useFakeTimers();
        const { selection, rows } = makeSelection();
        pointer(rows[0], 'pointerdown');
        pointer(window, 'pointermove', { clientX: 19 });

        jest.advanceTimersByTime(500);

        expect(selection.isActive).toBe(false);
    });

    test('moving 8px or less still permits a long press', () => {
        jest.useFakeTimers();
        const { selection, rows } = makeSelection();
        pointer(rows[0], 'pointerdown');
        pointer(window, 'pointermove', { clientX: 18 });

        jest.advanceTimersByTime(500);

        expect(selection.isActive).toBe(true);
    });

    test.each(['pointerup', 'pointercancel'])('%s cancels a pending long press', type => {
        jest.useFakeTimers();
        const { selection, rows } = makeSelection();
        pointer(rows[0], 'pointerdown');
        pointer(window, type);
        jest.advanceTimersByTime(500);

        expect(selection.isActive).toBe(false);
    });

    test('a control inside a row that has a long press of its own does not start the long press of the row', () => {
        jest.useFakeTimers();
        const { selection, rows } = makeSelection();
        const chip = document.createElement('button');
        chip.dataset.sbOwnLongPress = '';
        rows[0].append(chip);

        pointer(chip, 'pointerdown');
        jest.advanceTimersByTime(500);
        expect(selection.isActive).toBe(false);

        pointer(rows[0], 'pointerdown');
        jest.advanceTimersByTime(500);
        expect(selection.isActive).toBe(true);
    });

    test('mouse pointerdown does not start a long press', () => {
        jest.useFakeTimers();
        const { selection, rows } = makeSelection();
        pointer(rows[0], 'pointerdown', { pointerType: 'mouse' });
        jest.advanceTimersByTime(500);

        expect(selection.isActive).toBe(false);
    });

    test('selectAll selects current list rows and the header toggle clears them', () => {
        const { selection, header, rows } = makeSelection();
        selection.enter();
        selection.selectAll();
        const button = header.querySelector('.sb-selection-select-all');

        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);
        expect(button.getAttribute('aria-pressed')).toBe('true');
        expect(header.querySelector('.sb-selection-title').textContent).toBe('3 selected');
        button.click();
        expect(selection.count).toBe(0);
        expect(button.getAttribute('aria-pressed')).toBe('false');
        rows[2].remove();
        button.click();
        expect(selection.selectedKeys).toEqual(['a', 'b']);
    });

    test('select replaces the set, deduplicates keys and selectedKeys returns an array copy', () => {
        const { selection } = makeSelection();
        selection.enter('a');
        selection.select(['b', 'b', 'c']);

        expect(selection.selectedKeys).toEqual(['b', 'c']);
        expect(selection.count).toBe(2);
        const copy = selection.selectedKeys;
        copy.push('other');
        expect(selection.selectedKeys).toEqual(['b', 'c']);
    });

    test('decorate reapplies selection after row replacement without pruning filtered keys', () => {
        const { selection, list, onChange } = makeSelection();
        selection.enter('a');
        selection.toggle('b');
        const replacement = createRow('a');
        list.replaceChildren(replacement);
        onChange.mockClear();

        selection.decorate();

        expect(selection.selectedKeys).toEqual(['a', 'b']);
        expect(replacement.classList.contains('is-selection-selected')).toBe(true);
        expect(replacement.firstElementChild.checked).toBe(true);
        expect(onChange).not.toHaveBeenCalled();
    });

    test('decorate with prune drops absent keys, updates title and emits the resulting set', () => {
        const { selection, list, header, onChange } = makeSelection();
        selection.enter('a');
        selection.toggle('b');
        list.replaceChildren(createRow('a'));
        onChange.mockClear();

        selection.decorate({ prune: true });

        expect(selection.selectedKeys).toEqual(['a']);
        expect(header.querySelector('.sb-selection-title').textContent).toBe('1 selected');
        expect(onChange).toHaveBeenCalledWith(['a']);
    });

    test('Escape anywhere in root exits, consumes the event and restores focused row', () => {
        const { selection, rows, header, actionBar, root, onExit } = makeSelection();
        rows[1].focus();
        selection.enter('a');
        const cancel = header.querySelector('.sb-selection-cancel');
        cancel.focus();
        const listener = jest.fn();
        document.addEventListener('keydown', listener);
        cleanups.push(() => document.removeEventListener('keydown', listener));

        const event = keydown(cancel, 'Escape');

        expect(event.defaultPrevented).toBe(true);
        expect(listener).not.toHaveBeenCalled();
        expect(selection.isActive).toBe(false);
        expect(root.dataset.selectionMode).toBe('false');
        expect(header.hidden).toBe(true);
        expect(actionBar.hidden).toBe(true);
        expect(rows[0].querySelector('.sb-selection-check')).toBeNull();
        expect(rows[0].hasAttribute('aria-selected')).toBe(false);
        expect(rows[0].classList.contains('is-selection-selected')).toBe(false);
        expect(document.activeElement).toBe(rows[1]);
        expect(onExit).toHaveBeenCalledTimes(1);
    });

    test('exit focuses the list if the previously focused row was removed', () => {
        const { selection, rows, list } = makeSelection();
        rows[0].focus();
        selection.enter('a');
        rows[0].remove();

        selection.exit();

        expect(document.activeElement).toBe(list);
    });

    test('exit falls back to the list when the return trigger is hidden or menu-only', () => {
        for (const hide of [
            el => { el.style.display = 'none'; },
            el => { el.hidden = true; },
            el => { el.setAttribute('data-sb-menu-only', ''); },
        ]) {
            document.body.replaceChildren();
            const { selection, root, list } = makeSelection();
            const trigger = document.createElement('button');
            root.prepend(trigger);
            hide(trigger);

            selection.enter('a', trigger);
            selection.exit();

            expect(document.activeElement).toBe(list);
        }
    });

    test('exit makes a non-tabbable list focusable only as a return target', () => {
        const { selection, list } = makeSelection();
        list.removeAttribute('tabindex');
        selection.enter();

        selection.exit();

        expect(document.activeElement).toBe(list);
        expect(list.tabIndex).toBe(-1);
    });

    test('Cancel exits once and clears selection', () => {
        const { selection, header, onExit, onChange } = makeSelection();
        selection.enter('a');

        header.querySelector('.sb-selection-cancel').click();
        selection.exit();

        expect(selection.selectedKeys).toEqual([]);
        expect(selection.isActive).toBe(false);
        expect(onExit).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenLastCalledWith([]);
    });

    test('onChange is emitted for entry and changes, not repeated sets or decoration', () => {
        const { selection, onChange, onExit } = makeSelection();
        selection.enter();
        selection.enter('ignored');
        selection.toggle('a');
        selection.select(['a']);
        selection.select(['b']);
        selection.decorate();
        selection.clear();
        selection.clear();
        selection.exit();

        expect(onChange.mock.calls).toEqual([[[]], [['a']], [['b']], [[]]]);
        expect(onExit).toHaveBeenCalledTimes(1);
    });

    test('consumer title and custom row-key contracts are preserved', () => {
        const { selection, header, list } = makeSelection({
            rowSelector: '[data-custom-key]',
            getKey: row => row.dataset.customKey,
            title: count => `${count} books`,
        });
        const row = createRow('unused');
        row.dataset.customKey = 'custom';
        list.replaceChildren(row);

        selection.enter('custom');

        expect(header.querySelector('.sb-selection-title').textContent).toBe('1 books');
        expect(row.firstElementChild.checked).toBe(true);
        selection.selectAll();
        expect(selection.selectedKeys).toEqual(['custom']);
    });

    test('destroy removes interaction listeners, pending gestures and decorations', () => {
        jest.useFakeTimers();
        const { selection, root, list, rows, header, actionBar } = makeSelection();
        pointer(rows[0], 'pointerdown');
        selection.destroy();
        jest.advanceTimersByTime(500);
        expect(selection.isActive).toBe(false);
        const context = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        rows[0].dispatchEvent(context);
        expect(context.defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);

        const onOpen = jest.fn();
        list.addEventListener('click', onOpen);
        rows[0].click();
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(keydown(root, 'Escape').defaultPrevented).toBe(false);
        expect(header.hidden).toBe(true);
        expect(actionBar.hidden).toBe(true);
        expect(list.querySelector('.sb-selection-check')).toBeNull();
    });

    test('destroy while active resets chrome without calling the consumer exit callback', () => {
        const { selection, root, header, actionBar, rows, onExit } = makeSelection();
        selection.enter('a');

        selection.destroy();

        expect(selection.isActive).toBe(false);
        expect(selection.count).toBe(0);
        expect(root.dataset.selectionMode).toBe('false');
        expect(header.hidden).toBe(true);
        expect(actionBar.hidden).toBe(true);
        expect(rows[0].querySelector('.sb-selection-check')).toBeNull();
        expect(rows[0].hasAttribute('aria-selected')).toBe(false);
        expect(onExit).not.toHaveBeenCalled();
    });
});

describe('selection mode consumer contracts', () => {
    test('canEnter gates programmatic entry and row gestures', () => {
        jest.useFakeTimers();
        const { selection, rows } = makeSelection({ canEnter: () => false });
        selection.enter('a');
        pointer(rows[0], 'pointerdown');
        jest.advanceTimersByTime(500);
        expect(selection.isActive).toBe(false);
    });

    test('a supplied trigger receives focus back after Cancel', () => {
        const { selection, root, header } = makeSelection({ selectAllLabel: 'Select All' });
        const trigger = document.createElement('button');
        root.prepend(trigger);
        selection.enter(null, trigger);
        expect(header.querySelector('.sb-selection-select-all').textContent).toBe('Select All');
        header.querySelector('.sb-selection-cancel').click();
        expect(document.activeElement).toBe(trigger);
    });

    test.each(['ctrlKey', 'metaKey'])('%s+A adds current-page keys without losing other-page selection', modifier => {
        const { selection, header, list } = makeSelection();
        selection.enter('a');
        list.replaceChildren(createRow('d'), createRow('e'));
        selection.decorate();
        const event = keydown(header.querySelector('.sb-selection-cancel'), 'a', { [modifier]: true });
        expect(event.defaultPrevented).toBe(true);
        expect(selection.selectedKeys).toEqual(['a', 'd', 'e']);
    });

    test('the select-all toggle deselects only current-page keys', () => {
        const { selection, header, list } = makeSelection();
        selection.enter('a');
        list.replaceChildren(createRow('d'), createRow('e'));
        selection.selectAll();
        header.querySelector('.sb-selection-select-all').click();
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('Ctrl+A leaves text fields and the detail outside selection chrome alone', () => {
        const { selection, root, header } = makeSelection();
        const input = document.createElement('input');
        header.append(input);
        const detail = document.createElement('textarea');
        root.append(detail);
        selection.enter();
        header.append(input);
        expect(keydown(input, 'a', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(keydown(detail, 'a', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(selection.count).toBe(0);
    });
});

describe('selection mode review regressions', () => {
    test('checkboxes are labelled from the row so selection is announced', () => {
        const { selection, rows } = makeSelection();
        rows[0].setAttribute('aria-label', 'Dragon entry');
        selection.enter('a');
        expect(rows[0].querySelector('.sb-selection-check').getAttribute('aria-label')).toBe('Select Dragon entry');
    });

    test('Space on a keySourceSelector descendant toggles instead of reaching row handlers', () => {
        const { selection, rows, list } = makeSelection({ keySourceSelector: '.grip' });
        const grip = document.createElement('span');
        grip.className = 'grip';
        grip.tabIndex = 0;
        rows[1].append(grip);
        const open = jest.fn();
        list.addEventListener('keydown', open);
        selection.enter('a');
        const event = keydown(grip, ' ');
        expect(event.defaultPrevented).toBe(true);
        expect(open).not.toHaveBeenCalled();
        expect(selection.selectedKeys).toEqual(['a', 'b']);
    });
});

describe('selection mode ranges', () => {
    function click(row, shiftKey = false) {
        row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey }));
    }

    test.each([[0, 2], [2, 0]])('Shift-click selects from anchor %s to target %s inclusively', (anchor, target) => {
        const { selection, rows } = makeSelection();
        selection.enter();
        click(rows[anchor]);
        click(rows[target], true);

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'b', 'c']));
        expect(rows.every(row => row.firstElementChild.checked)).toBe(true);
    });

    test('enter(initialKey) sets an anchor and Shift-click keeps that anchor', () => {
        const { selection, rows } = makeSelection();
        selection.enter('a');
        click(rows[2], true);
        selection.select(['a']);
        click(rows[1], true);

        expect(selection.selectedKeys).toEqual(['a', 'b']);
    });

    test('clear removes the anchor so Shift-click acts as an unanchored toggle', () => {
        const { selection, rows } = makeSelection();
        selection.enter('a');
        selection.clear();
        click(rows[2], true);

        expect(selection.selectedKeys).toEqual(['c']);
    });

    test('Shift-click ranges over the rows the list shows, not over the order of getAllKeys', () => {
        const { selection, rows } = makeSelection({ getAllKeys: () => ['c', 'off-page', 'a', 'b'] });
        selection.enter();
        click(rows[0]);
        click(rows[2], true);

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'b', 'c']));
    });

    test('getRangeKeys orders the range, including rows that are not mounted', () => {
        const { selection, list, rows } = makeSelection({
            getRangeKeys: () => ['a', 'b', 'c', 'd', 'e'],
        });
        selection.enter();
        click(rows[0]);
        // Rows b and c leave the DOM, as when a long list mounts only a window of its rows.
        rows[1].remove();
        rows[2].remove();
        const last = createRow('e');
        list.append(last);
        click(last, true);

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'b', 'c', 'd', 'e']));
    });

    test('a key that getRangeKeys does not list is a plain toggle', () => {
        const { selection, rows } = makeSelection({ getRangeKeys: () => ['a', 'b'] });
        selection.enter();
        click(rows[0]);
        click(rows[2], true);

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'c']));
    });

    test('clear resets the anchor even when the selection is already empty', () => {
        const { selection, rows } = makeSelection();
        selection.enter('a');
        click(rows[0]);
        expect(selection.selectedKeys).toEqual([]);
        selection.clear();
        click(rows[2], true);

        expect(selection.selectedKeys).toEqual(['c']);
    });

    test('range selection survives full row replacement with the same keys', () => {
        const { selection, list } = makeSelection();
        selection.enter('a');
        const replacements = ['a', 'b', 'c'].map(createRow);
        list.replaceChildren(...replacements);
        selection.decorate();
        click(replacements[2], true);

        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);
        expect(replacements.every(row => row.querySelector('.sb-selection-check').checked)).toBe(true);
    });

    test('Shift-click on the checkbox applies a range without undoing its checked state', () => {
        const { selection, rows } = makeSelection();
        selection.enter('a');
        const check = rows[2].querySelector('.sb-selection-check');
        click(check, true);

        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);
        expect(check.checked).toBe(true);
        click(rows[0]);
        click(check, true);
        expect(selection.selectedKeys).toEqual([]);
        expect(check.checked).toBe(false);
    });

    test.each(['row', 'checkbox'])('long press suppresses the next %s click without changing the range anchor', target => {
        jest.useFakeTimers();
        const { selection, rows, list } = makeSelection();
        const onOpen = jest.fn();
        list.addEventListener('click', onOpen);
        pointer(rows[1], 'pointerdown');
        jest.advanceTimersByTime(500);
        const check = rows[2].querySelector('.sb-selection-check');
        click(target === 'checkbox' ? check : rows[2], true);

        expect(selection.selectedKeys).toEqual(['b']);
        expect(check.checked).toBe(false);
        expect(onOpen).not.toHaveBeenCalled();
        click(rows[0], true);
        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'b']));
    });

    test('ranges follow current DOM order rather than key order', () => {
        const { selection, rows, list } = makeSelection();
        list.replaceChildren(rows[0], rows[2], rows[1]);
        selection.enter('a');
        click(rows[2], true);

        expect(selection.selectedKeys).toEqual(['a', 'c']);
    });

    test.each([[0, 2], [2, 0]])('a deselected anchor %s deselects through target %s', (anchor, target) => {
        const { selection, rows } = makeSelection();
        selection.enter();
        selection.selectAll();
        click(rows[anchor]);
        click(rows[target], true);

        expect(selection.selectedKeys).toEqual([]);
        expect(rows.every(row => !row.firstElementChild.checked)).toBe(true);
    });

    test.each([' ', 'Enter'])('Shift+%j toggles the focused row and takes no range', key => {
        const { selection, rows } = makeSelection();
        selection.enter();
        rows[2].focus();
        keydown(rows[2], key);
        const event = keydown(rows[0], key, { shiftKey: true });

        expect(event.defaultPrevented).toBe(true);
        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'c']));
        keydown(rows[0], key, { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['c']);
    });

    test('Shift-click without an anchor acts as a plain toggle and becomes the anchor', () => {
        const { selection, rows } = makeSelection();
        selection.enter();
        click(rows[2], true);
        expect(selection.selectedKeys).toEqual(['c']);
        click(rows[0], true);
        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'b', 'c']));
    });

    test('a missing anchor falls back to a plain toggle and exiting clears the anchor', () => {
        const { selection, rows } = makeSelection();
        selection.enter('a');
        rows[0].remove();
        click(rows[2], true);
        expect(selection.selectedKeys).toEqual(['a', 'c']);
        selection.exit();
        selection.enter();
        click(rows[1], true);
        expect(selection.selectedKeys).toEqual(['b']);
    });

    test('a range needs no option: every selection mode takes Shift-click ranges', () => {
        const { selection, rows } = makeSelection();
        selection.enter('a');
        click(rows[2], true);

        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);
    });
});

describe('selection mode all filtered keys', () => {
    test('selectAll includes off-page keys and the header toggle deselects all filtered keys', () => {
        const getAllKeys = jest.fn(() => new Set(['a', 'b', 'c', 'off-page']));
        const { selection, header } = makeSelection({ getAllKeys });
        selection.enter();
        selection.selectAll();
        const button = header.querySelector('.sb-selection-select-all');

        expect(selection.selectedKeys).toEqual(['a', 'b', 'c', 'off-page']);
        expect(button.getAttribute('aria-pressed')).toBe('true');
        button.click();
        expect(selection.selectedKeys).toEqual([]);
        expect(button.getAttribute('aria-pressed')).toBe('false');
        button.click();
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c', 'off-page']);
        expect(button.getAttribute('aria-pressed')).toBe('true');
    });

    test('aria-pressed uses all filtered keys, not just rendered rows', () => {
        let keys = ['a', 'b', 'c', 'off-page'];
        const { selection, header } = makeSelection({ getAllKeys: () => keys });
        selection.enter();
        selection.select(['a', 'b', 'c']);
        const button = header.querySelector('.sb-selection-select-all');

        expect(button.getAttribute('aria-pressed')).toBe('false');
        selection.selectAll();
        expect(button.getAttribute('aria-pressed')).toBe('true');
        keys = [];
        selection.decorate();
        expect(button.getAttribute('aria-pressed')).toBe('false');
    });

    test('toggling all filtered keys preserves selections outside the filter', () => {
        const { selection, header } = makeSelection({ getAllKeys: () => ['a', 'off-page'] });
        selection.enter('outside-filter');
        selection.selectAll();
        header.querySelector('.sb-selection-select-all').click();

        expect(selection.selectedKeys).toEqual(['outside-filter']);
    });

    test('Ctrl+A uses getAllKeys without dropping existing selections', () => {
        const { selection, header } = makeSelection({ getAllKeys: () => ['a', 'off-page'] });
        selection.enter('outside-filter');
        const event = keydown(header.querySelector('.sb-selection-cancel'), 'a', { ctrlKey: true });

        expect(event.defaultPrevented).toBe(true);
        expect(selection.selectedKeys).toEqual(['outside-filter', 'a', 'off-page']);
        expect(header.querySelector('.sb-selection-select-all').getAttribute('aria-pressed')).toBe('true');
    });
});

describe('selection mode selectToEnd', () => {
    test('selectToEnd selects from the activated row through the end and clears when re-activating the active start', () => {
        const { selection, rows, actionBar } = makeSelection({ selectToEnd: true });
        selection.enter();

        rows[1].click();
        expect(selection.selectedKeys).toEqual(['b', 'c']);
        expect(rows.map(row => row.classList.contains('is-selection-selected'))).toEqual([false, true, true]);

        rows[0].click();
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);

        rows[2].click();
        expect(selection.selectedKeys).toEqual(['c']);

        rows[2].click();
        expect(selection.selectedKeys).toEqual([]);
        expect(actionBar.querySelector('[data-action-id="remove"]').disabled).toBe(true);

        keydown(rows[1], ' ');
        expect(selection.selectedKeys).toEqual(['b', 'c']);
        keydown(rows[1], 'Enter');
        expect(selection.selectedKeys).toEqual([]);
    });

    test('direct checkbox clicks, Shift+click, and Shift+Space stay consistent in selectToEnd mode', () => {
        const { selection, rows } = makeSelection({ selectToEnd: true });
        selection.enter();

        rows[0].click();
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);

        const middleCheck = rows[1].querySelector('.sb-selection-check');
        middleCheck.click();
        expect(selection.selectedKeys).toEqual(['b', 'c']);
        expect(middleCheck.checked).toBe(true);
        expect(rows[0].querySelector('.sb-selection-check').checked).toBe(false);
        expect(rows[2].querySelector('.sb-selection-check').checked).toBe(true);

        middleCheck.click();
        expect(selection.selectedKeys).toEqual([]);
        expect(middleCheck.checked).toBe(false);

        rows[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);
        keydown(rows[2], ' ', { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['c']);
    });

    test('selectToEnd expands initialKey on enter, falls back for absent keys, and snapshots mode for the active session', () => {
        let enabled = true;
        const { selection, rows, actionBar } = makeSelection({
            selectToEnd: () => enabled,
            actions: ({ selectToEnd: active }) => [
                ...(!active ? [{ id: 'tail', label: 'Select to End', icon: 'fa-solid fa-angles-down', onActivate: jest.fn() }] : []),
                { id: 'remove', label: 'Remove', icon: 'fa-solid fa-trash', danger: true, onActivate: jest.fn() },
            ],
        });

        selection.enter('b');
        expect(selection.selectedKeys).toEqual(['b', 'c']);
        expect(actionBar.querySelector('[data-action-id="tail"]')).toBeNull();

        enabled = false;
        rows[2].click();
        expect(selection.selectedKeys).toEqual(['c']);
        expect(actionBar.querySelector('[data-action-id="tail"]')).toBeNull();
        selection.exit();

        selection.enter('b');
        expect(selection.selectedKeys).toEqual(['b']);
        expect(actionBar.querySelector('[data-action-id="tail"]')).not.toBeNull();
        rows[2].click();
        expect(selection.selectedKeys).toEqual(['b', 'c']);
        rows[2].click();
        expect(selection.selectedKeys).toEqual(['b']);
        selection.exit();

        enabled = true;
        selection.enter('absent-key');
        expect(selection.selectedKeys).toEqual(['absent-key']);
    });

    test('getRangeKeys keeps Select All, Ctrl+A, tail selection, and decorate prune on one key set for windowed lists', () => {
        let keys = ['a', 'b', 'c', 'd', 'e'];
        const { selection, rows, header, actionBar } = makeSelection({
            selectToEnd: true,
            getRangeKeys: () => keys,
        });
        selection.enter();
        const selectAllButton = header.querySelector('.sb-selection-select-all');

        rows[0].click();
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c', 'd', 'e']);
        expect(selectAllButton.getAttribute('aria-pressed')).toBe('true');

        selectAllButton.click();
        expect(selection.selectedKeys).toEqual([]);
        expect(selectAllButton.getAttribute('aria-pressed')).toBe('false');
        expect(actionBar.querySelector('[data-action-id="remove"]').disabled).toBe(true);

        keydown(header.querySelector('.sb-selection-cancel'), 'a', { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c', 'd', 'e']);
        expect(selectAllButton.getAttribute('aria-pressed')).toBe('true');

        rows[1].click();
        expect(selection.selectedKeys).toEqual(['b', 'c', 'd', 'e']);
        expect(selectAllButton.getAttribute('aria-pressed')).toBe('false');

        selection.decorate({ prune: true });
        expect(selection.selectedKeys).toEqual(['b', 'c', 'd', 'e']);

        keys = ['a', 'b', 'c'];
        selection.decorate({ prune: true });
        expect(selection.selectedKeys).toEqual(['b', 'c']);
    });
});

/** A list of rows with the given keys, the first of which holds the Tab stop. */
function makeListOf(keys, options = {}) {
    const made = makeSelection(options);
    made.list.replaceChildren(...keys.map(createRow));
    made.rows = [...made.list.children];
    made.rows.forEach((row, index) => row.setAttribute('tabindex', index === 0 ? '0' : '-1'));
    return made;
}

function setPlatform(platform) {
    const original = Object.getOwnPropertyDescriptor(navigator, 'platform');
    Object.defineProperty(navigator, 'platform', { value: platform, configurable: true });
    cleanups.push(() => {
        if (original) Object.defineProperty(navigator, 'platform', original);
        else delete navigator.platform;
    });
}

function clickOn(target, init = {}) {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    target.dispatchEvent(event);
    return event;
}

describe('selection mode modifier clicks', () => {
    test('Ctrl+click on a row outside the mode enters it with that row, and the row does not open', () => {
        const { selection, rows, list, onChange } = makeListOf(['a', 'b', 'c']);
        const open = jest.fn();
        list.addEventListener('click', open);

        const event = clickOn(rows[1].querySelector('span'), { ctrlKey: true });

        expect(selection.isActive).toBe(true);
        expect(selection.selectedKeys).toEqual(['b']);
        expect(event.defaultPrevented).toBe(true);
        expect(open).not.toHaveBeenCalled();
        expect(onChange).toHaveBeenLastCalledWith(['b']);
    });

    test('Command+click enters the mode on an Apple platform, where Ctrl+click is the secondary click', () => {
        setPlatform('MacIntel');
        const { selection, rows } = makeListOf(['a', 'b', 'c']);

        clickOn(rows[0], { ctrlKey: true });
        expect(selection.isActive).toBe(false);

        const event = clickOn(rows[2], { metaKey: true });
        expect(selection.selectedKeys).toEqual(['c']);
        expect(event.defaultPrevented).toBe(true);
    });

    test('Ctrl+click toggles nothing inside the mode on an Apple platform, and Command+click toggles', () => {
        setPlatform('MacIntel');
        const { selection, rows } = makeListOf(['a', 'b', 'c']);
        selection.enter('a');

        clickOn(rows[1], { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a']);
        clickOn(rows[1], { metaKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'b']);
    });

    test('Ctrl+click inside the mode on an Apple platform is stopped, so a click that follows a prevented contextmenu opens nothing', () => {
        setPlatform('MacIntel');
        const { selection, rows, list } = makeListOf(['a', 'b', 'c']);
        const open = jest.fn();
        list.addEventListener('click', open);
        selection.enter('a');

        const event = clickOn(rows[1].querySelector('span'), { ctrlKey: true });

        expect(event.defaultPrevented).toBe(true);
        expect(open).not.toHaveBeenCalled();
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('the Windows or Meta key is no toggle modifier where Ctrl is', () => {
        const { selection, rows } = makeListOf(['a', 'b']);

        clickOn(rows[0], { metaKey: true });

        expect(selection.isActive).toBe(false);
    });

    test('Ctrl+click toggles a row inside the mode like a plain click does', () => {
        const { selection, rows } = makeListOf(['a', 'b', 'c']);
        selection.enter('a');

        clickOn(rows[2], { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'c']);
        clickOn(rows[2], { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test.each([['Ctrl', { ctrlKey: true }], ['Shift', { shiftKey: true }]])('a %s+click on a link keeps the action of the link, in and out of the mode', (_name, init) => {
        const { selection, rows } = makeListOf(['a', 'b', 'c']);
        const link = document.createElement('a');
        link.href = 'https://example.test/';
        link.textContent = 'Docs';
        rows[1].append(link);

        const outside = clickOn(link, init);
        expect(outside.defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);

        selection.enter('a');
        const inside = clickOn(link, init);
        expect(inside.defaultPrevented).toBe(false);
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('a modifier click on a control inside the row leaves the row alone', () => {
        const { selection, rows } = makeListOf(['a', 'b']);
        const button = document.createElement('button');
        rows[0].append(button);

        const event = clickOn(button, { ctrlKey: true });

        expect(event.defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);
    });

    test.each([['Ctrl', { ctrlKey: true }, ['b']], ['Shift', { shiftKey: true }, ['a', 'b']]])('a %s+click on a control that is the key source of its row selects the row, as a picture cell does', (_name, init, expected) => {
        const { selection, rows } = makeListOf(['a', 'b'], { keySourceSelector: '.cell' });
        const opened = jest.fn();
        const cell = document.createElement('button');
        cell.className = 'cell';
        cell.addEventListener('click', opened);
        rows[1].append(cell);

        clickOn(cell, init);

        expect(selection.selectedKeys).toEqual(expected);
        expect(opened).not.toHaveBeenCalled();
    });

    test('entryShiftClick: false leaves Shift+click outside the mode to the page, and keeps Ctrl+click, the keys and the ranges inside it', () => {
        const { selection, rows } = makeListOf(['a', 'b', 'c'], { entryShiftClick: false });
        rows[0].focus();

        expect(clickOn(rows[2], { shiftKey: true }).defaultPrevented).toBe(false);
        expect(clickOn(rows[2], { shiftKey: true, ctrlKey: true }).defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);

        keydown(rows[0], ' ', { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a']);
        selection.exit();
        clickOn(rows[0], { ctrlKey: true });
        clickOn(rows[2], { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);
    });

    test('a plain click outside the mode starts nothing', () => {
        const { selection, rows } = makeListOf(['a', 'b']);

        const event = clickOn(rows[0]);

        expect(event.defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);
    });

    test('entryGestures: false keeps Ctrl+click, Shift+click and the entry keys for the page, and the mode still takes them once it runs', () => {
        const { selection, rows } = makeListOf(['a', 'b', 'c'], { entryGestures: false });
        rows[0].focus();

        expect(clickOn(rows[1], { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(clickOn(rows[1], { shiftKey: true }).defaultPrevented).toBe(false);
        expect(keydown(rows[0], ' ', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(keydown(rows[0], 'a', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);

        selection.enter('a');
        clickOn(rows[2], { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c']);
    });

    test('canEnter gates the modifier clicks', () => {
        const { selection, rows } = makeListOf(['a', 'b'], { canEnter: () => false });

        const event = clickOn(rows[0], { ctrlKey: true });

        expect(event.defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);
    });
});

describe('selection mode ranges from outside the mode', () => {
    const ordered = ['a', 'b', 'c', 'd', 'e'];

    test('Shift+click enters with the range from the focused row to the clicked row', () => {
        const { selection, rows } = makeListOf(ordered);
        rows[1].focus();

        const event = clickOn(rows[3], { shiftKey: true });

        expect(selection.selectedKeys).toEqual(['b', 'c', 'd']);
        expect(event.defaultPrevented).toBe(true);
    });

    test('enterRange starts from a captured anchor without moving it', () => {
        const { selection, rows } = makeListOf(ordered);

        selection.enterRange('d', 'a', rows[3]);

        expect(selection.selectedKeys).toEqual(['a', 'b', 'c', 'd']);
        clickOn(rows[2], { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'b', 'c', 'd']);
    });

    test('the range runs upward too', () => {
        const { selection, rows } = makeListOf(ordered);
        rows[3].focus();

        clickOn(rows[1], { shiftKey: true });

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['b', 'c', 'd']));
    });

    test('with no focused row the anchor is the row that holds the Tab stop', () => {
        const { selection, rows } = makeListOf(ordered);
        rows[2].setAttribute('tabindex', '0');
        rows[0].setAttribute('tabindex', '-1');

        clickOn(rows[4], { shiftKey: true });

        expect(selection.selectedKeys).toEqual(['c', 'd', 'e']);
    });

    test('with no focused row the anchor is the row containing the list Tab stop', () => {
        const { selection, rows } = makeListOf(['a', 'b', 'c', 'd', 'e']);
        rows[0].tabIndex = -1;
        const grip = document.createElement('button');
        grip.tabIndex = 0;
        rows[0].append(grip);

        clickOn(rows[3], { shiftKey: true });

        expect(selection.selectedKeys).toEqual(['a', 'b', 'c', 'd']);
    });

    test.each([['aria-current', row => row.setAttribute('aria-current', 'true')], ['is-selected', row => row.classList.add('is-selected')]])('with no Tab stop the open row (%s) is the anchor', (_name, mark) => {
        const { selection, rows } = makeListOf(ordered);
        for (const row of rows) row.removeAttribute('tabindex');
        mark(rows[1]);

        clickOn(rows[3], { shiftKey: true });

        expect(selection.selectedKeys).toEqual(['b', 'c', 'd']);
    });

    test('with no anchor at all the clicked row is the whole range', () => {
        const { selection, rows } = makeListOf(ordered);
        for (const row of rows) row.removeAttribute('tabindex');

        clickOn(rows[3], { shiftKey: true });

        expect(selection.selectedKeys).toEqual(['d']);
    });

    test('the anchor is the row that had focus when the press began, because the press moves the focus to the clicked row', () => {
        const { selection, rows } = makeListOf(ordered);
        rows[0].focus();

        pointer(rows[3], 'pointerdown', { pointerType: 'mouse', shiftKey: true });
        rows[3].focus();
        rows[0].setAttribute('tabindex', '-1');
        rows[3].setAttribute('tabindex', '0');
        clickOn(rows[3], { shiftKey: true });

        expect(selection.selectedKeys).toEqual(['a', 'b', 'c', 'd']);
    });

    test('the anchor of a range outside the mode is the row that began it, and the range does not move it', () => {
        const { selection, rows } = makeListOf(ordered);
        rows[1].focus();
        clickOn(rows[2], { shiftKey: true });
        selection.select(['b']);

        clickOn(rows[4], { shiftKey: true });

        expect(selection.selectedKeys).toEqual(['b', 'c', 'd', 'e']);
    });
});

describe('selection mode ranges inside the mode', () => {
    const ordered = ['a', 'b', 'c', 'd', 'e'];

    test('a range takes the state of the anchor, which is selected, and keeps every other item', () => {
        const { selection, rows } = makeListOf(ordered);
        selection.enter('a');
        clickOn(rows[4]);
        clickOn(rows[2], { shiftKey: true });

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'c', 'd', 'e']));
    });

    test('a range takes the state of the anchor, which is cleared, and keeps every other item', () => {
        const { selection, rows } = makeListOf(ordered);
        selection.enter();
        selection.selectAll();
        clickOn(rows[2]);
        clickOn(rows[4], { shiftKey: true });

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'b']));
    });

    test('a range does not move the anchor: the click before it does', () => {
        const { selection, rows } = makeListOf(ordered);
        selection.enter('a');
        clickOn(rows[3]);
        clickOn(rows[1], { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'd', 'b', 'c']);

        selection.select(['a', 'd']);
        clickOn(rows[4], { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'd', 'e']);
    });
});

describe('selection mode keys', () => {
    const ordered = ['a', 'b', 'c', 'd', 'e'];

    function makeFocused(options = {}) {
        const made = makeListOf(ordered, options);
        const focus = bindListFocus(made.list, { rowSelector: '[data-sb-list-key]' });
        cleanups.push(() => focus.destroy());
        return made;
    }

    test('Shift+ArrowDown outside the mode enters it and selects from the row where focus started to the row that takes focus', () => {
        const { selection, rows } = makeFocused();
        rows[1].focus();

        keydown(rows[1], 'ArrowDown', { shiftKey: true });

        expect(document.activeElement).toBe(rows[2]);
        expect(selection.isActive).toBe(true);
        expect(selection.selectedKeys).toEqual(['b', 'c']);

        keydown(rows[2], 'ArrowDown', { shiftKey: true });
        expect(document.activeElement).toBe(rows[3]);
        expect(selection.selectedKeys).toEqual(['b', 'c', 'd']);
    });

    test('Shift+ArrowDown keeps the focus on the rows, so that the next key goes on from there', () => {
        const { selection, rows } = makeFocused();
        rows[0].focus();

        keydown(rows[0], 'ArrowDown', { shiftKey: true });

        expect(selection.cancelButton).not.toBeNull();
        expect(document.activeElement).toBe(rows[1]);
    });

    test.each([
        ['Shift+End', 'End', 1, ['b', 'c', 'd', 'e']],
        ['Shift+Home', 'Home', 3, ['a', 'b', 'c', 'd']],
        ['Shift+ArrowUp', 'ArrowUp', 3, ['c', 'd']],
    ])('%s extends from the row where focus started, in the mode', (_name, key, start, expected) => {
        const { selection, rows } = makeFocused();
        selection.enter(ordered[start]);
        rows[start].focus();

        keydown(rows[start], key, { shiftKey: true });

        expect(new Set(selection.selectedKeys)).toEqual(new Set(expected));
    });

    test('Shift+ArrowRight and Shift+ArrowLeft extend along a line of cards, where the keys alone step between cards', () => {
        // With no layout every row has the same top, which is what a line of cards looks like.
        const { selection, rows } = makeFocused();
        rows[1].focus();

        keydown(rows[1], 'ArrowRight', { shiftKey: true });
        keydown(rows[2], 'ArrowRight', { shiftKey: true });
        expect(document.activeElement).toBe(rows[3]);
        expect(selection.selectedKeys).toEqual(['b', 'c', 'd']);

        rows[1].focus();
        keydown(rows[1], 'ArrowLeft', { shiftKey: true });
        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'b', 'c', 'd']));
    });

    test('a key that a box around the list answers first still extends: a windowed list moves the focus itself and stops the key', () => {
        const { selection, list, rows } = makeListOf(ordered);
        const box = document.createElement('div');
        list.before(box);
        box.append(list);
        box.addEventListener('keydown', event => {
            if (event.key !== 'End') return;
            event.preventDefault();
            event.stopPropagation();
            rows[4].focus();
        }, true);
        rows[1].focus();

        keydown(rows[1], 'End', { shiftKey: true });

        expect(selection.isActive).toBe(true);
        expect(selection.selectedKeys).toEqual(['b', 'c', 'd', 'e']);
    });

    test('Shift+Arrow inside the mode takes the state of the anchor and does not move it', () => {
        const { selection, rows } = makeFocused();
        selection.enter('b');
        rows[1].focus();

        keydown(rows[1], 'ArrowDown', { shiftKey: true });
        keydown(rows[2], 'ArrowDown', { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['b', 'c', 'd']);

        clickOn(rows[4], { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['b', 'c', 'd', 'e']);
    });

    test('Shift+ArrowDown clears a range from its cleared anchor and preserves items outside it', () => {
        const { selection, rows } = makeFocused();
        selection.enter();
        selection.selectAll();
        clickOn(rows[2]);
        rows[2].focus();

        keydown(rows[2], 'ArrowDown', { shiftKey: true });

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'b', 'e']));
    });

    test('Shift+ArrowDown on the last row moves nothing and starts nothing', () => {
        const { selection, rows } = makeFocused();
        rows[4].focus();

        keydown(rows[4], 'ArrowDown', { shiftKey: true });

        expect(selection.isActive).toBe(false);
        expect(document.activeElement).toBe(rows[4]);
    });

    test('Shift+Arrow from a text field in a row belongs to the field', () => {
        const { selection, rows } = makeFocused();
        const input = document.createElement('input');
        rows[1].append(input);
        input.focus();

        keydown(input, 'ArrowDown', { shiftKey: true });
        rows[2].focus();

        expect(selection.isActive).toBe(false);
    });

    test('a focus move that no Shift key began does not extend the selection', () => {
        const { selection, rows } = makeFocused();
        selection.enter('a');
        rows[3].focus();

        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('entryGestures: false leaves Shift+Arrow outside the mode a plain move', () => {
        const { selection, rows } = makeFocused({ entryGestures: false });
        rows[1].focus();

        keydown(rows[1], 'ArrowDown', { shiftKey: true });

        expect(document.activeElement).toBe(rows[2]);
        expect(selection.isActive).toBe(false);
    });

    test('Ctrl+Space on a row outside the mode enters it with that row and leaves the focus on the row', () => {
        const { selection, rows } = makeFocused();
        rows[2].focus();

        const event = keydown(rows[2], ' ', { ctrlKey: true });

        expect(event.defaultPrevented).toBe(true);
        expect(selection.selectedKeys).toEqual(['c']);
        expect(document.activeElement).toBe(rows[2]);
    });

    test('Ctrl+Space toggles the row inside the mode', () => {
        const { selection, rows } = makeFocused();
        selection.enter('a');

        keydown(rows[2], ' ', { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'c']);
        keydown(rows[2], ' ', { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('Ctrl+Space does nothing on an Apple platform, where it switches the input source', () => {
        setPlatform('MacIntel');
        const { selection, rows } = makeFocused();

        const event = keydown(rows[2], ' ', { ctrlKey: true });
        expect(event.defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);

        selection.enter('a');
        keydown(rows[2], ' ', { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('Space toggles in the mode, and Space outside the mode starts nothing', () => {
        const { selection, rows } = makeFocused();

        expect(keydown(rows[0], ' ').defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);
        selection.enter();
        keydown(rows[1], ' ');
        expect(selection.selectedKeys).toEqual(['b']);
    });

    test('Shift+Space and Shift+Return take no range', () => {
        const { selection, rows } = makeFocused();
        selection.enter();
        keydown(rows[0], ' ');
        keydown(rows[3], ' ', { shiftKey: true });
        keydown(rows[4], 'Enter', { shiftKey: true });

        expect(new Set(selection.selectedKeys)).toEqual(new Set(['a', 'd', 'e']));
    });

    test('Ctrl+A on a row outside the mode enters it with every item, and the focus stays', () => {
        const { selection, rows } = makeFocused();
        rows[1].focus();

        const event = keydown(rows[1], 'a', { ctrlKey: true });

        expect(event.defaultPrevented).toBe(true);
        expect(selection.isActive).toBe(true);
        expect(selection.selectedKeys).toEqual(ordered);
        expect(document.activeElement).toBe(rows[1]);
    });

    test('Command+A does the same on an Apple platform', () => {
        setPlatform('MacIntel');
        const { selection, rows } = makeFocused();

        keydown(rows[1], 'a', { metaKey: true });

        expect(selection.selectedKeys).toEqual(ordered);
    });

    test('Ctrl+A in a text field of a row keeps the text of the field, outside the mode as well', () => {
        const { selection, rows } = makeFocused();
        const input = document.createElement('input');
        rows[1].append(input);

        expect(keydown(input, 'a', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);
    });

    test.each([
        ['an input', () => document.createElement('input')],
        ...['', 'true', 'plaintext-only'].map(value => [`contenteditable="${value}"`, () => {
            const node = document.createElement('div');
            node.setAttribute('contenteditable', value);
            return node;
        }]),
    ])('Ctrl+A and Shift+Ctrl+A in %s of a row keep the text of the field inside the mode', (_name, makeField) => {
        const { selection, rows } = makeFocused();
        const field = makeField();
        rows[1].append(field);
        selection.enter('a');

        expect(keydown(field, 'a', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(keydown(field, 'A', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('Shift+Ctrl+A clears the selection and keeps the mode', () => {
        const { selection, rows } = makeFocused();
        selection.enter('a');
        selection.selectAll();

        const event = keydown(rows[1], 'A', { ctrlKey: true, shiftKey: true });

        expect(event.defaultPrevented).toBe(true);
        expect(selection.isActive).toBe(true);
        expect(selection.selectedKeys).toEqual([]);
    });

    test('Shift+Ctrl+A outside the mode leaves the mode as it is and the key to the page', () => {
        const { selection, rows } = makeFocused();

        const event = keydown(rows[1], 'A', { ctrlKey: true, shiftKey: true });

        expect(event.defaultPrevented).toBe(false);
        expect(selection.isActive).toBe(false);
    });

    test('Shift+Ctrl+A in a text field keeps the text of the field', () => {
        const { selection, rows } = makeFocused();
        const input = document.createElement('input');
        rows[1].append(input);
        selection.enter('a');

        expect(keydown(input, 'A', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
        expect(selection.selectedKeys).toEqual(['a']);
    });
});

describe('selection mode items that cannot be selected', () => {
    const ordered = ['a', 'b', 'c', 'd', 'e'];
    const open = new Set(['c']);

    function makeGuarded(options = {}) {
        return makeListOf(ordered, { isSelectable: key => !open.has(key), ...options });
    }

    test('an item that cannot be selected gets an insensitive check, and a click on it changes nothing', () => {
        const { selection, rows } = makeGuarded();
        selection.enter('a');

        const check = rows[2].querySelector('.sb-selection-check');
        expect(check.disabled).toBe(true);
        expect(check.getAttribute('aria-disabled')).toBe('true');
        expect(rows[0].querySelector('.sb-selection-check').disabled).toBe(false);
        clickOn(rows[2]);
        keydown(rows[2], ' ');
        expect(selection.selectedKeys).toEqual(['a']);
        expect(rows[2].classList.contains('is-selection-selected')).toBe(false);
    });

    test('the row stays a row that the keys reach: only its check is insensitive', () => {
        const { rows, selection } = makeGuarded();
        selection.enter('a');

        expect(rows[2].getAttribute('aria-disabled')).toBeNull();
        expect(rows[2].dataset.sbUnselectable).toBe('true');
    });

    test('the reason is the name that explains the check', () => {
        const { selection, rows } = makeGuarded({ unselectableReason: key => (key === 'c' ? 'Open chat' : '') });
        selection.enter('a');

        const check = rows[2].querySelector('.sb-selection-check');
        expect(check.title).toBe('Open chat');
        expect(check.getAttribute('aria-description')).toBe('Open chat');
        expect(rows[1].querySelector('.sb-selection-check').title).toBe('');
    });

    test('Select All, Ctrl+A and a range pass over it, and the count leaves it out', () => {
        const { selection, rows } = makeGuarded();
        selection.enter();
        selection.selectAll();
        expect(selection.selectedKeys).toEqual(['a', 'b', 'd', 'e']);
        expect(selection.count).toBe(4);

        selection.clear();
        clickOn(rows[0]);
        clickOn(rows[4], { shiftKey: true });
        expect(selection.selectedKeys).toEqual(['a', 'b', 'd', 'e']);
        expect(selection.selectionTitle.textContent).toBe('4 selected');
    });

    test('the Select All button counts the items it can take, so that it reads as all selected', () => {
        const { selection } = makeGuarded();
        selection.enter();
        selection.selectAll();

        expect(selection.selectAllButton.getAttribute('aria-pressed')).toBe('true');
        selection.selectAllButton.click();
        expect(selection.selectedKeys).toEqual([]);
    });

    test('select() and toggle() take only the items that can be selected', () => {
        const { selection } = makeGuarded();
        selection.enter();

        selection.select(['a', 'c']);
        expect(selection.selectedKeys).toEqual(['a']);
        selection.toggle('c');
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('entering with an item that cannot be selected selects nothing', () => {
        const { selection } = makeGuarded();

        selection.enter('c');

        expect(selection.isActive).toBe(true);
        expect(selection.selectedKeys).toEqual([]);
    });

    test('a modifier click or Ctrl+Space on such an item outside the mode starts nothing and does not open the item', () => {
        const { selection, rows, list } = makeGuarded();
        const opened = jest.fn();
        list.addEventListener('click', opened);
        list.addEventListener('keydown', opened);
        rows[2].focus();

        for (const init of [{ ctrlKey: true }, { shiftKey: true }]) expect(clickOn(rows[2], init).defaultPrevented).toBe(true);
        expect(keydown(rows[2], ' ', { ctrlKey: true }).defaultPrevented).toBe(true);

        expect(opened).not.toHaveBeenCalled();
        expect(selection.isActive).toBe(false);
    });

    test('Shift+click across such an item outside the mode selects the rest of its range', () => {
        const { selection, rows } = makeGuarded();
        rows[0].focus();

        clickOn(rows[3], { shiftKey: true });

        expect(selection.selectedKeys).toEqual(['a', 'b', 'd']);
    });

    test('decorate drops an item that stopped being selectable', () => {
        const unselectable = new Set();
        const { selection } = makeListOf(ordered, { isSelectable: key => !unselectable.has(key) });
        selection.enter('a');
        selection.select(['a', 'b']);

        unselectable.add('b');
        selection.decorate();

        expect(selection.selectedKeys).toEqual(['a']);
    });
});

describe('selection mode while an action runs', () => {
    test('setBusy makes the action bar inert, marks the list busy and disables Select All', () => {
        const { selection, list, actionBar, onActivate } = makeListOf(['a', 'b']);
        selection.enter('a');

        selection.setBusy(true);

        expect(selection.isBusy).toBe(true);
        expect(actionBar.inert).toBe(true);
        expect(list.getAttribute('aria-busy')).toBe('true');
        expect(selection.selectAllButton.disabled).toBe(true);
        expect(actionBar.querySelector('.sb-selection-action').disabled).toBe(true);
        actionBar.querySelector('.sb-selection-action').click();
        expect(onActivate).not.toHaveBeenCalled();

        selection.setBusy(false);
        expect(selection.isBusy).toBe(false);
        expect(actionBar.inert).toBe(false);
        expect(list.hasAttribute('aria-busy')).toBe(false);
        expect(selection.selectAllButton.disabled).toBe(false);
        expect(actionBar.querySelector('.sb-selection-action').disabled).toBe(false);
    });

    test('the button of the action that runs shows the spinner, and the others none', () => {
        const actions = [
            { id: 'export', label: 'Export', icon: 'fa-solid fa-file-export', onActivate: jest.fn() },
            { id: 'remove', label: 'Remove', icon: 'fa-solid fa-trash', danger: true, onActivate: jest.fn() },
        ];
        const { selection, actionBar } = makeListOf(['a', 'b'], { actions });
        selection.enter('a');

        selection.setBusy(true, 'remove');

        const spinner = actionBar.querySelector('[data-action-id="remove"] .sb-spinner');
        expect(spinner).not.toBeNull();
        expect(spinner.classList.contains('sb-spinner--delayed')).toBe(true);
        expect(actionBar.querySelector('[data-action-id="export"] .sb-spinner')).toBeNull();
        selection.setBusy(false);
        expect(actionBar.querySelector('.sb-spinner')).toBeNull();
    });

    test('the keys of Select All and Deselect All do nothing while busy', () => {
        const { selection, rows } = makeListOf(['a', 'b', 'c']);
        selection.enter('a');
        selection.setBusy(true);

        keydown(rows[0], 'a', { ctrlKey: true });
        expect(selection.selectedKeys).toEqual(['a']);
        keydown(rows[0], 'A', { ctrlKey: true, shiftKey: true });
        expect(selection.selectedKeys).toEqual(['a']);
    });

    test('Cancel is insensitive and Escape does nothing, so the mode and the busy state last until the run ends', () => {
        const { selection, rows, onExit } = makeListOf(['a', 'b']);
        selection.enter('a');
        selection.setBusy(true);

        expect(selection.cancelButton.disabled).toBe(true);
        selection.cancelButton.click();
        rows[0].focus();
        expect(keydown(rows[0], 'Escape').defaultPrevented).toBe(true);
        expect([selection.isActive, selection.isBusy]).toEqual([true, true]);
        expect(onExit).not.toHaveBeenCalled();

        selection.setBusy(false);
        expect(selection.cancelButton.disabled).toBe(false);
        keydown(rows[0], 'Escape');
        expect(selection.isActive).toBe(false);
    });

    test('a row takes no click, range or key while an action runs, and does not open', () => {
        const { selection, rows, list } = makeListOf(['a', 'b', 'c']);
        const focus = bindListFocus(list, { rowSelector: '[data-sb-list-key]' });
        cleanups.push(() => focus.destroy());
        const opened = jest.fn();
        list.addEventListener('click', opened);
        selection.enter('a');
        selection.setBusy(true);

        for (const init of [{}, { ctrlKey: true }, { shiftKey: true }]) clickOn(rows[1], init);
        const check = rows[1].querySelector('.sb-selection-check');
        check.click();
        rows[1].focus();
        for (const key of [' ', 'Enter']) {
            expect(keydown(rows[1], key).defaultPrevented).toBe(true);
            expect(selection.selectedKeys).toEqual(['a']);
        }
        keydown(rows[1], 'ArrowDown', { shiftKey: true });

        expect(document.activeElement).toBe(rows[2]);
        expect(selection.selectedKeys).toEqual(['a']);
        expect(check.checked).toBe(false);
        expect(opened).not.toHaveBeenCalled();
    });

    test.each(['cancelButton', 'selectAllButton'])('focus that the lock takes from the %s returns to it when the run ends and the mode stays', name => {
        const { selection, list } = makeListOf(['a', 'b']);
        selection.enter('a');
        const button = selection[name];
        button.focus();

        selection.setBusy(true, 'remove');
        // A browser takes the focus from a button that turns insensitive; jsdom leaves it there.
        list.focus();
        selection.setBusy(false);

        expect(document.activeElement).toBe(button);
    });

    test('Select All gives its enabled state back after a re-render, and a list that is not in the mode takes no busy state', () => {
        const { selection, actionBar, list } = makeListOf(['a', 'b']);

        selection.setBusy(true);
        expect(selection.isBusy).toBe(false);
        expect(list.hasAttribute('aria-busy')).toBe(false);

        selection.enter('a');
        selection.setBusy(true);
        selection.decorate();
        expect(actionBar.inert).toBe(true);
        selection.exit();
        expect(selection.isBusy).toBe(false);
        expect(list.hasAttribute('aria-busy')).toBe(false);
        expect(actionBar.inert).toBe(false);
    });

    test('focus that was on the action returns to it when the run ends and the mode stays', () => {
        const { selection, actionBar } = makeListOf(['a', 'b']);
        selection.enter('a');
        const button = actionBar.querySelector('.sb-selection-action');
        button.focus();

        selection.setBusy(true, 'remove');
        selection.setBusy(false);

        expect(document.activeElement).toBe(button);
    });
});
