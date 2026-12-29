/*
 * SillyBunny: running work that raises no message, such as a reply that is being written or a narration. Each source says under a key of
 * its own what runs now, and this module keeps one card for each key with the rest of the running work in the notification centre. A
 * source describes a state and not its changes, so a card cannot stay after its work, whatever ended it. The module loads with the first
 * of these that starts.
 */

import { characters, eventSource, event_types, name1, name2, stopGeneration, this_chid } from '../script.js';
import { t } from './i18n.js';
import { user_avatar } from './personas.js';
import { addWork } from './sillybunny-toast-motion.js';

/**
 * @typedef {object} Work
 * @property {string} title Who or what it is.
 * @property {import('./sillybunny-toast-form.js').MessageSource|null} [from]
 * @property {string} [text] What happens.
 * @property {{ id: string, name: string, icon?: string, run: () => void }[]} [controls] The icon stands in place of the name.
 * @property {number} [progress] How far it is, from 0 to 1, when that is known.
 * @property {boolean} [hasRing] The user started it, and nothing in view shows that it runs, so the title of the top bar does.
 */

/** @type {Map<string, { card: HTMLElement, update: (state: { hasRing: boolean }) => void, end: () => void }>} */
const works = new Map();

function createCard() {
    const card = document.createElement('div');
    card.className = 'toast toast-info';
    const [title, message, text, actions] = ['toast-title', 'toast-message', 'sb-work-text', 'sb-toast-actions'].map((name) => {
        const part = document.createElement('div');
        part.className = name;
        return part;
    });
    message.append(text, actions);
    card.append(title, message);
    return card;
}

/** Writes only what differs, because the focus can be on a control, and a change of the text would draw the list again. */
function fill(card, { title, text = '', controls = [], progress }) {
    if (progress === undefined) delete card.dataset.sbProgress;
    else card.dataset.sbProgress = String(progress);
    for (const [name, value] of [['toast-title', title], ['sb-work-text', text]]) {
        const part = card.querySelector(`.${name}`);
        if (part.textContent !== value) part.textContent = value;
    }
    const row = card.querySelector('.sb-toast-actions');
    const buttons = new Map([...row.children].map(button => [button.dataset.sbControl, button]));
    for (const { id, name, icon, run } of controls) {
        let button = buttons.get(id);
        buttons.delete(id);
        if (!button) {
            button = document.createElement('button');
            button.type = 'button';
            button.dataset.sbControl = id;
            row.append(button);
        }
        if (button.dataset.sbName !== name) {
            button.dataset.sbName = name;
            if (icon) {
                button.title = name;
                button.setAttribute('aria-label', name);
                button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
            } else {
                button.textContent = name;
            }
        }
        button.onclick = run;
    }
    buttons.forEach(button => button.remove());
}

/**
 * Says what runs under a key now, as often as it may have changed.
 * @param {string} key
 * @param {Work|null} work Null when nothing runs.
 */
export function syncWork(key, work) {
    let known = works.get(key);
    if (!work) {
        works.delete(key);
        known?.end();
        return;
    }
    const card = known?.card ?? createCard();
    fill(card, work);
    if (!known) {
        known = { card, ...addWork(card, work.from ?? null) };
        works.set(key, known);
    }
    known.update({ hasRing: Boolean(work.hasRing) });
}

/** A character that writes in Conversation mode. @param {string} key @param {{ avatar: string, name: string }|null} participant */
export function syncTyping(key, participant) {
    syncWork(`conversation:${key}`, participant && { title: participant.name, text: t`Writing a message`, from: { avatar: participant.avatar } });
}

/** The person that a name of the open chat stands for. @returns {import('./sillybunny-toast-form.js').MessageSource|null} */
export function findPerson(name) {
    if (name === name1) return { persona: user_avatar };
    const character = [characters[this_chid], ...characters].find(candidate => candidate?.name === name);
    return character ? { avatar: character.avatar } : null;
}

// The reply of the open Roleplay chat

/** The type of the generation that writes it, from its start to its end. @type {string|null} */
let replyType = null;

/** A page of the shell, Conversation mode or the open character drawer lies over the chat. */
function isChatCovered() {
    return document.documentElement.dataset.sbSettingsOpen === 'true'
        || document.getElementById('sheld')?.dataset.sbConversationMode === 'on'
        || Boolean(document.querySelector('#right-nav-panel.openDrawer'));
}

function syncReply() {
    // The app marks the page for as long as a generation holds the chat, whatever ends it.
    if (replyType === null || document.body.dataset.generating !== 'true') {
        syncWork('reply', null);
        return;
    }
    const isOwn = replyType === 'impersonate';
    syncWork('reply', {
        title: isOwn ? name1 : name2,
        text: isOwn ? t`Writing your message` : t`Writing a reply`,
        from: findPerson(isOwn ? name1 : name2),
        controls: [{ id: 'stop', name: t`Stop`, run: () => stopGeneration() }],
        hasRing: isChatCovered(),
    });
}

/** Keeps the card of the reply from now on. @param {string|undefined} type The reply that is being written. */
export function followReplies(type) {
    replyType = type ?? 'normal';
    eventSource.on(event_types.GENERATION_STARTED, (startedType, options, isDryRun) => {
        if (isDryRun) return;
        // A quiet prompt and the job of an agent hold the chat too, and write nothing into it.
        replyType = startedType === 'quiet' || options?.isAuxiliaryGeneration ? null : startedType ?? 'normal';
        syncReply();
    });
    const observer = new MutationObserver((changes) => {
        if (changes.some(({ target }) => target === document.body) && document.body.dataset.generating !== 'true') replyType = null;
        syncReply();
    });
    for (const [node, attribute] of [
        [document.body, 'data-generating'],
        [document.documentElement, 'data-sb-settings-open'],
        [document.getElementById('sheld'), 'data-sb-conversation-mode'],
        [document.getElementById('right-nav-panel'), 'class'],
    ]) {
        if (node instanceof HTMLElement) observer.observe(node, { attributes: true, attributeFilter: [String(attribute)] });
    }
    syncReply();
}
