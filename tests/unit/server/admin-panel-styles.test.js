/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom DOM assertions. */
import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

const ENTITY_LIST_HREF = /^css\/sillybunny-entity-list\.css\?v=[\w.-]+$/;

const callGenericPopup = jest.fn();
const loadStylesheetAsync = jest.fn();

jest.unstable_mockModule('../../../public/script.js', () => ({ getRequestHeaders: () => ({}) }));
jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0 },
    POPUP_TYPE: { TEXT: 1, CONFIRM: 2 },
    callGenericPopup,
}));
jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({ canViewSecrets: () => false }));
jest.unstable_mockModule('../../../public/scripts/templates.js', () => ({
    // The real renderer sanitizes with DOMPurify, which drops the HTML comments, so the first node is the root element.
    renderTemplateAsync: async name => readFileSync(new URL(`../../../public/scripts/templates/${name}.html`, import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim(),
}));
jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    escapeHtml: value => String(value),
    ensureImageFormatSupported: async file => file,
    getBase64Async: async () => '',
    humanFileSize: size => String(size),
}));
jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/adapters/misc-dialogs.js', () => ({ accountFormOptions: () => ({}) }));
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({ t: (parts, ...values) => parts.reduce((text, part, index) => text + part + (values[index] ?? ''), ''), translate: value => value }));
jest.unstable_mockModule('../../../public/scripts/dynamic-styles.js', () => ({ loadStylesheetAsync }));

beforeAll(async () => {
    new Function(readFileSync(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8')).call(window);
    document.body.innerHTML = '<button id="admin_button" type="button"></button>';
    await import('../../../public/scripts/user.js');
    // jQuery runs the ready callback of user.js, which binds the button, on a later task.
    const button = document.getElementById('admin_button');
    for (let attempt = 0; attempt < 50 && !window.jQuery._data(button, 'events')?.click; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    if (!window.jQuery._data(button, 'events')?.click) throw new Error('user.js did not bind the Admin Panel button');
});

beforeEach(() => {
    global.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => [{ name: 'Ada', handle: 'ada', avatar: 'img/ai4.png', enabled: true, admin: true, password: false, created: 0 }],
    }));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    callGenericPopup.mockReset();
    loadStylesheetAsync.mockReset();
    jest.restoreAllMocks();
});

/** Lets every promise that is already settled, and the work chained on it, run. */
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

test('the Admin Panel does not open before the entity list sheet applies', async () => {
    const sheet = deferred();
    loadStylesheetAsync.mockReturnValue(sheet.promise);

    document.getElementById('admin_button').click();
    await flush();

    expect(loadStylesheetAsync).toHaveBeenCalledTimes(1);
    expect(loadStylesheetAsync.mock.calls[0][0]).toMatch(ENTITY_LIST_HREF);
    expect(loadStylesheetAsync.mock.calls[0][1]).toEqual({ id: 'deferred-entity-list-css' });
    // The user list has loaded by now, so the sheet is the only thing that the Window waits for.
    expect(global.fetch).toHaveBeenCalledWith('/api/users/get', expect.anything());
    expect(callGenericPopup).not.toHaveBeenCalled();

    sheet.resolve({});
    await flush();

    expect(callGenericPopup).toHaveBeenCalledTimes(1);
    const content = callGenericPopup.mock.calls[0][0];
    expect(content.find('.usersList .ds-entity-row .userName').text()).toBe('Ada');
});

test('the Admin Panel still opens, with a warning, when the entity list sheet fails to load', async () => {
    const failure = new Error('stylesheet failed');
    loadStylesheetAsync.mockRejectedValue(failure);

    document.getElementById('admin_button').click();
    await flush();

    expect(callGenericPopup).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith('Failed to load the entity list stylesheet:', failure);
    expect(callGenericPopup.mock.calls[0][0].find('.usersList .ds-entity-row')).toHaveLength(1);
});

test('the Admin Panel still opens when the user list fails to load', async () => {
    loadStylesheetAsync.mockResolvedValue({});
    global.fetch = jest.fn(async () => ({ ok: false }));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    document.getElementById('admin_button').click();
    await flush();

    expect(callGenericPopup).toHaveBeenCalledTimes(1);
});
