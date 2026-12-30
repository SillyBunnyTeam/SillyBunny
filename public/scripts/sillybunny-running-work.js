/*
 * SillyBunny: running work that raises no message, such as a reply that is being written or a narration. Each source says under a key of
 * its own what runs now, and this module keeps one card for each key with the rest of the running work in the notification centre. A
 * source describes a state and not its changes, so a card cannot stay after its work, whatever ended it. The module loads with the first
 * of these that starts.
 */

import { characters, eventSource, event_types, isGenerating, name1, name2, stopGeneration, this_chid } from '../script.js';
import { t } from './i18n.js';
import { user_avatar } from './personas.js';
import { followChatCover, isChatCovered, showOpenChat } from './sillybunny-open-chat.js';
import { addWork } from './sillybunny-toast-motion.js';

/**
 * @typedef {object} Work
 * @property {string} title Who or what it is.
 * @property {import('./sillybunny-toast-form.js').MessageSource|null} [from]
 * @property {string} [text] What happens.
 * @property {{ id: string, name: string, icon?: string, run: () => void }[]} [controls] The icon stands in place of the name.
 * @property {number} [progress] How far it is, from 0 to 1, when that is known.
 * @property {boolean} [isMedia] It plays, so it has no progress to show.
 * @property {() => void} [onclick] What a press on it does.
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
        known = { card, ...addWork(card, work) };
        works.set(key, known);
    }
    known.update({ hasRing: Boolean(work.hasRing) });
}

/** A character that writes in Conversation mode. @param {string} key @param {{ avatar: string, name: string }|null} participant */
export function syncTyping(key, participant) {
    syncWork(`conversation:${key}`, participant && { title: participant.name, text: t`Writing a message`, from: { avatar: participant.avatar } });
}

/** A narration of the open chat, or null when none plays. @param {Work|null} work */
export function syncNarration(work) {
    syncWork('narration', work && { ...work, from: findPerson(work.title), isMedia: true, onclick: showOpenChat });
}

/** The person that a name of the open chat stands for. @returns {import('./sillybunny-toast-form.js').MessageSource|null} */
function findPerson(name) {
    if (name === name1) return { persona: user_avatar };
    const character = [characters[this_chid], ...characters].find(candidate => candidate?.name === name);
    return character ? { avatar: character.avatar } : null;
}

// The reply of the open Roleplay chat

/** The type of the generation that writes it, from its start to its end. @type {string|null} */
let replyType = null;

/** The composer has shown Stop for it. Before that, a command that was typed in the message box can run, and nothing is written. */
let hasBegun = false;

const hasStop = () => Boolean(document.querySelector('#send_form.sb-generating-controls'));

function syncReply() {
    if (replyType !== null) hasBegun ||= hasStop();
    // Between two members of a group the composer shows no Stop, and the round goes on.
    if (!hasBegun || !(hasStop() || isGenerating())) {
        syncWork('reply', null);
        return;
    }
    const isOwn = replyType === 'impersonate';
    syncWork('reply', {
        title: isOwn ? name1 : name2,
        text: isOwn ? t`Writing your message` : t`Writing a reply`,
        from: findPerson(isOwn ? name1 : name2),
        controls: [{ id: 'stop', name: t`Stop`, run: () => stopGeneration() }],
        onclick: showOpenChat,
        hasRing: isChatCovered(),
    });
}

/**
 * Keeps the card of the reply from now on. Agents and quiet prompts work before, during and after a reply, hold the chat as well and
 * change what the page shows of it, so only the events of the reply itself say that it is over.
 * @param {string|undefined} type The reply that is being written.
 */
export function followReplies(type) {
    const endReply = () => {
        replyType = null;
        hasBegun = false;
        syncReply();
    };
    // The end of one member's reply is not the end of the round.
    const endUnlessRoundGoesOn = () => (isGenerating() ? syncReply() : endReply());
    replyType = type ?? 'normal';
    eventSource.on(event_types.GENERATION_STARTED, (startedType, options, isDryRun) => {
        if (isDryRun) return;
        if (startedType === 'quiet' || options?.isAuxiliaryGeneration) return;
        replyType = startedType ?? 'normal';
        syncReply();
    });
    eventSource.on(event_types.GENERATION_ENDED, endUnlessRoundGoesOn);
    eventSource.on(event_types.GROUP_WRAPPER_FINISHED, endUnlessRoundGoesOn);
    eventSource.on(event_types.GENERATION_STOPPED, endReply);
    eventSource.on(event_types.CHAT_CHANGED, endReply);
    new MutationObserver(syncReply).observe(document.getElementById('send_form'), { attributes: true, attributeFilter: ['class'] });
    followChatCover(syncReply);
    // It can be over before this module has loaded.
    if (hasStop()) syncReply();
    else endUnlessRoundGoesOn();
}
