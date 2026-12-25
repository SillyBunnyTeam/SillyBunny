import { t } from '../i18n.js';

/**
 * What each Bundled Extras item does, in one line. Each description is read when a row is made and not when this
 * file loads, so it follows the language that the account has chosen.
 * @type {Readonly<Record<string, () => string>>}
 */
const DESCRIPTIONS = Object.freeze({
    'alternate-descriptions': () => t`Keep several versions of a character's description, personality and other fields, and switch between them.`,
    'deep-swipe': () => t`Swipe for a new version of any message in the chat, not just the last one`,
    'dialogue-colors': () => t`Gives each character's dialogue its own colour, saved per chat, per card or everywhere`,
    'macro-enhanced': () => t`Adds utility, logic and lorebook macros, macros of your own, and a workbench to test them.`,
    'time-machine': () => t`Keeps earlier versions of your character cards, lorebooks and presets, so you can compare and restore them.`,
    'summary-sharder': () => t`Summarises long chats into Memory Shards before they fall out of context, so nothing important is forgotten`,
    'group-chat-overhaul': () => t`A Group Dynamics panel plus Group Greetings, Group Utilities and Group SendAs. Turn off standalone copies first.`,
    'lalib': () => t`A library of extra slash commands for STScript, with lists, loops, text tools and more`,
    'geechan-universal-roleplay': () => t`A modular Chat Completion preset for roleplay and story writing, with the model as game master.`,
    'tld-card-conversion': () => t`A Chat Completion preset that turns source material into character cards, step by step`,
});

/**
 * @param {string} id The id of an item of `BUNDLED_EXTRAS`.
 * @returns {string} What the item does.
 */
export function getBundledExtraDescription(id) {
    const getDescription = DESCRIPTIONS[id];
    if (!getDescription) {
        throw new Error(`No description for the Bundled Extras item: ${id}`);
    }
    return getDescription();
}
