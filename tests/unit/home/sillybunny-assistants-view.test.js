/**
 * @jest-environment jsdom
 */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts for DOM helpers. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const openActionMenu = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({ openActionMenu }));
let lastMode = 'roleplay';
jest.unstable_mockModule('../../../public/scripts/sillybunny-chat-mode-memory.js', () => ({ getLastChatMode: () => lastMode }));
const { mountAssistants } = await import('../../../public/scripts/sillybunny-home/assistants-view.js');

const NONE = { filename: null, restore: false, update: null };
const AVAILABLE_REISEN = { key: 'assistant-reisen', id: 'reisen', kind: 'bundled', name: 'Reisen', art: { name: 'row-reisen', avatar: null }, avatar: 'default_AssistantReisen.png', state: 'available', offers: NONE };
const MISSING_TEWI = { key: 'assistant-tewi', id: 'tewi', kind: 'bundled', name: 'Tewi', art: { name: 'row-tewi', avatar: null }, avatar: null, state: 'missing', offers: NONE };
const DELETED_TEWI = { ...MISSING_TEWI, state: 'deleted' };
const POINTER = { key: 'assistant-own', id: 'pointer', kind: 'pointer', name: 'Alice', art: { name: 'row-pointer', avatar: 'Alice.png' }, avatar: 'Alice.png', state: 'available', offers: NONE };
const CHOOSE = { key: 'assistant-own', id: 'own', kind: 'choose', name: null, art: null, avatar: null, state: 'available', offers: NONE };

function createActions() {
    return { newChat: jest.fn(), temporaryChat: jest.fn(), newChatInMode: jest.fn() };
}

function render(cards, { actions = createActions(), openPicker = jest.fn(), removeAssistant = jest.fn() } = {}) {
    document.body.innerHTML = '<div class="welcomePanel"><div data-sb-home-list="assistants"></div></div>';
    const panel = document.querySelector('.welcomePanel');
    const getCards = jest.fn(() => cards);
    mountAssistants(panel, { getCards, actions, getThumbnailUrl: avatar => `/thumb/${avatar}`, openPicker, removeAssistant });
    return { panel, actions, getCards, openPicker, removeAssistant };
}

const cardOf = (panel, key) => panel.querySelector(`[data-sb-home-key="${key}"]`);
const overlay = card => card.querySelector('.sbHomeCardOpen');
const footButtons = card => [...card.querySelectorAll('.sbHomeFootButton')];
async function waitForCalls(mockFn, expectedCalls, timeoutMs = 1000) {
    const deadline = Date.now() + timeoutMs;
    while (mockFn.mock.calls.length < expectedCalls && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

const openCardMenu = async (card) => {
    const before = openActionMenu.mock.calls.length;
    card.querySelector('.sbHomeRowMenu').click();
    await waitForCalls(openActionMenu, before + 1);
};

beforeEach(() => {
    lastMode = 'roleplay';
    openActionMenu.mockClear();
});

describe('the cards of the Assistants section', () => {
    test('are one for each card the model lists, in its order, and nothing after them', () => {
        const { panel } = render([AVAILABLE_REISEN, MISSING_TEWI, CHOOSE]);

        expect([...panel.querySelectorAll('[data-sb-home-key]')].map(card => card.dataset.sbHomeKey))
            .toEqual(['assistant-reisen', 'assistant-tewi', 'assistant-own']);
    });

    test('say what kind of card each is, for the styles and the specs', () => {
        const pointer = render([AVAILABLE_REISEN, POINTER]).panel;
        const choose = render([AVAILABLE_REISEN, CHOOSE]).panel;

        expect([...pointer.querySelectorAll('[data-sb-home-key]')].map(card => card.dataset.sbAssistantKind)).toEqual(['bundled', 'pointer']);
        expect([...choose.querySelectorAll('[data-sb-home-key]')].map(card => card.dataset.sbAssistantKind)).toEqual(['bundled', 'choose']);
    });

    test('are read from the model each time Home is mounted', () => {
        const { panel, getCards } = render([AVAILABLE_REISEN]);

        mountAssistants(panel, { getCards, actions: createActions(), getThumbnailUrl: String, openPicker: jest.fn(), removeAssistant: jest.fn() });

        expect(getCards).toHaveBeenCalledTimes(2);
    });

    test('keep the names, titles and subtitles of the cards that Reisen and Tewi had', () => {
        const { panel } = render([AVAILABLE_REISEN]);
        const card = cardOf(panel, 'assistant-reisen');

        expect(card.querySelector('.sbHomeCardName').textContent).toBe('Reisen');
        expect(overlay(card).getAttribute('aria-label')).toBe('New Chat With Reisen');
        expect(overlay(card).title).toBe('New Chat With Reisen');
        expect(footButtons(card).map(button => button.getAttribute('aria-label'))).toEqual(['Start New Chat With Reisen', 'Temporary Chat With Reisen']);
        expect(card.querySelector('.sbHomeCardSub').textContent).toBe('Did you need help with setup or troubleshooting? Leave it to me!');
        expect(card.querySelector('.sbHomeCardSub').hasAttribute('data-sb-copy-placeholder')).toBe(false);
        expect(card.querySelector('.sbHomeRowMenu').getAttribute('aria-label')).toBe('Assistant Menu');
    });

    test('carry no stub marker, because every control is wired', () => {
        const { panel } = render([AVAILABLE_REISEN, MISSING_TEWI, POINTER, CHOOSE]);

        expect(panel.querySelectorAll('[data-sb-stub]')).toHaveLength(0);
    });
});

describe('the note about the Lexicon lorebook', () => {
    const NOTE = 'Our assistants come bundled with a SillyBunny lexicon lorebook which provides important context for assistant troubleshooting and help. Be aware that this is quite an extensive lorebook, and may result in them having a larger than expected initial prompt size.';
    const notesOf = panel => [...panel.querySelectorAll('.sbHomeNote')];

    test('is the next sibling of the grid, with the wording of the maintainer', () => {
        const { panel } = render([AVAILABLE_REISEN, MISSING_TEWI, CHOOSE]);
        const grid = panel.querySelector('[data-sb-home-list="assistants"]');

        expect(notesOf(panel)).toHaveLength(1);
        expect(grid.nextElementSibling).toBe(notesOf(panel)[0]);
        expect(notesOf(panel)[0].tagName).toBe('P');
        expect(notesOf(panel)[0].textContent).toBe(NOTE);
        expect(notesOf(panel)[0].hasAttribute('data-sb-copy-placeholder')).toBe(false);
    });

    test('shows for either bundled card alone, and in front of a chosen character', () => {
        const availableTewi = { ...AVAILABLE_REISEN, key: 'assistant-tewi', id: 'tewi', name: 'Tewi' };
        const missingReisen = { ...MISSING_TEWI, key: 'assistant-reisen', id: 'reisen', name: 'Reisen' };

        expect(notesOf(render([missingReisen, availableTewi, CHOOSE]).panel)).toHaveLength(1);
        expect(notesOf(render([AVAILABLE_REISEN, MISSING_TEWI, POINTER]).panel)).toHaveLength(1);
    });

    test.each([['missing', MISSING_TEWI], ['deleted', DELETED_TEWI]])('is absent while no bundled card is available and the one that is not is %s', (_state, card) => {
        expect(notesOf(render([card, { ...card, key: 'assistant-reisen', id: 'reisen', name: 'Reisen' }, CHOOSE]).panel)).toHaveLength(0);
        expect(notesOf(render([card, { ...card, key: 'assistant-reisen', id: 'reisen', name: 'Reisen' }, POINTER]).panel)).toHaveLength(0);
    });

    test('is made once when Home mounts again, and removed when the cards are gone', () => {
        const { panel } = render([AVAILABLE_REISEN, MISSING_TEWI, CHOOSE]);
        const again = (cards) => mountAssistants(panel, { getCards: () => cards, actions: createActions(), getThumbnailUrl: String, openPicker: jest.fn(), removeAssistant: jest.fn() });

        again([AVAILABLE_REISEN, MISSING_TEWI, CHOOSE]);
        expect(notesOf(panel)).toHaveLength(1);

        again([DELETED_TEWI, CHOOSE]);
        expect(notesOf(panel)).toHaveLength(0);

        again([AVAILABLE_REISEN, CHOOSE]);
        expect(notesOf(panel)).toHaveLength(1);
    });
});

describe('a card with a file', () => {
    test('is sensitive: the card button, both footer buttons and the menu button are enabled', () => {
        const { panel } = render([AVAILABLE_REISEN]);
        const card = cardOf(panel, 'assistant-reisen');

        expect([...card.querySelectorAll('button:not(.sbHomeCardConnect)')].map(button => button.disabled)).toEqual([false, false, false, false]);
    });

    test('has a Connect a Model button after the card button and the subtitle, outside what the card button is described by', () => {
        const { panel } = render([AVAILABLE_REISEN]);
        const card = cardOf(panel, 'assistant-reisen');
        const connect = card.querySelector('.sbHomeCardConnect');

        expect(connect.tagName).toBe('BUTTON');
        expect(connect.type).toBe('button');
        expect(connect.textContent).toBe('Connect a Model');
        expect(connect.disabled).toBe(false);
        expect(card.querySelector('.sbHomeCardSub').contains(connect)).toBe(false);
        expect(connect.previousElementSibling).toBe(card.querySelector('.sbHomeCardSub'));
        expect(overlay(card).compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(overlay(card).getAttribute('aria-describedby')).toBe(card.querySelector('.sbHomeCardSub').id);
        expect(connect.id).not.toBe(overlay(card).getAttribute('aria-describedby'));
    });

    test('has it on the card of a chosen character as well', () => {
        const { panel } = render([AVAILABLE_REISEN, POINTER]);

        expect(cardOf(panel, 'assistant-own').querySelectorAll('.sbHomeCardConnect')).toHaveLength(1);
    });

    test('opens Backend, Connections from the Connect a Model button, and starts no chat', () => {
        const openTab = jest.fn();
        window.SillyBunnyShell = { openTab };
        const { panel, actions } = render([AVAILABLE_REISEN]);

        cardOf(panel, 'assistant-reisen').querySelector('.sbHomeCardConnect').click();

        expect(openTab).toHaveBeenCalledWith('left', 'connections');
        expect(actions.newChat).not.toHaveBeenCalled();
        expect(actions.temporaryChat).not.toHaveBeenCalled();
        delete window.SillyBunnyShell;
    });

    test('opens a new chat from the card button and from Start New Chat', () => {
        const { panel, actions } = render([AVAILABLE_REISEN]);
        const card = cardOf(panel, 'assistant-reisen');

        overlay(card).click();
        footButtons(card)[0].click();

        expect(actions.newChat).toHaveBeenCalledTimes(2);
        expect(actions.newChat).toHaveBeenCalledWith(AVAILABLE_REISEN);
        expect(actions.temporaryChat).not.toHaveBeenCalled();
    });

    test('opens a temporary chat from Temporary Chat', () => {
        const { panel, actions } = render([AVAILABLE_REISEN]);

        footButtons(cardOf(panel, 'assistant-reisen'))[1].click();

        expect(actions.temporaryChat).toHaveBeenCalledWith(AVAILABLE_REISEN);
        expect(actions.newChat).not.toHaveBeenCalled();
    });

    test('opens the Assistant Menu with an item that starts the chat in the other mode, for this card', async () => {
        const { panel, actions } = render([AVAILABLE_REISEN]);

        await openCardMenu(cardOf(panel, 'assistant-reisen'));

        expect(openActionMenu).toHaveBeenCalledTimes(1);
        const [item] = openActionMenu.mock.calls[0][0].sections[0].items;
        expect(item.label).toBe('New Chat in Conversation');
        item.onSelect();
        expect(actions.newChatInMode).toHaveBeenCalledWith(AVAILABLE_REISEN, 'conversation');
    });

    test('offers Roleplay in the menu when Conversation was the last mode', async () => {
        lastMode = 'conversation';
        const { panel, actions } = render([AVAILABLE_REISEN]);

        await openCardMenu(cardOf(panel, 'assistant-reisen'));
        openActionMenu.mock.calls[0][0].sections[0].items[0].onSelect();

        expect(actions.newChatInMode).toHaveBeenCalledWith(AVAILABLE_REISEN, 'roleplay');
    });
});

describe.each([['missing', MISSING_TEWI], ['deleted', DELETED_TEWI]])('a card whose file is %s', (_state, card) => {
    test('is insensitive: the card button is disabled, and it has no chat buttons', () => {
        const { panel } = render([card]);
        const element = cardOf(panel, 'assistant-tewi');

        expect(overlay(element).disabled).toBe(true);
        expect(footButtons(element)).toEqual([]);
    });

    test('has no menu, because D has nothing to put in it', () => {
        const { panel } = render([card]);
        const element = cardOf(panel, 'assistant-tewi');

        expect(element.querySelector('.sbHomeRowMenu')).toBeNull();
        expect(element.querySelector('.sbHomeCardFooter')).toBeNull();
    });

    test('keeps its name and states that it is unavailable in place of its subtitle, in plain text, not as a copy placeholder', () => {
        const { panel } = render([card]);
        const element = cardOf(panel, 'assistant-tewi');
        const subtitle = element.querySelector('.sbHomeCardSub');

        expect(element.querySelector('.sbHomeCardName').textContent).toBe('Tewi');
        expect(subtitle.textContent).toBe('Unavailable');
        expect(subtitle.dataset.sbCopyPlaceholder).toBeUndefined();
        expect(subtitle.dataset.sbCopySlot).toBeUndefined();
        expect(element.querySelector('.sbHomeFootLabel')).toBeNull();
        expect(element.hasAttribute('title')).toBe(false);
    });

    test('runs nothing when pressed', () => {
        const { panel, actions } = render([card]);
        const element = cardOf(panel, 'assistant-tewi');

        overlay(element).click();
        footButtons(element).forEach(button => button.click());

        expect(actions.newChat).not.toHaveBeenCalled();
        expect(actions.temporaryChat).not.toHaveBeenCalled();
    });

    test('has no Connect a Model button, because it has no chat to open', () => {
        const { panel } = render([card]);

        expect(cardOf(panel, 'assistant-tewi').querySelector('.sbHomeCardConnect')).toBeNull();
    });

    test('says so to assistive technology through the disabled buttons alone', () => {
        const { panel } = render([card]);
        const element = cardOf(panel, 'assistant-tewi');

        expect(element.querySelector('[data-state], [aria-disabled]')).toBeNull();
    });
});

describe('a card whose bundled file can be restored', () => {
    const RESTORE = { filename: 'default_AssistantTewi.png', restore: true, update: null };
    const deleted = { ...DELETED_TEWI, offers: RESTORE };
    const missing = { ...MISSING_TEWI, offers: RESTORE };
    const managedActions = () => ({ ...createActions(), restore: jest.fn(), update: jest.fn() });

    describe.each([['deleted', deleted], ['missing', missing]])('when its file is %s', (_state, card) => {
        test('has Restore as the one control of its footer, in place of Start New Chat and Temporary Chat', () => {
            const { panel } = render([card], { actions: managedActions() });
            const element = cardOf(panel, 'assistant-tewi');

            expect(footButtons(element)).toHaveLength(1);
            expect(footButtons(element)[0].querySelector('.sbHomeFootLabel').textContent).toBe('Restore');
            expect(element.querySelectorAll('.sbHomeCardFooter > *')).toHaveLength(1);
        });

        test('names the button with the card, and gives it a label and no icon, as the footer buttons have', () => {
            const { panel } = render([card], { actions: managedActions() });
            const [button] = footButtons(cardOf(panel, 'assistant-tewi'));

            expect(button.getAttribute('aria-label')).toBe('Restore Tewi');
            expect(button.title).toBe('Restore Tewi');
            expect(button.querySelector('i')).toBeNull();
            expect(button.disabled).toBe(false);
        });

        test('has no menu button, because nothing is left to put in its menu', () => {
            const { panel } = render([card], { actions: managedActions() });

            expect(cardOf(panel, 'assistant-tewi').querySelector('.sbHomeRowMenu')).toBeNull();
        });

        test('keeps the card button disabled, because there is no chat to open', () => {
            const { panel } = render([card], { actions: managedActions() });

            expect(overlay(cardOf(panel, 'assistant-tewi')).disabled).toBe(true);
        });

        test('runs Restore for this card, and only that', () => {
            const actions = managedActions();
            const { panel } = render([card], { actions });

            footButtons(cardOf(panel, 'assistant-tewi'))[0].click();

            expect(actions.restore).toHaveBeenCalledTimes(1);
            expect(actions.restore).toHaveBeenCalledWith(card);
            expect(actions.newChat).not.toHaveBeenCalled();
            expect(actions.temporaryChat).not.toHaveBeenCalled();
            expect(actions.update).not.toHaveBeenCalled();
        });

        test('takes the focus when it is pressed, because Safari does not and Home puts the focus back where it was', () => {
            const { panel } = render([card], { actions: managedActions() });
            const [button] = footButtons(cardOf(panel, 'assistant-tewi'));

            button.click();

            expect(document.activeElement).toBe(button);
        });

        test('keeps its name and states that it is unavailable in place of its subtitle, with no other text', () => {
            const { panel } = render([card], { actions: managedActions() });
            const element = cardOf(panel, 'assistant-tewi');

            expect(element.querySelector('.sbHomeCardName').textContent).toBe('Tewi');
            expect(element.querySelector('.sbHomeCardSub').textContent).toBe('Unavailable');
            expect(element.querySelectorAll('[data-sb-copy-placeholder="true"]')).toHaveLength(0);
        });
    });

    test('has no footer, and no chat buttons, when the card offers no Restore', () => {
        const { panel } = render([DELETED_TEWI], { actions: managedActions() });

        expect(cardOf(panel, 'assistant-tewi').querySelector('.sbHomeCardFooter')).toBeNull();
    });

    test('has no footer when the actions have no Restore, so the card never offers what it cannot do', () => {
        const { panel } = render([deleted]);

        expect(cardOf(panel, 'assistant-tewi').querySelector('.sbHomeCardFooter')).toBeNull();
    });
});

describe('a card with an update from the managed content', () => {
    const UPDATE = { filename: 'default_AssistantReisen.png', restore: false, update: { version: 2 } };
    const updatable = { ...AVAILABLE_REISEN, offers: UPDATE };
    const managedActions = () => ({ ...createActions(), restore: jest.fn(), update: jest.fn() });

    test('has Update Available in the menu after the chat item, and runs Update for this card', async () => {
        const actions = managedActions();
        const { panel } = render([updatable], { actions });

        await openCardMenu(cardOf(panel, 'assistant-reisen'));
        const sections = openActionMenu.mock.calls[0][0].sections;
        sections[1].items[0].onSelect();

        expect(sections.map(section => section.items.map(item => item.label))).toEqual([['New Chat in Conversation'], ['Update Available']]);
        expect(actions.update).toHaveBeenCalledWith(updatable);
        expect(actions.restore).not.toHaveBeenCalled();
    });

    test('gives the focus to the menu button before it asks, because the question returns it to the control that had it', async () => {
        const actions = managedActions();
        actions.update.mockImplementation(() => { actions.focusWhenAsked = document.activeElement; });
        const { panel } = render([updatable], { actions });
        const menuButton = cardOf(panel, 'assistant-reisen').querySelector('.sbHomeRowMenu');
        await openCardMenu(cardOf(panel, 'assistant-reisen'));

        openActionMenu.mock.calls[0][0].sections[1].items[0].onSelect();

        expect(actions.focusWhenAsked).toBe(menuButton);
    });

    test('keeps both chat buttons in its footer', () => {
        const { panel } = render([updatable], { actions: managedActions() });

        expect([...cardOf(panel, 'assistant-reisen').querySelectorAll('.sbHomeFootLabel')].map(label => label.textContent)).toEqual(['Start New Chat', 'Temporary Chat']);
    });

    test('has only the chat item when it has no update', async () => {
        const { panel } = render([AVAILABLE_REISEN], { actions: managedActions() });

        await openCardMenu(cardOf(panel, 'assistant-reisen'));

        expect(openActionMenu.mock.calls[0][0].sections.map(section => section.items.length)).toEqual([1]);
    });

    test('does not fail when the actions it was given have no Update, and has no such item', async () => {
        const { panel } = render([updatable]);

        await openCardMenu(cardOf(panel, 'assistant-reisen'));

        expect(openActionMenu.mock.calls[0][0].sections.map(section => section.items.length)).toEqual([1]);
    });
});

describe('the art of a card', () => {
    test('is the thumbnail of the card of a bundled assistant that has one, drawn as the pointer card is', () => {
        const { panel } = render([{ ...AVAILABLE_REISEN, art: { name: 'row-reisen', avatar: 'default_AssistantReisen.png' } }]);

        const art = cardOf(panel, 'assistant-reisen').querySelector('.sbHomeCardArt .sbHomeArt');
        expect(art.dataset.sbArtPlaceholder).toBe('row-reisen');
        expect(art.querySelector('img').getAttribute('src')).toBe('/thumb/default_AssistantReisen.png');
        expect(art.textContent).toBe('');
    });

    test('is zoomed by the framing of the card, on the picture alone, and a card with no framing has no inline transform', () => {
        const framed = { ...AVAILABLE_REISEN, id: 'tewi', key: 'assistant-tewi', art: { name: 'row-tewi', avatar: 'default_AssistantTewi.png', framing: { zoom: 1.22, origin: '50% 22%' } } };
        const reisen = { ...AVAILABLE_REISEN, art: { name: 'row-reisen', avatar: 'default_AssistantReisen.png', framing: { zoom: 1.25, origin: '50% 31%' } } };
        const { panel } = render([framed, reisen, POINTER]);

        const imageOf = key => cardOf(panel, key).querySelector('.sbHomeArt img');
        expect(imageOf('assistant-tewi').style.transform).toBe('scale(1.22)');
        expect(imageOf('assistant-tewi').style.transformOrigin).toBe('50% 22%');
        expect(imageOf('assistant-reisen').style.transform).toBe('scale(1.25)');
        expect(imageOf('assistant-reisen').style.transformOrigin).toBe('50% 31%');
        expect(cardOf(panel, 'assistant-tewi').querySelector('.sbHomeArt').getAttribute('style')).toBeNull();
        expect(cardOf(panel, 'assistant-reisen').querySelector('.sbHomeArt').getAttribute('style')).toBeNull();
        expect(imageOf('assistant-own').getAttribute('style')).toBeNull();
    });

    test('is the empty box again when the thumbnail fails to load, as the server answers 404 for a card it cannot make one of', () => {
        const { panel } = render([POINTER]);
        const art = cardOf(panel, 'assistant-own').querySelector('.sbHomeCardArt .sbHomeArt');

        art.querySelector('img').dispatchEvent(new Event('error'));

        expect(art.querySelector('img')).toBeNull();
        expect(art.textContent).toBe('');
        expect(art.getAttribute('aria-hidden')).toBe('true');
    });

    test.each([['missing', MISSING_TEWI], ['deleted', DELETED_TEWI]])('is a box with no text and no picture for a card that is %s', (_state, card) => {
        const { panel } = render([card]);

        const art = cardOf(panel, 'assistant-tewi').querySelector('.sbHomeCardArt .sbHomeArt');
        expect(art.dataset.sbArtPlaceholder).toBe('row-tewi');
        expect(art.getAttribute('aria-hidden')).toBe('true');
        expect(art.querySelector('img')).toBeNull();
        expect(art.textContent).toBe('');
    });

    test('is the thumbnail of the card of the character when the model gives an avatar', () => {
        const { panel } = render([POINTER]);

        const art = cardOf(panel, 'assistant-own').querySelector('.sbHomeCardArt .sbHomeArt');
        expect(art.dataset.sbArtPlaceholder).toBe('row-pointer');
        expect(art.getAttribute('aria-hidden')).toBe('true');
        const image = art.querySelector('img');
        expect(image.getAttribute('src')).toBe('/thumb/Alice.png');
        expect(image.getAttribute('alt')).toBe('');
        expect(image.textContent).toBe('');
        expect(art.textContent).toBe('');
    });
});

describe('the third slot with no character chosen', () => {
    const choose = () => cardOf(render([AVAILABLE_REISEN, MISSING_TEWI, CHOOSE]).panel, 'assistant-own');

    test('is a card to choose from, labelled Choose Assistant, with a subtitle that says what it is for', () => {
        const card = choose();

        expect(card.classList.contains('sbHomeCard--choose')).toBe(true);
        expect(card.querySelector('.sbHomeCardName').textContent).toBe('Choose Assistant');
        expect(card.querySelector('.sbHomeCardSub').textContent).toBe('Pick any character from your library as a third assistant.');
        expect(card.querySelector('.sbHomeCardSub').hasAttribute('data-sb-copy-placeholder')).toBe(false);
    });

    test('has the user-plus icon, hidden from assistive technology, and no footer, menu or chevron', () => {
        const card = choose();

        expect(card.querySelector('.sbHomeChooseIcon i').className).toBe('fa-solid fa-user-plus');
        expect(card.querySelector('.sbHomeChooseIcon').getAttribute('aria-hidden')).toBe('true');
        expect(card.querySelector('.sbHomeCardFooter')).toBeNull();
        expect(card.querySelector('.sbHomeRowMenu')).toBeNull();
        expect(card.querySelector('.fa-chevron-right')).toBeNull();
    });

    test('has one button, named Choose Assistant, described by the subtitle, that tells it opens a dialog', () => {
        const card = choose();

        expect(card.querySelectorAll('button')).toHaveLength(1);
        expect(card.querySelector('.sbHomeCardConnect')).toBeNull();
        expect(overlay(card).getAttribute('aria-label')).toBe('Choose Assistant');
        expect(overlay(card).getAttribute('aria-describedby')).toBe(card.querySelector('.sbHomeCardSub').id);
        expect(overlay(card).getAttribute('aria-haspopup')).toBe('dialog');
    });

    test('opens the picker when it is pressed, with the focus on its own button first', () => {
        const { panel, openPicker, actions } = render([AVAILABLE_REISEN, CHOOSE]);
        const button = overlay(cardOf(panel, 'assistant-own'));
        button.focus = jest.fn();

        button.click();

        expect(button.focus).toHaveBeenCalledTimes(1);
        expect(openPicker).toHaveBeenCalledTimes(1);
        expect(actions.newChat).not.toHaveBeenCalled();
    });
});

describe('the third slot with a character chosen', () => {
    test('is laid out like the card of Reisen: the thumbnail, the name, the subtitle of the pointer and the same three controls', () => {
        const { panel } = render([AVAILABLE_REISEN, POINTER]);
        const reisen = cardOf(panel, 'assistant-reisen');
        const card = cardOf(panel, 'assistant-own');

        expect(card.classList.contains('sbHomeCard--choose')).toBe(false);
        expect(card.querySelector('.sbHomeCardName').textContent).toBe('Alice');
        expect(card.querySelector('.sbHomeCardSub').textContent).toBe('Chosen from your character library.');
        expect(card.querySelector('.sbHomeCardArt img').getAttribute('src')).toBe('/thumb/Alice.png');
        expect([...card.querySelectorAll('button')].map(button => button.className)).toEqual([...reisen.querySelectorAll('button')].map(button => button.className));
        expect(footButtons(card).map(button => button.getAttribute('aria-label'))).toEqual(['Start New Chat With Alice', 'Temporary Chat With Alice']);
    });

    test('opens a new chat and a temporary chat for the chosen character', () => {
        const { panel, actions } = render([POINTER]);
        const card = cardOf(panel, 'assistant-own');

        overlay(card).click();
        footButtons(card)[1].click();

        expect(actions.newChat).toHaveBeenCalledWith(POINTER);
        expect(actions.temporaryChat).toHaveBeenCalledWith(POINTER);
    });

    test('has a menu with the chat item, Choose Another Assistant and Remove Assistant', async () => {
        const { panel } = render([POINTER]);

        await openCardMenu(cardOf(panel, 'assistant-own'));

        const sections = openActionMenu.mock.calls[0][0].sections;
        expect(sections.map(section => section.items.map(item => item.label))).toEqual([['New Chat in Conversation'], ['Choose Another Assistant\u2026', 'Remove Assistant']]);
    });

    test('opens the picker from Choose Another Assistant, and clears the choice from Remove Assistant', async () => {
        const { panel, openPicker, removeAssistant } = render([POINTER]);
        await openCardMenu(cardOf(panel, 'assistant-own'));
        const [, { items }] = openActionMenu.mock.calls[0][0].sections;

        items[0].onSelect();
        expect(openPicker).toHaveBeenCalledTimes(1);
        expect(removeAssistant).not.toHaveBeenCalled();
        items[1].onSelect();
        expect(removeAssistant).toHaveBeenCalledTimes(1);
    });

    test('puts focus on its menu button before the picker opens, so the window gives it back there', async () => {
        const { panel, openPicker } = render([POINTER]);
        const menuButton = cardOf(panel, 'assistant-own').querySelector('.sbHomeRowMenu');
        menuButton.focus = jest.fn(() => expect(openPicker).not.toHaveBeenCalled());
        await openCardMenu(cardOf(panel, 'assistant-own'));

        openActionMenu.mock.calls[0][0].sections[1].items[0].onSelect();

        expect(menuButton.focus).toHaveBeenCalledTimes(1);
        expect(openPicker).toHaveBeenCalledTimes(1);
    });

    test('is the only card whose menu has the two choice items', async () => {
        const { panel } = render([AVAILABLE_REISEN, POINTER]);

        await openCardMenu(cardOf(panel, 'assistant-reisen'));

        expect(openActionMenu.mock.calls[0][0].sections.map(section => section.items.length)).toEqual([1]);
    });

    test('deduplicates rapid double-clicks while menu.js loads and drops clicks whose trigger detaches first', async () => {
        const { panel } = render([AVAILABLE_REISEN]);
        const menuButton = cardOf(panel, 'assistant-reisen').querySelector('.sbHomeRowMenu');

        menuButton.click();
        menuButton.click();
        await waitForCalls(openActionMenu, 1);
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(openActionMenu).toHaveBeenCalledTimes(1);

        await openCardMenu(cardOf(panel, 'assistant-reisen'));
        expect(openActionMenu).toHaveBeenCalledTimes(2);

        openActionMenu.mockClear();
        menuButton.click();
        panel.remove();
        await new Promise(resolve => setTimeout(resolve, 15));
        expect(openActionMenu).not.toHaveBeenCalled();
    });
});
