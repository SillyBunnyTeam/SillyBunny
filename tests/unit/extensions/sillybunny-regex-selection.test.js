/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom uses synchronous DOM assertions. */
import { jest, describe, test, expect, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { readFileSync } from 'node:fs';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));
/** What the page knows of the open character or group, which decides whether a script can go to the Scoped list. */
const context = { characterId: 0, groupId: null, characters: [{ avatar: 'ann.png' }, { avatar: 'ben.png' }] };
const openActionMenu = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    getRevealScrollTop: () => 0,
    positionPopover: () => {},
    openActionMenu,
    openPopover: () => {},
    closeActionMenu: () => {},
    isActionMenuOpen: () => false,
    getActionMenuTrigger: () => null,
}));

globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));

/** The saved scripts, as the extension's engine keeps them: live arrays that upstream changes before it saves them. */
const SCRIPT_TYPES = { GLOBAL: 0, SCOPED: 1, PRESET: 2 };
const scriptLists = new Map();
const getScriptsByType = type => scriptLists.get(type) ?? [];
const saveScriptsByType = jest.fn(async (scripts, type) => {
    scriptLists.set(type, scripts);
    window.dispatchEvent(new CustomEvent('sb:regex-scripts-saved', { detail: { type, scripts } }));
});
await jest.unstable_mockModule('../../../public/scripts/extensions/regex/engine.js', () => ({
    SCRIPT_TYPES, getScriptsByType, saveScriptsByType, getCurrentPresetAPI: () => 'openai', getCurrentPresetName: () => 'Default',
}));

const { createRegexSelection } = await import('../../../public/scripts/extensions/regex/sillybunny-selection.js');
const { armRegexSelection, adoptRegexScriptRow, adoptRegexScriptList } = await import('../../../public/scripts/sillybunny-editor/adapters/utility-dialogs.js');

const RENDERED = 'sb:regex-scripts-rendered';
const LISTS = { global: 'saved_regex_scripts', preset: 'saved_preset_scripts', scoped: 'saved_scoped_scripts' };
const template = readFileSync(new URL('../../../public/scripts/extensions/regex/scriptTemplate.html', import.meta.url), 'utf8');

beforeAll(() => {
    new Function(readFileSync(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8')).call(window);
    globalThis.$ = window.jQuery;
});

/** The names of the scripts that the hidden checkboxes mark, which is what upstream's bulk handlers read. */
const checkedIds = () => [...document.querySelectorAll('#regex_container .regex-script-label:has(.regex_bulk_checkbox:checked)')].map(row => row.id);

function drawRows(scripts) {
    for (const id of Object.values(LISTS)) document.getElementById(id).replaceChildren();
    for (const { id, name, list } of scripts) {
        const holder = document.createElement('div');
        holder.innerHTML = template;
        const row = holder.querySelector('.regex-script-label');
        row.id = id;
        row.querySelector('.regex_script_name').textContent = name;
        // The extension's stylesheet hides the checkbox, and the row opens its editor on a press only while it is hidden.
        row.querySelector('.regex_bulk_checkbox').style.display = 'none';
        adoptRegexScriptRow(row);
        document.getElementById(LISTS[list]).append(row);
    }
}

/**
 * The Regex extension's markup: the toolbar with the Bulk Edit label, the three script lists and the hidden bulk buttons, whose
 * handlers are jQuery handlers that record what the hidden checkboxes held, as upstream's read `:checked`.
 */
function buildPage({ scripts = [
    { id: 'g1', name: 'Alpha', list: 'global' },
    { id: 'g2', name: 'Beta', list: 'global' },
    { id: 'p1', name: 'Gamma', list: 'preset' },
    { id: 's1', name: 'Delta', list: 'scoped' },
] } = {}) {
    document.body.innerHTML = `
        <div id="regex_container"><div class="regex_settings"><div class="inline-drawer-content">
            <div class="flex-container">
                <div id="import_regex" class="menu_button"><small>Import</small></div>
                <input type="file" id="import_regex_file" hidden />
                <label for="regex_bulk_edit" class="menu_button menu_button_icon"><input id="regex_bulk_edit" type="checkbox" class="displayNone" /><i class="fa-solid fa-edit"></i><small>Bulk Edit</small></label>
                <div id="open_regex_debugger" class="menu_button"><small>Debugger</small></div>
            </div>
            <div class="regex_bulk_operations flex-container">
                <div id="bulk_select_all_toggle" class="menu_button"><i class="fa-solid fa-check-double"></i></div>
                <div id="bulk_enable_regex" class="menu_button"><i class="fa-solid fa-toggle-on"></i><small>Enable</small></div>
                <div id="bulk_disable_regex" class="menu_button"><i class="fa-solid fa-toggle-off"></i><small>Disable</small></div>
                <div id="bulk_regex_move_to_global" class="menu_button" hidden><i class="fa-solid fa-globe"></i><small>Move to global scripts</small></div>
                <div id="bulk_regex_move_to_preset" class="menu_button" hidden><i class="fa-solid fa-sliders"></i><small>Move to preset scripts</small></div>
                <div id="bulk_regex_move_to_scoped" class="menu_button" hidden><i class="fa-solid fa-address-card"></i><small>Move to scoped scripts</small></div>
                <div id="bulk_export_regex" class="menu_button"><small>Export</small></div>
                <div id="bulk_delete_regex" class="menu_button"><small>Delete</small></div>
            </div>
            <div id="global_scripts_block"><div id="${LISTS.global}"></div></div>
            <div id="preset_scripts_block"><div id="${LISTS.preset}"></div></div>
            <div id="scoped_scripts_block"><div id="${LISTS.scoped}"></div></div>
        </div></div></div>`;
    for (const id of Object.values(LISTS)) adoptRegexScriptList(document.getElementById(id));
    drawRows(scripts);
    const pressed = [];
    for (const button of document.querySelectorAll('.regex_bulk_operations > .menu_button')) {
        $(button).on('click', () => { pressed.push({ id: button.id, checked: checkedIds() }); });
    }
    return { pressed, container: document.querySelector('.regex_settings') };
}

const row = id => document.getElementById(id);
const secondaryClick = target => target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
const actionButton = id => document.querySelector(`.sb-selection-action[data-action-id="${id}"]`);
const press = id => actionButton(id).click();
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

let selection;

const TYPE_OF_LIST = { global: SCRIPT_TYPES.GLOBAL, preset: SCRIPT_TYPES.PRESET, scoped: SCRIPT_TYPES.SCOPED };
const namesIn = list => getScriptsByType(TYPE_OF_LIST[list]).map(script => script.id);

/** Draws the rows of the scripts that the engine holds, as `loadRegexScripts()` does. */
const redraw = jest.fn(async () => {
    drawRows(Object.entries(TYPE_OF_LIST).flatMap(([list, type]) => getScriptsByType(type).map(({ id }) => ({ id, name: id, list }))));
    window.dispatchEvent(new CustomEvent(RENDERED));
});

beforeEach(() => {
    jest.clearAllMocks();
    scriptLists.clear();
    context.characterId = 0;
    context.groupId = null;
    globalThis.SillyTavern = { getContext: () => ({ ...context }) };
    globalThis.toastr = { error: jest.fn(), warning: jest.fn() };
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    selection?.destroy();
    selection = null;
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

function arm() {
    const { container, pressed } = buildPage();
    for (const [type, ids] of [[SCRIPT_TYPES.GLOBAL, ['g1', 'g2']], [SCRIPT_TYPES.PRESET, ['p1']], [SCRIPT_TYPES.SCOPED, ['s1']]]) {
        scriptLists.set(type, ids.map(id => ({ id, disabled: false })));
    }
    const trigger = document.createElement('div');
    container.querySelector('.flex-container').append(trigger);
    selection = createRegexSelection({ container, trigger, redraw });
    return { container, pressed, trigger };
}

describe('Selection Mode on the regex script lists', () => {
    test('a secondary click on a script of any list starts the mode with that script, because it opens no menu', () => {
        arm();
        secondaryClick(row('p1'));
        expect(document.querySelector('.regex_settings').dataset.selectionMode).toBe('true');
        expect(checkedIds()).toEqual(['p1']);
        expect(document.querySelector('.sb-selection-title').textContent).toBe('1 selected');
    });

    test('the Menu key and Shift+F10 on the grip of a script start it as well', () => {
        arm();
        const grip = row('g2').querySelector('.drag-handle');
        grip.tabIndex = 0;
        grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
        expect(checkedIds()).toEqual(['g2']);
    });

    test('one mode covers all three lists: Ctrl+click and Shift+click take scripts across them', () => {
        arm();
        secondaryClick(row('g1'));
        row('s1').querySelector('.regex_script_name').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
        expect(checkedIds()).toEqual(['g1', 'g2', 'p1', 's1']);
        row('g2').querySelector('.regex_script_name').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
        expect(checkedIds()).toEqual(['g1', 'p1', 's1']);
    });

    test('Space on the grip of a script toggles it in the mode', () => {
        arm();
        secondaryClick(row('g1'));
        const grip = row('g2').querySelector('.drag-handle');
        grip.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        expect(checkedIds()).toEqual(['g1', 'g2']);
    });

    test('the row keeps its own click: pressing a script outside the mode opens the editor, and inside the mode it selects', () => {
        arm();
        const edit = jest.fn();
        row('g1').querySelector('.edit_existing_regex').addEventListener('click', edit);
        row('g1').querySelector('.regex_script_name').click();
        expect(edit).toHaveBeenCalledTimes(1);
        secondaryClick(row('g1'));
        row('g2').querySelector('.regex_script_name').click();
        expect(edit).toHaveBeenCalledTimes(1);
        expect(checkedIds()).toEqual(['g1', 'g2']);
    });

    test('Select All takes the scripts of every list', () => {
        arm();
        secondaryClick(row('g1'));
        document.querySelector('.sb-selection-select-all').click();
        expect(checkedIds()).toEqual(['g1', 'g2', 'p1', 's1']);
    });

    test('the mirror follows every change and Cancel clears the hidden checkboxes', () => {
        arm();
        secondaryClick(row('g1'));
        row('g2').querySelector('.regex_script_name').click();
        expect(checkedIds()).toEqual(['g1', 'g2']);
        document.querySelector('.sb-selection-cancel').click();
        expect(checkedIds()).toEqual([]);
        expect(document.querySelector('.regex_settings').dataset.selectionMode).toBe('false');
    });

    test('start() does nothing while there are no scripts', () => {
        const { container } = buildPage({ scripts: [] });
        const trigger = document.createElement('div');
        selection = createRegexSelection({ container, trigger, redraw });
        selection.enter(trigger);
        expect(container.dataset.selectionMode).toBe('false');
    });

    test('has the five actions, with Delete last and in the danger style', () => {
        arm();
        secondaryClick(row('g1'));
        const ids = [...document.querySelectorAll('.sb-selection-action')].map(button => button.dataset.actionId);
        expect(ids).toEqual(['enable', 'disable', 'move', 'export', 'delete']);
        expect(actionButton('delete').classList.contains('is-danger')).toBe(true);
        expect(actionButton('move').textContent).toBe('Move…');
    });
});

describe('the actions press the hidden buttons of upstream', () => {
    test.each([
        ['enable', 'bulk_enable_regex'],
        ['disable', 'bulk_disable_regex'],
        ['export', 'bulk_export_regex'],
        ['delete', 'bulk_delete_regex'],
    ])('%s presses #%s once, with the selection marked in the hidden checkboxes', async (action, buttonId) => {
        const { pressed } = arm();
        secondaryClick(row('g1'));
        row('s1').querySelector('.regex_script_name').click();
        press(action);
        await settle();
        expect(pressed).toEqual([{ id: buttonId, checked: ['g1', 's1'] }]);
    });

    test('the mode ends when the action drew the lists again, which is what a finished action does', async () => {
        const { pressed } = arm();
        $('#bulk_enable_regex').off('click').on('click', async () => {
            drawRows([{ id: 'g1', name: 'Alpha', list: 'global' }, { id: 'g2', name: 'Beta', list: 'global' }]);
            window.dispatchEvent(new CustomEvent(RENDERED));
        });
        secondaryClick(row('g1'));
        press('enable');
        await settle();
        expect(pressed).toEqual([]);
        expect(document.querySelector('.regex_settings').dataset.selectionMode).toBe('false');
        expect(checkedIds()).toEqual([]);
    });

    test('the mode stays when the action drew nothing, which is what a cancelled confirmation or a warning does', async () => {
        arm();
        secondaryClick(row('g1'));
        press('delete');
        await settle();
        expect(document.querySelector('.regex_settings').dataset.selectionMode).toBe('true');
        expect(checkedIds()).toEqual(['g1']);
    });

    test('the action bar is busy while the upstream handler runs, and free again afterwards', async () => {
        arm();
        let release;
        $('#bulk_delete_regex').off('click').on('click', () => new Promise(resolve => { release = resolve; }));
        secondaryClick(row('g1'));
        press('delete');
        expect(document.querySelector('.sb-selection-action-bar').inert).toBe(true);
        release();
        await settle();
        expect(document.querySelector('.sb-selection-action-bar').inert).toBe(false);
    });

    test('a handler that throws is logged, the selection stays and the bar is free again', async () => {
        arm();
        $('#bulk_export_regex').off('click').on('click', async () => { throw new Error('disk full'); });
        secondaryClick(row('g1'));
        press('export');
        await settle();
        expect(console.error).toHaveBeenCalled();
        expect(globalThis.toastr.error.mock.calls).toEqual([['1 of 1 regex scripts could not be exported']]);
        expect(checkedIds()).toEqual(['g1']);
        expect(document.querySelector('.sb-selection-action-bar').inert).toBe(false);
    });

    test('a redraw that the mode did not ask for keeps the scripts that are still there selected', () => {
        arm();
        secondaryClick(row('g1'));
        row('p1').querySelector('.regex_script_name').click();
        drawRows([{ id: 'g1', name: 'Alpha', list: 'global' }, { id: 's1', name: 'Delta', list: 'scoped' }]);
        window.dispatchEvent(new CustomEvent(RENDERED));
        expect(checkedIds()).toEqual(['g1']);
        expect(document.querySelector('.sb-selection-title').textContent).toBe('1 selected');
        expect(row('g1').querySelector('.sb-selection-check').checked).toBe(true);
    });
});

describe('an action that fails partway', () => {
    const failure = new TypeError('Failed to fetch');
    const typeOf = id => Object.values(SCRIPT_TYPES).find(type => getScriptsByType(type).some(script => script.id === id));
    const take = (id) => {
        const list = getScriptsByType(typeOf(id));
        return list.splice(list.findIndex(script => script.id === id), 1)[0];
    };
    /** The change goes into the list and the save of it is refused, as with a server that cannot be reached. */
    const refuseSave = () => saveScriptsByType.mockImplementationOnce(async (scripts, type) => { scriptLists.set(type, scripts); throw failure; });

    function armWith(lists) {
        arm();
        scriptLists.clear();
        for (const [list, scripts] of Object.entries(lists)) scriptLists.set(TYPE_OF_LIST[list], scripts.map(([id, disabled = false]) => ({ id, disabled })));
        return redraw();
    }
    const select = (...ids) => {
        secondaryClick(row(ids[0]));
        for (const id of ids.slice(1)) row(id).querySelector('.regex_script_name').click();
    };
    const run = async (id, handler) => {
        $(`#bulk_${id}`).off('click').on('click', handler);
    };
    const toasts = () => globalThis.toastr.error.mock.calls.map(([message]) => message);
    const rowsShown = () => [...document.querySelectorAll('.regex-script-label')].map(node => node.id);

    test('a delete counts the script whose save failed and the ones after it, shows them again and keeps them selected', async () => {
        await armWith({ scoped: [['s1'], ['s2'], ['s3']] });
        await run('delete_regex', async () => {
            for (const id of checkedIds()) {
                const type = typeOf(id);
                take(id);
                if (id === 's2') refuseSave();
                await saveScriptsByType(getScriptsByType(type), type);
            }
        });
        select('s1', 's2', 's3');
        press('delete');
        await settle();
        expect(toasts()).toEqual(['2 of 3 regex scripts could not be deleted']);
        expect(namesIn('scoped')).toEqual(['s2', 's3']);
        expect(rowsShown()).toEqual(['s2', 's3']);
        expect(checkedIds()).toEqual(['s2', 's3']);
        expect(document.querySelector('.regex_settings').dataset.selectionMode).toBe('true');
        expect(document.querySelector('.sb-selection-action-bar').inert).toBe(false);
    });

    test('a move whose save fails returns the script to its own list, and what moved before it stays moved', async () => {
        await armWith({ global: [['g1'], ['g2'], ['g3']], scoped: [['s1']] });
        await run('regex_move_to_scoped', async () => {
            for (const id of checkedIds()) {
                const scoped = getScriptsByType(SCRIPT_TYPES.SCOPED);
                scoped.push(take(id));
                if (id === 'g2') refuseSave();
                await saveScriptsByType(scoped, SCRIPT_TYPES.SCOPED);
            }
        });
        select('g1', 'g2');
        press('move');
        openActionMenu.mock.calls.at(-1)[0].sections[0].items.find(item => item.label === 'Move to scoped scripts').onSelect();
        await settle();
        expect(toasts()).toEqual(['1 of 2 regex scripts could not be moved']);
        expect(namesIn('scoped')).toEqual(['s1', 'g1']);
        expect(namesIn('global')).toEqual(['g2', 'g3']);
        expect(checkedIds()).toEqual(['g2']);
    });

    test('a switch counts only the scripts of the list whose save failed, and their switches go back', async () => {
        await armWith({ scoped: [['s1', true]], preset: [['p1', true], ['p2', true]] });
        await run('enable_regex', async () => {
            const types = new Set(checkedIds().map((id) => {
                const type = typeOf(id);
                getScriptsByType(type).find(script => script.id === id).disabled = false;
                return type;
            }));
            for (const type of [...types].sort()) {
                if (type === SCRIPT_TYPES.PRESET) refuseSave();
                await saveScriptsByType(getScriptsByType(type), type);
            }
        });
        select('p1', 'p2', 's1');
        press('enable');
        await settle();
        expect(toasts()).toEqual(['2 of 3 regex scripts could not be enabled']);
        expect(getScriptsByType(SCRIPT_TYPES.SCOPED)[0].disabled).toBe(false);
        expect(getScriptsByType(SCRIPT_TYPES.PRESET).map(script => script.disabled)).toEqual([true, true]);
        expect(checkedIds()).toEqual(['p1', 'p2']);
    });

    const openAnotherCharacter = () => {
        context.characterId = 1;
        scriptLists.set(SCRIPT_TYPES.SCOPED, [{ id: 'b1', disabled: false }]);
    };

    test('a failure after another character was opened counts what the first one still has, leaves the other alone and ends the mode', async () => {
        await armWith({ scoped: [['s1'], ['s2']] });
        await run('delete_regex', async () => {
            const scripts = getScriptsByType(SCRIPT_TYPES.SCOPED);
            take('s1');
            openAnotherCharacter();
            window.dispatchEvent(new CustomEvent('sb:regex-scripts-saved', { detail: { type: SCRIPT_TYPES.SCOPED, scripts } }));
            throw failure;
        });
        select('s1', 's2');
        press('delete');
        await settle();
        expect(toasts()).toEqual(['1 of 2 regex scripts could not be deleted']);
        expect(namesIn('scoped')).toEqual(['b1']);
        expect(saveScriptsByType.mock.calls.map(([, type]) => type)).toEqual([SCRIPT_TYPES.GLOBAL]);
        expect(document.querySelector('.regex_settings').dataset.selectionMode).toBe('false');
    });

    test('a move from the preset returns the script to it, although another character was opened', async () => {
        await armWith({ preset: [['p1'], ['p2']], scoped: [['s1']] });
        await run('regex_move_to_scoped', async () => {
            take('p1');
            await saveScriptsByType(getScriptsByType(SCRIPT_TYPES.PRESET), SCRIPT_TYPES.PRESET);
            openAnotherCharacter();
            throw failure;
        });
        select('p1');
        press('move');
        openActionMenu.mock.calls.at(-1)[0].sections[0].items.find(item => item.label === 'Move to scoped scripts').onSelect();
        await settle();
        expect(toasts()).toEqual(['1 of 1 regex scripts could not be moved']);
        expect(namesIn('preset')).toEqual(['p1', 'p2']);
        expect(namesIn('scoped')).toEqual(['b1']);
        expect(checkedIds()).toEqual(['p1']);
    });

    test('a failure after every script was done ends the mode and reports no script', async () => {
        await armWith({ global: [['g1'], ['g2']] });
        await run('delete_regex', async () => {
            take('g1');
            throw new Error('the chat could not be reloaded');
        });
        select('g1');
        press('delete');
        await settle();
        expect(toasts()).toEqual([]);
        expect(rowsShown()).toEqual(['g2']);
        expect(document.querySelector('.regex_settings').dataset.selectionMode).toBe('false');
    });
});

describe('Move…', () => {
    const menuItems = () => openActionMenu.mock.calls.at(-1)[0].sections.flatMap(section => section.items);

    test('offers the lists that a selected script is not in, with the labels of the hidden buttons', async () => {
        arm();
        secondaryClick(row('g1'));
        press('move');
        await settle();
        expect(menuItems().map(item => item.label)).toEqual(['Move to preset scripts', 'Move to scoped scripts']);
    });

    test('offers every other list for a selection across lists, and leaves out none that a script could go to', async () => {
        arm();
        secondaryClick(row('g1'));
        row('s1').querySelector('.regex_script_name').click();
        press('move');
        await settle();
        expect(menuItems().map(item => item.label)).toEqual(['Move to global scripts', 'Move to preset scripts', 'Move to scoped scripts']);
    });

    test('leaves out Scoped when no character is open, and when a group is', async () => {
        arm();
        secondaryClick(row('g1'));
        context.characterId = undefined;
        press('move');
        await settle();
        expect(menuItems().map(item => item.label)).toEqual(['Move to preset scripts']);

        context.characterId = 0;
        context.groupId = 'group-1';
        press('move');
        await settle();
        expect(menuItems().map(item => item.label)).toEqual(['Move to preset scripts']);
    });

    test('the chosen destination presses its hidden button with the selection marked', async () => {
        const { pressed } = arm();
        secondaryClick(row('g1'));
        row('g2').querySelector('.regex_script_name').click();
        press('move');
        await settle();
        menuItems().find(item => item.label === 'Move to preset scripts').onSelect();
        await settle();
        expect(pressed).toEqual([{ id: 'bulk_regex_move_to_preset', checked: ['g1', 'g2'] }]);
    });

    test('opens from the Move… button, so the picker has a trigger to give the focus back to', async () => {
        arm();
        secondaryClick(row('g1'));
        press('move');
        await settle();
        expect(openActionMenu.mock.calls.at(-1)[0].trigger).toBe(actionButton('move'));
    });
});

describe('armRegexSelection', () => {
    test('hides the Bulk Edit label without removing it, and puts a Select button where it was', () => {
        const { container } = buildPage();
        const bulk = container.querySelector('label[for="regex_bulk_edit"]');
        const { button } = armRegexSelection(container);
        expect(bulk.hidden).toBe(true);
        expect(bulk.isConnected).toBe(true);
        expect(bulk.querySelector('#regex_bulk_edit')).not.toBeNull();
        expect(bulk.nextElementSibling).toBe(button);
        expect(button.textContent.trim()).toBe('Select');
        expect(button.classList.contains('menu_button')).toBe(true);
    });

    test('loads the selection when the Select button is pressed, and starts the mode with nothing selected', async () => {
        const { container } = buildPage();
        const { button } = armRegexSelection(container);
        expect(container.dataset.selectionMode).toBeUndefined();
        button.click();
        await settle();
        await settle();
        expect(container.dataset.selectionMode).toBe('true');
        expect(document.querySelector('.sb-selection-title').textContent).toBe('0 selected');
    });

    describe('before the mode has loaded', () => {
        const click = (target, init) => {
            const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
            target.dispatchEvent(event);
            return event;
        };

        beforeEach(() => {
            globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
        });

        afterEach(() => {
            delete globalThis.IntersectionObserver;
        });

        test('Ctrl+click on a script starts the mode with it and opens no editor', async () => {
            const { container } = buildPage();
            armRegexSelection(container, redraw);
            const edit = jest.fn();
            row('g2').querySelector('.edit_existing_regex').addEventListener('click', edit);
            click(row('g2').querySelector('.regex_script_name'), { ctrlKey: true });
            for (let turn = 0; turn < 5; turn++) await settle();
            expect(edit).not.toHaveBeenCalled();
            expect(container.dataset.selectionMode).toBe('true');
            expect(checkedIds()).toEqual(['g2']);
        });

        test('a modifier click on a control of the row stays with the control', async () => {
            const { container } = buildPage();
            armRegexSelection(container, redraw);
            const events = [
                click(row('g1').querySelector('.regex-script-switch'), { shiftKey: true }),
                click(row('g1').querySelector('.regex-script-menu'), { ctrlKey: true }),
            ];
            for (let turn = 0; turn < 5; turn++) await settle();
            expect(events.map(event => event.defaultPrevented)).toEqual([false, false]);
            expect(container.dataset.selectionMode).toBeUndefined();
        });
    });

    test('does nothing for a page that has no Bulk Edit label', () => {
        document.body.innerHTML = '<div class="regex_settings"></div>';
        expect(armRegexSelection(document.querySelector('.regex_settings'))).toBeNull();
    });
});

describe('the wiring of the regex scripts', () => {
    const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
    const markedWithin = (source, needle, before = 3) => {
        const lines = source.split('\n');
        const at = lines.findIndex(line => line.includes(needle));
        expect(at).toBeGreaterThan(-1);
        return lines.slice(Math.max(0, at - before), at + 1).join('\n');
    };

    test('init() arms the selection after the template is drawn, under a SillyBunny marker', () => {
        const source = read('public/scripts/extensions/regex/index.js');
        expect(markedWithin(source, 'armRegexSelection(')).toContain('SillyBunny:');
        expect(source.indexOf('$(\'#regex_container\').append(settingsHtml)')).toBeLessThan(source.lastIndexOf('armRegexSelection('));
    });

    test('loadRegexScripts() announces that it drew the lists, under a SillyBunny marker', () => {
        const source = read('public/scripts/extensions/regex/index.js');
        expect(markedWithin(source, '\'sb:regex-scripts-rendered\'')).toContain('SillyBunny:');
    });

    test('the bulk delete asks in the counted wording, once, under a SillyBunny marker, and its text names no script', () => {
        const source = read('public/scripts/extensions/regex/index.js');
        const block = source.slice(source.indexOf('$(\'#bulk_delete_regex\')'), source.indexOf('$(\'#bulk_export_regex\')'));
        expect(block).toContain('Delete this regex script? This cannot be undone.');
        expect(block).toContain('Delete ${scripts.length} regex scripts? This cannot be undone.');
        expect(block).toContain('confirmDestructiveAction');
        expect(block).toContain('SillyBunny:');
        expect(block).not.toContain('scriptName');
    });

    test('the lazy module loads on first use, not as an import of the extension', () => {
        const index = read('public/scripts/extensions/regex/index.js');
        expect(index).not.toMatch(/import[^;]*sillybunny-selection\.js/);
        expect(read('public/scripts/sillybunny-editor/adapters/utility-dialogs.js')).toMatch(/import\('\.\.\/\.\.\/extensions\/regex\/sillybunny-selection\.js'\)/);
    });

    test('the grip of a script keeps its own long press, which drags', () => {
        const holder = document.createElement('div');
        holder.innerHTML = `<div id="x">${template}</div>`;
        const scriptRow = holder.querySelector('.regex-script-label');
        adoptRegexScriptRow(scriptRow);
        expect(scriptRow.querySelector('.drag-handle').hasAttribute('data-sb-own-long-press')).toBe(true);
    });
});
