/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions. */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';

const openActionMenu = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({ openActionMenu }));
const { unobserveRemovedRows } = await import('../../../public/scripts/sillybunny-extension-actions.js');

const flushMicrotasks = async () => {
    for (let index = 0; index < 4; index++) {
        await Promise.resolve();
    }
};

let originalMatchMedia;

beforeEach(() => {
    originalMatchMedia = window.matchMedia;
    window.matchMedia = jest.fn(() => ({
        matches: true,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
    }));
});

afterEach(() => {
    document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-close'));
    document.body.replaceChildren();
    window.matchMedia = originalMatchMedia;
    openActionMenu.mockClear();
    jest.restoreAllMocks();
});

test('unobserves extension rows removed with a manager subtree', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div class="extensions_info"><div class="extension_block"><div class="extension_block"></div></div></div>';
    const observer = { unobserve: jest.fn() };
    const removed = root.querySelector('.extension_block');

    unobserveRemovedRows(removed, observer);

    expect(observer.unobserve).toHaveBeenCalledTimes(2);
    expect(observer.unobserve).toHaveBeenNthCalledWith(1, removed);
    expect(observer.unobserve).toHaveBeenNthCalledWith(2, removed.firstElementChild);
});

test('ignores unrelated <small class="extensions_info"> elements earlier in the DOM and observes div.extensions_info', async () => {
    document.body.innerHTML = `
        <small class="flex-container extensions_info">Regex help text</small>
        <div class="extensions_info">
            <div class="extension_block" id="ext-row-1">
                <div class="extension_actions">
                    <button type="button" title="Update"><i class="fa-solid fa-rotate"></i></button>
                </div>
            </div>
        </div>
    `;

    document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-open'));

    const firstRow = document.getElementById('ext-row-1');
    expect(firstRow.classList.contains('sb-extension-actions-collapsed')).toBe(true);
    expect(firstRow.querySelector('.sb-extension-actions-menu')).not.toBeNull();

    // Newly added rows inside div.extensions_info must also be observed and collapsed.
    const secondRow = document.createElement('div');
    secondRow.className = 'extension_block';
    secondRow.innerHTML = '<div class="extension_actions"><button type="button" title="Delete"></button></div>';
    document.querySelector('div.extensions_info').append(secondRow);
    await flushMicrotasks();

    expect(secondRow.classList.contains('sb-extension-actions-collapsed')).toBe(true);
    expect(secondRow.querySelector('.sb-extension-actions-menu')).not.toBeNull();
});

// A watcher on the whole document runs for every change of the page, chat streaming included.
test('watches its own container and no wider node, so a row outside the manager is left alone', async () => {
    const observe = jest.spyOn(MutationObserver.prototype, 'observe');
    document.body.innerHTML = `
        <div class="extensions_info">
            <div class="extension_block"><div class="extension_actions"><button type="button" title="Update"></button></div></div>
        </div>
    `;
    const container = document.querySelector('div.extensions_info');

    document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-open'));

    expect(observe.mock.calls.map(([target]) => target)).toEqual([container]);

    const outside = document.createElement('div');
    outside.className = 'extension_block';
    outside.innerHTML = '<div class="extension_actions"><button type="button" title="Elsewhere"></button></div>';
    document.body.append(outside);
    await flushMicrotasks();

    expect(outside.classList.contains('sb-extension-actions-collapsed')).toBe(false);
});

test('binds to the container provided in sillybunny:extensions-manager-open detail and ignores unrelated close events', async () => {
    const firstManager = document.createElement('div');
    firstManager.className = 'extensions_info';
    firstManager.innerHTML = '<div class="extension_block"><div class="extension_actions"><button type="button" title="One"></button></div></div>';

    const secondManager = document.createElement('div');
    secondManager.className = 'extensions_info';
    secondManager.innerHTML = '<div class="extension_block" id="target-row"><div class="extension_actions"><button type="button" title="Two"></button></div></div>';

    document.body.append(firstManager, secondManager);
    document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-open', { detail: { container: secondManager } }));

    expect(firstManager.querySelector('.sb-extension-actions-menu')).toBeNull();
    expect(document.getElementById('target-row').classList.contains('sb-extension-actions-collapsed')).toBe(true);

    // Closing a different container must not disconnect the active manager's observer.
    document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-close', { detail: { container: firstManager } }));
    const appendedRow = document.createElement('div');
    appendedRow.className = 'extension_block';
    appendedRow.innerHTML = '<div class="extension_actions"><button type="button" title="Three"></button></div>';
    secondManager.append(appendedRow);
    await flushMicrotasks();

    expect(appendedRow.classList.contains('sb-extension-actions-collapsed')).toBe(true);

    // Closing the active container disconnects its observer.
    document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-close', { detail: { container: secondManager } }));
    const afterCloseRow = document.createElement('div');
    afterCloseRow.className = 'extension_block';
    afterCloseRow.innerHTML = '<div class="extension_actions"><button type="button" title="Four"></button></div>';
    secondManager.append(afterCloseRow);
    await flushMicrotasks();

    expect(afterCloseRow.classList.contains('sb-extension-actions-collapsed')).toBe(false);
});

test('reads action labels from data-sttt--title and cleans [title] data-i18n fallbacks', () => {
    document.body.innerHTML = `
        <div class="extensions_info">
            <div class="extension_block" id="ext-row-tooltips">
                <div class="extension_actions">
                    <button type="button" class="btn_update" data-sttt--title="Update available"><i class="fa-solid fa-download"></i></button>
                    <button type="button" class="btn_branch" data-i18n="[title]Switch branch" data-sttt--title="Switch branch"><i class="fa-solid fa-code-branch"></i></button>
                    <button type="button" class="btn_move" data-i18n="[title]Move" data-sttt--title="Move&#10;More detail"><i class="fa-solid fa-folder-tree"></i></button>
                    <button type="button" class="btn_reinstall" data-i18n="[title]Reinstall"><i class="fa-solid fa-rotate-right"></i></button>
                    <button type="button" class="btn_delete" data-i18n="[aria-label]Delete;[title]Delete extension"><i class="fa-solid fa-trash-can"></i></button>
                </div>
            </div>
        </div>
    `;

    document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-open'));
    document.querySelector('#ext-row-tooltips .sb-extension-actions-menu').click();

    expect(openActionMenu).toHaveBeenCalledTimes(1);
    const items = openActionMenu.mock.calls[0][0].sections[0].items;
    expect(items.map(item => item.label)).toEqual([
        'Update available',
        'Switch branch',
        'Move',
        'Reinstall',
        'Delete extension',
    ]);
    expect(items[2].title).toBe('Move\nMore detail');
    expect(items[3].title).toBeUndefined();
});

test('a pass over the rows does not wake the observer again with the writes it made itself', async () => {
    const observerCallbacks = [];
    const RealMutationObserver = window.MutationObserver;
    window.MutationObserver = class extends RealMutationObserver {
        constructor(callback) {
            super((records, observer) => {
                observerCallbacks.push(records.length);
                callback(records, observer);
            });
        }
    };
    try {
        document.body.innerHTML = '<div class="extensions_info"></div>';
        document.dispatchEvent(new CustomEvent('sillybunny:extensions-manager-open'));
        const row = document.createElement('div');
        row.className = 'extension_block';
        row.innerHTML = '<div class="extension_actions"><button type="button" title="Update"></button></div>';

        document.querySelector('div.extensions_info').append(row);
        await flushMicrotasks();

        expect(row.classList.contains('sb-extension-actions-collapsed')).toBe(true);
        expect(observerCallbacks).toHaveLength(1);
    } finally {
        window.MutationObserver = RealMutationObserver;
    }
});
