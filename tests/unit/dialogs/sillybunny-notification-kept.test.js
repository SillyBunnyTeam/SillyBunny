/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// The cards of the entries from before the last load of the page, and what a press on them does.
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const popupText = jest.fn(async () => {});
jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ Popup: { show: { text: popupText } } }));
const openWorldInfoEditor = jest.fn();
jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({ openWorldInfoEditor }));
const createLostReplyAction = jest.fn(() => ({ run: createLostReplyAction.run }));
createLostReplyAction.run = jest.fn();
jest.unstable_mockModule('../../../public/scripts/server-generations.js', () => ({ createClosedEditAction: jest.fn(), createLostReplyAction }));

const PAGE = { handle: 'robin', created: 7, run: 'run-1' };
const TARGET = { chat: { avatar: 'Nova.png' }, file: 'Main' };
const harness = useToastrHarness();
const { advance, flush } = harness;
const shell = { openTab: jest.fn(), revealSetting: jest.fn() };

/** @type {typeof import('../../../public/scripts/sillybunny-notification-kept.js')} */
let kept;
const store = () => harness.toastQueue.notificationStore;

beforeAll(async () => {
    kept = await import('../../../public/scripts/sillybunny-notification-kept.js');
});

beforeEach(() => {
    globalThis.SillyBunnyShell = shell;
    localStorage.clear();
});

afterEach(() => {
    delete globalThis.SillyBunnyShell;
    jest.clearAllMocks();
});

/** An entry as the storage has it, on a page that has just loaded, with its card. */
function draw(notification) {
    localStorage.setItem('sb-notification:run-1:robin@7:x', JSON.stringify({ type: 'warning', title: 'Title', text: 'Text', time: Date.now(), ...notification }));
    harness.load(PAGE);
    const [record] = store().entries;
    kept.drawKeptCard(record.entry);
    store().placeInOrder(record);
    return record.entry;
}
const press = async (node) => {
    node.click();
    await advance(300);
    for (let turn = 0; turn < 20; turn++) await flush();
};
const buttons = ({ element }) => [...element.querySelectorAll('.toast-message button')].map(({ textContent }) => textContent);

describe('the card', () => {
    test('has the parts that toastr gives a message, with its texts as text', () => {
        const { element } = draw({ type: 'error', title: '<b>Title</b>', text: 'One <i>line</i>\nAnother', from: { page: 'server' } });
        expect(element.className).toBe('toast toast-error sb-form-notification toast-non-interactable');
        expect([...element.children].map(({ className }) => className)).toEqual(['toast-close-button', 'toast-title', 'toast-message']);
        expect(element.querySelector('.toast-title').textContent).toBe('<b>Title</b>');
        expect(element.querySelector('.toast-message').innerHTML).toBe('<div>One &lt;i&gt;line&lt;/i&gt;<br>Another</div>');
        expect(element.querySelector('.toast-close-button').title).toBe('Dismiss');
        expect(element.dataset.sbPicture).toBe('');
        expect(element.querySelector('b, i:not(.fa-xmark), img')).toBeNull();
    });

    test('goes with Dismiss, and its copy in the browser with it', async () => {
        const { element } = draw({});
        await press(element.querySelector('.toast-close-button'));
        expect(element.isConnected).toBe(false);
        expect(store().entries).toEqual([]);
        expect(localStorage).toHaveLength(0);
    });

    test('without an action does nothing when it is pressed, and stays', async () => {
        const { element } = draw({});
        await press(element);
        expect(store().entries).toHaveLength(1);
    });
});

describe('an action', () => {
    test('of the entry is what a press on it does, and the entry goes', async () => {
        const { element } = draw({ action: { name: 'open-page', values: { page: 'connections' } } });
        expect(element.classList).toContain('interactable');
        await press(element);
        expect(shell.openTab).toHaveBeenCalledWith('left', 'connections');
        expect(store().entries).toEqual([]);
    });

    test('with words of its own has a button, and the entry goes with it', async () => {
        const entry = draw({ action: { name: 'open-extension-settings', label: '<b>Show</b>', values: { extension: 'vectors' } } });
        expect(buttons(entry)).toEqual(['<b>Show</b>']);
        await press(entry.element);
        expect(shell.revealSetting).not.toHaveBeenCalled();
        await press(entry.element.querySelector('.toast-message button'));
        expect(shell.revealSetting).toHaveBeenCalledWith('right', 'extensions', '.vectors_settings');
        expect(store().entries).toEqual([]);
    });

    test('that ends the entry itself leaves it there until then, and gets its name', async () => {
        const values = { item: { id: 'a', kind: 'append' }, target: TARGET, end: '1a2b' };
        const entry = draw({ about: 'lost-reply:a', action: { name: 'regenerate-reply', label: 'Regenerate', stays: true, values: { ...values, more: 'x' } } });
        await press(entry.element.querySelector('.toast-message button'));
        expect(createLostReplyAction).toHaveBeenCalledWith(values, 'lost-reply:a');
        expect(createLostReplyAction.run).toHaveBeenCalledTimes(1);
        expect(store().entries).toHaveLength(1);
    });

    test('that shows details shows them as text', async () => {
        const { element } = draw({ action: { name: 'show-details', values: { title: 'Errors', text: '<img src=x>\n  at line 5' } } });
        await press(element);
        const [[title, content]] = /** @type {any} */ (popupText.mock.calls);
        // The popup joins a title of its own with the content as text.
        expect(title).toBeNull();
        expect([...content.children].map(({ localName, textContent, childElementCount }) => [localName, textContent, childElementCount])).toEqual([['h3', 'Errors', 0], ['samp', '<img src=x>\n  at line 5', 0]]);
    });

    test.each([
        ['that this page does not know', { name: 'delete-chat', values: {} }],
        ['with the name of something that every object has', { name: 'constructor', values: {} }],
        ['for a page that there is not', { name: 'open-page', values: { page: 'https://example.com' } }],
        ['for a place that is no text', { name: 'open-lorebook', values: { name: ['x'] } }],
        ['without a value that it needs', { name: 'show-details', values: { title: 'x' } }],
        ['for a chat of nobody', { name: 'regenerate-reply', values: { item: {}, target: { chat: {}, file: 'Main' }, end: 'x' } }],
        ['for a chat of two', { name: 'regenerate-reply', values: { item: {}, target: { chat: { avatar: 'a', group: 'b' }, file: 'Main' }, end: 'x' } }],
    ])('%s has no button and no press, and the entry keeps its words', async (_name, action) => {
        for (const label of [undefined, 'Do It']) {
            const entry = draw({ action: { ...action, label } });
            expect(buttons(entry)).toEqual([]);
            expect(entry.element.classList).not.toContain('interactable');
            await press(entry.element);
            expect(store().entries).toHaveLength(1);
            await expect(kept.loadAction(action, 'x')).resolves.toBeNull();
        }
    });
});

describe('the callers', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'public');
    const files = ['script.js', ...readdirSync(path.join(root, 'scripts'), { recursive: true }).map(file => `scripts/${String(file).replaceAll('\\', '/')}`)
        .filter(file => file.endsWith('.js') && !/\/extensions\/(third-party|[^/]+\/lib)\//.test(file))];
    /** The text of each call, up to the bracket that ends it. */
    const calls = files.flatMap((file) => {
        const source = readFileSync(path.join(root, file), 'utf8');
        return [...source.matchAll(/(?<!function )\b(raiseNotice|toastr\??\.(?:info|success|warning|error)|qigToast\.\w+|toast\.(?:warning|success))\??\.?\(/g)].map(({ index }) => {
            let depth = 0;
            let end = source.indexOf('(', index);
            do {
                depth += { '(': 1, ')': -1 }[source[end]] ?? 0;
                end += 1;
            } while (depth > 0 && end < source.length);
            return { file: `${file}:${source.slice(0, index).split('\n').length}`, call: source.slice(index, end) };
        });
    });
    const offers = calls.filter(({ call }) => /\bonclick\b|\bbutton: \{|\.\.\.\(onPress/.test(call));

    test('say what their button or their click does after a load of the page, or that it ends with the page', () => {
        expect(offers.length).toBeGreaterThan(20);
        const silent = offers.filter(({ call }) => !/\baction\b|\bkept\b/.test(call)).map(({ file }) => file);
        // A function of the user's script is not one of the app's.
        expect(silent.filter(file => !file.startsWith('scripts/sillybunny-request-errors.js'))).toEqual([]);
    });

    test('name only actions that there are', async () => {
        const named = new Set(calls.flatMap(({ call }) => [...call.matchAll(/\bname: '([a-z-]+)', (?:label: [^,]+, )?values/g)].map(([, name]) => name)));
        const source = readFileSync(path.join(root, 'scripts/sillybunny-notification-kept.js'), 'utf8');
        const known = [...source.slice(source.indexOf('const ACTIONS = {')).matchAll(/^ {4}'?([a-z-]+)'?: \{$/gm)].map(([, name]) => name);
        expect(named.size).toBeGreaterThan(8);
        expect([...named].filter(name => !known.includes(name))).toEqual([]);
    });
});
