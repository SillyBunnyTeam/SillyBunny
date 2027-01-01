import { describe, expect, test } from '@jest/globals';

import { pickSummary, recomputeAggregates, summarizeChat } from '../../../public/scripts/sillybunny-conversation/conversation-summary.js';
import { summarizeChatRecords } from '../../../src/conversation-schema.js';

const header = () => ({ chat_metadata: {}, user_name: 'unused', character_name: 'unused' });
const message = (id, mes, { role = 'character', minute = 0, extra = {} } = {}) => ({
    id,
    role,
    name: role === 'user' ? 'Me' : 'Her',
    mes,
    is_user: role === 'user',
    is_system: role === 'system',
    send_date: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
    created_at: Date.UTC(2026, 0, 1, 0, minute),
    extra,
});

// The server's function is the oracle: the list that the server sends and the summary that the browser works out for
// a chat that it holds must agree, or a badge would change when the page loads the list again.
const CASES = [
    ['an empty chat', []],
    ['a single character line', [message('a', 'hi')]],
    ['a mixed chat', [message('a', 'first', { minute: 1 }), message('b', 'me', { role: 'user', minute: 2 }), message('c', 'reply', { role: 'member', minute: 3 }), message('d', 'note', { role: 'system', minute: 4 })]],
    ['markup and long text', [message('a', '<b>bold</b>   text\nbreak'), message('b', 'w'.repeat(500))]],
    ['a line with only a role', [{ id: 'x', name: 'A', mes: 'x', role: 'user' }]],
    ['a line with only flags', [{ id: 'x', name: 'A', mes: 'x', is_system: true }]],
    ['a line with a send date and no created_at', [{ id: 'x', name: 'A', mes: 'x', is_user: false, send_date: '2026-03-04T05:06:07.000Z' }]],
    ['a line with no text', [message('a', ''), message('b', undefined)]],
    ['a picture with no text', [message('a', 'hi'), message('b', '', { role: 'user', extra: { media: [{ url: 'u/a.png', type: 'image' }] } })]],
    ['a file with no text', [message('a', '', { extra: { files: [{ url: 'u/a.pdf', name: 'a.pdf' }] } })]],
    ['a picture with text', [message('a', 'look', { extra: { media: [{ url: 'u/a.png', type: 'image' }] } })]],
    ['a generated picture with no text', [message('a', '', { extra: { image_url: 'u/gen.png' } })]],
    ['an attachment that has no url', [message('a', '', { extra: { media: [{ type: 'image' }], files: [{ name: 'x' }] } })]],
];

const PICTURE = { url: 'u/a.png', type: 'image' };

describe('the kind of attachment that a message with no text holds', () => {
    test.each([
        ['a picture', { media: [PICTURE] }, 'image'],
        ['a picture with no type', { media: [{ url: 'u/a.png' }] }, 'image'],
        ['a video', { media: [{ url: 'u/a.mp4', type: 'video' }] }, 'video'],
        ['a sound', { media: [{ url: 'u/a.mp3', type: 'audio' }] }, 'audio'],
        ['a medium of a type that is not known', { media: [{ url: 'u/a.bin', type: 'hologram' }] }, 'file'],
        ['a generated picture', { image_url: 'u/gen.png' }, 'image'],
        ['a file', { files: [{ url: 'u/a.pdf', name: 'a.pdf' }] }, 'file'],
        ['a picture and a file, which names the first medium', { media: [PICTURE], files: [{ url: 'u/a.pdf' }] }, 'image'],
        ['a file and a generated picture, which names the picture', { files: [{ url: 'u/a.pdf' }], image_url: 'u/gen.png' }, 'image'],
        ['a medium with no url', { media: [{ type: 'image' }] }, ''],
        ['nothing', {}, ''],
    ])('%s: the kind is the same in the browser and on the server', (_name, extra, kind) => {
        const messages = [message('a', '', { extra })];

        expect(summarizeChat(messages, '').previewKind).toBe(kind);
        expect(summarizeChatRecords([header(), ...messages], '').previewKind).toBe(kind);
    });

    test.each([
        ['text', 'look at this', ''],
        ['markup only, which the preview strips to nothing', '<br><img src="x">', 'image'],
    ])('for a picture with %s, the preview and the kind agree: the text wins when there is some', (_name, mes, kind) => {
        const messages = [message('a', mes, { extra: { media: [PICTURE] } })];

        expect(summarizeChat(messages, '').previewKind).toBe(kind);
        expect(summarizeChatRecords([header(), ...messages], '').previewKind).toBe(kind);
    });

    test('is that of the last message only', () => {
        const messages = [message('a', '', { extra: { media: [PICTURE] } }), message('b', 'and then words')];

        expect(summarizeChat(messages, '').previewKind).toBe('');
        expect(summarizeChatRecords([header(), ...messages], '').previewKind).toBe('');
    });

    test('is empty for an empty chat', () => {
        expect(summarizeChat([], '').previewKind).toBe('');
        expect(summarizeChatRecords([header()], '').previewKind).toBe('');
    });
});

describe('summarizeChat', () => {
    test.each(CASES.flatMap(([name, messages]) => ['', 'a', 'b', 'gone', messages.at(-1)?.id ?? 'x'].map(readThrough => [name, messages, readThrough])))(
        'agrees with the server for %s read through "%s"',
        (_name, messages, readThrough) => {
            expect(summarizeChat(messages, readThrough)).toEqual(summarizeChatRecords([header(), ...messages], readThrough));
        },
    );

    test('does not look at the header, because it takes messages only', () => {
        expect(summarizeChat([], '')).toEqual({ messageCount: 0, lastMessageAt: 0, preview: '', previewKind: '', unread: 0, lastMessageRole: '', hasUserMessage: false });
    });
});

describe('conversation summaries', () => {
    test('picks only summary fields and fills missing values from an empty chat', () => {
        const empty = summarizeChat([], '');
        expect(pickSummary()).toEqual(empty);
        expect(pickSummary({ id: 'main', messageCount: 2, preview: null })).toEqual({ ...empty, messageCount: 2 });
    });

    test('clears the summary when the last chat is gone', () => {
        const view = { chats: [], ...summarizeChat([message('a', 'old')], '') };
        recomputeAggregates(view);
        expect(view).toEqual({ chats: [], ...summarizeChat([], '') });
    });

    test('counts all chats but keeps the first preview when the latest timestamps tie', () => {
        const first = summarizeChat([message('a', 'first')], '');
        const second = summarizeChat([message('b', 'me', { role: 'user' }), message('c', 'second', { role: 'member' })], '');
        const view = { chats: [first, second] };
        recomputeAggregates(view);
        expect(view).toMatchObject({ ...first, messageCount: 3, unread: 2, hasUserMessage: true });
    });
});
