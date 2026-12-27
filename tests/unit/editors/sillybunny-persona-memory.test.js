/** @jest-environment jsdom */
import { jest, describe, test, expect, afterEach } from '@jest/globals';
import { importPersonasModule } from '../../support/util/personas-module-harness.js';

const WORKSPACE_LISTENER_KEY = Symbol.for('sillybunny.personaMemoryWorkspaceListener');

afterEach(() => {
    const listener = window[WORKSPACE_LISTENER_KEY];
    if (listener) {
        window.removeEventListener('sb:conversation-workspace-state-changed', listener);
        delete window[WORKSPACE_LISTENER_KEY];
    }
});

const A = 'persona-a.png';
const B = 'persona-b.png';
const C = 'persona-c.png';
const NAMES = { [A]: 'Ann', [B]: 'Ben', [C]: 'Cat' };

const wroteAs = (file, mes = 'Hello') => ({ is_user: true, mes, force_avatar: `/thumbnail?type=persona&file=${file}` });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const GREETING = { is_user: false, mes: 'Hello, traveller.' };

/**
 * The personas module with the persona B in use and the character `card.png` open.
 * @param {object} [settings] Values for `power_user`
 */
async function start(settings = {}) {
    let chatId = 'none';
    let holdAvatars = null;
    const chat = [];
    const chat_metadata = {};
    const files = Object.keys(NAMES);
    const power_user = {
        personas: { ...NAMES }, persona_descriptions: {}, persona_description: '', persona_description_position: 0,
        persona_description_depth: 2, persona_description_role: 0, persona_description_lorebook: '', persona_sort_order: 'asc',
        persona_show_notifications: true, persona_auto_lock: false, persona_allow_multi_connections: false, default_persona: '',
        ...settings,
    };
    window.dispatchEvent(new CustomEvent('sb:conversation-workspace-state-changed', { detail: { open: false } }));
    const bundle = await importPersonasModule({
        power_user, chat, chat_metadata, this_chid: 0, characters: [{ avatar: 'card.png', name: 'Card' }],
        script: { getCurrentChatId: () => chatId },
        fetch: jest.fn(async (url) => {
            if (url === '/api/avatars/get') await holdAvatars;
            return { ok: true, json: async () => [...files] };
        }),
    });
    const memory = await import('../../../public/scripts/sillybunny-persona-memory.js');
    await bundle.personas.initPersonas();
    bundle.personas.initUserAvatar(B);
    const { toastr, script } = bundle.mocks;

    return {
        ...bundle, memory, power_user, chat_metadata, files,
        persona: () => bundle.personas.user_avatar,
        select: personaId => bundle.personas.setUserAvatar(personaId),
        openChat(id, messages, metadata = {}) {
            chatId = id;
            chat.splice(0, chat.length, ...messages);
            for (const key of Object.keys(chat_metadata)) delete chat_metadata[key];
            Object.assign(chat_metadata, metadata);
            return bundle.eventSource.emit(bundle.event_types.CHAT_CHANGED, id);
        },
        async workspace(open) {
            window.dispatchEvent(new CustomEvent('sb:conversation-workspace-state-changed', { detail: { open } }));
            await settle();
        },
        delayAvatars() {
            let release;
            holdAvatars = new Promise(resolve => { release = resolve; });
            return release;
        },
        connect: (personaId, characterKey = 'card.png') => {
            power_user.persona_descriptions[personaId] = { description: '', connections: [{ type: 'character', id: characterKey }] };
        },
        toasts: () => [...toastr.success.mock.calls, ...toastr.info.mock.calls].map(([text]) => text),
        saves: () => [script.saveMetadata, bundle.mocks.saveMetadataDebounced, script.saveChatConditional].flatMap(save => save.mock.calls).length,
        greetingsRedone: () => script.createOrEditCharacter.mock.calls.length,
    };
}

describe('the persona that last wrote in a chat', () => {
    const find = async (messages) => {
        const { memory } = await start();
        return memory.findLastWrittenPersona(messages);
    };

    test('is the one of the last user message, in either form that messages store', async () => {
        expect(await find([wroteAs(A), { is_user: false, force_avatar: `/thumbnail?type=persona&file=${C}` }])).toBe(A);
        expect(await find([wroteAs(A), { is_user: true, force_avatar: `/thumbnail?type=persona&file=${B}&t=123` }])).toBe(B);
        expect(await find([wroteAs(A), { is_user: true, force_avatar: `User Avatars/${B}` }])).toBe(B);
    });

    test('skips a persona that no longer exists', async () => {
        expect(await find([wroteAs(A), wroteAs('deleted.png')])).toBe(A);
    });

    test('is nobody in a chat without a user message that names one', async () => {
        expect(await find([])).toBe('');
        expect(await find([GREETING, { is_user: true, mes: 'Old message' }, { is_user: true, force_avatar: '/thumbnail?type=avatar&file=card.png' }])).toBe('');
    });
});

describe('opening a chat', () => {
    test.each([
        ['the lock before all others', { metadata: { persona: C }, messages: [wroteAs(A)], connected: B, fallback: B }, C],
        ['the last writer before the connection of the character', { messages: [wroteAs(A)], connected: C, fallback: C }, A],
        ['the connection of the character in a chat that nobody wrote in', { messages: [GREETING], connected: C, fallback: A }, C],
        ['the default persona after that', { messages: [GREETING], fallback: A }, A],
        ['the persona in use when nothing names another', { messages: [GREETING] }, B],
    ])('uses %s', async (_name, { metadata, messages, connected, fallback = '' }, expected) => {
        const app = await start({ default_persona: fallback });
        if (connected) app.connect(connected);

        await app.openChat('chat-1', messages, metadata);

        expect(app.persona()).toBe(expected);
    });

    test('goes back and forth between chats that were written as different personas', async () => {
        const app = await start();
        await app.openChat('chat-1', [wroteAs(A)]);
        expect(app.persona()).toBe(A);
        await app.openChat('chat-2', [wroteAs(B)]);
        expect(app.persona()).toBe(B);
        await app.select(C);
        await app.openChat('chat-1', [wroteAs(A)]);
        expect(app.persona()).toBe(A);
        await app.openChat('chat-2', [wroteAs(B)]);
        expect(app.persona()).toBe(B);
    });

    test('has the persona before the server has listed the avatars', async () => {
        const app = await start();
        const release = app.delayAvatars();

        const remembered = app.openChat('chat-1', [wroteAs(A)]);
        await settle();
        expect(app.persona()).toBe(A);
        const locked = app.openChat('chat-2', [wroteAs(A)], { persona: C });
        await settle();
        expect(app.persona()).toBe(C);

        release();
        await Promise.all([remembered, locked]);
        expect(app.persona()).toBe(C);
    });

    test('applies a remembered persona without a toast, a lock, a save or a new greeting', async () => {
        const app = await start({ persona_auto_lock: true });

        await app.openChat('chat-1', [wroteAs(A)]);

        expect(app.persona()).toBe(A);
        expect(app.toasts()).toEqual([]);
        expect(app.chat_metadata).toEqual({});
        expect(app.saves()).toBe(0);
        expect(app.greetingsRedone()).toBe(0);
    });

    test('still reports a locked persona and redoes the greeting for it', async () => {
        const app = await start();

        await app.openChat('chat-1', [GREETING], { persona: A });

        expect(app.persona()).toBe(A);
        expect(app.toasts()).toEqual([expect.stringContaining('Your messages will now be sent as Ann')]);
        expect(app.greetingsRedone()).toBe(1);
    });

    test('does not ask which of several connected personas to use when the chat remembers one', async () => {
        const app = await start({ persona_allow_multi_connections: true });
        app.connect(B);
        app.connect(C);

        await app.openChat('chat-1', [wroteAs(A)]);

        expect(app.persona()).toBe(A);
        expect(app.mocks.Popup).not.toHaveBeenCalled();
    });

    test('keeps the persona in use when the file of the remembered one is gone', async () => {
        const app = await start();
        app.files.splice(app.files.indexOf(A), 1);

        await app.openChat('chat-1', [wroteAs(A)]);

        expect(app.persona()).toBe(B);
    });

    test('ignores the last writer when the switch is off', async () => {
        const app = await start({ sb_persona_chat_memory: false });
        app.connect(C);

        await app.openChat('chat-1', [wroteAs(A)]);

        expect(app.persona()).toBe(C);
    });
});

describe('the notice of a temporary persona', () => {
    const NOTICE = 'This persona is only temporarily chosen. Click for more info.';

    test('stays away while a sent message makes the choice stick', async () => {
        const app = await start({ default_persona: B });
        await app.openChat('chat-1', [wroteAs(B)]);
        await app.select(A);
        expect(app.toasts()).not.toContain(NOTICE);
    });

    test('shows when the chat is locked to another persona', async () => {
        const app = await start();
        await app.openChat('chat-1', [wroteAs(B)], { persona: B });
        await app.select(A);
        expect(app.toasts()).toContain(NOTICE);
    });

    test('shows for another default persona when the switch is off', async () => {
        const app = await start({ default_persona: B, sb_persona_chat_memory: false });
        await app.openChat('chat-1', [wroteAs(B)]);
        await app.select(A);
        expect(app.toasts()).toContain(NOTICE);
    });
});

describe('Conversation mode', () => {
    test('gives the open Roleplay chat its persona back, also one that did not write in it', async () => {
        const app = await start();
        await app.openChat('chat-1', [wroteAs(A)]);
        await app.select(C);

        await app.workspace(true);
        await app.select(B);
        await app.workspace(true);
        await app.workspace(false);

        expect(app.persona()).toBe(C);
    });

    test('leaves the greeting and the lock of the Roleplay chat alone', async () => {
        const app = await start({ persona_auto_lock: true });
        await app.openChat('chat-1', [GREETING]);
        const { mocks } = app;
        mocks.script.createOrEditCharacter.mockClear();

        await app.workspace(true);
        await app.select(A);
        await app.workspace(false);

        expect(app.persona()).toBe(B);
        expect(app.chat_metadata).toEqual({});
        expect(app.greetingsRedone()).toBe(0);
    });

    test('does not change persona for a Roleplay chat that opens behind it, and applies its persona on the way back', async () => {
        const app = await start();
        await app.openChat('chat-1', [wroteAs(A)]);
        await app.workspace(true);
        await app.select(B);

        await app.openChat('chat-2', [wroteAs(C)]);
        expect(app.persona()).toBe(B);
        await app.workspace(false);

        expect(app.persona()).toBe(C);
    });

    test('chooses again when the persona of the Roleplay chat was deleted meanwhile', async () => {
        const app = await start();
        await app.openChat('chat-1', [wroteAs(A)]);
        await app.select(C);
        await app.workspace(true);
        await app.select(B);

        delete app.power_user.personas[C];
        await app.workspace(false);

        expect(app.persona()).toBe(A);
    });

    test('opens with the persona it had last, unless that one was deleted', async () => {
        const app = await start();
        expect(app.memory.getConversationModePersona()).toBe(B);
        await app.workspace(true);
        await app.select(A);
        await app.workspace(false);

        expect(app.persona()).toBe(B);
        expect(app.memory.getConversationModePersona()).toBe(A);
        delete app.power_user.personas[A];
        expect(app.memory.getConversationModePersona()).toBe(B);
    });

    test('gives the persona back when the workspace did not open after all', async () => {
        const app = await start();
        await app.openChat('chat-1', [wroteAs(A)]);

        app.memory.holdRoleplayPersona();
        await app.select(B);
        app.memory.returnRoleplayPersona();

        expect(app.persona()).toBe(A);
    });

    test('with the switch off, keeps its persona on the way back and returns only a locked one', async () => {
        const app = await start({ sb_persona_chat_memory: false });
        await app.openChat('chat-1', [wroteAs(A)]);
        await app.workspace(true);
        await app.select(C);
        await app.workspace(false);
        expect(app.persona()).toBe(C);
        expect(app.memory.getConversationModePersona()).toBe(C);

        await app.openChat('chat-2', [wroteAs(A)], { persona: A });
        await app.workspace(true);
        await app.select(C);
        await app.workspace(false);
        expect(app.persona()).toBe(A);
    });

    test('missing remembered avatar file never auto-locks the prior persona and still falls through precedence', async () => {
        const app = await start({ persona_auto_lock: true });
        app.files.splice(app.files.indexOf(A), 1);
        app.connect(C);

        await app.openChat('chat-1', [wroteAs(A)]);

        expect(app.persona()).toBe(C);
        expect(app.chat_metadata.persona).toBe(C);
    });

    test('missing locked avatar file unlocks cleanly without premature greeting retriggers, toasts, or auto-locking the prior persona', async () => {
        const app = await start({ persona_auto_lock: true });
        app.files.splice(app.files.indexOf(A), 1);

        await app.openChat('chat-1', [GREETING, wroteAs(C)], { persona: A });

        expect(app.persona()).toBe(C);
        expect(app.chat_metadata).toEqual({});
        expect(app.greetingsRedone()).toBe(0);
        expect(app.toasts()).toEqual([]);
    });

    test('closing Conversation mode onto a locked Roleplay chat selects the locked persona with no spurious temporary-lock toast', async () => {
        const app = await start();
        await app.openChat('chat-1', [wroteAs(A)]);
        await app.workspace(true);
        await app.select(B);
        await app.openChat('chat-2', [GREETING], { persona: C });
        app.mocks.toastr.info.mockClear();
        app.mocks.toastr.success.mockClear();

        await app.workspace(false);

        expect(app.persona()).toBe(C);
        expect(app.mocks.toastr.info).not.toHaveBeenCalled();
    });

    test('re-opening Conversation mode while returnRoleplayPersona awaits avatars does not overwrite Conversation persona', async () => {
        const app = await start();
        await app.openChat('chat-1', [wroteAs(A)]);
        await app.workspace(true);
        await app.select(B);
        await app.openChat('chat-2', [GREETING]);

        const release = app.delayAvatars();
        await app.workspace(false);
        await app.workspace(true);
        await app.select(C);
        release();
        await settle();

        expect(app.persona()).toBe(C);
        expect(app.memory.getConversationModePersona()).toBe(C);
    });

    test('entering Conversation mode while a Roleplay avatar fetch is in flight does not overwrite Conversation persona', async () => {
        const app = await start();
        const release = app.delayAvatars();

        const opening = app.openChat('chat-1', [wroteAs(A)]);
        await settle();
        expect(app.persona()).toBe(A);

        await app.workspace(true);
        await app.select(C);
        expect(app.memory.getConversationModePersona()).toBe(C);

        release();
        await opening;
        expect(app.persona()).toBe(C);
        expect(app.memory.getConversationModePersona()).toBe(C);
    });

    test('closing Conversation mode after another empty chat opened behind it does not redo greeting with the old persona', async () => {
        const app = await start();
        app.connect(C);
        await app.openChat('chat-1', [wroteAs(A)]);
        app.mocks.script.createOrEditCharacter.mockClear();

        await app.workspace(true);
        await app.select(B);
        await app.openChat('chat-2', [GREETING]);
        await app.workspace(false);

        expect(app.persona()).toBe(C);
        expect(app.greetingsRedone()).toBe(1);
    });

    test('closing Conversation mode onto Home restores the held persona without triggering default persona lock or toast', async () => {
        const app = await start({ default_persona: C, persona_auto_lock: true });
        await app.openChat('chat-1', [wroteAs(A)]);
        app.mocks.toastr.success.mockClear();

        await app.workspace(true);
        await app.select(B);
        await app.openChat(undefined, []);
        await app.workspace(false);

        expect(app.persona()).toBe(A);
        expect(app.chat_metadata).toEqual({});
        expect(app.toasts()).toEqual([]);
    });
});
