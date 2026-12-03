import { t } from '../i18n.js';
import { HELP_TOPIC_DESCRIPTIONS, HELP_SECTION_DESCRIPTIONS } from './help-copy.generated.js';
import { HELP_FEATURED_TOPICS, HELP_MODEL } from './help-model.js';
import { isHelpTarget } from './help-targets.js';

/**
 * A one-line description from the generated copy module. An unwritten one holds the placeholder text and is marked
 * on the page that shows it.
 * @typedef {{ text: string, written: boolean }} HelpDescription
 */

/**
 * @typedef {object} HelpTopic
 * @property {string} id Stable kebab-case id. Other modules and tests refer to a topic by it, so it never changes.
 * @property {string} title A task-oriented label.
 * @property {import('./help-model.js').HelpTopicType} type
 * @property {string | null} target The place the open-page button opens, or null for no button.
 * @property {HelpDescription} description
 * @property {string} descriptionSlot Names the copy of the one-line description.
 * @property {string} bodySlot Names the copy of the topic body.
 * @property {string} [template] Path of the topic body template under `scripts/templates/`. A topic without one shows the placeholder.
 * @property {string[]} seeAlso Ids of related topics, in display order.
 */

/**
 * @typedef {object} HelpGroup
 * @property {string} title
 * @property {HelpTopic[]} topics In reading order.
 */

/**
 * @typedef {object} HelpSection
 * @property {string} id Stable kebab-case id.
 * @property {string} title
 * @property {string} icon Font Awesome icon name without the fa- prefix.
 * @property {HelpDescription} description
 * @property {string} descriptionSlot Names the copy of the one-line description.
 * @property {HelpGroup[] | null} groups The group headings of the section page, or null for one untitled list. Every topic is in one group.
 * @property {HelpTopic[]} topics At least one, in reading order. Add a topic in `help-model.js` and give it a title here.
 */

const SECTION_TITLES = () => ({
    'getting-around': t`Getting Around`,
    'models-and-connections': t`Models and Connections`,
    'characters-and-personas': t`Characters and Personas`,
    'chatting': t`Chatting`,
    'conversations': t`Conversations`,
    'presets-and-prompts': t`Presets and Prompts`,
    'world-info': t`World Info`,
    'agents': t`Agents`,
    'appearance': t`Appearance`,
    'extensions': t`Extensions`,
    'data-and-updates': t`Data and Updates`,
    'troubleshooting': t`Troubleshooting`,
});

/** Keyed by the `key` of a group in `help-model.js`. */
const GROUP_TITLES = () => ({
    'starting': t`Starting`,
    'the-list': t`The List`,
    'details-and-profiles': t`Details and Profiles`,
    'character-behaviour': t`Character Behaviour`,
    'messages': t`Messages`,
    'connection-and-sending': t`Connection and Sending`,
    'replies': t`Replies`,
    'the-program': t`The Program`,
    'more-help': t`More Help`,
});

const TOPIC_TITLES = () => ({
    'find-your-way-around': t`Find Your Way Around`,
    'how-chat-modes-differ': t`How Chat Modes Differ`,
    'switch-chat-mode': t`Switch Chat Mode`,
    'find-a-setting': t`Search Settings and Characters`,
    'ask-an-assistant': t`Chat With an Assistant`,
    'use-sillybunny-on-a-phone': t`Use SillyBunny on a Phone`,
    'keyboard-shortcuts': t`Keyboard Shortcuts`,

    'connect-to-a-model': t`Connect to a Model`,
    'models-providers-and-api-keys': t`Models, Providers and API Keys`,
    'choose-a-model': t`Choose a Model`,
    'manage-api-keys': t`Manage API Keys`,
    'use-a-local-model': t`Use a Local Model`,
    'save-a-connection-profile': t`Save a Connection Profile`,

    'add-a-character': t`Add a Character`,
    'edit-a-character': t`Edit a Character`,
    'set-up-a-persona': t`Set Up a Persona`,
    'sort-characters-with-tags-and-folders': t`Organise Characters With Tags and Folders`,

    'start-a-chat': t`Start a Chat`,
    'retry-or-change-a-reply': t`Retry or Change a Reply`,
    'manage-your-chats': t`Manage Chat Files`,
    'chat-with-a-group': t`Start a Roleplay Group`,
    'branch-a-chat': t`Branch a Chat`,
    'use-a-temporary-chat': t`Use a Temporary Chat`,

    'start-a-conversation': t`Start a Conversation`,
    'start-a-group': t`Start a Conversation Group`,
    'manage-the-conversation-list': t`Manage the Conversation List`,
    'use-conversation-folders': t`Use Conversation Folders`,
    'delete-a-chat-or-conversation': t`Delete a Chat or a Conversation`,
    'use-conversation-details': t`Use the Details Window`,
    'open-a-character-profile': t`Open a Character Profile`,
    'change-conversation-preferences': t`Change Conversation Preferences`,
    'let-characters-message-first': t`Let Characters Message First`,
    'get-replies-after-closing-the-page': t`Replies While the Page Is Closed`,
    'let-characters-react': t`Let Characters React`,
    'insert-an-emoji': t`Insert an Emoji`,
    'react-to-a-message': t`React to a Message`,
    'select-and-delete-messages': t`Select and Delete Messages`,

    'choose-a-preset': t`Choose a Preset`,
    'how-presets-work': t`How Presets Work`,
    'adjust-sampling': t`Adjust Sampling`,
    'edit-the-prompt': t`Edit the Prompt`,
    'set-formatting-templates': t`Set Instruct and Context Templates`,
    'adjust-formatting': t`Adjust Formatting`,
    'use-prompt-caching': t`Use Prompt Caching`,

    'add-world-info': t`Add a World Info Entry`,
    'how-world-info-works': t`How World Info Works`,
    'link-a-lorebook': t`Link a Lorebook`,

    'turn-on-an-agent': t`Turn On an Agent`,
    'how-agents-work': t`How Agents Work`,
    'create-or-edit-an-agent': t`Create or Edit an Agent`,
    'use-agent-groups': t`Use Agent Groups`,
    'use-companions': t`Use Companions`,
    'use-pathfinder': t`Use Pathfinder`,

    'change-the-theme': t`Change the Theme`,
    'change-the-chat-style': t`Change the Chat Style`,
    'use-custom-fonts': t`Use Custom Fonts`,
    'add-custom-css': t`Add Custom CSS`,
    'change-the-background': t`Change the Background`,
    'arrange-the-interface': t`Change the Layout`,

    'install-an-extension': t`Install an Extension`,
    'update-or-remove-an-extension': t`Update or Remove an Extension`,
    'get-bundled-extras': t`Get Bundled Extras`,
    'built-in-extensions': t`System Extensions`,
    'slash-commands-stscript-and-macros': t`Slash Commands and Macros`,

    'import-from-sillytavern': t`Import From SillyTavern`,
    'back-up-and-restore-your-data': t`Back Up and Restore Your Data`,
    'update-sillybunny': t`Update SillyBunny`,
    'where-your-data-is-kept': t`Where Your Data Is Kept`,
    'use-accounts': t`Turn On User Accounts`,

    'fix-a-connection-problem': t`A Connection Error Appears`,
    'a-message-does-not-send': t`A Message Does Not Send`,
    'replies-are-empty-or-cut-off': t`Replies Are Empty or Cut Off`,
    'the-context-is-too-long': t`The Context Is Too Long`,
    'replies-repeat': t`Replies Repeat`,
    'the-model-ignores-the-character': t`The Model Ignores the Character`,
    'replies-are-slow': t`Replies Are Slow`,
    'the-page-does-not-load-on-iphone-or-ipad': t`SillyBunny Could Not Finish Loading`,
    'an-update-fails': t`An Update Fails`,
    'an-extension-breaks-the-interface': t`An Extension Breaks the Interface`,
    'get-more-help': t`Get More Help`,
});

/**
 * Built on each call, so the titles follow the language that is active when the window opens. The structure comes
 * from `HELP_MODEL`; this function adds the titles, which go through the translation function.
 * @returns {HelpSection[]}
 */
export function getHelpSections() {
    const sectionTitles = SECTION_TITLES();
    const groupTitles = GROUP_TITLES();
    const topicTitles = TOPIC_TITLES();
    return HELP_MODEL.map((entry) => {
        const topics = entry.topics.map(modelTopic => ({
            id: modelTopic.id,
            title: topicTitles[modelTopic.id],
            type: modelTopic.type,
            target: modelTopic.target,
            description: HELP_TOPIC_DESCRIPTIONS[modelTopic.id],
            descriptionSlot: `HELP-TOPIC-${modelTopic.id}-DESC`,
            bodySlot: `HELP-TOPIC-${modelTopic.id}`,
            template: `help/${modelTopic.id}`,
            seeAlso: modelTopic.seeAlso,
        }));
        const groups = entry.groups?.map(group => ({
            title: groupTitles[group.key],
            topics: group.topics.map(id => topics.find(candidate => candidate.id === id)).filter(Boolean),
        })) ?? null;
        return {
            id: entry.id,
            title: sectionTitles[entry.id],
            icon: entry.icon,
            description: HELP_SECTION_DESCRIPTIONS[entry.id],
            descriptionSlot: `HELP-SECTION-${entry.id}-DESC`,
            groups,
            topics,
        };
    });
}

function toSearchText(value) {
    return String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

/**
 * The text that a query is matched against: the titles, and the description once it is written. An unwritten
 * description is the placeholder, which a user did not write and must not find.
 * @param {HelpSection} section
 * @param {HelpTopic} topic
 * @returns {string}
 */
function getSearchableText(section, topic) {
    const description = topic.description?.written ? topic.description.text : '';
    return toSearchText(`${section.title} ${topic.title} ${description}`);
}

/**
 * Keeps the topics whose section title, topic title and written description together contain every word of the
 * query. Sections without a matching topic are dropped. An empty query keeps everything. A kept section has no
 * group list, because a result list is flat.
 * @param {HelpSection[]} sections
 * @param {string} query
 * @returns {HelpSection[]}
 */
export function filterHelpSections(sections, query) {
    const words = toSearchText(query).split(/\s+/).filter(Boolean);
    if (words.length === 0) {
        return sections;
    }
    return sections
        .map((entry) => {
            const topics = entry.topics.filter((candidate) => {
                const haystack = getSearchableText(entry, candidate);
                return words.every(word => haystack.includes(word));
            });
            return { ...entry, groups: null, topics };
        })
        .filter(entry => entry.topics.length > 0);
}

/**
 * @param {HelpSection[]} sections
 * @param {string} id A topic id.
 * @returns {{ section: HelpSection, topic: HelpTopic } | null}
 */
export function findHelpTopic(sections, id) {
    for (const entry of sections) {
        const found = entry.topics.find(candidate => candidate.id === id);
        if (found) {
            return { section: entry, topic: found };
        }
    }
    return null;
}

/**
 * @param {HelpSection[]} sections
 * @param {readonly string[]} [featuredIds]
 * @returns {{ section: HelpSection, topic: HelpTopic }[]} The topics for the front page, in the order of the ids.
 */
export function getFeaturedTopics(sections, featuredIds = HELP_FEATURED_TOPICS) {
    return featuredIds
        .map(id => findHelpTopic(sections, id))
        .filter(Boolean);
}

/**
 * The problems of a group list: a topic that no group names or that more than one names, a name that is not a topic
 * of the section.
 * @param {HelpSection} entry
 * @returns {string[]}
 */
function findGroupProblems(entry) {
    if (!entry.groups) {
        return [];
    }
    const sectionIds = new Set(entry.topics.map(candidate => candidate.id));
    const counts = new Map();
    for (const group of entry.groups) {
        for (const candidate of group.topics) {
            counts.set(candidate.id, (counts.get(candidate.id) ?? 0) + 1);
        }
    }
    return [
        ...entry.topics.filter(candidate => !counts.has(candidate.id)).map(candidate => `The topic "${candidate.id}" is in no group of the section "${entry.id}".`),
        ...[...counts].filter(([, count]) => count > 1).map(([id]) => `The topic "${id}" is in more than one group of the section "${entry.id}".`),
        ...[...counts.keys()].filter(id => !sectionIds.has(id)).map(id => `A group of the section "${entry.id}" names "${id}", which is not a topic of that section.`),
    ];
}

/**
 * Throws when the model would break a page: an id that two entries share, a section without a topic, a topic without
 * a title, a See Also id that names no other topic, a group list that does not name each topic of its section once,
 * a target that is no place Help can open, or a featured id that is no topic. A window refuses such a model, because
 * a page would otherwise drop the link or open the wrong entry without a word.
 * @param {HelpSection[]} sections
 * @param {readonly string[]} [featuredIds]
 */
export function validateHelpSections(sections, featuredIds = HELP_FEATURED_TOPICS) {
    const ids = [...sections.map(entry => entry.id), ...sections.flatMap(entry => entry.topics.map(candidate => candidate.id))];
    const topicIds = new Set(sections.flatMap(entry => entry.topics.map(candidate => candidate.id)));
    const problems = [
        ...[...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))].map(id => `The id "${id}" is used more than once.`),
        ...sections.filter(entry => entry.topics.length === 0).map(entry => `The section "${entry.id}" has no topic.`),
        ...sections.flatMap(entry => entry.topics.filter(candidate => !candidate.title).map(candidate => `The topic "${candidate.id}" has no title.`)),
        ...sections.filter(entry => !entry.description).map(entry => `The section "${entry.id}" has no description in the generated copy. Run npm run help:sync.`),
        ...sections.flatMap(entry => entry.topics.filter(candidate => !candidate.description).map(candidate => `The topic "${candidate.id}" has no description in the generated copy. Run npm run help:sync.`)),
        ...sections.flatMap(entry => entry.topics.flatMap(candidate => candidate.seeAlso.flatMap((id) => {
            if (id === candidate.id) {
                return [`The topic "${candidate.id}" lists itself in See Also.`];
            }
            return topicIds.has(id) ? [] : [`The topic "${candidate.id}" lists "${id}" in See Also, which is not a topic.`];
        }))),
        ...sections.flatMap(entry => entry.topics
            .filter(candidate => candidate.target && !isHelpTarget(candidate.target))
            .map(candidate => `The topic "${candidate.id}" has the target "${candidate.target}", which Help cannot open.`)),
        ...sections.flatMap(findGroupProblems),
        ...featuredIds.filter(id => !topicIds.has(id)).map(id => `The featured id "${id}" is not a topic.`),
    ];
    if (problems.length > 0) {
        throw new Error(`The Help model is not valid:\n${problems.join('\n')}`);
    }
}
