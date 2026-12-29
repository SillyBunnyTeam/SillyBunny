/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

let toastr;
let notices;

beforeEach(async () => {
    jest.resetModules();
    sessionStorage.clear();
    toastr = globalThis.toastr = createToastrRecorder();
    notices = await import('../../../public/scripts/sillybunny-request-errors.js');
});

describe('drafts that the browser does not keep', () => {
    const FULL = 'warning | Drafts could not be saved in this browser | Your browser’s storage for SillyBunny is full or blocked';
    const full = { getItem: () => null, setItem: () => { throw new DOMException('Full', 'QuotaExceededError'); }, removeItem: () => {} };

    test('are reported once for a message, and the message goes when a later draft is kept', async () => {
        const { createDraftStore } = await import('../../../public/scripts/sillybunny-roleplay-draft-store.js');
        let storage = sessionStorage;
        const store = createDraftStore({ account: () => 'user', storage: () => storage });
        const write = (text) => {
            store.set('composer', 'chat', { text });
            store.flush();
        };
        write('kept');
        expect(toastr.live).toEqual([]);

        storage = full;
        write('not kept');
        write('not kept either');
        expect(toastr.lines()).toEqual([FULL]);

        storage = sessionStorage;
        write('kept again');
        expect(toastr.live).toEqual([]);
        storage = full;
        write('not kept again');
        expect(toastr.live).toEqual([]);
    });

    test('are reported for an editor too', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const { createEditorDraftStore } = await import('../../../public/scripts/sillybunny-editor/drafts.js');
        const store = createEditorDraftStore({ keyFor: id => id, storage: full });
        store.write('entry', {});
        store.write('entry', {});
        expect(toastr.lines()).toEqual([FULL]);
    });
});

describe('a Continue that the user pressed', () => {
    const NOTHING = 'info |  | The model added nothing to the reply';
    /** @param {(message: object) => unknown} generate What the generation does to the last message, and what it gives back. */
    const run = async (generate) => {
        const chat = [{ mes: 'Go on' }, { mes: 'Once upon a time ', extra: {} }];
        await notices.runContinue(chat, async () => generate(chat[1], chat));
        return toastr.lines();
    };
    const ended = text => new String(text);

    test('says so when the model added nothing', async () => {
        expect(await run(() => ended(''))).toEqual([NOTHING]);
    });

    test('says so for a message from before the reasoning, whose missing field the app fills in', async () => {
        expect(await run((message) => { message.extra.reasoning = ''; return ended(''); })).toEqual([NOTHING]);
    });

    test('says so when only the space that joins the parts was trimmed', async () => {
        expect(await run((message) => { message.mes = message.mes.trim(); return ended(''); })).toEqual([NOTHING]);
    });

    test.each([
        ['the model added text', (message) => { message.mes += 'there was'; return ended('there was'); }],
        ['the model added only reasoning, which has a message of its own', (message) => { message.extra.reasoning = 'Hm'; return ended(''); }],
        ['the request failed or was stopped', () => undefined],
        ['another chat was opened', (message, chat) => { chat.length = 0; return ended(''); }],
    ])('says nothing when %s', async (name, generate) => {
        expect(await run(generate)).toEqual([]);
    });
});

describe('an update of the server', () => {
    test('is confirmed once by the page that the reload brings', async () => {
        const base = '../../../public/scripts/';
        await jest.unstable_mockModule('../../../public/script.js', () => ({ getRequestHeaders: () => ({}) }));
        await jest.unstable_mockModule(`${base}events.js`, () => ({ eventSource: { once: (_event, run) => run() }, event_types: {} }));
        await jest.unstable_mockModule(`${base}user.js`, () => ({ isAdmin: () => false }));
        await jest.unstable_mockModule(`${base}util/AccountStorage.js`, () => ({ accountStorage: {} }));
        const { initInstallNotice } = await import(`${base}sillybunny-install-notice.js`);
        const { markServerUpdate } = await import(`${base}sillybunny-request-errors.js`);

        initInstallNotice();
        expect(toastr.live).toEqual([]);
        markServerUpdate('2.1.0');
        initInstallNotice();
        initInstallNotice();
        expect(toastr.lines()).toEqual(['success |  | SillyBunny was updated to 2.1.0']);
    });
});
