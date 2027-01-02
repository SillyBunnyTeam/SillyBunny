/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
/* global globalThis */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const translate = jest.fn((text, key) => key ? `translated:${key}` : text);
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate,
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({ characters: [{ name: 'Alice' }, { name: 'Bob' }] }));
await jest.unstable_mockModule('../../../public/scripts/tags.js', () => ({ tags: [{ id: 'tag-1', name: 'Fantasy' }] }));
await jest.unstable_mockModule('../../../public/scripts/user.js', () => ({ getCurrentUserHandle: () => 'test-user' }));
const countTokens = jest.fn(async () => 12);
await jest.unstable_mockModule('../../../public/scripts/tokenizers.js', () => ({ getTokenCountAsync: countTokens }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu: jest.fn(), closeActionMenu: jest.fn(), isActionMenuOpen: () => false, positionPopover: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateIn: jest.fn(), animateOut: (_node, _frames, finish) => finish(), animateHeightFrom: jest.fn(),
    play: jest.fn((_node, _frames, options) => options?.onEnd?.()), stopMotion: jest.fn(), prefersReducedMotion: () => true,
    MOTION_EASE_OUT_QUAD: 'linear', MOTION_EASE_OUT_CUBIC: 'linear', MOTION_FAST: 0,
    MOTION_SLOW: 0, MOTION_POPOVER_CLOSE: 0, SPRING_DIALOG: {}, SPRING_NAVIGATION: {}, SPRING_SHEET: {},
}));

const { mountWorldInfoEntry, worldInfoDraftKey } = await import('../../../public/scripts/sillybunny-world-info-entry.js');
const model = await import('../../../public/scripts/sillybunny-world-info-model.js');
const { eventSource, event_types } = await import('../../../public/scripts/events.js');
const { createEntryRow } = await import('../../../public/scripts/sillybunny-editor/rows.js');
const mounted = [];
let recoveryActions;

function entry(overrides = {}) {
    return {
        uid: 0, comment: 'First entry', key: ['alpha'], keysecondary: [], selective: true,
        content: 'Original content', disable: false, constant: false, vectorized: false,
        position: 0, role: null, order: 100, ...overrides,
    };
}

function mount(options = {}) {
    const host = document.createElement('div');
    const shell = document.createElement('div');
    shell.className = 'sb-list-editor';
    shell.dataset.collapsed = 'false';
    shell.append(host);
    document.body.append(shell);
    const data = options.data ?? { entries: { 0: entry() } };
    const deps = {
        saveWorldInfo: jest.fn(async name => name),
        setOriginal: jest.fn(),
        deleteOriginal: jest.fn(),
        createEntry: jest.fn((_name, data) => {
            const created = entry({ uid: 1 });
            data.entries[1] = created;
            return created;
        }),
        ...options.deps,
    };
    const callbacks = { requestClose: jest.fn(), onSaved: jest.fn(), onStateChange: jest.fn() };
    const controller = mountWorldInfoEntry({ host, name: 'My book', uid: 0, ...callbacks, ...options, data, deps });
    mounted.push(controller);
    return { controller, host, shell, data, deps, ...callbacks };
}

function row(host, id) {
    return host.querySelector(`[data-sb-editor-field="${id}"].ds-row, [data-sb-editor-field="${id}"].sb-wi-entry-filter, [data-sb-editor-field="${id}"].sb-wi-property`);
}

function control(host, id) {
    return row(host, id).querySelector('textarea, input, select') ?? row(host, id).querySelector('button');
}

function filterItems(host) {
    return [...row(host, 'characterFilter').querySelectorAll('[data-sb-editor-field="character-filter-item"]')];
}

function filterControls(item) {
    return {
        type: item.querySelector('[data-sb-editor-field="character-filter-type"] input:checked'),
        name: item.querySelector('[data-sb-editor-field="character-filter-name"] input'),
        state: item.querySelector('[data-sb-editor-field="character-filter-state"] input:checked'),
    };
}

function pickFilterChoice(item, field, value) {
    const radio = item.querySelector(`[data-sb-editor-field="character-filter-${field}"] input[value="${value}"]`);
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
}

function edit(host, id, value, type = 'input') {
    const input = control(host, id);
    if (input.matches('.sb-wi-dropdown')) {
        input.click();
        const index = model.FIELD_BY_ID.get(id).options.findIndex(option => option.value === value);
        document.querySelectorAll('.sb-wi-property-option')[index].click();
        return input;
    }
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
    input.dispatchEvent(new Event(type, { bubbles: true }));
    return input;
}

function keydown(target, key, extra = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
    target.dispatchEvent(event);
    return event;
}

async function settle() {
    for (let index = 0; index < 10; index++) await Promise.resolve();
}

function draftKey(name = 'My book', uid = 0) {
    return `sb-wi-editor-draft-test-user-${encodeURIComponent(name)}-${uid}`;
}

function storedDraft(name, uid) {
    return JSON.parse(localStorage.getItem(draftKey(name, uid)));
}

function backup(harness) {
    window.dispatchEvent(new Event('pagehide'));
    return storedDraft();
}

beforeEach(() => {
    jest.useFakeTimers();
    HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function () { this.removeAttribute('open'); };
    document.body.replaceChildren();
    localStorage.clear();
    translate.mockClear();
    countTokens.mockClear();
    recoveryActions = new Map();
    global.structuredClone ??= value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    global.CSS = { escape: value => value };
    window.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() }));
    const jqueryHandlers = new WeakMap();
    global.$ = target => {
        const api = {
            on(name, handler) {
                const type = name.split('.')[0];
                jqueryHandlers.set(target, { type, handler });
                target.addEventListener(type, handler);
                return api;
            },
            off() {
                const registered = jqueryHandlers.get(target);
                if (registered) target.removeEventListener(registered.type, registered.handler);
                jqueryHandlers.delete(target);
                return api;
            },
            val(value) { target.value = value; return api; },
            trigger(type) {
                const registered = jqueryHandlers.get(target);
                if (registered?.type === type) registered.handler();
                return api;
            },
        };
        return api;
    };
    global.toastr = {
        error: jest.fn(), clear: jest.fn(),
        info: jest.fn(() => ({ find: selector => ({ on: (_type, handler) => recoveryActions.set(selector, handler) }) })),
    };
});

afterEach(() => {
    for (const controller of mounted.splice(0)) controller.destroy();
    jest.useRealTimers();
});

describe('World Info schema form', () => {
    test('destroy releases row reservations owned by the entry detail', () => {
        const { host, controller } = mount();
        const marker = createEntryRow({ label: 'Marker', field: 'marker' });
        const nextId = `sb-row-${Number(marker.control.id.split('-').at(-1)) + 1}`;
        const reserved = createEntryRow({ label: 'Reserved', field: 'reserved', id: nextId });
        host.querySelector('.sb-wi-entry').append(reserved.row);
        controller.destroy();
        const next = createEntryRow({ label: 'Next', field: 'next' });
        expect(next.control.id).toBe(nextId);
        marker.destroy();
        next.destroy();
    });

    test('renders every visible schema field, translates runtime keys and leaves expanders collapsed', () => {
        const { host, controller, data } = mount();
        const headerFields = model.FIELDS.filter(field => field.header);
        expect(headerFields.map(field => field.id)).toEqual(['comment']);
        expect(host.querySelector('.sb-wi-entry-title').dataset.sbEditorField).toBe('comment');
        expect(row(host, 'comment')).toBeNull();
        for (const field of model.FIELDS.filter(candidate => !candidate.header && candidate.placement !== 'list')) {
            const fieldRow = row(host, field.id);
            expect(fieldRow).not.toBeNull();
            expect(fieldRow.hidden).toBe(!model.isFieldVisible(data.entries[0], field.id));
            expect(translate).toHaveBeenCalledWith(field.label, field.i18n);
        }
        expect([...host.querySelectorAll('.ds-row-expander')].every(node => node.querySelector(':scope > .ds-row-expander__header > .ds-row-expander__toggle').getAttribute('aria-expanded') === 'false')).toBe(true);
        expect(controller.isDirty()).toBe(false);
        expect(control(host, 'key').placeholder).toBe('translated:Keywords or Regexes');
        expect(control(host, 'position').textContent).toBe('translated:Before Char Defs');
        expect(host.querySelector('.sb-wi-detail-header')).not.toBeNull();
        expect(host.querySelector('.sb-wi-detail-back')).not.toBeNull();
    });

    test('titles every section and translates each through the key the model gives it', () => {
        const { host } = mount();
        const heading = id => host.querySelector(`[data-sb-editor-field="section-${id}"] .ds-pref-group-heading`).textContent;
        const expander = id => host.querySelector(`[data-sb-editor-field="expander-${id}"] > .ds-row-expander__header .ds-row-label`).textContent;
        expect(['keywords', 'content'].map(heading)).toEqual(['Keywords', 'translated:Content']);
        expect(['matching', 'sources', 'timed', 'group', 'recursion', 'filters', 'advanced'].map(expander)).toEqual([
            'Matching', 'translated:Additional Matching Sources', 'Timed Effects', 'translated:Inclusion Group', 'Recursion', 'Filters', 'translated:Advanced',
        ]);
    });

    test('properties follow the header and leave no duplicate body rows or empty cards', () => {
        const { host } = mount();
        const bar = host.querySelector('.sb-wi-entry > .sb-wi-properties');
        expect([...bar.children].map(node => node.dataset.sbEditorField)).toEqual(['strategy', 'position', 'depth', 'outletName', 'order', 'probability']);
        // The summary button shares its row with the phone token count.
        expect(bar.previousElementSibling.classList.contains('sb-editor-summary-row')).toBe(true);
        expect(bar.previousElementSibling.querySelector(':scope > .sb-wi-property-summary')).not.toBeNull();
        expect(bar.previousElementSibling.previousElementSibling.classList.contains('sb-wi-entry-header')).toBe(true);
        for (const id of ['enabled', 'strategy', 'position', 'depth', 'outletName', 'order', 'probability', 'section-entry', 'section-insertion']) {
            expect(host.querySelector(`.sb-wi-entry-body [data-sb-editor-field="${id}"]`)).toBeNull();
        }
        expect(host.querySelector('[data-sb-editor-field="enabled"]')).toBeNull();
        expect(Boolean(bar.compareDocumentPosition(host.querySelector('.sb-wi-entry-body')) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    });

    test('bar edits refresh the summary and use explicit save with unchanged metadata', async () => {
        const { host, controller, data, deps } = mount({ data: { entries: { 0: entry({ extension: { untouched: true } }) } } });
        edit(host, 'strategy', 'constant');
        edit(host, 'position', '4:1');
        edit(host, 'depth', '8');
        edit(host, 'order', '250');
        edit(host, 'probability', '45');
        expect(host.querySelector('.sb-wi-property-summary').textContent).toContain('translated:Constant');
        expect(host.querySelector('.sb-wi-property-summary').textContent).toContain('45%');
        expect(controller.isDirty()).toBe(true);
        expect(data.entries[0].position).toBe(0);
        expect(deps.saveWorldInfo).not.toHaveBeenCalled();
        expect(await controller.save()).toBe(true);
        expect(data.entries[0]).toMatchObject({ constant: true, vectorized: false, position: 4, role: 1, depth: 8, order: 250, probability: 45, useProbability: true, extension: { untouched: true } });
        expect(deps.setOriginal).toHaveBeenCalledWith(data, 0, 'extensions.role', 1);
        expect(controller.isDirty()).toBe(false);
    });

    test('property dialog edits retain the controls and Escape closes only the dialog', async () => {
        const { host, controller, requestClose } = mount();
        const summary = host.querySelector('.sb-wi-property-summary');
        const position = control(host, 'position');
        summary.focus();
        summary.click();
        const dialog = document.querySelector('.sb-world-info-properties-dialog');
        expect(dialog).not.toBeNull();
        expect(control(dialog, 'position')).toBe(position);
        edit(dialog, 'position', '7');
        const outlet = control(dialog, 'outletName');
        outlet.focus();
        edit(dialog, 'outletName', 'sheet-outlet');
        expect(document.activeElement).toBe(outlet);
        expect(control(dialog, 'outletName')).toBe(outlet);
        expect(control(dialog, 'outletName').value).toBe('sheet-outlet');
        expect(summary.textContent).toContain('sheet-outlet');
        expect(controller.isDirty()).toBe(true);
        const outer = jest.fn();
        document.body.addEventListener('keydown', outer);
        const event = keydown(outlet, 'Escape');
        expect(event.defaultPrevented).toBe(true);
        await settle();
        expect(document.querySelector('.sb-world-info-properties-dialog')).toBeNull();
        expect(control(host, 'position')).toBe(position);
        expect(control(host, 'outletName')).toBe(outlet);
        expect(summary.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(summary);
        expect(outer).not.toHaveBeenCalled();
        expect(requestClose).not.toHaveBeenCalled();
        document.body.removeEventListener('keydown', outer);
        summary.click();
        const reopened = document.querySelector('.sb-world-info-properties-dialog');
        expect(control(reopened, 'outletName').value).toBe('sheet-outlet');
        controller.destroy();
        expect(document.querySelector('.sb-world-info-properties-dialog')).toBeNull();
        expect(document.querySelector('.sb-dialog-host')).toBeNull();
    });

    test('discard restores focused bar inputs as well as their sheet counterparts', () => {
        const { host, controller } = mount();
        const order = control(host, 'order');
        order.focus();
        edit(host, 'order', '999');
        controller.discard();
        expect(order.value).toBe('100');
        expect(controller.isDirty()).toBe(false);
    });

    test('expand targets unique textarea IDs and synthetic jQuery write-back reaches save', async () => {
        const first = mount();
        const second = mount({ name: 'Other book' });
        const textarea = control(first.host, 'content');
        // Expand sits in the label row of the Content group, not in a footer.
        const expand = first.host.querySelector('.sb-editor-label-row > .editor_maximize');
        expect(first.host.querySelector('.sb-wi-entry-footer')).toBeNull();
        expect(expand.closest('[data-sb-editor-field="section-content"]')).not.toBeNull();
        expect(textarea.id).toMatch(/^sb-/);
        expect(textarea.id).not.toBe(control(second.host, 'content').id);
        expect(expand.dataset.for).toBe(textarea.id);
        expect(expand.getAttribute('aria-label')).toBe('Expand the Editor');
        expect(expand.querySelector('.fa-solid.fa-maximize')).not.toBeNull();
        $(textarea).val('Expanded content').trigger('input');
        expect(first.controller.isDirty()).toBe(true);
        first.host.querySelector('.sb-wi-entry-mode-toggle').click();
        expect(expand.hidden).toBe(true);
        first.host.querySelector('.sb-wi-entry-mode-toggle').click();
        expect(expand.hidden).toBe(false);
        expect(await first.controller.save()).toBe(true);
        expect(first.data.entries[0].content).toBe('Expanded content');
    });

    test('UID zero is selectable, read-only and saved through the tracked data object', async () => {
        const { host, controller, data, deps } = mount();
        expect(row(host, 'uid').textContent).toContain('0');
        expect(row(host, 'uid').querySelector('input')).toBeNull();
        edit(host, 'content', 'Changed');
        expect(await controller.save()).toBe(true);
        expect(deps.saveWorldInfo).toHaveBeenCalledWith('My book', data, true);
        expect(data.entries[0].content).toBe('Changed');
    });

    test('header edits comment and uses the key fallback as placeholder', () => {
        const { host, controller } = mount();
        const title = host.querySelector('.sb-wi-entry-title');
        expect(row(host, 'comment')).toBeNull();
        title.value = '';
        title.dispatchEvent(new Event('input'));
        expect(title.placeholder).toBe('alpha');
        title.value = 'New title';
        title.dispatchEvent(new Event('input'));
        expect(title.value).toBe('New title');
        expect(controller.isDirty()).toBe(true);
        expect(controller.focusTarget()).toBe(title);
    });

    test('editing marks dirty without changing the live entry', () => {
        const { host, controller, data, onStateChange } = mount();
        edit(host, 'content', 'Uncommitted');
        expect(controller.isDirty()).toBe(true);
        expect(data.entries[0].content).toBe('Original content');
        expect(host.querySelector('.sb-wi-entry-dirty').hidden).toBe(false);
        expect(host.querySelector('.sb-wi-entry-save').disabled).toBe(false);
        expect(onStateChange).toHaveBeenLastCalledWith({ dirty: true, saving: false });
    });

    test('position/depth/outlet and secondary-key visibility follow the schema', () => {
        const { host } = mount();
        edit(host, 'position', '4:1', 'change');
        expect(row(host, 'depth').hidden).toBe(false);
        expect(row(host, 'outletName').hidden).toBe(true);
        edit(host, 'position', '7', 'change');
        expect(row(host, 'depth').hidden).toBe(true);
        expect(row(host, 'outletName').hidden).toBe(false);
        edit(host, 'keysecondary', 'beta');
        keydown(control(host, 'keysecondary'), 'Enter');
        expect(row(host, 'selectiveLogic').hidden).toBe(false);
    });

    test('combo fields are select rows: the trigger shows the choice and picking from the picker writes the draft', () => {
        const { host, controller } = mount();
        edit(host, 'keysecondary', 'beta');
        keydown(control(host, 'keysecondary'), 'Enter');
        const logic = row(host, 'selectiveLogic');
        const select = control(host, 'selectiveLogic');
        const trigger = logic.querySelector('.ds-select-row__trigger');
        const options = model.FIELD_BY_ID.get('selectiveLogic').options;
        expect(logic.matches('.ds-select-row')).toBe(true);
        expect(select.matches('select.ds-select-row__native[aria-hidden="true"]')).toBe(true);
        expect([...select.options].map(option => option.value)).toEqual(options.map(option => option.value));
        const before = trigger.textContent;
        trigger.click();
        const items = [...document.querySelectorAll('.sb-picker__option')];
        expect(items).toHaveLength(options.length);
        items.at(-1).click();
        expect(select.value).toBe(options.at(-1).value);
        expect(trigger.textContent).not.toBe(before);
        expect(controller.isDirty()).toBe(true);
    });

    test('numbers use model coercion instead of the generic spin clamp', async () => {
        const { host, controller, data } = mount();
        edit(host, 'order', '-120', 'change');
        edit(host, 'probability', '1000', 'change');
        edit(host, 'scanDepth', '4.7', 'change');
        await controller.save();
        expect(data.entries[0].order).toBe(-120);
        expect(data.entries[0].probability).toBe(100);
        expect(data.entries[0].useProbability).toBe(true);
        expect(data.entries[0].scanDepth).toBe(4);
    });

    test('content preview is safe text and discard resets to Edit', () => {
        const { host, controller } = mount();
        edit(host, 'content', '<img src=x>');
        const preview = host.querySelector('input[type="radio"][value="true"]');
        preview.click();
        const pane = host.querySelector('.sb-wi-entry-preview');
        expect(pane.hidden).toBe(false);
        expect(pane.textContent).toBe('<img src=x>');
        expect(pane.querySelector('img')).toBeNull();
        expect(control(host, 'content').hidden).toBe(true);
        controller.discard();
        expect(pane.hidden).toBe(true);
        expect(control(host, 'content').hidden).toBe(false);
    });

    test('header owns both preview controls, content has one caption, and tokens follow its card', () => {
        const { host, requestClose } = mount();
        const header = host.querySelector('.sb-wi-entry-header');
        expect(header.querySelector('.sb-wi-entry-modes')).not.toBeNull();
        expect(header.querySelector('.sb-wi-entry-mode-toggle').getAttribute('aria-label')).toBe('Preview');
        expect(row(host, 'content').querySelector('.ds-row-label')).toBeNull();
        expect(control(host, 'content').getAttribute('aria-label')).toBe('translated:Content');
        expect(header.querySelector(':scope > .sb-wi-entry-tokens')).not.toBeNull();
        header.querySelector('.sb-wi-detail-back').click();
        expect(requestClose).toHaveBeenCalledTimes(1);
        const toggle = header.querySelector('.sb-wi-entry-mode-toggle');
        toggle.click();
        expect(control(host, 'content').hidden).toBe(true);
        expect(toggle.getAttribute('aria-label')).toBe('Edit');
        expect(header.querySelector('input[value="true"]').checked).toBe(true);
        toggle.click();
        expect(control(host, 'content').hidden).toBe(false);
        expect(toggle.getAttribute('aria-pressed')).toBe('false');
    });

    test('token count is debounced and ignores stale responses', async () => {
        let finish;
        countTokens.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const { host } = mount();
        await jest.advanceTimersByTimeAsync(300);
        edit(host, 'content', 'New content');
        await jest.advanceTimersByTimeAsync(300);
        finish(99);
        await Promise.resolve();
        expect(host.querySelector('.sb-wi-entry-header > .sb-wi-entry-tokens').textContent).toBe('12 Tokens');
        expect(host.querySelector('.sb-editor-summary-row > .sb-editor-tokens--row').textContent).toBe('12 Tokens');
    });

    test('the header holds Back, title, dirty mark, count, Edit/Preview, item menu, Cancel and Save in that order', () => {
        const { host } = mount({ actions: { sections: () => [] } });
        const header = host.querySelector('.sb-wi-entry-header');
        expect([...header.children].map(node => node.className.split(' ').find(name => /^sb-wi-(detail-back|entry-(title|dirty|tokens|modes|mode-toggle|more|cancel|save))$/.test(name)))).toEqual([
            'sb-wi-detail-back', 'sb-wi-entry-title', 'sb-wi-entry-dirty', 'sb-wi-entry-tokens', 'sb-wi-entry-modes', 'sb-wi-entry-mode-toggle',
            'sb-wi-entry-more', 'sb-wi-entry-cancel', 'sb-wi-entry-save',
        ]);
    });

    test('the item menu is in the header only when the editor gives it actions, and Back and the menu are named', () => {
        expect(mount().host.querySelector('.sb-wi-entry-more').hidden).toBe(true);
        const sections = jest.fn(() => [{ items: [{ label: 'Duplicate', icon: 'fa-solid fa-copy', onSelect: jest.fn() }] }]);
        const { host } = mount({ actions: { sections } });
        const more = host.querySelector('.sb-wi-entry-more');
        expect(more.hidden).toBe(false);
        expect(more.title).toBe('Entry Actions');
        expect(more.getAttribute('aria-label')).toBe('Entry Actions');
        expect(more.dataset.sbCopyPlaceholder).toBeUndefined();
        expect(host.querySelector('.sb-wi-detail-back').title).toBe('Back');
        expect(host.querySelector('.sb-wi-detail-back').getAttribute('aria-label')).toBe('Back');
        expect(host.querySelector('.sb-wi-entry-cancel').title).toBe('Cancel');
        expect(host.querySelector('.sb-wi-entry-save').title).toBe('Save');
        more.click();
        expect(sections).toHaveBeenCalledWith(more);
    });
});

describe('explicit save and drafts', () => {
    test('draft keys expose the same encoded user/book prefix for lifecycle cleanup', () => {
        const prefix = 'sb-wi-editor-draft-test-user-Book%20%2F%20%25-';
        expect(worldInfoDraftKey('Book / %')).toBe(prefix);
        expect(worldInfoDraftKey('Book / %', 0)).toBe(`${prefix}0`);
    });

    test('save applies changed keys, mirrors originalData and clears dirty and backup', async () => {
        const harness = mount();
        edit(harness.host, 'content', 'Saved content');
        backup(harness);
        expect(await harness.controller.save()).toBe(true);
        expect(harness.deps.setOriginal).toHaveBeenCalledWith(harness.data, 0, 'content', 'Saved content');
        expect(harness.controller.isDirty()).toBe(false);
        expect(storedDraft()).toBeNull();
        expect(harness.onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'My book' }));
        expect(harness.onStateChange).toHaveBeenCalledWith({ dirty: true, saving: true });
    });

    test('a failed list toggle rebases to rolled-back data before an unrelated detail save', async () => {
        const { controller, host, data, deps } = mount();
        edit(host, 'content', 'Unrelated detail edit');
        deps.saveWorldInfo.mockRejectedValueOnce(new Error('Offline'));
        expect((await model.setEnabled(deps, 'My book', data, 0, false)).ok).toBe(false);
        controller.rebaseKey('disable');
        controller.sync({ name: 'My book', data });
        expect(controller.isDirty()).toBe(true);
        expect(await controller.save()).toBe(true);
        expect(data.entries[0]).toMatchObject({ content: 'Unrelated detail edit', disable: false });
        expect(controller.isDirty()).toBe(false);
    });

    test.each([null, new Error('failure')])('failed persistence (%s) keeps dirty and reports an error', async failure => {
        const saveWorldInfo = jest.fn(async () => { if (failure instanceof Error) throw failure; return failure; });
        const reportUnsaved = jest.fn();
        const { host, controller, onSaved } = mount({ deps: { reportUnsaved, saveWorldInfo } });
        edit(host, 'content', 'Unsaved');
        expect(await controller.save()).toBe(false);
        expect(controller.isDirty()).toBe(true);
        expect(reportUnsaved.mock.calls).toEqual([failure ? ['My book', failure] : ['My book']]);
        expect(onSaved).not.toHaveBeenCalled();
    });

    test.each([null, new Error('failure')])('failed saves roll back submitted keys before discard and an unrelated list save (%s)', async failure => {
        const saveWorldInfo = jest.fn(async () => { if (failure instanceof Error) throw failure; return failure; });
        const setOriginal = jest.fn((data, uid, path, value) => {
            const parts = path.split('.');
            const key = parts.pop();
            const target = parts.reduce((object, part) => object[part] ??= {}, data.originalData.entries.find(entry => entry.id === uid));
            target[key] = structuredClone(value);
        });
        const harness = mount({ deps: { saveWorldInfo, setOriginal } });
        harness.data.originalData = { entries: [{ id: 0, content: 'Live before save', keys: ['alpha'] }] };
        edit(harness.host, 'content', 'Unsaved');
        edit(harness.host, 'key', 'unsaved key');
        keydown(control(harness.host, 'key'), 'Enter');
        edit(harness.host, 'outletName', 'Unsaved outlet');
        harness.data.entries[0].content = 'Live before save';
        harness.data.entries[0].order = 250;
        const before = structuredClone(harness.data.entries[0]);

        expect(await harness.controller.save()).toBe(false);
        expect(harness.data.entries[0]).toEqual(before);
        expect(harness.deps.setOriginal).toHaveBeenCalledWith(harness.data, 0, 'content', 'Live before save');
        expect(harness.deps.setOriginal).toHaveBeenCalledWith(harness.data, 0, 'keys', ['alpha']);
        expect(harness.deps.setOriginal).toHaveBeenLastCalledWith(harness.data, 0, 'extensions.outlet_name', undefined);
        expect(harness.data.originalData.entries[0]).toEqual(expect.objectContaining({
            content: 'Live before save', keys: ['alpha'], extensions: { outlet_name: undefined },
        }));
        harness.controller.discard();
        saveWorldInfo.mockImplementation(async name => name);
        await model.setEnabled(harness.deps, 'My book', harness.data, 0, false);
        expect(harness.data.entries[0]).toEqual({ ...before, disable: true });
        expect(harness.data.originalData.entries[0].content).toBe('Live before save');
    });

    test('failed save rollback preserves later writers and restores deleted nested values', async () => {
        let finish;
        const saveWorldInfo = jest.fn(() => new Promise(resolve => { finish = resolve; }));
        const filter = [{ type: 'persona', name: 'me.png', state: 'required' }, { type: 'tag', name: 'tag-1', state: 'excluded' }];
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: filter }) } }, deps: { saveWorldInfo } });
        edit(harness.host, 'content', 'Submitted');
        const filterName = filterControls(filterItems(harness.host)[0]).name;
        filterName.value = 'edited';
        filterName.dispatchEvent(new Event('change', { bubbles: true }));
        edit(harness.host, 'key', 'submitted');
        const saving = harness.controller.save();
        await Promise.resolve();
        harness.data.entries[0].content = 'Later writer';
        harness.data.entries[0].key.push('later writer');
        harness.deps.setOriginal.mockClear();
        finish(null);

        expect(await saving).toBe(false);
        expect(harness.data.entries[0].content).toBe('Later writer');
        expect(harness.data.entries[0].key).toEqual(['alpha', 'submitted', 'later writer']);
        expect(harness.data.entries[0].characterFilter).toEqual(filter);
        expect(harness.deps.setOriginal.mock.calls.map(([, , path]) => path)).toEqual(['character_filter']);
        expect(harness.deps.setOriginal).toHaveBeenLastCalledWith(harness.data, 0, 'character_filter', filter);
    });

    test('pending chip text is included in both save and draft capture, with regexes intact', async () => {
        const harness = mount();
        control(harness.host, 'key').value = '/a,b/i';
        const stored = backup(harness);
        expect(stored.snapshot.draft.key).toEqual(['alpha', '/a,b/i']);
        expect(harness.host.querySelector('.sb-wi-entry-regex').textContent).toContain('/a,b/i');
        control(harness.host, 'group').value = 'group1,group2';
        await harness.controller.save();
        expect(harness.data.entries[0].group).toBe('group1, group2');
    });

    test('typing pending chip text enables Save without prematurely committing it', async () => {
        const harness = mount();
        edit(harness.host, 'key', 'still typing');
        expect(control(harness.host, 'key').value).toBe('still typing');
        expect(row(harness.host, 'key').querySelectorAll('.sb-chip')).toHaveLength(1);
        expect(harness.host.querySelector('.sb-wi-entry-save').disabled).toBe(false);
        await harness.controller.save();
        expect(harness.data.entries[0].key).toEqual(['alpha', 'still typing']);
    });

    test('discard restores all field values and removes the backup', () => {
        const harness = mount();
        edit(harness.host, 'content', 'Unsaved');
        edit(harness.host, 'position', '4:0', 'change');
        backup(harness);
        harness.controller.discard();
        expect(control(harness.host, 'content').value).toBe('Original content');
        expect(control(harness.host, 'position').textContent).toBe('translated:Before Char Defs');
        expect(harness.controller.isDirty()).toBe(false);
        expect(storedDraft()).toBeNull();
    });

    test('later edits during a coalesced save stay dirty', async () => {
        let finish;
        const saveWorldInfo = jest.fn(() => new Promise(resolve => { finish = resolve; }));
        const { host, controller } = mount({ deps: { saveWorldInfo } });
        edit(host, 'content', 'Submitted');
        const saving = controller.save();
        expect(controller.save()).toBe(saving);
        await Promise.resolve();
        edit(host, 'content', 'Later edit');
        finish('My book');
        expect(await saving).toBe(false);
        expect(controller.isDirty()).toBe(true);
        expect(control(host, 'content').value).toBe('Later edit');
        expect(storedDraft().snapshot.draft.content).toBe('Later edit');
        controller.discard();
        expect(control(host, 'content').value).toBe('Submitted');
    });

    test('rename re-keys an existing backup without cleaning the draft', async () => {
        const harness = mount();
        edit(harness.host, 'content', 'Unsaved');
        backup(harness);
        await eventSource.emit(event_types.WORLDINFO_RENAMED, 'My book', 'Renamed');
        harness.controller.sync({ name: 'Renamed', data: harness.data });
        expect(storedDraft()).toBeNull();
        expect(storedDraft('Renamed').snapshot.draft.content).toBe('Unsaved');
        expect(harness.controller.isDirty()).toBe(true);
        await harness.controller.save();
        expect(harness.deps.saveWorldInfo).toHaveBeenCalledWith('Renamed', harness.data, true);
    });

    test('canonical commit names are followed for subsequent saves', async () => {
        const harness = mount({ deps: { saveWorldInfo: jest.fn(async () => 'Canonical') } });
        edit(harness.host, 'content', 'One');
        await harness.controller.save();
        edit(harness.host, 'content', 'Two');
        await harness.controller.save();
        expect(harness.deps.saveWorldInfo).toHaveBeenLastCalledWith('Canonical', harness.data, true);
    });

    test('draft restoration is offered only for a matching baseline fingerprint', () => {
        const first = mount();
        edit(first.host, 'content', 'Recovered');
        first.controller.destroy({ keepDraft: true });
        const second = mount();
        expect(global.toastr.info).toHaveBeenCalledTimes(1);
        recoveryActions.get('#sb_draft_restore_btn')();
        expect(control(second.host, 'content').value).toBe('Recovered');
        expect(second.controller.isDirty()).toBe(true);
    });

    test('a reused UID or changed live baseline discards an old backup', () => {
        const first = mount();
        edit(first.host, 'content', 'Recovered');
        first.controller.destroy({ keepDraft: true });
        mount({ data: { entries: { 0: entry({ content: 'Different entry' }) } } });
        expect(global.toastr.info).not.toHaveBeenCalled();
        expect(storedDraft()).toBeNull();
    });

    test('fingerprints ignore object-key order and non-editable imported metadata', () => {
        const first = mount({ data: { entries: { 0: entry({ characterFilter: [{ type: 'character', name: 'Alice', state: 'oneOf' }], extension: 1 }) } } });
        edit(first.host, 'content', 'Recovered');
        first.controller.destroy({ keepDraft: true });
        mount({ data: { entries: { 0: entry({ extension: 2, characterFilter: [{ type: 'character', name: 'Alice', state: 'oneOf' }] }) } } });
        expect(global.toastr.info).toHaveBeenCalledTimes(1);
    });

    test('an unchanged clean sync does not erase a backup awaiting recovery', () => {
        const first = mount();
        edit(first.host, 'content', 'Recovered');
        first.controller.destroy({ keepDraft: true });
        const second = mount();
        second.controller.sync({ name: 'My book', data: second.data });
        expect(storedDraft().snapshot.draft.content).toBe('Recovered');
    });

    test('deleting a book removes its draft and prevents future backups or rescue saves', async () => {
        const harness = mount();
        edit(harness.host, 'content', 'Unsaved');
        backup(harness);
        await eventSource.emit(event_types.WORLDINFO_DELETED, 'My book');
        window.dispatchEvent(new Event('pagehide'));
        expect(storedDraft()).toBeNull();
        expect(await harness.controller.save()).toBe(false);
        expect(harness.host.querySelector('.sb-wi-entry-save-as-new').disabled).toBe(true);
    });
});

describe('external changes and character filters', () => {
    test('clean sync silently refreshes from a replacement tracked object', async () => {
        const harness = mount();
        const replacement = { entries: { 0: entry({ content: 'External' }) } };
        harness.controller.sync({ name: 'My book', data: replacement });
        expect(control(harness.host, 'content').value).toBe('External');
        expect(harness.host.querySelector('.sb-wi-entry-banner').hidden).toBe(true);
        edit(harness.host, 'content', 'New');
        await harness.controller.save();
        expect(harness.deps.saveWorldInfo).toHaveBeenCalledWith('My book', replacement, true);
    });

    test('dirty sync shows a conflict banner without losing the draft; Reload adopts the live entry', () => {
        const { host, controller, data } = mount();
        edit(host, 'content', 'Mine');
        data.entries[0].content = 'External';
        controller.sync({ name: 'My book', data });
        expect(control(host, 'content').value).toBe('Mine');
        expect(host.querySelector('.sb-wi-entry-banner[role="status"]').hidden).toBe(false);
        expect(host.querySelector('.sb-wi-entry-banner-message').textContent).toBe('This entry changed elsewhere');
        expect(host.querySelector('.sb-wi-entry-keep-mine').textContent).toBe('Keep Edits');
        host.querySelector('.sb-wi-entry-reload').click();
        expect(control(host, 'content').value).toBe('External');
        expect(controller.isDirty()).toBe(false);
    });

    test('Keep mine retains edited keys and adopts unrelated external changes', async () => {
        const { host, controller, data } = mount();
        edit(host, 'content', 'Mine');
        data.entries[0].content = 'External';
        data.entries[0].order = 222;
        controller.sync({ name: 'My book', data });
        host.querySelector('.sb-wi-entry-keep-mine').click();
        expect(control(host, 'content').value).toBe('Mine');
        expect(control(host, 'order').value).toBe('222');
        expect(controller.isDirty()).toBe(true);
        expect(host.querySelector('.sb-wi-entry-banner').hidden).toBe(true);
        await controller.save();
        expect(data.entries[0].content).toBe('Mine');
        expect(data.entries[0].order).toBe(222);
    });

    test('a deleted entry disables Save and can be saved as a new entry', async () => {
        const harness = mount();
        edit(harness.host, 'content', 'Rescue me');
        delete harness.data.entries[0];
        harness.controller.sync({ name: 'My book', data: harness.data });
        expect(harness.host.querySelector('.sb-wi-entry-save').disabled).toBe(true);
        expect(await harness.controller.save()).toBe(false);
        expect(harness.host.querySelector('.sb-wi-entry-banner-message').textContent).toBe('This entry was deleted elsewhere');
        expect(harness.host.querySelector('.sb-wi-entry-save-as-new').textContent).toBe('Save as New Entry');
        harness.host.querySelector('.sb-wi-entry-save-as-new').click();
        await jest.advanceTimersByTimeAsync(0);
        expect(harness.deps.createEntry).toHaveBeenCalledWith('My book', harness.data);
        expect(harness.data.entries[1].content).toBe('Rescue me');
        expect(harness.controller.isDirty()).toBe(false);
        expect(row(harness.host, 'uid').textContent).toContain('1');
    });

    test.each([null, new Error('failure')])('failed Save as new removes its provisional native and originalData entry before retry (%s)', async failure => {
        const harness = mount({ deps: {
            saveWorldInfo: jest.fn(async () => { if (failure instanceof Error) throw failure; return failure; }),
            createEntry: jest.fn((_name, data) => {
                const uid = Math.max(0, ...Object.keys(data.entries).map(Number)) + 1;
                const created = entry({ uid });
                data.entries[uid] = created;
                data.originalData.entries.push({ id: uid });
                return created;
            }),
            deleteOriginal: jest.fn((data, uid) => { data.originalData.entries = data.originalData.entries.filter(entry => entry.id !== uid); }),
        } });
        harness.data.originalData = { entries: [] };
        edit(harness.host, 'content', 'Rescue me');
        delete harness.data.entries[0];
        harness.controller.sync({ name: 'My book', data: harness.data });
        harness.host.querySelector('.sb-wi-entry-save-as-new').click();
        await jest.advanceTimersByTimeAsync(0);
        expect(harness.data.entries).toEqual({});
        expect(harness.data.originalData.entries).toEqual([]);
        expect(harness.deps.deleteOriginal).toHaveBeenCalledWith(harness.data, 1);
        expect(harness.controller.isDirty()).toBe(true);
        harness.deps.saveWorldInfo.mockImplementation(async name => name);
        harness.host.querySelector('.sb-wi-entry-save-as-new').click();
        await jest.advanceTimersByTimeAsync(0);
        expect(Object.keys(harness.data.entries)).toEqual(['1']);
        expect(harness.data.entries[1].content).toBe('Rescue me');
        expect(harness.data.originalData.entries).toEqual([{ id: 1 }]);
        expect(harness.controller.isDirty()).toBe(false);
    });

    test('list enable rebase preserves other dirty fields and is not saved again', async () => {
        const harness = mount();
        edit(harness.host, 'content', 'Mine');
        harness.data.entries[0].disable = true;
        harness.controller.rebaseKey('disable');
        expect(harness.controller.isDirty()).toBe(true);
        expect(row(harness.host, 'enabled')).toBeNull();
        expect(harness.data.entries[0].disable).toBe(true);
        expect(control(harness.host, 'content').value).toBe('Mine');
        await harness.controller.save();
        expect(harness.deps.setOriginal).not.toHaveBeenCalledWith(harness.data, 0, 'enabled', expect.anything());
    });

    test('character filter rows preserve all types, states, and unknown items on Save', async () => {
        const filter = [
            { type: 'character', name: 'Alice', state: 'oneOf' },
            { type: 'tag', name: 'tag-1', state: 'required' },
            { type: 'persona', name: 'me.png', state: 'excluded' },
            { type: 'future-type', name: 'kept', state: 'excluded', extra: 1 },
        ];
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: filter }) } } });
        const controls = filterItems(harness.host).map(filterControls).flatMap(({ type, name, state }) => [type, name, state]);
        expect(controls.map(control => control.value)).toEqual([
            'character', 'Alice', 'oneOf', 'tag', 'tag-1', 'required', 'persona', 'me.png', 'excluded',
            'future-type', 'kept', 'excluded',
        ]);
        edit(harness.host, 'content', 'Save filter');
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter).toEqual(filter);
    });

    test('empty filter rows are dropped on Save', async () => {
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: [{ type: 'character', name: '', state: 'oneOf' }] }) } } });
        pickFilterChoice(filterItems(harness.host)[0], 'state', 'required');
        await harness.controller.save();
        expect(harness.data.entries[0]).not.toHaveProperty('characterFilter');
    });

    test('each filter item is one expander row named by its name, type and state', () => {
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: [{ type: 'tag', name: 'tag-1', state: 'required' }, { type: 'character', name: '', state: 'oneOf' }] }) } } });
        const items = filterItems(harness.host);
        expect(items).toHaveLength(2);
        expect(items.every(item => item.classList.contains('ds-row-expander'))).toBe(true);
        const caption = item => [...item.querySelectorAll(':scope > .ds-row-expander__header .ds-row-label, :scope > .ds-row-expander__header .ds-row-subtitle')].map(node => node.textContent);
        expect(caption(items[0])).toEqual(['tag-1', 'Tag • Required']);
        expect(caption(items[1])).toEqual(['No Name', 'Character • One Of']);
        const { name } = filterControls(items[1]);
        name.value = 'Alice';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        pickFilterChoice(items[1], 'state', 'excluded');
        expect(caption(items[1])).toEqual(['Alice', 'Character • Excluded']);
        expect(filterControls(filterItems(harness.host)[1]).name).toBe(name);
    });

    test('Add Filter Item adds an open Character item, focuses its name, and saves what is typed', async () => {
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: [{ type: 'tag', name: 'tag-1', state: 'required' }] }) } } });
        row(harness.host, 'character-filter-add').click();
        const items = filterItems(harness.host);
        expect(items).toHaveLength(2);
        expect(items[0].querySelector('.ds-row-expander__toggle').getAttribute('aria-expanded')).toBe('false');
        expect(items[1].querySelector('.ds-row-expander__toggle').getAttribute('aria-expanded')).toBe('true');
        const added = filterControls(items[1]);
        expect([added.type.value, added.name.value, added.state.value]).toEqual(['character', '', 'oneOf']);
        expect(document.activeElement).toBe(added.name);
        added.name.value = 'Bob';
        added.name.dispatchEvent(new Event('input', { bubbles: true }));
        edit(harness.host, 'content', 'Added filter');
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter).toEqual([
            { type: 'tag', name: 'tag-1', state: 'required' },
            { type: 'character', name: 'Bob', state: 'oneOf' },
        ]);
    });

    test('Remove Filter Item removes that item, keeps the others open, and moves the focus to Add Filter Item', async () => {
        const filter = [
            { type: 'character', name: 'Alice', state: 'oneOf' },
            { type: 'tag', name: 'tag-1', state: 'required' },
            { type: 'persona', name: 'me.png', state: 'excluded' },
        ];
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: structuredClone(filter) }) } } });
        let items = filterItems(harness.host);
        items[2].querySelector('.ds-row-expander__toggle').click();
        items[1].querySelector('.ds-row-expander__toggle').click();
        items[1].querySelector('[data-sb-editor-field="character-filter-remove"]').click();
        items = filterItems(harness.host);
        expect(items.map(item => filterControls(item).name.value)).toEqual(['Alice', 'me.png']);
        expect(items.map(item => item.querySelector('.ds-row-expander__toggle').getAttribute('aria-expanded'))).toEqual(['false', 'true']);
        expect(document.activeElement).toBe(row(harness.host, 'character-filter-add'));
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter).toEqual([filter[0], filter[2]]);
    });

    test('a save keeps an open filter item open, and the focus in its Name', async () => {
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: [{ type: 'character', name: 'Alice', state: 'oneOf' }] }) } } });
        const [item] = filterItems(harness.host);
        item.querySelector('.ds-row-expander__toggle').click();
        const { name } = filterControls(item);
        name.focus();
        name.value = 'Alicia';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter).toEqual([{ type: 'character', name: 'Alicia', state: 'oneOf' }]);
        expect(filterItems(harness.host)[0]).toBe(item);
        expect(item.querySelector('.ds-row-expander__toggle').getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(name);
    });

    test('a save that drops an emptied item keeps the other items open, and moves the focus from it to Add Filter Item', async () => {
        const filter = [{ type: 'character', name: 'Alice', state: 'oneOf' }, { type: 'tag', name: 'tag-1', state: 'required' }];
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: structuredClone(filter) }) } } });
        for (const item of filterItems(harness.host)) item.querySelector('.ds-row-expander__toggle').click();
        const { name } = filterControls(filterItems(harness.host)[1]);
        name.focus();
        name.value = '';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter).toEqual([filter[0]]);
        const items = filterItems(harness.host);
        expect(items).toHaveLength(1);
        expect(items[0].querySelector('.ds-row-expander__toggle').getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(row(harness.host, 'character-filter-add'));
    });

    test('an unknown item type shows as its stored value and survives edits, and an unknown state reads as One Of', async () => {
        const filter = [{ type: 'future-type', name: 'kept', state: 'future-state', extra: 1 }];
        const harness = mount({ data: { entries: { 0: entry({ characterFilter: filter }) } } });
        const [item] = filterItems(harness.host);
        const values = field => [...item.querySelectorAll(`[data-sb-editor-field="character-filter-${field}"] input`)].map(input => input.value);
        expect(values('type')).toEqual(['character', 'tag', 'persona', 'future-type']);
        expect(values('state')).toEqual(['oneOf', 'required', 'excluded']);
        expect(filterControls(item).type.value).toBe('future-type');
        // Upstream's migrateCharacterFilter turns a state it does not know into One Of when the entry is read.
        expect(filterControls(item).state.value).toBe('oneOf');
        expect(item.querySelector('.ds-row-expander__header .ds-row-subtitle').textContent).toBe('future-type • One Of');
        const { name } = filterControls(item);
        name.value = 'renamed';
        name.dispatchEvent(new Event('change', { bubbles: true }));
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter).toEqual([{ ...filter[0], name: 'renamed', state: 'oneOf' }]);
    });
});

describe('the names of character filter items', () => {
    const context = {
        characters: [{ name: 'Alice', avatar: 'Alice.png' }, { name: 'Alice', avatar: 'Alice_2.png' }, { name: 'Bob', avatar: 'bob-card.webp' }],
        tags: [{ id: 'tag-1', name: 'Fantasy' }, { id: 'tag-2', name: 'Dark Fantasy' }],
        powerUserSettings: { personas: { 'user-default.png': 'User' } },
    };
    const title = item => item.querySelector('.ds-row-expander__toggle .ds-row-label').textContent;
    const choose = item => item.querySelector('[data-sb-editor-field="character-filter-name"] .ds-row-entry__choose');
    const mountFilter = filter => mount({ data: { entries: { 0: entry({ characterFilter: filter }) } } });

    beforeEach(() => {
        globalThis.SillyTavern = { getContext: () => context };
        Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: jest.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) });
    });

    afterEach(() => {
        delete globalThis.SillyTavern;
        delete window.matchMedia;
        document.querySelectorAll('.sb-picker, .sb-action-popover').forEach(node => node.remove());
    });

    test('the field and the title show the name of the stored value, and a typed name is stored as its value', async () => {
        const harness = mountFilter([{ type: 'tag', name: 'tag-1', state: 'required' }]);
        const [item] = filterItems(harness.host);
        const { name } = filterControls(item);
        expect(name.value).toBe('Fantasy');
        expect(title(item)).toBe('Fantasy');
        name.value = 'dark fantasy';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        expect(title(item)).toBe('Dark Fantasy');
        name.dispatchEvent(new Event('change', { bubbles: true }));
        expect(name.value).toBe('Dark Fantasy');
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter).toEqual([{ type: 'tag', name: 'tag-2', state: 'required' }]);
    });

    test('a name that names no item, or two, is stored as typed, and a stored value that no longer exists shows as it is', async () => {
        const harness = mountFilter([{ type: 'tag', name: 'gone-id', state: 'oneOf' }, { type: 'character', name: 'Alice_2', state: 'oneOf' }]);
        const [missing, alice] = filterItems(harness.host);
        expect(filterControls(missing).name.value).toBe('gone-id');
        expect(title(missing)).toBe('gone-id');
        // Two characters with one name stay apart: each shows its file name after the name.
        expect(filterControls(alice).name.value).toBe('Alice (Alice_2)');
        expect(title(alice)).toBe('Alice (Alice_2)');
        const { name } = filterControls(alice);
        name.value = 'alice';
        name.dispatchEvent(new Event('change', { bubbles: true }));
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter[1]).toEqual({ type: 'character', name: 'alice', state: 'oneOf' });
    });

    test('a change of Type empties the name, so no value of the other type is kept', async () => {
        const harness = mountFilter([{ type: 'tag', name: 'tag-1', state: 'oneOf' }]);
        const [item] = filterItems(harness.host);
        expect(choose(item).getAttribute('aria-label')).toBe('Tags');
        pickFilterChoice(item, 'type', 'persona');
        expect(filterControls(item).name.value).toBe('');
        expect(title(item)).toBe('No Name');
        expect(choose(item).getAttribute('aria-label')).toBe('Personas');
        // An item without a name is not written.
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter ?? []).toEqual([]);
    });

    test('the list of the type offers its names, and the one picked is stored as its value', async () => {
        const harness = mountFilter([{ type: 'character', name: '', state: 'oneOf' }]);
        const [item] = filterItems(harness.host);
        choose(item).click();
        const options = [...document.querySelectorAll('.sb-picker__option:not(.sb-picker__more)')];
        expect(options.map(option => option.querySelector('.sb-picker__label')?.textContent)).toEqual(['Alice (Alice_2)', 'Alice (Alice)', 'Bob']);
        options[2].click();
        expect(filterControls(item).name.value).toBe('Bob');
        expect(title(item)).toBe('Bob');
        await harness.controller.save();
        expect(harness.data.entries[0].characterFilter).toEqual([{ type: 'character', name: 'bob-card', state: 'oneOf' }]);
    });

    test('a save that rebuilds the items gives the focus back to the list button that had it', async () => {
        const harness = mountFilter([{ type: 'tag', name: 'tag-1', state: 'oneOf' }, { type: 'tag', name: 'tag-2', state: 'oneOf' }]);
        const [first, second] = filterItems(harness.host);
        for (const item of [first, second]) item.querySelector('.ds-row-expander__toggle').click();
        const { name } = filterControls(first);
        name.value = '';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        choose(second).focus();
        await harness.controller.save();
        const [kept] = filterItems(harness.host);
        expect(filterControls(kept).name.value).toBe('Dark Fantasy');
        expect(document.activeElement).toBe(choose(kept));
    });

    test('an item type from a newer version has no list, and its name stays as stored', () => {
        const harness = mountFilter([{ type: 'future-type', name: 'kept', state: 'oneOf' }]);
        const [item] = filterItems(harness.host);
        expect(choose(item).hidden).toBe(true);
        expect(filterControls(item).name.value).toBe('kept');
    });
});

describe('keyboard and disposal', () => {
    test.each([{ ctrlKey: true }, { metaKey: true }])('Ctrl/Cmd+S saves and does not bubble (%j)', async modifier => {
        const { host, deps } = mount();
        edit(host, 'content', 'Shortcut');
        const outer = jest.fn();
        document.body.addEventListener('keydown', outer, { once: true });
        const event = keydown(control(host, 'content'), 's', modifier);
        await jest.advanceTimersByTimeAsync(0);
        expect(event.defaultPrevented).toBe(true);
        expect(outer).not.toHaveBeenCalled();
        expect(deps.saveWorldInfo).toHaveBeenCalledTimes(1);
        document.body.removeEventListener('keydown', outer);
    });

    test('Escape in a field blurs, outside a field requests close, and neither bubbles', () => {
        const { host, requestClose } = mount();
        const outer = jest.fn();
        document.body.addEventListener('keydown', outer);
        const textarea = control(host, 'content');
        textarea.focus();
        keydown(textarea, 'Escape');
        expect(document.activeElement).not.toBe(textarea);
        expect(requestClose).not.toHaveBeenCalled();
        keydown(host.querySelector('.sb-wi-entry'), 'Escape');
        expect(requestClose).toHaveBeenCalledTimes(1);
        expect(outer).not.toHaveBeenCalled();
        document.body.removeEventListener('keydown', outer);
    });

    test('Escape in a pending chip field blurs without throwing away the typed keyword', () => {
        const { host, controller, requestClose } = mount();
        const input = edit(host, 'key', 'pending');
        input.focus();
        keydown(input, 'Escape');
        expect(document.activeElement).not.toBe(input);
        expect(row(host, 'key').textContent).toContain('pending');
        expect(controller.isDirty()).toBe(true);
        expect(requestClose).not.toHaveBeenCalled();
    });

    test('destroy keeps an outgoing draft only when requested and removes listeners and DOM', async () => {
        const harness = mount();
        edit(harness.host, 'content', 'Keep me');
        harness.controller.destroy({ keepDraft: true });
        expect(storedDraft().snapshot.draft.content).toBe('Keep me');
        expect(harness.host.children).toHaveLength(0);
        expect(harness.controller.focusTarget()).toBeNull();
        await eventSource.emit(event_types.WORLDINFO_DELETED, 'My book');
        expect(storedDraft()).not.toBeNull();
        expect(jest.getTimerCount()).toBe(0);
        expect(await harness.controller.save()).toBe(false);
    });
});
