/*
 * SillyBunny: the way back to the open Roleplay chat. A page of the shell, Conversation mode or the open character drawer can lie over
 * the chat. The notification centre then has a button that returns to it, and the ring at its title shows a reply that is being written.
 */

import { characters, event_types, eventSource, this_chid } from '../script.js';
import { groups, selected_group } from './group-chats.js';
import { isHomeActive } from './sillybunny-home-state.js';

export function isChatCovered() {
    return document.documentElement.dataset.sbSettingsOpen === 'true'
        || document.getElementById('sheld')?.dataset.sbConversationMode === 'on'
        || Boolean(document.querySelector('#right-nav-panel.openDrawer'));
}

/** Runs when a page may have come over the chat or gone from it. @param {() => void} listener */
export function followChatCover(listener) {
    const observer = new MutationObserver(listener);
    for (const [node, attribute] of /** @type {[Element|null, string][]} */ ([
        [document.documentElement, 'data-sb-settings-open'],
        [document.getElementById('sheld'), 'data-sb-conversation-mode'],
        [document.getElementById('right-nav-panel'), 'class'],
    ])) {
        if (node) observer.observe(node, { attributes: true, attributeFilter: [attribute] });
    }
}

/** Whose chat is open, or an empty text on Home. */
function getOpenChatName() {
    if (isHomeActive()) return '';
    const owner = selected_group ? groups.find(({ id }) => id === selected_group) : characters[this_chid];
    return owner?.name ?? '';
}

/**
 * The button that returns to the open chat. It is there only while something lies over the chat.
 * @param {() => void} beforeReturn
 */
export function createReturnToChat(beforeReturn) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'sb-return-to-chat';
    button.innerHTML = '<i class="fa-solid fa-chevron-left" aria-hidden="true"></i><span></span>';
    button.addEventListener('click', () => {
        beforeReturn();
        globalThis.SillyBunnyShell?.showChat();
    });
    const sync = () => {
        const name = getOpenChatName();
        button.hidden = !name || !isChatCovered();
        const label = button.querySelector('span');
        if (label.textContent !== name) label.textContent = name;
    };
    followChatCover(sync);
    for (const event of [event_types.CHAT_CHANGED, event_types.CHARACTER_RENAMED]) eventSource.on(event, sync);
    sync();
    return button;
}
