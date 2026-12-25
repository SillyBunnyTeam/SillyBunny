/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { readFileSync } from 'node:fs';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateHeightFrom: jest.fn(),
    animateIn: jest.fn(),
    animateOut: jest.fn((_element, _frames, hide) => hide()),
    play: jest.fn(),
    stopMotion: jest.fn(),
    MOTION_FAST: 200,
    MOTION_SLOW: 250,
    MOTION_POPOVER_CLOSE: 150,
    MOTION_EASE_OUT_CUBIC: 'cubic-bezier(0.33, 1, 0.68, 1)',
    SPRING_SHEET: {},
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    positionPopover: jest.fn(() => '0px 0'),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
    blockUpstreamDrawerClose: jest.fn(),
    createSheetController: jest.fn(),
}));

const openManageWindow = jest.fn(async () => {});
await jest.unstable_mockModule('../../../public/scripts/sillybunny-manage/manage-window.js', () => ({ openManageWindow }));

const { createSelectRow, createProfileRow, replaceSelectOptions } = await import('../../../public/scripts/sillybunny-editor/select-row.js');
const { closePicker } = await import('../../../public/scripts/sillybunny-editor/picker.js');

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const jquerySource = readFileSync(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8');

/** Loads the app's real jQuery: its trigger('change') reaches only jQuery-bound handlers. */
function loadJQuery() {
    new Function(jquerySource).call(window);
    expect(typeof globalThis.jQuery).toBe('function');
}

beforeEach(() => {
    closePicker({ animate: false });
    document.body.replaceChildren();
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: jest.fn(() => ({ matches: false })) });
    delete globalThis.jQuery;
});

afterEach(() => {
    closePicker({ animate: false });
    delete globalThis.jQuery;
    delete globalThis.$;
    document.body.replaceChildren();
});

function makeSelect({ multiple = false } = {}) {
    const select = document.createElement('select');
    select.id = 'model_fixture_select';
    select.multiple = multiple;
    select.innerHTML = `
        <option value="">Select a model</option>
        <optgroup label="OpenAI">
            <option value="gpt">GPT-4o</option>
            <option value="mini" disabled>GPT-4o mini</option>
        </optgroup>
        <optgroup label="Anthropic">
            <option value="claude">Claude Sonnet</option>
        </optgroup>`;
    const parent = document.createElement('div');
    parent.append(select);
    document.body.append(parent);
    return select;
}

function mount(options) {
    const result = createSelectRow({ label: 'Model', field: 'model', ...options });
    document.body.append(result.row);
    return result;
}

const pickerOptions = () => [...document.querySelectorAll('.sb-picker__list [role="option"]')];

describe('replaceSelectOptions', () => {
    test('replaces options in order and writes values and labels as text', () => {
        const select = document.createElement('select');
        select.innerHTML = '<option value="old">Old</option>';

        replaceSelectOptions(select, [{ value: '', label: 'All' }, { value: 'a&b', label: '<A>' }]);

        expect([...select.options].map(option => [option.value, option.textContent])).toEqual([['', 'All'], ['a&b', '<A>']]);
        expect(select.options[0].selected).toBe(true);
        expect(select.options).toHaveLength(2);
    });
});

describe('createSelectRow', () => {
    describe('the manage footer item', () => {
        const footerItems = () => [...document.querySelectorAll('.sb-picker__footer-item')];

        test('is the last footer item, with the list-check icon, and opens the Manage window of the collection', async () => {
            const { trigger } = mount({
                select: makeSelect(),
                footer: [{ label: 'New', icon: 'fa-solid fa-plus', onSelect: jest.fn() }],
                manage: { id: 'fake', label: 'Manage Widgets' },
            });
            trigger.click();
            expect(footerItems().map(item => item.textContent)).toEqual(['New', 'Manage Widgets']);
            const manage = footerItems().at(-1);
            expect(manage.querySelector('i').className).toContain('fa-list-check');
            manage.click();
            await flush();
            expect(openManageWindow).toHaveBeenCalledWith('fake');
        });

        test('closes the picker before the window opens, so two sheets never stack', async () => {
            const { trigger } = mount({ select: makeSelect(), manage: { id: 'fake', label: 'Manage Widgets' } });
            trigger.click();
            let pickerWasOpen = null;
            openManageWindow.mockImplementationOnce(async () => { pickerWasOpen = document.querySelector('.sb-picker__list') !== null; });
            footerItems()[0].click();
            await flush();
            expect(pickerWasOpen).toBe(false);
        });

        test('a select marked data-sb-manage and data-sb-manage-label gets the item without an option', async () => {
            const select = makeSelect();
            select.dataset.sbManage = 'regex-presets';
            select.dataset.sbManageLabel = 'Manage Regex Presets';
            const { trigger } = mount({ select });
            trigger.click();
            expect(footerItems().map(item => item.textContent)).toEqual(['Manage Regex Presets']);
            footerItems()[0].click();
            await flush();
            expect(openManageWindow).toHaveBeenCalledWith('regex-presets');
        });

        test('the option wins over the attributes, and a mark with no label adds no item', () => {
            const select = makeSelect();
            select.dataset.sbManage = 'from-attribute';
            select.dataset.sbManageLabel = 'Manage Attribute';
            const first = mount({ select, manage: { id: 'from-option', label: 'Manage Option' } });
            first.trigger.click();
            expect(footerItems().map(item => item.textContent)).toEqual(['Manage Option']);
            first.destroy();
            closePicker({ animate: false });

            const bare = makeSelect();
            bare.id = 'bare_select';
            bare.dataset.sbManage = 'no-label';
            const second = mount({ select: bare, field: 'bare' });
            second.trigger.click();
            expect(footerItems()).toHaveLength(0);
        });

        test('a profile row takes the same option', () => {
            const { trigger } = createProfileRow({ select: makeSelect(), label: 'Profile', field: 'profile', manage: { id: 'profiles', label: 'Manage Profiles' } });
            trigger.click();
            expect(footerItems().map(item => item.textContent)).toEqual(['Manage Profiles']);
        });
    });

    test('profile rows omit the menu unless onMenu is supplied', () => {
        const withoutMenu = createProfileRow({ select: makeSelect(), label: 'Profile', field: 'profile' });
        expect(withoutMenu.menuButton).toBeNull();
        expect(withoutMenu.row.querySelector('.ds-select-row__menu')).toBeNull();
        const onMenu = jest.fn();
        const withMenu = createProfileRow({ select: makeSelect(), label: 'Profile', field: 'other-profile', menuLabel: 'Profile Menu', onMenu });
        withMenu.menuButton.click();
        expect(onMenu).toHaveBeenCalledWith(withMenu.menuButton);
        withoutMenu.destroy();
        withMenu.destroy();
    });
    test('ordered multiple choices keep routing priority in pick order, including after deselection', () => {
        const select = makeSelect({ multiple: true });
        const { trigger } = mount({ select, ordered: true });
        trigger.click();
        const choose = label => pickerOptions().find(option => option.textContent === label).click();
        choose('Claude Sonnet');
        choose('GPT-4o');
        expect([...select.selectedOptions].map(option => option.value)).toEqual(['claude', 'gpt']);
        choose('Claude Sonnet');
        choose('Claude Sonnet');
        expect([...select.selectedOptions].map(option => option.value)).toEqual(['gpt', 'claude']);
    });

    test('carries the real select2 container immediately after its adopted select', () => {
        loadJQuery();
        const source = readFileSync(new URL('../../../public/lib/select2.min.js', import.meta.url), 'utf8');
        new Function(source).call(window);
        const select = makeSelect();
        globalThis.jQuery(select).select2();
        const container = globalThis.jQuery(select).data('select2').$container[0];
        const { row } = mount({ select });
        expect(row.contains(container)).toBe(true);
        expect(select.nextElementSibling).toBe(container);
        globalThis.jQuery(select).select2('destroy');
    });

    test('adopts the native select without cloning, keeps its id and listeners, and hides it from layout and focus', () => {
        const select = makeSelect();
        const listener = jest.fn();
        select.addEventListener('change', listener);
        const { row, control } = mount({ select });
        expect(control).toBe(select);
        expect(row.contains(select)).toBe(true);
        expect(select.id).toBe('model_fixture_select');
        expect(select.classList.contains('ds-select-row__native')).toBe(true);
        expect(select.tabIndex).toBe(-1);
        expect(select.getAttribute('aria-hidden')).toBe('true');
        select.dispatchEvent(new Event('change'));
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test('the trigger shows the selected option and is named by the row title and value', () => {
        const select = makeSelect();
        select.value = 'claude';
        const { row, trigger } = mount({ select });
        expect(trigger.tagName).toBe('BUTTON');
        expect(trigger.type).toBe('button');
        expect(trigger.textContent).toContain('Claude Sonnet');
        const names = trigger.getAttribute('aria-labelledby').split(/\s+/).map(id => document.getElementById(id).textContent);
        expect(names[0]).toBe('Model');
        expect(names[1]).toContain('Claude Sonnet');
        expect(row.querySelector('.ds-row-label').textContent).toBe('Model');
    });

    test('the trigger carries the select\'s own descriptions, then the subtitle', () => {
        const warning = document.createElement('div');
        warning.id = 'fixture_warning';
        warning.textContent = 'Forces pay-as-you-go billing.';
        document.body.append(warning);
        const descriptions = trigger => trigger.getAttribute('aria-describedby')?.split(/\s+/).map(id => document.getElementById(id).textContent);

        const plain = makeSelect();
        plain.setAttribute('aria-describedby', 'fixture_warning');
        expect(descriptions(mount({ select: plain }).trigger)).toEqual(['Forces pay-as-you-go billing.']);

        const withSubtitle = makeSelect();
        withSubtitle.setAttribute('aria-describedby', 'fixture_warning');
        expect(descriptions(mount({ select: withSubtitle, subtitle: 'Routes every request' }).trigger)).toEqual(['Forces pay-as-you-go billing.', 'Routes every request']);
        expect(withSubtitle.getAttribute('aria-describedby')).toBe('fixture_warning');
    });

    test('the trigger follows a description added to the select after the row is built', async () => {
        const help = document.createElement('div');
        help.id = 'fixture_help';
        help.textContent = 'Type a custom ID.';
        document.body.append(help);
        const select = makeSelect();
        const { trigger } = mount({ select });
        expect(trigger.hasAttribute('aria-describedby')).toBe(false);
        select.setAttribute('aria-describedby', 'fixture_help');
        await flush();
        expect(trigger.getAttribute('aria-describedby')).toBe('fixture_help');
    });

    test('opens a picker that mirrors options, optgroups, disabled state and selection', () => {
        const select = makeSelect();
        select.value = 'gpt';
        const { trigger } = mount({ select });
        trigger.click();
        const options = pickerOptions();
        expect(options.map(option => option.textContent)).toEqual(['Select a model', 'GPT-4o', 'GPT-4o mini', 'Claude Sonnet']);
        expect(options[2].getAttribute('aria-disabled')).toBe('true');
        expect(options[1].getAttribute('aria-selected')).toBe('true');
        const headings = [...document.querySelectorAll('.sb-picker__group-heading')].map(node => node.textContent);
        expect(headings).toEqual(['OpenAI', 'Anthropic']);
    });

    test('choosing writes back to the select and dispatches one bubbling change', () => {
        const select = makeSelect();
        const onChange = jest.fn();
        const parentListener = jest.fn();
        select.parentElement.addEventListener('change', parentListener);
        const { trigger } = mount({ select, onChange });
        const listener = jest.fn();
        select.addEventListener('change', listener);
        trigger.click();
        pickerOptions().find(option => option.textContent === 'Claude Sonnet').click();
        expect(select.value).toBe('claude');
        expect(listener).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith('claude');
        expect(trigger.textContent).toContain('Claude Sonnet');
    });

    test('choosing fires input before change, as a native select does, so upstream handlers bound to input run', () => {
        const select = makeSelect();
        const events = [];
        select.addEventListener('input', () => events.push('input'));
        select.addEventListener('change', () => events.push('change'));
        const { trigger } = mount({ select });
        trigger.click();
        pickerOptions().find(option => option.textContent === 'Claude Sonnet').click();
        expect(events).toEqual(['input', 'change']);
    });

    test('with real jQuery, a write-back reaches jQuery and native handlers once each', () => {
        loadJQuery();
        const select = makeSelect();
        const { trigger } = mount({ select });
        const jqueryHandler = jest.fn();
        const nativeHandler = jest.fn();
        globalThis.jQuery(select).on('change', jqueryHandler);
        select.addEventListener('change', nativeHandler);
        trigger.click();
        pickerOptions().find(option => option.textContent === 'GPT-4o').click();
        expect(select.value).toBe('gpt');
        expect(jqueryHandler).toHaveBeenCalledTimes(1);
        expect(nativeHandler).toHaveBeenCalledTimes(1);
    });

    test('with real jQuery, a change triggered through jQuery (profiles, upstream code) updates the row', () => {
        loadJQuery();
        const select = makeSelect();
        const onChange = jest.fn();
        const { trigger } = mount({ select, onChange });
        globalThis.jQuery(select).val('claude').trigger('change');
        expect(trigger.textContent).toContain('Claude Sonnet');
        expect(onChange).toHaveBeenCalledWith('claude');
    });

    test('with real jQuery, destroy unbinds its jQuery listener', () => {
        loadJQuery();
        const select = makeSelect();
        const result = mount({ select });
        result.destroy();
        globalThis.jQuery(select).val('claude').trigger('change');
        expect(result.trigger.textContent).not.toContain('Claude Sonnet');
    });

    describe('with a value written through select2 or a plain change', () => {
        const loadSelect2 = () => new Function(readFileSync(new URL('../../../public/lib/select2.min.js', import.meta.url), 'utf8')).call(window);

        test('trigger(\'change.select2\') updates the row without running onChange', () => {
            loadJQuery();
            const select = makeSelect();
            const onChange = jest.fn();
            const { trigger } = mount({ select, onChange });
            globalThis.jQuery(select).val('claude').trigger('change.select2');
            expect(trigger.textContent).toContain('Claude Sonnet');
            expect(onChange).not.toHaveBeenCalled();
            globalThis.jQuery(select).val('gpt').trigger('change');
            expect(trigger.textContent).toContain('GPT-4o');
            expect(onChange).toHaveBeenCalledTimes(1);
        });

        test('a plain change event and a select2-namespaced one both update a multiple select', () => {
            loadJQuery();
            const select = makeSelect({ multiple: true });
            const { trigger } = mount({ select, noneLabel: 'None' });
            globalThis.jQuery(select).val(['gpt', 'claude']).trigger('change.select2');
            expect(trigger.textContent).toContain('GPT-4o, Claude Sonnet');
            select.querySelector('option[value="claude"]').selected = false;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            expect(trigger.textContent).toBe('GPT-4o');
        });

        test('keeps following change.select2 after select2 is destroyed and initialised again', async () => {
            loadJQuery();
            loadSelect2();
            const select = makeSelect();
            globalThis.jQuery(select).select2();
            const { trigger } = mount({ select });
            globalThis.jQuery(select).select2('destroy');
            globalThis.jQuery(select).select2();
            await flush();
            globalThis.jQuery(select).val('claude').trigger('change.select2');
            expect(trigger.textContent).toContain('Claude Sonnet');
            globalThis.jQuery(select).select2('destroy');
        });

        test('destroy unbinds the select2-namespaced listener', () => {
            loadJQuery();
            const select = makeSelect();
            const result = mount({ select });
            result.destroy();
            globalThis.jQuery(select).val('claude').trigger('change.select2');
            expect(result.trigger.textContent).not.toContain('Claude Sonnet');
        });
    });

    describe('with an item mapper', () => {
        const detailOf = row => row.querySelector('.ds-select-row__detail');

        test('the row shows the selected option\'s details and follows every way the value changes', async () => {
            loadJQuery();
            const { createDetailsMapper, registerOptionDetails, icon } = await import('../../../public/scripts/sillybunny-editor/option-details.js');
            registerOptionDetails({ model_fixture_select: option => (option.value ? [`${option.value} ctx`, [icon('fa-solid fa-eye', 'Vision')]] : null) });
            const select = makeSelect();
            const { row, trigger } = mount({ select, mapItem: createDetailsMapper('model_fixture_select') });
            expect(detailOf(row)).toBeNull();
            globalThis.jQuery(select).val('gpt').trigger('change.select2');
            expect(detailOf(row).textContent).toBe('gpt ctx · ');
            expect(detailOf(row).querySelector('i[aria-label="Vision"]')).not.toBeNull();
            expect(trigger.getAttribute('aria-describedby').split(/\s+/)).toContain(detailOf(row).id);
            trigger.click();
            pickerOptions().find(option => option.textContent.startsWith('Claude Sonnet')).click();
            expect(detailOf(row).textContent).toBe('claude ctx · ');
            select.value = '';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            expect(detailOf(row)).toBeNull();
            expect(trigger.getAttribute('aria-describedby')).toBeNull();
        });

        test('an option the mapper has no data for shows its title only', () => {
            const select = makeSelect();
            select.value = 'claude';
            const { row, trigger } = mount({ select, mapItem: (item, option) => (option.value === 'gpt' ? { ...item, subtitle: 'Mapped' } : undefined) });
            expect(detailOf(row)).toBeNull();
            expect(trigger.textContent).toContain('Claude Sonnet');
            select.value = 'gpt';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            expect(detailOf(row).textContent).toBe('Mapped');
        });

        test('a mapped title replaces the option text on the trigger and in the list', () => {
            const select = makeSelect();
            select.value = 'gpt';
            const { trigger } = mount({ select, mapItem: (item, option) => (option.value ? { ...item, label: `${item.label} (mapped)` } : undefined) });
            expect(trigger.textContent).toContain('GPT-4o (mapped)');
            trigger.click();
            expect(pickerOptions().map(option => option.querySelector('.sb-picker__label').textContent)).toEqual(['Select a model', 'GPT-4o (mapped)', 'GPT-4o mini (mapped)', 'Claude Sonnet (mapped)']);
        });

        test('a multiple select shows no details line, and a throwing mapper leaves the row working', () => {
            const multiple = makeSelect({ multiple: true });
            multiple.value = 'gpt';
            expect(detailOf(mount({ select: multiple, mapItem: item => ({ ...item, subtitle: 'Mapped' }) }).row)).toBeNull();
            const single = makeSelect();
            single.value = 'gpt';
            const { row, trigger } = mount({ select: single, mapItem: () => { throw new Error('bad entry'); } });
            expect(detailOf(row)).toBeNull();
            expect(trigger.textContent).toContain('GPT-4o');
        });
    });

    test('follows late option loads, attribute changes and external changes', async () => {
        const select = makeSelect();
        const { trigger, sync } = mount({ select });
        trigger.click();
        const late = document.createElement('option');
        late.value = 'late';
        late.textContent = 'Late Model';
        select.querySelector('optgroup[label="Anthropic"]').append(late);
        await flush();
        expect(pickerOptions().map(option => option.textContent)).toContain('Late Model');
        select.querySelector('option[value="mini"]').disabled = false;
        await flush();
        expect(pickerOptions().find(option => option.textContent === 'GPT-4o mini').hasAttribute('aria-disabled')).toBe(false);
        closePicker({ animate: false });
        select.value = 'late';
        select.dispatchEvent(new Event('change'));
        expect(trigger.textContent).toContain('Late Model');
        select.value = 'gpt';
        sync();
        expect(trigger.textContent).toContain('GPT-4o');
    });

    test('onPick reports only choices made in the picker, never external changes', () => {
        const select = makeSelect();
        const onPick = jest.fn();
        const { trigger } = mount({ select, onPick });
        select.value = 'claude';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        expect(onPick).not.toHaveBeenCalled();
        trigger.click();
        pickerOptions().find(option => option.textContent === 'GPT-4o').click();
        expect(onPick).toHaveBeenCalledTimes(1);
        expect(onPick).toHaveBeenCalledWith('gpt');
    });

    describe('confirmPick', () => {
        const pick = label => pickerOptions().find(option => option.textContent === label).click();

        test('a row without it writes the choice in the same task, with no microtask in between', () => {
            const select = makeSelect();
            const onPick = jest.fn();
            const { trigger } = mount({ select, onPick });
            trigger.click();
            pick('GPT-4o');
            expect(select.value).toBe('gpt');
            expect(onPick).toHaveBeenCalledWith('gpt');
        });

        test('asks with the chosen value before anything is written', async () => {
            const select = makeSelect();
            const order = [];
            const onPick = jest.fn(() => order.push('onPick'));
            const confirmPick = jest.fn(async () => { order.push('confirm'); return true; });
            select.addEventListener('change', () => order.push('change'));
            const { trigger } = mount({ select, onPick, confirmPick });
            trigger.click();
            pick('GPT-4o');
            await flush();
            expect(confirmPick).toHaveBeenCalledWith('gpt');
            expect(order).toEqual(['confirm', 'onPick', 'change']);
            expect(select.value).toBe('gpt');
        });

        test('false writes nothing: no onPick, no events, the value stays', async () => {
            const select = makeSelect();
            select.value = 'claude';
            const onPick = jest.fn();
            const onChange = jest.fn();
            select.addEventListener('input', onChange);
            select.addEventListener('change', onChange);
            const { trigger } = mount({ select, onPick, confirmPick: async () => false });
            trigger.click();
            pick('GPT-4o');
            await flush();
            expect(onPick).not.toHaveBeenCalled();
            expect(onChange).not.toHaveBeenCalled();
            expect(select.value).toBe('claude');
            expect(trigger.textContent).toContain('Claude Sonnet');
        });

        test('a rejected confirmation counts as no answer', async () => {
            const select = makeSelect();
            const error = jest.spyOn(console, 'error').mockImplementation(() => {});
            const { trigger } = mount({ select, confirmPick: async () => { throw new Error('boom'); } });
            trigger.click();
            pick('GPT-4o');
            await flush();
            expect(select.value).toBe('');
            expect(error).toHaveBeenCalled();
            error.mockRestore();
        });

        test('an onPick that throws after the answer is logged, not left as an unhandled rejection', async () => {
            const select = makeSelect();
            const error = jest.spyOn(console, 'error').mockImplementation(() => {});
            const unhandled = jest.fn();
            process.on('unhandledRejection', unhandled);
            const { trigger } = mount({ select, onPick: () => { throw new Error('pick'); }, confirmPick: async () => true });
            trigger.click();
            pick('GPT-4o');
            await flush();
            await flush();
            process.off('unhandledRejection', unhandled);
            expect(error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: 'pick' }));
            expect(unhandled).not.toHaveBeenCalled();
            error.mockRestore();
        });

        test('the picker is closed before the confirmation starts, so a dialog it opens is not disturbed', () => {
            const select = makeSelect();
            let pickerOpenAtAsk = null;
            const { trigger } = mount({
                select,
                confirmPick: async () => {
                    pickerOpenAtAsk = document.querySelector('.sb-picker__list') !== null;
                    return false;
                },
            });
            trigger.click();
            pick('GPT-4o');
            return flush().then(() => {
                expect(pickerOpenAtAsk).toBe(false);
            });
        });

        test('a second pick while the first confirmation is pending is ignored', async () => {
            const select = makeSelect();
            let answer;
            const confirmPick = jest.fn(() => new Promise(resolve => { answer = resolve; }));
            const { trigger } = mount({ select, confirmPick });
            trigger.click();
            pick('GPT-4o');
            await flush();
            trigger.click();
            pick('Claude Sonnet');
            await flush();
            expect(confirmPick).toHaveBeenCalledTimes(1);
            answer(true);
            await flush();
            expect(select.value).toBe('gpt');
            trigger.click();
            pick('Claude Sonnet');
            await flush();
            expect(confirmPick).toHaveBeenCalledTimes(2);
        });

        test('an answer that arrives after destroy() writes nothing', async () => {
            const select = makeSelect();
            let answer;
            const { trigger, destroy } = mount({ select, confirmPick: () => new Promise(resolve => { answer = resolve; }) });
            trigger.click();
            pick('GPT-4o');
            await flush();
            destroy();
            answer(true);
            await flush();
            expect(select.value).toBe('');
        });

        test('createProfileRow passes it through', async () => {
            const select = makeSelect();
            const confirmPick = jest.fn(async () => false);
            const { row, trigger } = createProfileRow({ select, label: 'Profile', field: 'profile', confirmPick });
            document.body.append(row);
            trigger.click();
            pick('GPT-4o');
            await flush();
            expect(confirmPick).toHaveBeenCalledWith('gpt');
            expect(select.value).toBe('');
        });
    });

    test('a disabled select makes the trigger insensitive', async () => {
        const select = makeSelect();
        const { trigger } = mount({ select });
        select.disabled = true;
        await flush();
        expect(trigger.disabled).toBe(true);
        select.disabled = false;
        await flush();
        expect(trigger.disabled).toBe(false);
    });

    test('ArrowDown and ArrowUp on the trigger open the picker; clicking the row background opens it too', () => {
        const select = makeSelect();
        const { row, trigger } = mount({ select });
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        closePicker({ animate: false });
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        closePicker({ animate: false });
        row.querySelector('.ds-row-label').click();
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
    });

    test('a second press on the row background closes the picker instead of reopening it', () => {
        const select = makeSelect();
        const { row, trigger } = mount({ select });
        const press = target => {
            target.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
            target.click();
        };
        const label = row.querySelector('.ds-row-label');
        press(label);
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        press(label);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        press(label);
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        press(document.body);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });

    test('a press on another control inside the row, such as the profile menu, still dismisses the picker', () => {
        const select = makeSelect();
        const onMenu = jest.fn();
        const result = createProfileRow({ select, label: 'Profile', field: 'profile', menuLabel: 'Profile Menu', onMenu });
        document.body.append(result.row);
        result.trigger.click();
        expect(result.trigger.getAttribute('aria-expanded')).toBe('true');
        result.menuButton.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
        result.menuButton.click();
        expect(result.trigger.getAttribute('aria-expanded')).toBe('false');
        expect(onMenu).toHaveBeenCalledTimes(1);
        result.destroy();
    });

    test('multiple selects toggle options without closing and summarise the selection', () => {
        const select = makeSelect({ multiple: true });
        const onChange = jest.fn();
        const { trigger } = mount({ select, onChange, noneLabel: 'None' });
        expect(trigger.textContent).toContain('None');
        trigger.click();
        pickerOptions().find(option => option.textContent === 'GPT-4o').click();
        pickerOptions().find(option => option.textContent === 'Claude Sonnet').click();
        expect(select.querySelector('option[value="gpt"]').selected).toBe(true);
        expect(select.querySelector('option[value="claude"]').selected).toBe(true);
        expect(onChange).toHaveBeenLastCalledWith(['gpt', 'claude']);
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(trigger.textContent).toContain('GPT-4o, Claude Sonnet');
    });

    test('mapItem adds details per option, follows late loads, and the select stays the source of truth', async () => {
        const { createDetailsMapper, registerOptionDetails, icon } = await import('../../../public/scripts/sillybunny-editor/option-details.js');
        registerOptionDetails({ model_fixture_select: option => (option.value ? [`${option.value} ctx`, [icon('fa-solid fa-eye', 'Vision')]] : null) });
        const select = makeSelect();
        const { trigger } = mount({ select, mapItem: createDetailsMapper('model_fixture_select') });
        trigger.click();
        const [empty, gpt] = pickerOptions();
        expect(empty.querySelector('.sb-picker__subtitle')).toBeNull();
        expect(gpt.querySelector('.sb-picker__subtitle').textContent).toBe('gpt ctx · ');
        expect(gpt.querySelector('i[aria-label="Vision"]')).not.toBeNull();
        expect(pickerOptions().map(option => option.querySelector('.sb-picker__label').textContent)).toEqual(['Select a model', 'GPT-4o', 'GPT-4o mini', 'Claude Sonnet']);
        select.append(new Option('Late model', 'late'));
        await flush();
        const late = pickerOptions().find(option => option.querySelector('.sb-picker__label').textContent === 'Late model');
        expect(late.querySelector('.sb-picker__subtitle').textContent).toBe('late ctx · ');
        late.click();
        expect(select.value).toBe('late');
        expect(trigger.textContent).toContain('Late model');
    });

    test('mapItem may return nothing or throw-free partial items; the plain item is kept', () => {
        const select = makeSelect();
        const { trigger } = mount({ select, mapItem: (item, option) => (option.value === 'gpt' ? { ...item, subtitle: 'Mapped' } : undefined) });
        trigger.click();
        expect(pickerOptions().map(option => option.querySelector('.sb-picker__subtitle')?.textContent ?? null)).toEqual([null, 'Mapped', null, null]);
    });

    test('a disabled option that is selected in a multiple select can be removed from the picker; others cannot be added', () => {
        const select = makeSelect({ multiple: true });
        for (const option of select.options) option.selected = option.value === 'gpt';
        for (const option of select.options) option.disabled = ['gpt', 'claude'].includes(option.value);
        const { trigger } = mount({ select });
        trigger.click();
        const byLabel = label => pickerOptions().find(option => option.querySelector('.sb-picker__label').textContent === label);
        expect(byLabel('GPT-4o').hasAttribute('aria-disabled')).toBe(false);
        expect(byLabel('Claude Sonnet').getAttribute('aria-disabled')).toBe('true');
        byLabel('Claude Sonnet').click();
        expect([...select.selectedOptions].map(option => option.value)).toEqual(['gpt']);
        byLabel('GPT-4o').click();
        expect([...select.selectedOptions].map(option => option.value)).toEqual([]);
        expect(byLabel('GPT-4o').getAttribute('aria-disabled')).toBe('true');
        byLabel('GPT-4o').click();
        expect([...select.selectedOptions].map(option => option.value)).toEqual([]);
    });

    test('destroy stops observing and closes its own picker', async () => {
        const select = makeSelect();
        const result = mount({ select });
        result.trigger.click();
        result.destroy();
        expect(document.querySelector('.sb-picker')).toBeNull();
        select.value = 'claude';
        select.dispatchEvent(new Event('change'));
        expect(result.trigger.textContent).not.toContain('Claude Sonnet');
    });

    test('rejects anything other than a select', () => {
        expect(() => createSelectRow({ label: 'Model', field: 'model', select: document.createElement('input') })).toThrow(TypeError);
    });
});

describe('createSelectRow destroy', () => {
    function surround(select) {
        const parent = select.parentElement;
        const before = document.createElement('span');
        const after = document.createElement('span');
        parent.prepend(before);
        parent.append(after);
        return { parent, before, after };
    }

    test('puts the adopted select back between its old neighbours and removes the row', () => {
        const select = makeSelect();
        const { parent, before, after } = surround(select);
        const result = mount({ select });
        expect(select.parentElement).not.toBe(parent);

        result.destroy();

        expect(result.row.isConnected).toBe(false);
        expect([...parent.children]).toEqual([before, select, after]);
        expect(select.classList.contains('ds-select-row__native')).toBe(false);
    });

    test('is idempotent', () => {
        const select = makeSelect();
        const { parent, before, after } = surround(select);
        const result = mount({ select });

        result.destroy();
        result.destroy();

        expect([...parent.children]).toEqual([before, select, after]);
    });

    test('leaves a select that the caller already moved back or elsewhere where it is', () => {
        const select = makeSelect();
        const { parent } = surround(select);
        const result = mount({ select });
        result.row.replaceWith(select);
        result.destroy();
        expect(select.parentElement).toBe(document.body);
        expect(parent.contains(select)).toBe(false);

        const second = makeSelect();
        const secondParent = second.parentElement;
        const other = document.createElement('div');
        document.body.append(other);
        const secondResult = mount({ select: second });
        other.append(second);
        secondResult.destroy();
        expect(second.parentElement).toBe(other);
        expect(secondParent.contains(second)).toBe(false);
    });

    test('goes to the end of the old parent when the node that followed it has moved away', () => {
        const select = makeSelect();
        const { parent, before, after } = surround(select);
        const result = mount({ select });
        document.body.append(after);

        result.destroy();

        expect([...parent.children]).toEqual([before, select]);
    });

    test.each([
        ['in order', [0, 1, 2]],
        ['in reverse', [2, 1, 0]],
        ['middle first', [1, 0, 2]],
        ['the ends first', [0, 2, 1]],
    ])('adjacent adopted selects regain their order when destroyed %s', (_name, order) => {
        const parent = document.createElement('div');
        const before = document.createElement('span');
        const after = document.createElement('span');
        const selects = ['a', 'b', 'c'].map(id => {
            const select = document.createElement('select');
            select.id = id;
            return select;
        });
        parent.append(before, ...selects, after);
        document.body.append(parent);
        const results = selects.map(select => mount({ select }));
        expect([...parent.children]).toEqual([before, after]);

        for (const index of order) results[index].destroy();

        expect([...parent.children]).toEqual([before, ...selects, after]);
    });

    test('a select that had no parent has nowhere to return to and leaves with the row', () => {
        const select = document.createElement('select');
        const result = mount({ select });

        result.destroy();

        expect(select.isConnected).toBe(false);
        expect(select.parentElement).toBe(result.row.querySelector('.ds-row-suffix'));
    });

    test('returns the select2 container with the select, in order', () => {
        loadJQuery();
        const source = readFileSync(new URL('../../../public/lib/select2.min.js', import.meta.url), 'utf8');
        new Function(source).call(window);
        const select = makeSelect();
        const { parent, before, after } = surround(select);
        globalThis.jQuery(select).select2();
        const container = globalThis.jQuery(select).data('select2').$container[0];
        const result = mount({ select });

        result.destroy();

        expect([...parent.children]).toEqual([before, select, container, after]);
        globalThis.jQuery(select).select2('destroy');
    });

    test('does not bring back a select2 container that select2 already removed', () => {
        loadJQuery();
        const source = readFileSync(new URL('../../../public/lib/select2.min.js', import.meta.url), 'utf8');
        new Function(source).call(window);
        const select = makeSelect();
        const { parent, before, after } = surround(select);
        globalThis.jQuery(select).select2();
        const container = globalThis.jQuery(select).data('select2').$container[0];
        const result = mount({ select });
        globalThis.jQuery(select).select2('destroy');

        result.destroy();

        expect(container.isConnected).toBe(false);
        expect([...parent.children]).toEqual([before, select, after]);
    });
});

describe('createProfileRow', () => {
    function makeProfiles() {
        const select = document.createElement('select');
        select.id = 'connection_profiles';
        select.innerHTML = `
            <option value="">&lt;None&gt;</option>
            <optgroup label="★ Favorites"><option value="p1">★ Work</option></optgroup>
            <optgroup label="📁 Local"><option value="p2">KoboldCpp</option></optgroup>`;
        document.body.append(select);
        return select;
    }

    test('adds a menu button that names its menu and reports the trigger', () => {
        const onMenu = jest.fn();
        const result = createProfileRow({ label: 'Connection Profile', field: 'profile', select: makeProfiles(), menuLabel: 'Profile Menu', onMenu });
        document.body.append(result.row);
        const menu = result.menuButton;
        expect(menu.type).toBe('button');
        expect(menu.getAttribute('aria-haspopup')).toBe('menu');
        expect(menu.getAttribute('aria-label')).toBe('Profile Menu');
        expect(menu.title).toBe('Profile Menu');
        expect(menu.querySelector('i.fa-ellipsis-vertical')).not.toBeNull();
        menu.click();
        expect(onMenu).toHaveBeenCalledWith(menu);
        expect(result.trigger.getAttribute('aria-expanded')).not.toBe('true');
    });

    test('keeps favourites and folders as headings from the native optgroups', () => {
        const result = createProfileRow({ label: 'Connection Profile', field: 'profile', select: makeProfiles(), menuLabel: 'Profile Menu', onMenu: jest.fn() });
        document.body.append(result.row);
        result.trigger.click();
        expect([...document.querySelectorAll('.sb-picker__group-heading')].map(node => node.textContent)).toEqual(['★ Favorites', '📁 Local']);
    });

    test('extra suffix nodes sit before the menu button, within the two-control row', () => {
        const spinner = document.createElement('i');
        spinner.id = 'connection_profile_spinner';
        const result = createProfileRow({ label: 'Connection Profile', field: 'profile', select: makeProfiles(), menuLabel: 'Profile Menu', onMenu: jest.fn(), suffix: spinner });
        const suffix = result.row.querySelector('.ds-row-suffix');
        expect([...suffix.children].indexOf(spinner)).toBeLessThan([...suffix.children].indexOf(result.menuButton));
        expect(suffix.querySelectorAll('button')).toHaveLength(2);
    });

    test('createSelectRow paginates large selects by default and keeps clicks from bubbling to document', () => {
        const select = document.createElement('select');
        for (let i = 0; i < 120; i++) {
            const option = document.createElement('option');
            option.value = `opt-${i}`;
            option.textContent = `Option ${i}`;
            select.append(option);
        }
        document.body.append(select);
        const docClick = jest.fn();
        document.addEventListener('click', docClick);
        try {
            const { row, trigger } = createSelectRow({ label: 'Model', field: 'large-model', select });
            document.body.append(row);
            trigger.click();
            expect(docClick).not.toHaveBeenCalled();
            expect(document.querySelectorAll('.sb-picker__option:not(.sb-picker__more)')).toHaveLength(50);
            expect(document.querySelector('.sb-picker__more')).not.toBeNull();
            closePicker({ animate: false });
        } finally {
            document.removeEventListener('click', docClick);
        }
    });
});
