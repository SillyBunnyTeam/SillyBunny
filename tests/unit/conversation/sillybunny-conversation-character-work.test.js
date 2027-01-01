/** @jest-environment jsdom */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

// What a character does now has one row in the notification centre: it writes, or it makes a picture.
const rows = new Map();
const keep = prefix => (key, work) => (work ? rows.set(`${prefix}:${key}`, work) : rows.delete(`${prefix}:${key}`));
let renderObservers = [];

jest.unstable_mockModule('../../../public/scripts/sillybunny-running-work.js', () => ({ syncPicture: keep('picture'), syncTyping: keep('typing') }));
jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
    getConversationGroupIdForAvatar: () => '',
    getConversationKey: avatar => `conv-${avatar}`,
    getConversationPersonaId: () => 'persona.png',
    getConversationRecord: () => ({ activeChatId: 'main' }),
}));
jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-scheduler.js', () => ({
    afterConversationRender: observer => renderObservers.push(observer),
    scheduleTimelineRender: jest.fn(),
}));

const { getImageWorks, reportImageProgress, stopImageWork, syncTypingWork, withImageWork } = await import('../../../public/scripts/sillybunny-conversation/character-work.js');
const { activeTypingParticipants, imageWorks } = await import('../../../public/scripts/sillybunny-conversation/state.js');

const settle = async () => {
    for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};
const nova = { avatar: 'nova.png', name: 'Nova' };

beforeEach(() => {
    rows.clear();
    renderObservers = [];
    globalThis.toastr = { info: jest.fn() };
});

describe('a picture', () => {
    test.each([
        ['its success', async () => 'done'],
        ['an error', async () => { throw new Error('no'); }],
    ])('has one row until %s', async (name, end) => {
        let finish;
        const run = withImageWork({ ...nova, isAsked: true }, () => new Promise((resolve) => { finish = () => resolve(end()); })).catch(() => {});
        await settle();
        expect([...rows.keys()]).toEqual([expect.stringMatching(/^picture:/)]);
        expect([...rows.values()]).toEqual([expect.objectContaining({ title: 'Nova', from: { avatar: 'nova.png' }, isAsked: true })]);
        const [work] = getImageWorks('conv-nova.png:main');
        reportImageProgress(work, 0.5);
        await settle();
        expect([...rows.values()][0].progress).toBe(0.5);
        finish();
        await run;
        await settle();
        expect(rows.size).toBe(0);
        // A provider can answer after the end.
        reportImageProgress(work, 0.9);
        await settle();
        expect(rows.size).toBe(0);
        expect(renderObservers.map(observer => observer())).toEqual([true]);
    });

    test('ends at once with Stop, which stops no other one and says so once', async () => {
        const waits = ({ signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => setTimeout(() => reject(signal.reason), 5)));
        const first = withImageWork(nova, waits).catch(error => error.name);
        const second = withImageWork({ avatar: 'ada.png', name: 'Ada' }, waits).catch(error => error.name);
        await settle();
        const [{ id }, other] = imageWorks;
        stopImageWork(id);
        stopImageWork(id);
        await settle();
        expect([...rows.values()].map(({ title }) => title)).toEqual(['Ada']);
        await expect(first).resolves.toBe('AbortError');
        expect(other.signal.aborted).toBe(false);
        expect(globalThis.toastr.info.mock.calls).toEqual([['Image generation stopped']]);
        stopImageWork(other.id);
        await second;
    });

    test('takes the place of the row of a character that writes, and gives it back', async () => {
        activeTypingParticipants.set('conv-nova.png:main', new Map([[nova.avatar, nova]]));
        syncTypingWork('conv-nova.png:main', nova.avatar);
        await settle();
        expect([...rows.keys()]).toEqual(['typing:conv-nova.png:main:nova.png']);
        await withImageWork(nova, async () => {
            await settle();
            expect([...rows.keys()]).toEqual([expect.stringMatching(/^picture:/)]);
        });
        await settle();
        expect([...rows.keys()]).toEqual(['typing:conv-nova.png:main:nova.png']);
        activeTypingParticipants.clear();
    });
});
