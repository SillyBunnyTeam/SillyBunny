/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { raiseNotice, withdrawNotice } from '../../../public/scripts/sillybunny-request-errors.js';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

let toastr;
let respond;

beforeEach(() => {
    toastr = globalThis.toastr = createToastrRecorder();
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

const answer = (status, body) => async () => ({
    ok: status < 400,
    status,
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    blob: async () => 'zip',
    headers: { get: () => 'attachment; filename="backup.zip"' },
});
const noAnswer = async () => { throw new TypeError('Failed to fetch'); };

/** Runs an action of the account with the server that `respond` stands for. */
async function run(name, first, confirmed = 1) {
    const context = vm.createContext({
        console, raiseNotice, t: createI18nMock().t, toastr, withdrawNotice,
        callGenericPopup: async () => confirmed,
        canViewSecrets: async () => true,
        document: { createElement: () => ({ click: () => {} }) },
        escapeHtml: text => text,
        fetch: (...args) => respond(...args),
        getRequestHeaders: () => ({}),
        POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0 },
        POPUP_TYPE: {},
        URL: { createObjectURL: () => 'blob:', revokeObjectURL: () => {} },
    });
    loadDeclarations(context, 'scripts/user.js', ['BACKUP_NOTICE', 'SNAPSHOT_NOTICE', name]);
    const done = jest.fn();
    await context[name](...[first, done].filter(value => value !== undefined));
    return done.mock.calls.length === 1;
}

const problems = () => toastr.lines().filter(line => line.startsWith('error'));

describe.each([
    ['makeSnapshot', undefined, 'Your settings snapshot could not be created', 'Check the server connection, then try again'],
    ['restoreSnapshot', 'snapshot.json', 'Your settings snapshot could not be restored', 'Check the server connection, then try again'],
    ['backupUserData', 'user', 'Your backup could not be exported', 'Check the server connection, then download the backup again'],
])('%s', (name, first, title, text) => {
    test.each([['answers with plain text', answer(500, 'Internal Server Error')], ['does not answer', noAnswer]])('says once that it failed when the server %s', async (failure, response) => {
        respond = response;
        expect(await run(name, first)).toBe(false);
        expect(await run(name, first)).toBe(false);
        expect(problems()).toEqual([`error | ${title} | ${text}`]);
    });

    test('says nothing of a failure when it works', async () => {
        respond = answer(200, {});
        expect(await run(name, first)).toBe(true);
        expect(problems()).toEqual([]);
    });
});

test.each([['makeSnapshot', undefined], ['backupUserData', 'user']])('%s withdraws its failure once it works', async (name, first) => {
    respond = noAnswer;
    await run(name, first);
    respond = answer(200, {});
    await run(name, first);
    expect(problems()).toEqual([]);
});

test('a snapshot that the server refuses shows the reason of the server', async () => {
    respond = answer(400, { error: 'The snapshot is not a valid settings file.' });
    await run('restoreSnapshot', 'snapshot.json');
    expect(problems()).toEqual(['error | Your settings snapshot could not be restored | The snapshot is not a valid settings file.']);
});

test('a restore that the user cancels shows nothing', async () => {
    respond = noAnswer;
    await run('restoreSnapshot', 'snapshot.json', 0);
    expect(toastr.live).toEqual([]);
});
