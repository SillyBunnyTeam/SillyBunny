/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Handlebars from 'handlebars';

const pub = rel => fileURLToPath(new URL(`../../../public/${rel}`, import.meta.url));
const template = id => Handlebars.compile(readFileSync(pub(`scripts/templates/${id}.html`), 'utf8'));

const deleteRequests = [];
let deleteAnswer = true;

beforeEach(async () => {
    jest.resetModules();
    deleteRequests.length = 0;
    deleteAnswer = true;
    global.toastr = { error: jest.fn(), warning: jest.fn() };
    global.fetch = jest.fn(async (url, options) => {
        deleteRequests.push({ url, body: JSON.parse(options.body) });
        return { ok: deleteAnswer, statusText: deleteAnswer ? 'OK' : 'Refused' };
    });
    await jest.unstable_mockModule(pub('script.js'), () => ({ getRequestHeaders: () => ({}) }));
    await jest.unstable_mockModule(pub('scripts/constants.js'), () => ({ VIDEO_EXTENSIONS: [] }));
    await jest.unstable_mockModule(pub('scripts/i18n.js'), () => ({
        t: (s, ...v) => s.reduce((out, p, i) => out + p + (v[i] ?? ''), ''),
    }));
    await jest.unstable_mockModule(pub('scripts/popup.js'), () => ({
        POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
        POPUP_TYPE: { TEXT: 1, DISPLAY: 4 },
        callGenericPopup: jest.fn(async () => 1),
        Popup: { show: { confirm: jest.fn(async () => true) } },
    }));
    await jest.unstable_mockModule(pub('scripts/sillybunny-editor/status-page.js'), () => ({
        createSpinner: () => document.createElement('span'),
    }));
    await jest.unstable_mockModule(pub('scripts/templates.js'), () => ({
        renderTemplateAsync: jest.fn(async (id, data) => template(id)(data)),
    }));
    await jest.unstable_mockModule(pub('scripts/utils.js'), () => ({
        humanFileSize: n => `${n} B`,
        timestampToMoment: () => ({ format: () => '2026-01-01' }),
    }));
});

afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = '';
    delete global.toastr;
    delete global.fetch;
});

const file = (hash, size) => ({ hash, name: `${hash}.txt`, size, mtime: size });
const emptyReport = { files: [], images: [], chats: [], groupChats: [], avatarThumbnails: [], backgroundThumbnails: [], personaThumbnails: [], chatBackups: [], settingsBackups: [] };

// setupDialogUI() detaches startButton for frameHeader(), so connect it to test focus restoration.
async function renderDialog(report) {
    const { DataMaidDialog } = await import('../../../public/scripts/data-maid-dialog.js');
    const dialog = new DataMaidDialog();
    await dialog.setupDialogUI();
    document.body.append(dialog.startButton, dialog.container);
    const list = dialog.container.querySelector('.dataMaidResultsList');
    await dialog.renderReport({ token: 'unit-token', report: { ...emptyReport, ...report } }, list);
    return { dialog, list, placeholder: dialog.container.querySelector('.dataMaidPlaceholder') };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Data Maid category rows', () => {
    test('a scan shows each category as a closed expander row of the one list, with the warning taken from the template', async () => {
        const { dialog, list } = await renderDialog({ files: [file('a', 10)], images: [file('b', 20)] });
        const categories = [...list.children];
        expect(categories.map(node => node.className)).toEqual(['dataMaidCategory ds-row-expander', 'dataMaidCategory ds-row-expander']);
        for (const category of categories) {
            expect(category.querySelector('.dataMaidToggleCategory').getAttribute('aria-expanded')).toBe('false');
            expect(category.querySelector('.dataMaidCategoryContent').hidden).toBe(true);
        }
        expect(categories[0].querySelector('.dataMaidCategoryInfo').textContent).toMatch(/^1\s+·\s+10 B$/);
        expect(dialog.banner.element.textContent).toBe('Once deleted, your files will be gone forever! Make sure to back up your data before proceeding.');
        expect(dialog.container.querySelector('.dataMaidDialogHeader')).toBeNull();
    });

    test('deleting one file updates the totals and focuses the next row; deleting the last one removes the category and focuses Scan', async () => {
        const { dialog, list, placeholder } = await renderDialog({ files: [file('a', 10), file('b', 20)] });
        const category = list.firstElementChild;
        const [first, second] = category.querySelectorAll('.dataMaidItem');

        first.querySelector('.dataMaidItemDelete').click();
        await flush();
        expect(deleteRequests.map(request => request.body.hashes)).toEqual([[first.dataset.hash]]);
        expect(category.querySelector('.dataMaidCategoryCount').textContent).toBe('1');
        expect(category.querySelector('.dataMaidCategorySize').textContent).toBe(`${second.dataset.hash === 'a' ? 10 : 20} B`);
        expect(document.activeElement).toBe(second.querySelector('.dataMaidItemDelete'));

        second.querySelector('.dataMaidItemDelete').click();
        await flush();
        expect(category.isConnected).toBe(false);
        expect(list.children).toHaveLength(0);
        expect(placeholder.classList.contains('displayNone')).toBe(false);
        expect(placeholder.textContent).toBe('No items found to clean up. Come back later!');
        expect(document.activeElement).toBe(dialog.startButton);
    });

    test('Delete All moves the focus to the next category', async () => {
        const { list } = await renderDialog({ files: [file('a', 10)], images: [file('b', 20)] });
        const [files, images] = list.children;
        files.querySelector('.dataMaidDeleteAll').click();
        await flush();
        expect(files.isConnected).toBe(false);
        expect(document.activeElement).toBe(images.querySelector('.dataMaidToggleCategory'));
    });

    test('a delete that the server refuses keeps the rows and shows an error', async () => {
        deleteAnswer = false;
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { list, placeholder } = await renderDialog({ files: [file('a', 10), file('b', 20)] });
        const category = list.firstElementChild;

        category.querySelector('.dataMaidDeleteAll').click();
        await flush();
        expect(category.isConnected).toBe(true);
        expect(global.toastr.error).toHaveBeenCalledTimes(1);

        category.querySelector('.dataMaidItemDelete').click();
        await flush();
        expect(category.querySelectorAll('.dataMaidItem')).toHaveLength(2);
        expect(category.querySelector('.dataMaidCategoryCount').textContent).toBe('2');
        expect(global.toastr.error).toHaveBeenCalledTimes(2);
        expect(placeholder.textContent).not.toContain('No items found');
    });

    test('deleting the last item or last category focuses the preceding sibling', async () => {
        const { list } = await renderDialog({
            files: [file('a', 10), file('b', 20)],
            images: [file('c', 30)],
        });
        const [files, images] = list.children;
        const [firstItem, lastItem] = files.querySelectorAll('.dataMaidItem');

        lastItem.querySelector('.dataMaidItemDelete').click();
        await flush();
        expect(document.activeElement).toBe(firstItem.querySelector('.dataMaidItemDelete'));

        images.querySelector('.dataMaidDeleteAll').click();
        await flush();
        expect(images.isConnected).toBe(false);
        expect(document.activeElement).toBe(files.querySelector('.dataMaidToggleCategory'));
    });

    test('duplicate clicks during an in-flight delete send one request and never splice an unrelated item', async () => {
        let resolveDelete;
        global.fetch = jest.fn((url, options) => {
            deleteRequests.push({ url, body: JSON.parse(options.body) });
            return new Promise(resolve => {
                resolveDelete = () => resolve({ ok: true, statusText: 'OK' });
            });
        });
        const { list } = await renderDialog({ files: [file('a', 10), file('b', 20)] });
        const category = list.firstElementChild;
        const [first, second] = category.querySelectorAll('.dataMaidItem');
        const deleteButton = first.querySelector('.dataMaidItemDelete');

        deleteButton.click();
        deleteButton.click();
        await flush();
        expect(deleteRequests).toHaveLength(1);
        expect(deleteButton.disabled).toBe(true);

        resolveDelete();
        await flush();
        expect(category.querySelectorAll('.dataMaidItem')).toHaveLength(1);
        expect(category.querySelector('.dataMaidItem')).toBe(second);
        expect(category.querySelector('.dataMaidCategoryCount').textContent).toBe('1');
    });

    test('closing mid-scan finalizes the late token and appends no category', async () => {
        const calls = [];
        let resolveReport;
        global.fetch = jest.fn((url, options) => {
            calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
            if (url === '/api/data-maid/report') {
                return new Promise(resolve => {
                    resolveReport = () => resolve({
                        ok: true,
                        json: async () => ({ token: 'late-token', report: { ...emptyReport, files: [file('a', 10)] } }),
                    });
                });
            }
            return Promise.resolve({ ok: true, statusText: 'OK' });
        });
        const { dialog, list } = await renderDialog({});
        const scanPromise = dialog.handleScanClick();
        dialog.isClosed = true;
        resolveReport();
        await scanPromise;

        expect(list.children).toHaveLength(0);
        expect(dialog.token).toBeNull();
        expect(calls.some(call => call.url === '/api/data-maid/finalize' && call.body?.token === 'late-token')).toBe(true);
    });

    test('a category that is still being built when the dialog closes is released and never appended, so its row ids do not stay reserved', async () => {
        const released = [];
        const rows = await import(pub('scripts/sillybunny-editor/rows.js'));
        await jest.unstable_mockModule(pub('scripts/sillybunny-editor/rows.js'), () => ({
            ...rows,
            releaseRowIds: root => {
                released.push(root);
                rows.releaseRowIds(root);
            },
        }));
        const { dialog, list } = await renderDialog({});
        released.length = 0;
        const { renderTemplateAsync } = await import(pub('scripts/templates.js'));
        renderTemplateAsync.mockImplementationOnce(async (id, data) => {
            dialog.isClosed = true;
            return template(id)(data);
        });

        await dialog.renderReport({ token: 'unit-token', report: { ...emptyReport, files: [file('a', 10)] } }, list);

        expect(list.children).toHaveLength(0);
        expect(released).toHaveLength(1);
        expect(released[0].className).toBe('dataMaidCategory ds-row-expander');
        expect(released[0].isConnected).toBe(false);
    });

    test('a stale delete resolving after a rescan starts does not show the empty placeholder beside the spinner', async () => {
        let resolveDelete;
        global.fetch = jest.fn(url => {
            if (url === '/api/data-maid/delete') {
                return new Promise(resolve => {
                    resolveDelete = () => resolve({ ok: true, statusText: 'OK' });
                });
            }
            if (url === '/api/data-maid/report') {
                return new Promise(() => {});
            }
            return Promise.resolve({ ok: true, statusText: 'OK' });
        });
        const { dialog, list, placeholder } = await renderDialog({ files: [file('a', 10)] });
        const category = list.firstElementChild;

        category.querySelector('.dataMaidDeleteAll').click();
        await flush();
        void dialog.handleScanClick();
        resolveDelete();
        await flush();

        expect(placeholder.classList.contains('displayNone')).toBe(true);
    });

    test('frameHeader adopts chainClose into header-end on pushed pages and mounts closeButton on standalone popups', async () => {
        const { DataMaidDialog } = await import('../../../public/scripts/data-maid-dialog.js');

        const standalone = new DataMaidDialog();
        await standalone.setupDialogUI();
        const standaloneDlg = document.createElement('dialog');
        const standaloneHeader = document.createElement('div');
        standaloneHeader.className = 'sb-dialog__header';
        const closeBtn = document.createElement('button');
        closeBtn.className = 'sb-dialog__close';
        standaloneHeader.append(closeBtn);
        standaloneDlg.append(standaloneHeader);
        standalone.frameHeader({ dlg: standaloneDlg, closeButton: closeBtn });
        const standaloneEnd = standaloneHeader.querySelector(':scope > .sb-dialog__header-end');
        expect([...standaloneEnd.children]).toEqual([standalone.startButton, closeBtn]);

        const pushed = new DataMaidDialog();
        await pushed.setupDialogUI();
        const pushedDlg = document.createElement('dialog');
        const pushedHeader = document.createElement('div');
        pushedHeader.className = 'sb-dialog__header';
        const backBtn = document.createElement('button');
        backBtn.className = 'sb-dialog__back';
        const chainClose = document.createElement('button');
        chainClose.className = 'sb-dialog__close sb-dialog__chain-close';
        pushedHeader.append(backBtn, chainClose);
        pushedDlg.append(pushedHeader);
        pushed.frameHeader({ dlg: pushedDlg, closeButton: backBtn });
        const pushedEnd = pushedHeader.querySelector(':scope > .sb-dialog__header-end');
        expect(backBtn.parentElement).toBe(pushedHeader);
        expect([...pushedEnd.children]).toEqual([pushed.startButton, chainClose]);
    });

    test('Delete All disables item deletes while in flight, and an in-flight item delete disables Delete All', async () => {
        const resolvers = [];
        global.fetch = jest.fn((url, options) => {
            deleteRequests.push({ url, body: JSON.parse(options.body) });
            return new Promise(resolve => {
                resolvers.push(() => resolve({ ok: true, statusText: 'OK' }));
            });
        });
        const { list } = await renderDialog({ files: [file('a', 10), file('b', 20)] });
        const category = list.firstElementChild;
        const deleteAll = category.querySelector('.dataMaidDeleteAll');
        const [firstDelete, secondDelete] = category.querySelectorAll('.dataMaidItemDelete');

        firstDelete.click();
        await flush();
        expect(deleteRequests).toHaveLength(1);
        expect(firstDelete.disabled).toBe(true);
        expect(deleteAll.disabled).toBe(true);
        expect(secondDelete.disabled).toBe(false);

        deleteAll.click();
        await flush();
        expect(deleteRequests).toHaveLength(1);

        resolvers.shift()();
        await flush();
        expect(deleteAll.disabled).toBe(false);

        deleteAll.click();
        await flush();
        expect(deleteRequests).toHaveLength(2);
        expect(deleteAll.disabled).toBe(true);
        expect(secondDelete.disabled).toBe(true);

        secondDelete.click();
        await flush();
        expect(deleteRequests).toHaveLength(2);

        resolvers.shift()();
        await flush();
        expect(category.isConnected).toBe(false);
    });
});
