/* eslint-disable playwright/no-standalone-expect -- Jest contracts for a data file. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { readFileSync } from 'node:fs';

import { describe, expect, jest, test } from '@jest/globals';

import { read as readCardMetadata } from '../../../src/character-card-parser.js';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const { getHelpSections } = await import('../../../public/scripts/sillybunny-help/topics.js');
const { getHomeAssistants } = await import('../../../public/scripts/sillybunny-home/assistant-registry.js');

const LEXICON_URL = new URL('../../../default/content/SillyBunny Lexicon.json', import.meta.url);
const raw = readFileSync(LEXICON_URL, 'utf8');
const entries = Object.values(JSON.parse(raw).entries);

/** The inventory ids of the lexicon: A0 is the overview, and the last one is A101. */
const INVENTORY_SIZE = 102;
/** `world_info_position` before and after the character definitions, the only places that Conversation reads. */
const ALLOWED_POSITIONS = [0, 1];
const REMOVED_NAMES = [
    'Pura', 'Bunny Guide', 'Nahida', 'Launchpad', 'Platberlitz', 'Mobile Quick Actions', 'Paper Texture',
    // Archived SillyBunnyTeam extensions and theme extensions.
    'Bot Searcher', 'CSS Snippets', 'Prompt Tags', 'Prompting Lab', 'Regex Agent Themes', 'World Info Lab', 'Moonlit Echoes', 'Terminal UI',
    // Names that Conversation mode had before its conversations and chats were reworked.
    'Pals', 'New DM', 'Group DM', 'Pick a DM', 'Delete Conversation History', 'Quick-Edit DM Actions', 'Max Reply Tokens',
    'Allow Characters to Talk to Each Other', 'Character Chat Cooldown', 'New Branch', 'Rename Branch', 'Delete Branch',
    // The window that deleted chats older than an age, which Chat History's selection mode took over.
    'Mass Delete Chats',
    // The preset menu item that opened a picker of presets to delete, which the Manage window of each preset drop-down took over.
    'Delete in Bulk',
    // The connection profile drop-down's picker of profiles to delete, which the Manage window of the drop-down took over.
    'Delete All',
];
/**
 * Words that appear in almost every question about the app. A key that is one of them, or its plural, would put its
 * entry into most prompts.
 */
const COMMON_WORD_KEYS = [
    'home', 'help', 'chat', 'model', 'preset', 'conversation', 'dm', 'assistant', 'reisen', 'tewi', 'character',
    'persona', 'prompt', 'api', 'token', 'search', 'mode', 'extension', 'theme',
];

const label = entry => entry.comment;

/** What a card opens a chat with: the main greeting and the alternate ones, which every scan of a new chat reads. */
const greetingsOf = (assistant) => {
    const { data } = JSON.parse(readCardMetadata(readFileSync(new URL(`../../../default/content/${assistant.fileName}.png`, import.meta.url))));
    return [data.first_mes, ...(data.alternate_greetings ?? [])].map(text => String(text).toLowerCase());
};
/** Matches as World Info does under the shipped settings: whole words, any case, and a phrase as a plain substring. */
const keyMatches = (key, text) => {
    const phrase = key.trim().toLowerCase();
    return phrase.includes(' ') ? text.includes(phrase) : new RegExp(`(?<!\\w)${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`).test(text);
};

/**
 * An assistant's name may be a key of its own only on an entry that leaves her own card out, because her name is in
 * every prompt of her own chats.
 */
const excludesCharacter = (entry, fileName) => Array.isArray(entry.characterFilter)
    && entry.characterFilter.some(item => item.type === 'character' && item.name === fileName && item.state === 'excluded');
const isOwnAssistantName = (entry, word) => getHomeAssistants().some(assistant => assistant.name.toLowerCase() === word
    && excludesCharacter(entry, assistant.fileName));
const topicsOf = entry => entry.extensions?.sb_topic ?? [];
const helpTopicIds = () => getHelpSections().flatMap(section => section.topics.map(topic => topic.id));

describe('the SillyBunny Lexicon', () => {
    test(`has an entry for every inventory id from A0 to A${INVENTORY_SIZE - 1}, once each, numbered by its uid`, () => {
        const inventoryIds = entries.map(entry => /^A(\d+)(?: |$)/.exec(entry.comment)?.[1]);

        expect(entries).toHaveLength(INVENTORY_SIZE);
        expect(inventoryIds.slice().sort((a, b) => a - b)).toEqual(Array.from({ length: INVENTORY_SIZE }, (_, id) => String(id)));
        expect(entries.map(entry => String(entry.uid))).toEqual(inventoryIds);
    });

    test('has an entry for every Help topic', () => {
        const covered = new Set(entries.flatMap(topicsOf));
        const topicIds = helpTopicIds();

        expect(topicIds.length).toBeGreaterThan(0);
        expect(topicIds.filter(id => !covered.has(id))).toEqual([]);
    });

    test('names only Help topics that exist, so a renamed topic is not left behind in an entry', () => {
        const topicIds = new Set(helpTopicIds());

        expect(entries.flatMap(topicsOf).filter(id => !topicIds.has(id))).toEqual([]);
    });

    test.each(REMOVED_NAMES)('does not mention %s, which is no longer part of SillyBunny', (name) => {
        const pattern = new RegExp(`\\b${name}\\b`, 'i');

        expect(entries.filter(entry => pattern.test(JSON.stringify(entry))).map(label)).toEqual([]);
    });

    test('has exactly one constant entry, the overview', () => {
        expect(entries.filter(entry => entry.constant).map(label)).toEqual([entries[0].comment]);
        expect(entries[0].comment).toMatch(/^A0 /);
    });

    test('gives every other entry keys to be triggered by', () => {
        expect(entries.filter(entry => !entry.constant && entry.key.length === 0).map(label)).toEqual([]);
    });

    test('puts every entry before or after the character definitions, the places that Conversation reads', () => {
        expect(entries.filter(entry => !ALLOWED_POSITIONS.includes(entry.position)).map(label)).toEqual([]);
    });

    test.each(['sticky', 'cooldown', 'delay'])('sets %s to 0 on every entry, because Conversation does not keep timed effects between replies', (timer) => {
        expect(entries.filter(entry => (entry[timer] ?? 0) !== 0).map(label)).toEqual([]);
    });

    test('has no macro, because one resolves against the character open in Roleplay when Conversation scans', () => {
        expect(raw).not.toContain('{{');
    });

    test('has no key that is a common word of its own, because that entry would join most prompts', () => {
        const bare = entries.flatMap(entry => entry.key.map(key => [entry, key]))
            .filter(([entry, key]) => {
                const word = key.trim().toLowerCase();
                return !isOwnAssistantName(entry, word) && (COMMON_WORD_KEYS.includes(word) || COMMON_WORD_KEYS.includes(word.replace(/s$/, '')));
            })
            .map(([entry, key]) => [label(entry), key]);

        expect(bare).toEqual([]);
    });

    test('stops recursion on every entry, so no entry wakes another and the text of the overview wakes nothing', () => {
        expect(entries.filter(entry => entry.preventRecursion !== true).map(label)).toEqual([]);
    });

    test('has no key that the greeting of an assistant contains, so a new chat starts with the overview and nothing else', () => {
        const woken = getHomeAssistants().flatMap(assistant => entries
            .filter(entry => !entry.constant && !excludesCharacter(entry, assistant.fileName))
            .flatMap(entry => entry.key
                .filter(key => greetingsOf(assistant).some(greeting => keyMatches(key, greeting)))
                .map(key => `${assistant.name} greeting wakes ${label(entry)} by "${key}"`)));

        expect(woken).toEqual([]);
    });

    test('keys the entry about each assistant on phrases that name her, never on her bare name, and leaves her own card out, so the other assistant learns about her when asked, her name in the greeting wakes nothing, and her own chats do not carry it on every reply', () => {
        for (const assistant of getHomeAssistants()) {
            const name = assistant.name.toLowerCase();
            const about = entries.filter(entry => entry.key.includes(`is ${name}`));

            expect([assistant.name, entries.filter(entry => entry.key.includes(name)).map(label)]).toEqual([assistant.name, []]);

            expect([assistant.name, about.map(label)]).toEqual([assistant.name, [expect.stringMatching(new RegExp(`^A\\d+ ${assistant.name} `))]]);
            expect([assistant.name, about[0].characterFilter]).toEqual([assistant.name, [{ type: 'character', name: assistant.fileName, state: 'excluded' }]]);
        }
    });
});
