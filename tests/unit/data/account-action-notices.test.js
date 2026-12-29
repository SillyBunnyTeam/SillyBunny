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

describe('an import that the server refuses', () => {
    async function importCharacter() {
        const context = vm.createContext({
            $: () => ({ val: () => ({ trigger: () => {} }) }),
            characters: [], console, FormData, getRequestHeaders: () => ({}), is_group_generating: false, is_send_press: false, name1: 'You',
            power_user: {}, t: createI18nMock().t, toastr,
            fetch: (...args) => respond(...args),
        });
        loadDeclarations(context, 'script.js', ['importCharacter']);
        await context.importCharacter(new File(['{}'], 'nova.json'));
    }

    const refuse = (body, statusText = '') => async () => ({ ok: false, statusText, text: async () => body });

    test.each([
        ['the reason of the server', refuse('{"error":"Not enough free storage."}'), 'Not enough free storage.'],
        ['the status when a proxy answers with a page', refuse('<html><body>413</body></html>', 'Payload Too Large'), 'Payload Too Large'],
    ])('names %s for a character, once', async (name, response, reason) => {
        respond = response;
        await importCharacter();
        await importCharacter();
        expect(toastr.lines()).toEqual([`error | Could not import character | ${reason}`]);
    });

    test('is an error for a link, so that it stays in the notification centre', async () => {
        const context = vm.createContext({ console, fetch: refuse('Host not allowed'), getRequestHeaders: () => ({}), isValidUrl: () => true, toastr });
        loadDeclarations(context, 'scripts/utils.js', ['importFromExternalUrl']);
        await context.importFromExternalUrl('https://example.com/card');
        expect(toastr.lines()).toEqual(['error | Custom content import failed | Host not allowed']);
    });
});

test.each([
    [{ 'nova.png': 'Nova' }, 'warning | Persona Management | Personas restored with warnings. Check console for details.'],
    [{}, 'success | Persona Management | Personas restored successfully.'],
])('a restore of personas with %j there already', async (personas, line) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const context = vm.createContext({
        $: () => ({ val: () => {} }),
        console, t: createI18nMock().t, toastr,
        getUserAvatars: async () => ['nova.png'],
        parseJsonFile: async () => ({ personas: { 'nova.png': 'Nova' }, persona_descriptions: {} }),
        power_user: { personas, persona_descriptions: {} },
        saveSettingsDebounced: () => {}, setPersonaDescription: () => {},
    });
    loadDeclarations(context, 'scripts/personas.js', ['onPersonasRestoreInput']);
    await context.onPersonasRestoreInput({ target: { files: [{}] } });
    expect(toastr.lines()).toEqual([line]);
});
