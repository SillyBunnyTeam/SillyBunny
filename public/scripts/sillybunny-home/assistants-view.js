import { t } from '../i18n.js';
import { getLastChatMode } from '../sillybunny-chat-mode-memory.js';
import { createArtPlaceholder } from './art-sources.js';
import { getAssistantSubtitle } from './assistant-copy.js';
import { openShellTarget } from './shell-targets.js';

const pendingMenuTriggers = new WeakSet();

function createElement(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) {
        element.textContent = text;
    }
    return element;
}

function createIcon(classes) {
    const icon = document.createElement('i');
    icon.className = classes;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
}

/**
 * The accessible name is a sentence. The `title` is the tooltip, which is header-capitalised, so each one is a
 * translatable string of its own with the assistant's name in it.
 */
function createActionButton(className, { name, title, disabled = false, onActivate }) {
    const button = createElement('button', className);
    button.type = 'button';
    button.setAttribute('aria-label', name);
    if (title) {
        button.title = title;
    }
    button.disabled = disabled;
    button.addEventListener('click', onActivate);
    return button;
}

/**
 * A footer control shows its label and no icon, in every layout. When the labels do not fit side by side the footer
 * stacks the buttons instead of hiding the labels.
 */
function createFootButton({ label, name, title, disabled, onActivate }) {
    const button = createActionButton('sbHomeFootButton', { name, title, disabled, onActivate });
    button.append(createElement('span', 'sbHomeFootLabel', label));
    return button;
}

function createChatButtons(card, actions, disabled) {
    return [
        createFootButton({
            label: t`Start New Chat`,
            name: t`Start New Chat With ${card.name}`,
            title: t`Start New Chat With ${card.name}`,
            disabled,
            onActivate: () => void actions.newChat(card),
        }),
        createFootButton({
            label: t`Temporary Chat`,
            name: t`Temporary Chat With ${card.name}`,
            title: t`Temporary Chat With ${card.name}`,
            disabled,
            onActivate: () => void actions.temporaryChat(card),
        }),
    ];
}

/** The one action of a card whose file is gone. Safari does not focus a button on click, and Home puts the focus back where it was. */
function createRestoreButton(card, restore) {
    const button = createFootButton({
        label: t`Restore`,
        name: t`Restore ${card.name}`,
        title: t`Restore ${card.name}`,
        disabled: false,
        onActivate: () => {
            button.focus({ preventScroll: true });
            void restore(card);
        },
    });
    return button;
}

function createMenuButton(id) {
    const button = createElement('button', 'sbHomeRowMenu');
    button.type = 'button';
    button.id = id;
    button.title = t`Assistant Menu`;
    button.setAttribute('aria-label', t`Assistant Menu`);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.append(createIcon('fa-solid fa-ellipsis-vertical fa-fw'));
    return button;
}

/**
 * The card is the activation target, and buttons cannot nest, so an overlay button covers the card behind
 * the footer, as in a Recent Chats row. The card's own text describes it.
 */
function createCardAction({ name, title, disabled, subtitleId, onActivate }) {
    const button = createActionButton('sbHomeCardOpen', { name, title, disabled, onActivate });
    button.setAttribute('aria-describedby', subtitleId);
    return button;
}

/**
 * Opens Backend, Connections. The button is always in the card and the stylesheet shows it only while the app is offline
 * (`data-sb-connection`), so a connection that changes needs no new render of Home. It is not part of what the card
 * button is described by, and a press on it starts no chat.
 */
function createConnectButton() {
    const button = createElement('button', 'sbHomeCardConnect', t`Connect a Model`);
    button.type = 'button';
    button.addEventListener('click', () => void openShellTarget('connections'));
    return button;
}

function createCardText({ name, titleId, subtitleId, subtitle: subtitleText, connect = false }) {
    const text = createElement('div', 'sbHomeCardText');
    const title = createElement('strong', 'sbHomeCardName', name);
    title.id = titleId;
    const subtitle = createElement('span', 'sbHomeCardSub', subtitleText);
    subtitle.id = subtitleId;
    text.append(title, subtitle);
    if (connect) {
        text.append(createConnectButton());
    }
    return text;
}

/**
 * The art is the thumbnail of the card of the character, in a box. A card that has no file has the box alone.
 */
function createCardArt({ art }, getThumbnailUrl) {
    const box = createElement('div', 'sbHomeCardArt');
    box.dataset.sbHomeRegion = 'assistant-art';
    const picture = createArtPlaceholder(art.name);
    if (art.avatar) {
        const image = document.createElement('img');
        image.src = getThumbnailUrl(art.avatar);
        image.alt = '';
        image.decoding = 'async';
        if (art.framing) {
            image.style.transform = `scale(${art.framing.zoom})`;
            image.style.transformOrigin = art.framing.origin;
        }
        // The server answers 404 when it cannot make a thumbnail, and a broken picture would draw its own frame in the box.
        image.addEventListener('error', () => image.remove(), { once: true });
        picture.replaceChildren(image);
    }
    box.append(picture);
    return box;
}

/**
 * A card whose file is missing or deleted has nothing to open, so its card button is disabled, it shows no menu, no
 * chat buttons and no Connect a Model button, because those are for a chat the card cannot start. When
 * its bundled file can be restored, Restore is the one control of its footer; otherwise the card has no footer. The card
 * of the third slot has two more menu items, which change which character it is. In place of its subtitle it says that
 * the card is unavailable, so a blank picture is not all that tells the user.
 */
function createAssistantCard(card, panel, { actions, getThumbnailUrl, openPicker, removeAssistant }) {
    const titleId = `sb-home-${card.key}-title`;
    const subtitleId = `sb-home-${card.key}-sub`;
    const disabled = card.state !== 'available';
    const menuActions = { newChatInMode: mode => void actions.newChatInMode(card, mode) };

    const element = createElement('article', 'sbHomeCard');
    element.dataset.sbHomeKey = card.key;
    element.dataset.sbAssistantKind = card.kind;

    const footer = createElement('div', 'sbHomeCardFooter');
    const canRestore = card.offers.restore && typeof actions.restore === 'function';
    // A card with no file cannot open a chat, so it has no chat buttons; Restore is its one control when the bundled file can come back.
    if (canRestore) {
        footer.append(createRestoreButton(card, actions.restore));
    } else if (!disabled) {
        footer.append(...createChatButtons(card, actions, disabled));
    }

    if (!disabled) {
        const menuButton = createMenuButton(`sb-home-${card.key}-menu`);
        if (card.kind === 'pointer') {
            menuActions.chooseAnother = () => {
                // The window returns focus to the control that had it, and the menu has just closed.
                menuButton.focus({ preventScroll: true });
                openPicker();
            };
            menuActions.remove = () => removeAssistant();
        }
        if (actions.update) {
            // The question opens a dialog that returns focus to the control that had it, and the menu has just closed.
            menuActions.update = () => {
                menuButton.focus({ preventScroll: true });
                void actions.update(card);
            };
        }
        // Reads as "Assistant Menu Reisen": the button's own name, then the card's title.
        menuButton.setAttribute('aria-labelledby', `${menuButton.id} ${titleId}`);
        menuButton.addEventListener('click', (event) => {
            if (pendingMenuTriggers.has(menuButton)) {
                return;
            }
            const keyboard = event.detail === 0;
            const lastMode = getLastChatMode();
            pendingMenuTriggers.add(menuButton);
            import('./menu.js')
                .then(({ openAssistantMenu }) => {
                    if (!menuButton.isConnected || (panel && !panel.isConnected)) {
                        return;
                    }
                    openAssistantMenu(menuButton, { lastMode, actions: menuActions, state: card.state, offers: card.offers }, { keyboard, bounds: panel });
                })
                .catch(error => console.error('Could not open the assistant menu.', error))
                .finally(() => pendingMenuTriggers.delete(menuButton));
        });
        footer.append(menuButton);
    }

    element.append(
        createCardAction({
            name: t`New Chat With ${card.name}`,
            title: t`New Chat With ${card.name}`,
            disabled,
            subtitleId,
            onActivate: () => void actions.newChat(card),
        }),
        createCardArt(card, getThumbnailUrl),
        createCardText({ name: card.name, titleId, subtitleId, subtitle: disabled ? t`Unavailable` : getAssistantSubtitle(card.id), connect: !disabled }),
    );
    if (footer.childElementCount > 0) {
        element.append(footer);
    }
    return element;
}

/** The third slot while it holds no character: a card without a footer that opens the picker. */
function createChooseCard(card, { openPicker }) {
    const titleId = `sb-home-${card.key}-title`;
    const subtitleId = `sb-home-${card.key}-sub`;
    const element = createElement('article', 'sbHomeCard sbHomeCard--choose');
    element.dataset.sbHomeKey = card.key;
    element.dataset.sbAssistantKind = card.kind;

    const icon = createElement('div', 'sbHomeChooseIcon');
    icon.setAttribute('aria-hidden', 'true');
    icon.append(createIcon('fa-solid fa-user-plus'));

    // Safari does not focus a button on click, and the window returns focus to the element that had it.
    const action = createCardAction({
        name: t`Choose Assistant`,
        subtitleId,
        onActivate: () => {
            action.focus({ preventScroll: true });
            openPicker();
        },
    });
    action.setAttribute('aria-haspopup', 'dialog');
    element.append(action, icon, createCardText({ name: t`Choose Assistant`, titleId, subtitleId, subtitle: getAssistantSubtitle(card.id) }));
    return element;
}

/**
 * Reisen and Tewi each link the Lexicon lorebook through their card, so the note about its size shows only while one of
 * them has a card in the library. The note is made again on every call, which keeps its words in the chosen language.
 */
function mountLexiconNote(grid, cards) {
    const old = grid.nextElementSibling;
    if (old?.matches('.sbHomeNote')) {
        old.remove();
    }
    if (cards.some(card => card.kind === 'bundled' && card.state === 'available')) {
        grid.after(createElement('p', 'sbHomeNote', t`Our assistants come bundled with a SillyBunny lexicon lorebook which provides important context for assistant troubleshooting and help. Be aware that this is quite an extensive lorebook, and may result in them having a larger than expected initial prompt size.`));
    }
}

/**
 * Fills the Assistants section: a grid with the cards of Reisen, Tewi and the third slot, which is a card to choose
 * from until the account has chosen a character. The cards are read again on every call, so a render of Home shows the
 * library as it is.
 * @param {HTMLElement} panel The `.welcomePanel` root.
 * @param {object} options
 * @param {() => (import('./assistant-cards.js').AssistantCard | import('./assistant-cards.js').ChooseCard)[]} options.getCards
 * @param {ReturnType<typeof import('./assistant-actions.js').createAssistantActions> & Partial<ReturnType<typeof import('./assistant-managed-actions.js').createManagedActions>>} options.actions
 *   `restore` and `update` are the actions of a card that offers them; without them the menu has no such items.
 * @param {(avatar: string) => string} options.getThumbnailUrl The URL of the thumbnail of a character's card.
 * @param {() => void} options.openPicker Opens the window that chooses the character of the third slot.
 * @param {() => unknown} options.removeAssistant Clears the choice, which returns the third slot to its card to choose from.
 */
export function mountAssistants(panel, { getCards, actions, getThumbnailUrl, openPicker, removeAssistant }) {
    const grid = panel.querySelector('[data-sb-home-list="assistants"]');
    if (!grid) {
        return;
    }

    const cards = getCards();
    grid.replaceChildren(...cards.map(card => (card.kind === 'choose'
        ? createChooseCard(card, { openPicker })
        : createAssistantCard(card, panel, { actions, getThumbnailUrl, openPicker, removeAssistant }))));
    mountLexiconNote(grid, cards);
}
