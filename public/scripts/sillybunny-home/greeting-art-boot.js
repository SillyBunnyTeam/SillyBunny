import { characters, chat, this_chid } from '../../script.js';
import { eventSource, event_types } from '../events.js';
import { selected_group } from '../group-chats.js';
import { createGreetingArt } from './greeting-art.js';

/** How long MESSAGE_DELETED has to stay quiet before the picture is checked. */
const MESSAGE_DELETED_QUIET_MS = 50;

/**
 * Wires the greeting picture into the app. The picture is added to the page and never to the chat, so nothing that
 * builds a prompt or saves a chat can reach it.
 *
 * Printing a chat is covered by the controller's own observer. These events cover what changes the chat without
 * changing the list of messages: a swipe that leaves message 0, or an edit.
 */
const chatElement = document.getElementById('chat');

if (chatElement) {
    let openingViewer = false;
    const greetingArt = createGreetingArt({
        chatElement,
        openViewer: (art, { keyboard = false } = {}) => {
            if (openingViewer) {
                return;
            }
            openingViewer = true;
            import('./greeting-art-viewer.js')
                .then(({ openGreetingArtViewer }) => {
                    const dialog = openGreetingArtViewer(art);
                    // The window opens after the module has loaded, which is not the task of the key press, and Firefox then draws no focus ring on the first control. A key press opened it, so the ring is asked for.
                    if (keyboard) {
                        requestAnimationFrame(() => {
                            const focused = document.activeElement;
                            if (focused instanceof HTMLElement && focused.closest('dialog')) {
                                focused.blur();
                                focused.focus({ preventScroll: true, focusVisible: true });
                            }
                        });
                    }
                    return dialog;
                })
                .catch(error => console.error('Could not open the greeting art viewer.', error))
                .finally(() => { openingViewer = false; });
        },
        readChat: () => ({
            avatar: characters[this_chid]?.avatar,
            message: chat[0],
            messageCount: chat.length,
            inGroup: Boolean(selected_group),
            inConversation: document.getElementById('sheld')?.getAttribute('data-sb-conversation-mode') === 'on',
        }),
    });

    eventSource.on(event_types.CHAT_CHANGED, chatId => greetingArt.chatOpened(chatId));
    for (const type of [
        event_types.MESSAGE_SWIPED,
        event_types.MESSAGE_SWIPE_DELETED,
        event_types.MESSAGE_EDITED,
        event_types.MESSAGE_UPDATED,
        event_types.CHARACTER_MESSAGE_RENDERED,
        event_types.MORE_MESSAGES_LOADED,
    ]) {
        eventSource.on(type, () => greetingArt.sync());
    }
    // Deleting many messages sends one event for each, so the picture is checked once the events stop.
    let deletedTimer = 0;
    eventSource.on(event_types.MESSAGE_DELETED, () => {
        clearTimeout(deletedTimer);
        deletedTimer = setTimeout(() => greetingArt.sync(), MESSAGE_DELETED_QUIET_MS);
    });
    greetingArt.start();
}
