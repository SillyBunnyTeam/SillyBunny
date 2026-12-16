/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { event_types } from '../../../public/scripts/events.js';
import { createGroupChatsRuntime } from '../../support/util/group-chats-sandbox.js';

afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

describe('group chat greetings QoL', () => {
    test('seeds fresh group chats with a member greeting before the first save', async () => {
        const timeline = [];
        const sandbox = await createGroupChatsRuntime({
            chats: { 'chat-1': [] },
            openInitialGroup: false,
        });
        sandbox.mocks.regex.getRegexedString.mockImplementation(text => `[regex] ${text}`);
        const origFetch = sandbox.fetchMock.getMockImplementation();
        sandbox.fetchMock.mockImplementation(async (url, request) => {
            if (url === '/api/chats/group/save') {
                timeline.push('save');
                // Server mints an integrity token on the first save; simulate that through chat_metadata.
                sandbox.state.chat_metadata.integrity = 'fresh-integrity-1';
            }
            return origFetch(url, request);
        });
        sandbox.eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, () => timeline.push('rendered'));
        sandbox.eventSource.on(event_types.MESSAGE_RECEIVED, () => timeline.push('received'));

        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        expect(sandbox.saves).toHaveLength(1);
        const savedMessages = sandbox.saves[0].chat;
        expect(savedMessages[1]).toMatchObject({
            name: 'Alice',
            original_avatar: 'alice.png',
            force_avatar: '/thumbnail?type=avatar&file=alice.png',
            mes: '[regex] Hello from Alice.',
        });
        expect(sandbox.state.chat_metadata.integrity).toBe('fresh-integrity-1');
        expect(timeline[0]).toBe('save');
        expect(timeline).toContain('received');
        expect(timeline.indexOf('save')).toBeLessThan(timeline.indexOf('received'));
    });

    test('emits CHARACTER_FIRST_MESSAGE_SELECTED once for the greeting a fresh group chat starts with, and saves the output a listener sets', async () => {
        const sandbox = await createGroupChatsRuntime({ chats: { 'chat-1': [] }, openInitialGroup: false });
        sandbox.state.characters[0].data = { alternate_greetings: ['Alt from Alice.'] };
        const received = [];
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, async (args) => {
            received.push({ keys: Object.keys(args).sort(), input: args.input, output: args.output, avatar: args.character.avatar });
            await new Promise(resolve => setTimeout(resolve, 0));
            args.output = 'Greeting from an extension.';
        });

        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        expect(received).toEqual([{ keys: ['character', 'input', 'output'], input: 'Hello from Alice.', output: '', avatar: 'alice.png' }]);
        // The text is also the first swipe, so swiping away from the greeting and back shows it again.
        expect(sandbox.saves[0].chat[1]).toMatchObject({
            name: 'Alice',
            mes: 'Greeting from an extension.',
            swipe_id: 0,
            swipes: ['Greeting from an extension.', 'Alt from Alice.'],
        });
        expect(sandbox.state.chat[0].mes).toBe('Greeting from an extension.');
    });

    test('runs the output of a listener through the regex pass that the other greetings go through', async () => {
        const sandbox = await createGroupChatsRuntime({ chats: { 'chat-1': [] }, openInitialGroup: false });
        sandbox.state.characters[0].data = { alternate_greetings: ['Alt from Alice.'] };
        sandbox.mocks.regex.getRegexedString.mockImplementation((text, placement) => `[regex ${placement}] ${text}`);
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, (args) => { args.output = 'Written by an extension.'; });

        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        const saved = sandbox.saves[0].chat[1];
        expect(saved.mes).toMatch(/^\[regex \d+\] Written by an extension\.$/);
        expect(saved.swipes[0]).toBe(saved.mes);
        expect(saved.swipes[1]).toMatch(/^\[regex \d+\] Alt from Alice\.$/);
    });

    test('drops the greeting and aborts a fresh group chat load when the chat changed while a listener held the event', async () => {
        const sandbox = await createGroupChatsRuntime({ chats: { 'chat-1': [] }, openInitialGroup: false });
        sandbox.state.characters[0].first_mes = '';
        let release;
        let entered;
        const listening = new Promise(resolve => { entered = resolve; });
        const seenAvatars = [];
        const lifecycleEvents = [];
        sandbox.eventSource.on(event_types.CHAT_CHANGED, () => lifecycleEvents.push('chat_changed'));
        sandbox.eventSource.on(event_types.GROUP_CHAT_CREATED, () => lifecycleEvents.push('group_chat_created'));
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, async (args) => {
            seenAvatars.push(args.character.avatar);
            entered();
            await new Promise(resolve => { release = resolve; });
        });

        const opening = sandbox.groupChats.openGroupById('group-1', { switchMenu: false });
        await listening;
        sandbox.state.chatGeneration++;
        sandbox.state.chat_metadata = { activeOtherChat: true };
        release();
        const opened = await opening;

        expect(opened).toBe(false);
        expect(seenAvatars).toEqual(['alice.png']);
        expect(sandbox.state.chat).toEqual([]);
        expect(sandbox.saves).toEqual([]);
        expect(sandbox.state.chat_metadata).toEqual({ activeOtherChat: true });
        expect(lifecycleEvents).toEqual([]);
    });

    test('ignores overlapping clicks on Add New Greeting while a greeting listener is still pending', async () => {
        const sandbox = await createGroupChatsRuntime();
        let release;
        let entered;
        const listening = new Promise(resolve => { entered = resolve; });
        let calls = 0;
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, async (args) => {
            calls++;
            entered();
            await new Promise(resolve => { release = resolve; });
            args.output = 'Single greeting.';
        });
        sandbox.groupChats.setSelectedGroupSpeakerAvatar('bob.png');
        const before = sandbox.state.chat.length;

        sandbox.$('#group_add_greeting').trigger('click');
        await listening;
        sandbox.$('#group_add_greeting').trigger('click');
        release();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(calls).toBe(1);
        expect(sandbox.state.chat).toHaveLength(before + 1);
    });

    test('drops the greeting of Add New Greeting when the group changed while a listener held the event', async () => {
        const sandbox = await createGroupChatsRuntime();
        let release;
        let entered;
        const listening = new Promise(resolve => { entered = resolve; });
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, async () => {
            entered();
            await new Promise(resolve => { release = resolve; });
        });
        sandbox.groupChats.setSelectedGroupSpeakerAvatar('bob.png');
        const before = sandbox.state.chat.length;

        sandbox.$('#group_add_greeting').trigger('click');
        await listening;
        sandbox.state.chatGeneration++;
        release();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(sandbox.state.chat).toHaveLength(before);
    });

    test('keeps the member greeting when a listener leaves output empty', async () => {
        const sandbox = await createGroupChatsRuntime({ chats: { 'chat-1': [] }, openInitialGroup: false });
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, () => {});

        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        expect(sandbox.saves[0].chat[1]).toMatchObject({ name: 'Alice', mes: 'Hello from Alice.' });
    });

    test('a member with an empty first message still gets the event, and is skipped only when output stays empty', async () => {
        const sandbox = await createGroupChatsRuntime({ chats: { 'chat-1': [] }, openInitialGroup: false });
        sandbox.state.characters[0].first_mes = '';
        const received = [];
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, (args) => {
            received.push({ avatar: args.character.avatar, input: args.input });
        });

        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        expect(received).toEqual([{ avatar: 'alice.png', input: '' }, { avatar: 'bob.png', input: 'Hello from Bob.' }]);
        expect(sandbox.saves[0].chat[1]).toMatchObject({ name: 'Bob', mes: 'Hello from Bob.' });
    });

    test('a listener can supply the greeting of a member whose first message is empty', async () => {
        const sandbox = await createGroupChatsRuntime({ chats: { 'chat-1': [] }, openInitialGroup: false });
        sandbox.state.characters[0].first_mes = '';
        const received = [];
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, (args) => {
            received.push(args.character.avatar);
            if (args.character.avatar === 'alice.png') args.output = 'Greeting that an extension wrote for Alice.';
        });

        await sandbox.groupChats.openGroupById('group-1', { switchMenu: false });

        expect(received).toEqual(['alice.png']);
        expect(sandbox.saves[0].chat[1]).toMatchObject({ name: 'Alice', original_avatar: 'alice.png', mes: 'Greeting that an extension wrote for Alice.' });
    });

    test('Add New Greeting takes the output of a listener for a member with an empty first message, and warns when there is none', async () => {
        const sandbox = await createGroupChatsRuntime();
        sandbox.state.characters[1].first_mes = '';
        sandbox.groupChats.setSelectedGroupSpeakerAvatar('bob.png');
        const before = sandbox.state.chat.length;

        sandbox.$('#group_add_greeting').trigger('click');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(sandbox.state.chat).toHaveLength(before);
        expect(sandbox.mocks.toastr.warning).toHaveBeenCalled();

        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, (args) => { args.output = 'Supplied for Bob.'; });
        sandbox.$('#group_add_greeting').trigger('click');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(sandbox.state.chat.at(-1)).toMatchObject({ name: 'Bob', mes: 'Supplied for Bob.' });
    });

    test('Add New Greeting emits the event for the picked member and uses the output of a listener', async () => {
        const sandbox = await createGroupChatsRuntime();
        const received = [];
        sandbox.eventSource.on(event_types.CHARACTER_FIRST_MESSAGE_SELECTED, (args) => {
            received.push({ input: args.input, avatar: args.character.avatar });
            args.output = 'Group greeting for Bob.';
        });
        sandbox.groupChats.setSelectedGroupSpeakerAvatar('bob.png');
        const beforeLength = sandbox.state.chat.length;

        sandbox.$('#group_add_greeting').trigger('click');
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(received).toEqual([{ input: 'Hello from Bob.', avatar: 'bob.png' }]);
        expect(sandbox.state.chat).toHaveLength(beforeLength + 1);
        expect(sandbox.state.chat.at(-1)).toMatchObject({ name: 'Bob', original_avatar: 'bob.png', mes: 'Group greeting for Bob.' });
        expect(sandbox.saves.at(-1).chat.at(-1).mes).toBe('Group greeting for Bob.');
    });

    test('starts new group branches with fresh integrity metadata', async () => {
        const sandbox = await createGroupChatsRuntime();
        const callOrder = [];
        const origUpdateMetadata = sandbox.mocks.script.updateChatMetadata.getMockImplementation();
        sandbox.mocks.script.updateChatMetadata.mockImplementation((meta, reset) => {
            if (meta?.integrity && reset) {
                callOrder.push(`integrity:${meta.integrity}`);
            }
            return origUpdateMetadata(meta, reset);
        });
        const origFetch = sandbox.fetchMock.getMockImplementation();
        sandbox.fetchMock.mockImplementation(async (url, request) => {
            if (url === '/api/chats/group/get') {
                callOrder.push('getGroupChat');
            }
            return origFetch(url, request);
        });

        await sandbox.groupChats.createNewGroupChat('group-1');

        const integrityStep = callOrder.findIndex(step => step.startsWith('integrity:'));
        const loadStep = callOrder.indexOf('getGroupChat');
        expect(integrityStep).toBeGreaterThanOrEqual(0);
        expect(loadStep).toBeGreaterThan(integrityStep);
        expect(sandbox.groupChats.groups[0].chat_id).not.toBe('chat-1');
    });

    test('wires the Add New Greeting button into desktop and mobile speaker controls', async () => {
        const indexSource = await fs.readFile(fileURLToPath(new URL('../../../public/index.html', import.meta.url)), 'utf8');
        const styleSource = await fs.readFile(fileURLToPath(new URL('../../../public/style.css', import.meta.url)), 'utf8');
        const mobileStyleSource = await fs.readFile(fileURLToPath(new URL('../../../public/css/mobile-styles.css', import.meta.url)), 'utf8');

        expect(indexSource).toContain('id="group_add_greeting"');
        expect(indexSource).toContain('Add New Greeting');
        // The three buttons are label-only: no icon in the markup, and no rule that hides their labels at any width.
        expect(indexSource).not.toContain('fa-hand-sparkles');
        expect(styleSource).not.toMatch(/#group_add_greeting, #group_speaker_now, #group_speaker_hide\) > span/);
        // Phone: the chips take a row, and the three label-only buttons share the row under them.
        expect(mobileStyleSource).toContain('grid-template-areas: "avatars avatars avatars" "greeting speak hide" !important;');
        expect(mobileStyleSource).not.toContain('#group_add_greeting span,');
        expect(mobileStyleSource).toMatch(/#group_add_greeting\s*\{[\s\S]*?grid-area:\s*greeting\s*!important;\s*}/);

        const sandbox = await createGroupChatsRuntime();
        sandbox.groupChats.setSelectedGroupSpeakerAvatar('bob.png');
        const beforeLength = sandbox.state.chat.length;
        sandbox.$('#group_add_greeting').trigger('click');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(sandbox.state.chat).toHaveLength(beforeLength + 1);
        expect(sandbox.state.chat.at(-1)).toMatchObject({
            name: 'Bob',
            original_avatar: 'bob.png',
            mes: 'Hello from Bob.',
        });
    });

    test('hides the speaker controls from the bar and restores them from the wand menu', async () => {
        const indexSource = await fs.readFile(fileURLToPath(new URL('../../../public/index.html', import.meta.url)), 'utf8');
        const wandMenuSource = await fs.readFile(fileURLToPath(new URL('../../../public/scripts/templates/wandMenu.html', import.meta.url)), 'utf8');
        const styleSource = await fs.readFile(fileURLToPath(new URL('../../../public/style.css', import.meta.url)), 'utf8');
        const mobileStyleSource = await fs.readFile(fileURLToPath(new URL('../../../public/css/mobile-styles.css', import.meta.url)), 'utf8');

        expect(indexSource).toContain('id="group_speaker_hide"');
        expect(wandMenuSource).toContain('id="wand_group_speaker_controls"');
        // The wand entry only exists while a hidden bar is waiting to come back.
        expect(styleSource).toMatch(/#extensionsMenu>#wand_group_speaker_controls\s*\{\s*display:\s*none;\s*}/);
        expect(styleSource).toMatch(/body\.groupSpeakerControlsHidden\s+#extensionsMenu>#wand_group_speaker_controls\s*\{\s*display:\s*flex;\s*}/);
        // The phone grid (mobile-styles.css) reserves a column for each button instead of overlapping the avatars.
        expect(mobileStyleSource).toMatch(/\.group_speaker_controls\s*\{[^}]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)\s*!important;/);
        expect(mobileStyleSource).toMatch(/#group_speaker_hide\s*\{[\s\S]*?grid-area:\s*hide\s*!important;\s*}/);

        const sandbox = await createGroupChatsRuntime();
        const container = document.getElementById('group_speaker_controls');
        expect(container.classList.contains('displayNone')).toBe(false);
        expect(document.body.classList.contains('groupSpeakerControlsHidden')).toBe(false);

        sandbox.$('#group_speaker_hide').trigger('click');
        expect(sandbox.mocks.accountStorage.setItem).toHaveBeenCalledWith('GroupSpeakerControlsHidden', 'true');
        expect(container.classList.contains('displayNone')).toBe(true);
        expect(document.body.classList.contains('groupSpeakerControlsHidden')).toBe(true);

        sandbox.$('#wand_group_speaker_controls').trigger('click');
        expect(sandbox.mocks.accountStorage.setItem).toHaveBeenCalledWith('GroupSpeakerControlsHidden', 'false');
        expect(container.classList.contains('displayNone')).toBe(false);
        expect(document.body.classList.contains('groupSpeakerControlsHidden')).toBe(false);
    });

    test('the typing line is a row of its own on a phone and never hides the speaker chips', async () => {
        const mobileStyleSource = await fs.readFile(fileURLToPath(new URL('../../../public/css/mobile-styles.css', import.meta.url)), 'utf8');

        expect(mobileStyleSource).toMatch(/\.group_speaker_controls\.is-typing\s*\{[^}]*grid-template-areas:\s*"typing typing typing" "avatars avatars avatars" "greeting speak hide"\s*!important;/);
        expect(mobileStyleSource).toMatch(/\.group_typing_indicator\s*\{[^}]*grid-area:\s*typing\s*!important;/);
        expect(mobileStyleSource).not.toMatch(/\.is-typing \.group_speaker_list\s*\{[^}]*visibility:\s*hidden/);
    });

    test('speaker chips report the chosen speaker as a pressed state', async () => {
        const sandbox = await createGroupChatsRuntime();
        expect(sandbox.bar.pressed()).toEqual([]);

        sandbox.groupChats.setSelectedGroupSpeakerAvatar('bob.png');
        expect(sandbox.bar.pressed()).toEqual(['bob.png']);

        sandbox.bar.clickAvatar('alice.png');
        expect(sandbox.bar.pressed()).toEqual(['alice.png']);

        sandbox.groupChats.setSelectedGroupSpeakerAvatar('');
        expect(sandbox.bar.pressed()).toEqual([]);
    });

    test('clears a stale typing indicator when generation finishes', async () => {
        const sandbox = await createGroupChatsRuntime();
        const indicator = document.getElementById('group_typing_indicator');
        const controls = document.getElementById('group_speaker_controls');
        let observedDuringGenerate = null;
        const originalGenerate = sandbox.mocks.script.Generate.getMockImplementation();
        sandbox.mocks.script.Generate.mockImplementation(async (...args) => {
            observedDuringGenerate = {
                text: indicator.textContent,
                displayNone: indicator.classList.contains('displayNone'),
                isTyping: controls.classList.contains('is-typing'),
            };
            return originalGenerate(...args);
        });

        sandbox.groupChats.setSelectedGroupSpeakerAvatar('alice.png');
        await sandbox.groupChats.generateGroupWrapper(false, 'normal', {});

        expect(observedDuringGenerate).toEqual({
            text: 'Alice is typing...',
            displayNone: false,
            isTyping: true,
        });
        expect({
            text: indicator.textContent,
            displayNone: indicator.classList.contains('displayNone'),
            isTyping: controls.classList.contains('is-typing'),
        }).toEqual({
            text: '',
            displayNone: true,
            isTyping: false,
        });
    });
});
