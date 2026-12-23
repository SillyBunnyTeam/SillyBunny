/** @jest-environment jsdom */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const { createListHeader, foldedHeaderItems, watchHeaderButton } = await import('../../../public/scripts/sillybunny-editor/list-header.js');

beforeEach(() => {
    document.body.replaceChildren();
});

function actions() {
    return [
        { id: 'search', label: 'Search', icon: 'magnifying-glass', toggle: true, overflowPriority: 1, onActivate: jest.fn() },
        { id: 'sort', label: 'Sort', icon: 'arrow-down-wide-short', menu: true, overflowPriority: 0, onActivate: jest.fn() },
        { id: 'more', label: 'Actions', icon: 'ellipsis-vertical', menu: true, onActivate: jest.fn() },
    ];
}

describe('createListHeader', () => {
    test('a split button has two separate actions and focus stops, and folds as one', () => {
        const controls = actions();
        const main = { id: 'view', label: 'Grid View', icon: 'table-cells-large', onActivate: jest.fn() };
        controls[1].main = main;
        const header = createListHeader({ title: 'Characters', actions: controls });
        const view = header.button('view');
        const arrow = header.button('sort');
        const split = arrow.parentElement;
        expect([...split.children]).toEqual([view, arrow]);
        expect([view.tabIndex, arrow.tabIndex]).toEqual([0, 0]);
        expect(arrow.getAttribute('aria-haspopup')).toBe('menu');
        expect(arrow.getAttribute('aria-expanded')).toBe('false');
        view.click();
        expect(main.onActivate).toHaveBeenCalledWith(view);
        expect(controls[1].onActivate).not.toHaveBeenCalled();
        arrow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
        expect(controls[1].onActivate).toHaveBeenCalledWith(arrow);
        header.setOverflowed(['sort']);
        expect(split.hidden).toBe(true);
        header.setOverflowed([]);
        expect(split.hidden).toBe(false);
        header.destroy();
        arrow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
        expect(controls[1].onActivate).toHaveBeenCalledTimes(1);
    });

    test('a narrow header offers the same menu on More until the button fits again', () => {
        const header = createListHeader({ title: 'List', actions: actions() });
        const sort = header.button('sort');
        const more = header.button('more');
        const title = header.element.querySelector('.sb-list-header__title');
        // With one more pixel for rounding, the name needs 90px.
        Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 89 });
        const open = jest.fn();
        const previous = window.ResizeObserver;
        let measure;
        const disconnect = jest.fn();
        window.ResizeObserver = class {
            constructor(callback) { measure = callback; }
            observe() {}
            disconnect = disconnect;
        };
        try {
            const stop = watchHeaderButton({ bar: header.element, button: sort, controls: [more, header.button('search')], title });
            measure([more, header.button('search')].map(target => ({ target, contentRect: { width: 44 } })));
            measure([{ target: header.element, contentRect: { width: 221 } }]);
            expect(sort.hidden).toBe(true);
            const [item] = foldedHeaderItems(sort, more, open);
            expect(item.label).toBe('Sort');
            item.onSelect();
            expect(open).toHaveBeenCalledWith(more);
            measure([{ target: header.element, contentRect: { width: 222 } }]);
            expect(sort.hidden).toBe(false);
            expect(foldedHeaderItems(sort, more, open)).toEqual([]);
            stop();
            expect(disconnect).toHaveBeenCalled();
        } finally {
            window.ResizeObserver = previous;
        }
    });

    /** Watches Sort in a header whose name is 10px a letter, with 44px buttons and no gaps, and returns the observer callback. */
    function watchSort(header) {
        const title = header.element.querySelector('.sb-list-header__title');
        Object.defineProperty(title, 'scrollWidth', { configurable: true, get: () => title.textContent.length * 10 });
        let measure;
        window.ResizeObserver = class {
            constructor(callback) { measure = callback; }
            observe() {}
            disconnect() {}
        };
        const controls = [header.button('more'), header.button('search')];
        const stop = watchHeaderButton({ bar: header.element, button: header.button('sort'), controls, title, menu: header.button('more') });
        measure(controls.map(target => ({ target, contentRect: { width: 44 } })));
        return { title, measure, stop };
    }

    test('a name that grows or shrinks fits again without a resize, and keeps the same result on a second fit', async () => {
        const previous = window.ResizeObserver;
        try {
            const header = createListHeader({ title: 'List', actions: actions() });
            const sort = header.button('sort');
            const { measure, stop } = watchSort(header);
            // "List" needs 41px, so the bar needs 41 + 44 + 44 + 44 = 173px.
            for (let fit = 0; fit < 2; fit++) {
                measure([{ target: header.element, contentRect: { width: 173 } }]);
                expect(sort.hidden).toBe(false);
            }
            header.setTitle('Lists');
            await Promise.resolve();
            expect(sort.hidden).toBe(true);
            header.setTitle('List');
            await Promise.resolve();
            expect(sort.hidden).toBe(false);
            stop();
        } finally {
            window.ResizeObserver = previous;
        }
    });

    test('a larger text size, which resizes the name, fits again', () => {
        const previous = window.ResizeObserver;
        try {
            const header = createListHeader({ title: 'List', actions: actions() });
            const { title, measure, stop } = watchSort(header);
            measure([{ target: header.element, contentRect: { width: 173 } }]);
            expect(header.button('sort').hidden).toBe(false);
            Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 60 });
            measure([{ target: title, contentRect: { width: 60 } }]);
            expect(header.button('sort').hidden).toBe(true);
            stop();
        } finally {
            window.ResizeObserver = previous;
        }
    });

    test.each([1, 0.96])('a subtitle that is wider than the name takes no room from the button (window at scale %p)', scale => {
        const previous = window.ResizeObserver;
        const previousRect = Range.prototype.getBoundingClientRect;
        try {
            const header = createListHeader({ title: 'List', subtitle: '1 on · 14 tokens', actions: actions() });
            const { title, measure, stop } = watchSort(header);
            // The subtitle stretches the box of the title to 120px, and the name in it is 40px wide.
            for (const property of ['scrollWidth', 'clientWidth', 'offsetWidth']) Object.defineProperty(title, property, { configurable: true, value: 120 });
            title.getBoundingClientRect = () => ({ width: 120 * scale });
            Range.prototype.getBoundingClientRect = () => ({ width: 40 * scale });
            // The name needs 41px, and the three buttons 132px.
            measure([{ target: header.element, contentRect: { width: 174 } }]);
            expect(header.button('sort').hidden).toBe(false);
            measure([{ target: header.element, contentRect: { width: 172 } }]);
            expect(header.button('sort').hidden).toBe(true);
            stop();
        } finally {
            window.ResizeObserver = previous;
            Range.prototype.getBoundingClientRect = previousRect;
        }
    });

    test('a title button counts its padding and the chevron beside the name', () => {
        const previous = window.ResizeObserver;
        try {
            const header = createListHeader({ title: 'List', actions: actions(), titleButton: { label: 'Books', onActivate: jest.fn() } });
            // Styled as the World Info sheet styles it: a row with a 6px gap, no border, and 6px of padding at its end.
            Object.assign(header.titleButton.style, { display: 'inline-flex', columnGap: '6px', padding: '0 6px 0 0', border: '0' });
            const chevron = header.titleButton.querySelector('.fa-chevron-down');
            chevron.getClientRects = () => [{}];
            chevron.getBoundingClientRect = () => ({ width: 10 });
            const { measure, stop } = watchSort(header);
            // "List" needs 41px, the button adds 6px of padding and a 10px chevron 6px away: 63 + 44 + 44 + 44 = 195px.
            measure([{ target: header.element, contentRect: { width: 195 } }]);
            expect(header.button('sort').hidden).toBe(false);
            measure([{ target: header.element, contentRect: { width: 194 } }]);
            expect(header.button('sort').hidden).toBe(true);
            stop();
        } finally {
            window.ResizeObserver = previous;
        }
    });

    test('a button that folds while it has the focus gives the focus to More, and other focus stays', () => {
        const previous = window.ResizeObserver;
        try {
            const header = createListHeader({ title: 'List', actions: actions() });
            document.body.append(header.element);
            const { measure, stop } = watchSort(header);
            measure([{ target: header.element, contentRect: { width: 173 } }]);
            header.button('sort').focus();
            measure([{ target: header.element, contentRect: { width: 172 } }]);
            expect(header.button('sort').hidden).toBe(true);
            expect(document.activeElement).toBe(header.button('more'));
            measure([{ target: header.element, contentRect: { width: 173 } }]);
            header.button('search').focus();
            measure([{ target: header.element, contentRect: { width: 172 } }]);
            expect(document.activeElement).toBe(header.button('search'));
            stop();
        } finally {
            window.ResizeObserver = previous;
        }
    });

    test('setOverflowed gives the focus of a folding split button, either part, to the menu', () => {
        const controls = actions();
        controls[1].main = { id: 'view', label: 'Grid View', icon: 'table-cells-large', onActivate: jest.fn() };
        const header = createListHeader({ title: 'Characters', actions: controls });
        document.body.append(header.element);
        for (const part of ['view', 'sort']) {
            header.setOverflowed([], header.button('more'));
            header.button(part).focus();
            header.setOverflowed(['sort'], header.button('more'));
            expect(document.activeElement).toBe(header.button('more'));
        }
        header.setOverflowed([], header.button('more'));
        header.button('search').focus();
        header.setOverflowed(['sort'], header.button('more'));
        expect(document.activeElement).toBe(header.button('search'));
    });

    test('titleBadges follow the title on its own row and leave the subtitle under both', () => {
        const badge = document.createElement('span');
        badge.hidden = true;
        const { element } = createListHeader({ title: 'Prompts', subtitle: 'Default', titleBadges: [badge] });
        const titles = element.querySelector('.sb-list-header__titles');
        const row = titles.querySelector(':scope > .sb-list-header__lead');

        expect([...row.children]).toEqual([row.querySelector('.sb-list-header__title'), badge]);
        expect([...titles.children]).toEqual([row, titles.querySelector('.sb-list-header__subtitle')]);
    });

    test('builds the shared header structure and preserves supplied title text', () => {
        const header = createListHeader({ title: 'Characters', subtitle: '3 characters', className: 'character-header custom-header' });
        const { element } = header;
        const titles = element.querySelector('.sb-list-header__titles');
        const title = titles.querySelector('.sb-list-header__title');
        const subtitle = titles.querySelector('.sb-list-header__subtitle');
        const spacer = element.querySelector('.sb-list-header__spacer');

        expect(element.matches('header.sb-list-header.character-header.custom-header')).toBe(true);
        expect(titles.tagName).toBe('DIV');
        expect(title.tagName).toBe('SPAN');
        expect(subtitle.tagName).toBe('SPAN');
        expect(title.textContent).toBe('Characters');
        expect(subtitle.textContent).toBe('3 characters');
        expect([...titles.children]).toEqual([title, subtitle]);
        expect(spacer.tagName).toBe('SPAN');
        expect(spacer.getAttribute('aria-hidden')).toBe('true');
        expect([...element.children]).toEqual([titles, spacer]);
        expect(header.button('missing')).toBeNull();
    });

    test('creates ordered flat icon buttons with caller-provided labels and priorities', () => {
        const controls = actions();
        const header = createListHeader({ title: 'Characters', actions: controls });
        const buttons = [...header.element.querySelectorAll('button')];

        expect(buttons.map(button => button.dataset.actionId)).toEqual(['search', 'sort', 'more']);
        expect([...header.element.children].slice(2)).toEqual(buttons);
        for (const [index, button] of buttons.entries()) {
            expect(header.button(controls[index].id)).toBe(button);
            expect(button.matches('button.sb-list-header__button[type="button"]')).toBe(true);
            expect(button.getAttribute('aria-label')).toBe(controls[index].label);
            expect(button.title).toBe(controls[index].label);
            expect(button.children).toHaveLength(1);
            expect(button.firstChild.matches(`i.fa-solid.fa-${controls[index].icon}[aria-hidden="true"]`)).toBe(true);
            expect(button.textContent).toBe('');
        }
        expect(buttons[0].dataset.overflowPriority).toBe('1');
        expect(buttons[1].dataset.overflowPriority).toBe('0');
        expect(buttons[2].hasAttribute('data-overflow-priority')).toBe(false);
    });

    test('sets menu and toggle accessibility attributes only when requested', () => {
        const header = createListHeader({
            title: 'Characters',
            actions: [
                ...actions(),
                { id: 'selected', label: 'Selected', icon: 'check', toggle: true, pressed: true, onActivate: jest.fn() },
                { id: 'new', label: 'New', icon: 'plus', onActivate: jest.fn() },
            ],
        });

        expect(header.button('search').getAttribute('aria-pressed')).toBe('false');
        expect(header.button('search').hasAttribute('aria-haspopup')).toBe(false);
        expect(header.button('search').hasAttribute('aria-expanded')).toBe(false);
        expect(header.button('sort').getAttribute('aria-haspopup')).toBe('menu');
        expect(header.button('sort').getAttribute('aria-expanded')).toBe('false');
        expect(header.button('sort').hasAttribute('aria-pressed')).toBe(false);
        expect(header.button('selected').getAttribute('aria-pressed')).toBe('true');
        expect(header.button('new').hasAttribute('aria-haspopup')).toBe(false);
        expect(header.button('new').hasAttribute('aria-expanded')).toBe(false);
        expect(header.button('new').hasAttribute('aria-pressed')).toBe(false);
    });

    test('passes the action button to onActivate, including clicks on its icon', () => {
        const controls = actions();
        const header = createListHeader({ title: 'Characters', actions: controls });

        header.button('search').click();
        header.button('sort').firstElementChild.dispatchEvent(new MouseEvent('click', { bubbles: true }));

        expect(controls[0].onActivate).toHaveBeenCalledWith(header.button('search'));
        expect(controls[0].onActivate).toHaveBeenCalledTimes(1);
        expect(controls[1].onActivate).toHaveBeenCalledWith(header.button('sort'));
        expect(controls[2].onActivate).not.toHaveBeenCalled();
        expect(header.button('search').getAttribute('aria-pressed')).toBe('false');
        expect(header.button('sort').getAttribute('aria-expanded')).toBe('false');
    });

    test('updates title and subtitle text without replacing their elements or action buttons', () => {
        const header = createListHeader({ title: 'Characters', actions: actions() });
        const title = header.element.querySelector('.sb-list-header__title');
        const subtitle = header.element.querySelector('.sb-list-header__subtitle');
        const search = header.button('search');

        expect(subtitle.textContent).toBe('');
        header.setTitle('Groups');
        header.setSubtitle('2 groups');

        expect(header.element.querySelector('.sb-list-header__title')).toBe(title);
        expect(header.element.querySelector('.sb-list-header__subtitle')).toBe(subtitle);
        expect(title.textContent).toBe('Groups');
        expect(subtitle.textContent).toBe('2 groups');
        expect(header.button('search')).toBe(search);
        header.setSubtitle('');
        expect(subtitle.textContent).toBe('');
    });

    test('renders updated title and subtitle strings as text rather than HTML', () => {
        const header = createListHeader({ title: 'Characters' });

        header.setTitle('<strong>Groups</strong>');
        header.setSubtitle('<img src=x>');

        expect(header.element.querySelector('.sb-list-header__title').textContent).toBe('<strong>Groups</strong>');
        expect(header.element.querySelector('.sb-list-header__subtitle').textContent).toBe('<img src=x>');
        expect(header.element.querySelector('strong, img')).toBeNull();
    });

    test('puts the titles and a chevron in one picker button when asked, with caller classes on every part', () => {
        const open = jest.fn();
        const sort = jest.fn();
        const header = createListHeader({
            title: 'Book', subtitle: '3 entries', className: 'book-header', titleClassName: 'book-name', subtitleClassName: 'book-count',
            titleButton: { label: 'Books', className: 'book-switcher', onActivate: open },
            actions: [{ id: 'sort', label: 'Sort', icon: 'arrow-down-wide-short', menu: true, className: 'sort-button', onActivate: sort }],
        });
        const { titleButton } = header;

        expect(titleButton.matches('button.sb-list-header__title-button.book-switcher[type="button"][aria-haspopup="dialog"][aria-expanded="false"]')).toBe(true);
        expect(titleButton.getAttribute('aria-label')).toBe('Book 3 entries, Books');
        expect(titleButton.textContent).toBe('Book 3 entries');
        expect(titleButton.title).toBe('Books');
        expect([...header.element.children].map(node => node.className.split(' ')[0])).toEqual(['sb-list-header__title-button', 'sb-list-header__spacer', 'sb-list-header__button']);
        expect(titleButton.querySelector('.sb-list-header__titles > .sb-list-header__title.book-name').textContent).toBe('Book');
        expect(titleButton.querySelector('.sb-list-header__subtitle.book-count').textContent).toBe('3 entries');
        expect(titleButton.lastElementChild.matches('i.fa-solid.fa-chevron-down[aria-hidden="true"]')).toBe(true);
        expect(header.button('sort').classList.contains('sort-button')).toBe(true);

        titleButton.click();
        header.button('sort').click();
        expect(open).toHaveBeenCalledWith(titleButton);
        expect(sort).toHaveBeenCalledWith(header.button('sort'));
        header.destroy();
        titleButton.click();
        expect(open).toHaveBeenCalledTimes(1);
    });

    test('names the picker button by its visible text first and keeps the name current', () => {
        const header = createListHeader({ title: 'Book', subtitle: '3 entries', titleButton: { label: 'Books', onActivate: jest.fn() } });
        const { titleButton } = header;

        header.setTitle('Other Book');
        expect(titleButton.getAttribute('aria-label')).toBe('Other Book 3 entries, Books');
        header.setSubtitle('1 entry');
        expect(titleButton.getAttribute('aria-label')).toBe('Other Book 1 entry, Books');
        header.setSubtitleHidden(true);
        expect(titleButton.getAttribute('aria-label')).toBe('Other Book, Books');
        header.setTitle('');
        expect(titleButton.getAttribute('aria-label')).toBe('Books');
        expect(titleButton.title).toBe('Books');
    });

    test('has no title button by default and hides only the subtitle on request', () => {
        const header = createListHeader({ title: 'Characters', subtitle: '3' });

        expect(header.titleButton).toBeNull();
        expect(header.element.firstElementChild.matches('.sb-list-header__titles')).toBe(true);
        header.setSubtitleHidden(true);
        expect(header.element.querySelector('.sb-list-header__subtitle').hidden).toBe(true);
        expect(header.element.querySelector('.sb-list-header__title').hidden).toBe(false);
        header.setSubtitleHidden(false);
        expect(header.element.querySelector('.sb-list-header__subtitle').hidden).toBe(false);
    });

    test('hides exactly the overflowed actions and restores them without reordering', () => {
        const header = createListHeader({ title: 'Characters', actions: actions() });
        const order = [...header.element.children];

        header.setOverflowed(['sort', 'search', 'missing']);

        expect(header.button('sort').hidden).toBe(true);
        expect(header.button('search').hidden).toBe(true);
        expect(header.button('more').hidden).toBe(false);
        expect([...header.element.children]).toEqual(order);

        header.setOverflowed(['more']);

        expect(header.button('sort').hidden).toBe(false);
        expect(header.button('search').hidden).toBe(false);
        expect(header.button('more').hidden).toBe(true);
        header.setOverflowed([]);
        expect([...header.element.querySelectorAll('button')].every(button => !button.hidden)).toBe(true);
        expect([...header.element.children]).toEqual(order);
    });

    test('destroy removes every action listener without removing the header', () => {
        const controls = actions();
        const header = createListHeader({ title: 'Characters', actions: controls });
        document.body.append(header.element);
        for (const action of controls) header.button(action.id).click();

        header.destroy();
        header.destroy();
        for (const action of controls) header.button(action.id).click();

        for (const action of controls) expect(action.onActivate).toHaveBeenCalledTimes(1);
        expect(header.element.isConnected).toBe(true);
        expect(header.element.querySelectorAll('button')).toHaveLength(3);
    });
});
