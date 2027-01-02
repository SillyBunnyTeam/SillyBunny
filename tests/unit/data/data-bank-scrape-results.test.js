import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';

/**
 * @param {string[]} names The files that the source gives
 * @param {string[]} failing The files that cannot be uploaded
 */
async function addToDataBank(names, failing) {
    const toastr = { error: jest.fn(), info: jest.fn(), success: jest.fn(), warning: jest.fn() };
    const redraw = jest.fn();
    const context = vm.createContext({
        console: { error: jest.fn(), log: jest.fn(), warn: jest.fn() },
        getAttachmentOwner: source => ({ source }),
        ScraperManager: { runDataBankScraper: async () => names.map(name => ({ name })) },
        t: createI18nMock().t,
        toastr,
        uploadFileAttachmentToServer: async (file) => {
            if (file.name === 'unreadable.txt') throw new Error('The file could not be read');
            return failing.includes(file.name) ? undefined : `/user/files/${file.name}`;
        },
    });
    loadDeclarations(context, 'scripts/chats.js', ['runScraper']);
    await context.runScraper('file', 'global', redraw);
    return { redraw, toastr };
}

describe('adding files to the Data Bank', () => {
    test('counts the files that were added, and says how many were not', async () => {
        const { redraw, toastr } = await addToDataBank(['one.txt', 'two.txt', 'three.txt'], ['two.txt']);

        expect(toastr.success).toHaveBeenCalledWith('Scraped 2 files from file to global.', 'Data Bank');
        expect(toastr.warning).toHaveBeenCalledWith('1 of 3 files could not be added', 'Data Bank');
        expect(redraw).toHaveBeenCalledTimes(1);
    });

    test('goes on after a file that cannot be read', async () => {
        const { redraw, toastr } = await addToDataBank(['one.txt', 'unreadable.txt', 'three.txt'], []);

        expect(toastr.success).toHaveBeenCalledWith('Scraped 2 files from file to global.', 'Data Bank');
        expect(toastr.warning).toHaveBeenCalledWith('1 of 3 files could not be added', 'Data Bank');
        expect(redraw).toHaveBeenCalledTimes(1);
    });

    test('reports no success when none was added', async () => {
        const { toastr } = await addToDataBank(['one.txt'], ['one.txt']);

        expect(toastr.success).not.toHaveBeenCalled();
        expect(toastr.warning).toHaveBeenCalledWith('1 of 1 files could not be added', 'Data Bank');
    });

    test('reports success alone when every file was added', async () => {
        const { toastr } = await addToDataBank(['one.txt', 'two.txt'], []);

        expect(toastr.success).toHaveBeenCalledWith('Scraped 2 files from file to global.', 'Data Bank');
        expect(toastr.warning).not.toHaveBeenCalled();
    });
});
