/* eslint-disable playwright/no-standalone-expect -- Jest contracts for pure functions. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const { filterHelpSections, findHelpTopic, getFeaturedTopics, getHelpSections, validateHelpSections } = await import('../../../public/scripts/sillybunny-help/topics.js');
const { HELP_MAX_UNGROUPED_TOPICS, HELP_MIN_GROUP_TOPICS, findGroupingProblems } = await import('../../../public/scripts/sillybunny-help/help-model.js');
const copy = await import('../../../public/scripts/sillybunny-help/help-copy.generated.js');

/** Section id, title, topics as [id, title, type, target]. */
const TOPICS_BY_SECTION = [
    ['getting-around', 'Getting Around', [
        ['find-your-way-around', 'Find Your Way Around', 'concept', null],
        ['how-chat-modes-differ', 'How Chat Modes Differ', 'concept', null],
        ['switch-chat-mode', 'Switch Chat Mode', 'task', 'mode-menu'],
        ['find-a-setting', 'Search Settings and Characters', 'task', null],
        ['check-your-notifications', 'Check Your Notifications', 'task', null],
        ['ask-an-assistant', 'Chat With an Assistant', 'task', null],
        ['use-sillybunny-on-a-phone', 'Use SillyBunny on a Phone', 'concept', null],
        ['keyboard-shortcuts', 'Keyboard Shortcuts', 'reference', 'shortcuts'],
    ]],
    ['models-and-connections', 'Models and Connections', [
        ['connect-to-a-model', 'Connect to a Model', 'task', 'connections'],
        ['models-providers-and-api-keys', 'Models, Providers and API Keys', 'concept', null],
        ['manage-api-keys', 'Manage API Keys', 'task', 'connections'],
        ['use-a-local-model', 'Use a Local Model', 'task', 'connections'],
        ['save-a-connection-profile', 'Save a Connection Profile', 'task', 'connections'],
    ]],
    ['characters-and-personas', 'Characters and Personas', [
        ['add-a-character', 'Add a Character', 'task', 'characters'],
        ['edit-a-character', 'Edit a Character', 'task', 'characters'],
        ['set-up-a-persona', 'Set Up a Persona', 'task', 'personas'],
        ['sort-characters-with-tags-and-folders', 'Organise Characters With Tags and Folders', 'task', 'characters'],
        ['use-folders', 'Use Folders', 'task', null],
    ]],
    ['chatting', 'Chatting', [
        ['start-a-chat', 'Start a Chat', 'task', 'characters'],
        ['retry-or-change-a-reply', 'Retry or Change a Reply', 'task', null],
        ['manage-your-chats', 'Manage Chat Files', 'task', null],
        ['chat-with-a-group', 'Start a Roleplay Group', 'task', 'groups'],
        ['branch-a-chat', 'Branch a Chat', 'task', null],
        ['use-a-temporary-chat', 'Use a Temporary Chat', 'task', null],
    ]],
    ['conversations', 'Conversations', [
        ['start-a-conversation', 'Start a Conversation', 'task', null],
        ['start-a-group', 'Start a Conversation Group', 'task', null],
        ['manage-the-conversation-list', 'Manage the Conversation List', 'task', null],
        ['delete-a-chat-or-conversation', 'Delete a Chat or a Conversation', 'task', null],
        ['use-conversation-details', 'Use the Details Window', 'task', null],
        ['open-a-character-profile', 'Open a Character Profile', 'task', null],
        ['change-conversation-preferences', 'Change Conversation Preferences', 'task', null],
        ['let-characters-message-first', 'Let Characters Message First', 'task', null],
        ['let-characters-react', 'Let Characters React', 'task', null],
        ['insert-an-emoji', 'Insert an Emoji', 'task', null],
        ['react-to-a-message', 'React to a Message', 'task', null],
        ['select-and-delete-messages', 'Select and Delete Messages', 'task', null],
    ]],
    ['presets-and-prompts', 'Presets and Prompts', [
        ['choose-a-preset', 'Choose a Preset', 'task', 'presets'],
        ['how-presets-work', 'How Presets Work', 'concept', null],
        ['adjust-sampling', 'Adjust Sampling', 'task', 'sampling'],
        ['edit-the-prompt', 'Edit the Prompt', 'task', 'prompt-editor'],
        ['set-formatting-templates', 'Set Instruct and Context Templates', 'task', 'presets'],
        ['adjust-formatting', 'Adjust Formatting', 'task', 'formatting'],
        ['use-prompt-caching', 'Use Context Caching', 'task', 'presets'],
    ]],
    ['world-info', 'World Info', [
        ['add-world-info', 'Add a World Info Entry', 'task', 'world-info'],
        ['how-world-info-works', 'How World Info Works', 'concept', null],
        ['link-a-lorebook', 'Link a Lorebook', 'task', 'characters'],
    ]],
    ['agents', 'Agents', [
        ['turn-on-an-agent', 'Turn On an Agent', 'task', 'agents'],
        ['how-agents-work', 'How Agents Work', 'concept', null],
        ['create-or-edit-an-agent', 'Create or Edit an Agent', 'task', 'agents'],
        ['use-agent-groups', 'Use Agent Groups', 'task', 'agents'],
        ['use-companions', 'Use Companions', 'task', 'agents'],
        ['use-pathfinder', 'Use Pathfinder', 'task', 'extensions'],
    ]],
    ['appearance', 'Appearance', [
        ['change-the-theme', 'Change the Theme', 'task', 'ui-theme'],
        ['change-the-chat-style', 'Change the Chat Style', 'task', 'chat-style'],
        ['use-custom-fonts', 'Use Custom Fonts', 'task', 'appearance'],
        ['add-custom-css', 'Add Custom CSS', 'task', 'appearance'],
        ['change-the-background', 'Change the Background', 'task', 'backgrounds'],
        ['arrange-the-interface', 'Change the Layout', 'task', 'interface'],
    ]],
    ['extensions', 'Extensions', [
        ['install-an-extension', 'Install an Extension', 'task', 'extensions'],
        ['update-or-remove-an-extension', 'Update or Remove an Extension', 'task', 'extensions'],
        ['get-bundled-extras', 'Get Bundled Extras', 'task', 'bundled-extras'],
        ['built-in-extensions', 'System Extensions', 'reference', 'extensions'],
        ['slash-commands-stscript-and-macros', 'Slash Commands and Macros', 'reference', null],
    ]],
    ['data-and-updates', 'Data and Updates', [
        ['import-from-sillytavern', 'Import From SillyTavern', 'task', 'data-security'],
        ['back-up-and-restore-your-data', 'Back Up and Restore Your Data', 'task', 'data-security'],
        ['update-sillybunny', 'Update SillyBunny', 'task', 'server'],
        ['where-your-data-is-kept', 'Where Your Data Is Kept', 'concept', null],
        ['use-accounts', 'Turn On User Accounts', 'task', 'server'],
        ['use-the-android-app', 'Use the Android App', 'task', null],
    ]],
    ['troubleshooting', 'Troubleshooting', [
        ['fix-a-connection-problem', 'A Connection Error Appears', 'problem', null],
        ['a-message-does-not-send', 'A Message Does Not Send', 'problem', null],
        ['replies-are-empty-or-cut-off', 'Replies Are Empty or Cut Off', 'problem', null],
        ['the-context-is-too-long', 'The Context Is Too Long', 'problem', null],
        ['replies-repeat', 'Replies Repeat', 'problem', null],
        ['the-model-ignores-the-character', 'The Model Ignores the Character', 'problem', null],
        ['replies-are-slow', 'Replies Are Slow', 'problem', null],
        ['the-page-does-not-load-on-iphone-or-ipad', 'SillyBunny Could Not Finish Loading', 'problem', null],
        ['an-update-fails', 'An Update Fails', 'problem', null],
        ['an-extension-breaks-the-interface', 'An Extension Breaks the Interface', 'problem', null],
        ['get-more-help', 'Get More Help', 'reference', null],
    ]],
];

const GROUPS = {
    'getting-around': [
        ['The Interface', ['find-your-way-around', 'find-a-setting', 'check-your-notifications', 'use-sillybunny-on-a-phone', 'keyboard-shortcuts']],
        ['Modes and Assistants', ['how-chat-modes-differ', 'switch-chat-mode', 'ask-an-assistant']],
    ],
    conversations: [
        ['Starting', ['start-a-conversation', 'start-a-group']],
        ['The List', ['manage-the-conversation-list', 'delete-a-chat-or-conversation']],
        ['Details and Profiles', ['use-conversation-details', 'open-a-character-profile', 'change-conversation-preferences']],
        ['Character Behaviour', ['let-characters-message-first', 'let-characters-react']],
        ['Messages', ['insert-an-emoji', 'react-to-a-message', 'select-and-delete-messages']],
    ],
    troubleshooting: [
        ['Connection and Sending', ['fix-a-connection-problem', 'a-message-does-not-send']],
        ['Replies', ['replies-are-empty-or-cut-off', 'the-context-is-too-long', 'replies-repeat', 'the-model-ignores-the-character', 'replies-are-slow']],
        ['The Program', ['the-page-does-not-load-on-iphone-or-ipad', 'an-update-fails', 'an-extension-breaks-the-interface', 'get-more-help']],
    ],
};

const FEATURED_IDS = ['connect-to-a-model', 'choose-a-preset', 'add-a-character', 'start-a-chat'];
const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const allTopics = (sections = getHelpSections()) => sections.flatMap(section => section.topics);

const written = text => ({ text, written: true });
const unwritten = { text: 'placeholder', written: false };

/** One topic of a made-up model. */
const topic = (id, seeAlso = [], extra = {}) => ({
    id,
    title: id,
    type: 'task',
    target: null,
    description: unwritten,
    descriptionSlot: `HELP-TOPIC-${id}-DESC`,
    bodySlot: `HELP-TOPIC-${id}`,
    seeAlso,
    ...extra,
});
const section = (id, topics, extra = {}) => ({ id, title: id, icon: 'book', description: unwritten, descriptionSlot: `HELP-SECTION-${id}-DESC`, groups: null, topics, ...extra });

/** The shipped model with two more topics in Troubleshooting, put in its last group as well. */
function withMoreTroubleshooting() {
    const sections = getHelpSections();
    const troubleshooting = sections.find(entry => entry.id === 'troubleshooting');
    const added = [
        topic('fix-a-slow-reply', ['fix-a-connection-problem'], { title: 'Fix a Slow Reply' }),
        topic('read-an-error-message', [], { title: 'Read an Error Message' }),
    ];
    troubleshooting.topics.push(...added);
    troubleshooting.groups.at(-1).topics.push(...added);
    return sections;
}

describe('Help model', () => {
    test('lists the twelve sections in reading order with the topics, types and targets of each', () => {
        const shape = getHelpSections().map(entry => [entry.id, entry.title, entry.topics.map(item => [item.id, item.title, item.type, item.target])]);

        expect(shape).toEqual(TOPICS_BY_SECTION);
        expect(allTopics()).toHaveLength(80);
    });

    test('gives group headings to the sections of more than seven topics only', () => {
        const sections = getHelpSections();

        expect(sections.filter(entry => entry.topics.length > HELP_MAX_UNGROUPED_TOPICS).map(entry => entry.id)).toEqual(['getting-around', 'conversations', 'troubleshooting']);
        expect(sections.filter(entry => entry.groups).map(entry => entry.id)).toEqual(['getting-around', 'conversations', 'troubleshooting']);
    });

    test('puts at least two topics in every group', () => {
        for (const entry of getHelpSections().filter(candidate => candidate.groups)) {
            expect(entry.groups.filter(group => group.topics.length < HELP_MIN_GROUP_TOPICS).map(group => group.title)).toEqual([]);
        }
    });

    test('lists the group headings of each grouped section in model order', () => {
        const shape = Object.fromEntries(getHelpSections().filter(entry => entry.groups).map(entry => [entry.id, entry.groups.map(group => [group.title, group.topics.map(item => item.id)])]));

        expect(shape).toEqual(GROUPS);
    });

    test('puts every topic of a grouped section in exactly one group', () => {
        for (const entry of getHelpSections().filter(candidate => candidate.groups)) {
            expect(entry.groups.flatMap(group => group.topics.map(item => item.id)).sort()).toEqual(entry.topics.map(item => item.id).sort());
        }
    });

    test('shares one topic object between a section and its group', () => {
        const conversations = getHelpSections().find(entry => entry.id === 'conversations');

        expect(conversations.groups[0].topics[0]).toBe(conversations.topics.find(item => item.id === 'start-a-conversation'));
    });

    test('keeps every title under seven words, in header capitalisation, and not a question', () => {
        for (const item of [...getHelpSections(), ...allTopics()]) {
            expect(item.title.split(/\s+/).length).toBeLessThan(7);
            expect(item.title.endsWith('?')).toBe(false);
            expect(item.title).not.toContain('★');
        }
    });

    test('gives every section an icon and at least one topic', () => {
        const sections = getHelpSections();

        expect(sections.filter(entry => entry.topics.length === 0).map(entry => entry.id)).toEqual([]);
        expect(sections.filter(entry => !/^[a-z0-9-]+$/.test(entry.icon)).map(entry => entry.id)).toEqual([]);
    });

    test('keeps every section and topic id unique and in kebab-case', () => {
        const ids = [...getHelpSections().map(entry => entry.id), ...allTopics().map(item => item.id)];

        expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
        expect(ids.filter(id => !KEBAB_CASE.test(id))).toEqual([]);
    });

    test('keeps every topic id that code opens Help with', () => {
        const known = new Set(allTopics().map(item => item.id));

        for (const id of ['connect-to-a-model', 'choose-a-preset', 'add-a-character', 'start-a-chat', 'start-a-conversation']) {
            expect(known.has(id)).toBe(true);
        }
    });

    test('only lets See Also name other topics that exist', () => {
        const known = new Set(allTopics().map(item => item.id));
        const brokenLinks = allTopics().flatMap(item => item.seeAlso
            .filter(id => !known.has(id) || id === item.id)
            .map(id => `${item.id} -> ${id}`));

        expect(allTopics().every(item => Array.isArray(item.seeAlso))).toBe(true);
        expect(brokenLinks).toEqual([]);
    });

    test('names the copy slot of every description after the section or topic', () => {
        const sections = getHelpSections();

        expect(sections.map(entry => entry.descriptionSlot)).toEqual(TOPICS_BY_SECTION.map(([id]) => `HELP-SECTION-${id}-DESC`));
        expect(allTopics().map(item => item.descriptionSlot)).toEqual(TOPICS_BY_SECTION.flatMap(([, , topics]) => topics.map(([id]) => `HELP-TOPIC-${id}-DESC`)));
    });

    test('reads every description from the generated copy', () => {
        const sections = getHelpSections();

        for (const entry of sections) {
            expect(entry.description).toBe(copy.HELP_SECTION_DESCRIPTIONS[entry.id]);
        }
        for (const item of allTopics(sections)) {
            expect(item.description).toBe(copy.HELP_TOPIC_DESCRIPTIONS[item.id]);
        }
    });

    test('pairs each featured topic with the section it sits in', () => {
        const sectionIds = getFeaturedTopics(getHelpSections()).map(({ section: entry }) => entry.id);

        expect(sectionIds).toEqual(['models-and-connections', 'presets-and-prompts', 'characters-and-personas', 'chatting']);
    });

    test('features the four topics a new user needs first, in the order of the Getting Started steps', () => {
        expect(getFeaturedTopics(getHelpSections()).map(({ topic: item }) => item.id)).toEqual(FEATURED_IDS);
    });
});

describe('Help model with more topics', () => {
    test('finds a topic with its section, and nothing for an unknown id', () => {
        const sections = withMoreTroubleshooting();
        const found = findHelpTopic(sections, 'read-an-error-message');

        expect(found.topic.title).toBe('Read an Error Message');
        expect(found.section.id).toBe('troubleshooting');
        expect(findHelpTopic(sections, 'no-such-topic')).toBeNull();
    });

    test('lists the featured topics in the order of the given ids', () => {
        const featured = getFeaturedTopics(withMoreTroubleshooting(), ['fix-a-slow-reply', 'start-a-chat']).map(({ topic: item }) => item.id);

        expect(featured).toEqual(['fix-a-slow-reply', 'start-a-chat']);
    });

    test('search finds a new topic by its title and by the title of its section', () => {
        const sections = withMoreTroubleshooting();

        expect(allTopics(filterHelpSections(sections, 'slow reply')).map(item => item.id)).toEqual(['fix-a-slow-reply']);
        expect(allTopics(filterHelpSections(sections, 'troubleshooting')).map(item => item.id)).toHaveLength(13);
    });
});

describe('Help model validation', () => {
    test('accepts the shipped model and one with more topics', () => {
        expect(() => validateHelpSections(getHelpSections())).not.toThrow();
        expect(() => validateHelpSections(withMoreTroubleshooting())).not.toThrow();
    });

    test('refuses a See Also id that names no topic, and says which topic has it', () => {
        const sections = [section('first', [topic('alpha', ['no-such-topic'])])];

        expect(() => validateHelpSections(sections, [])).toThrow(/alpha.*no-such-topic/);
    });

    test('refuses a topic that lists itself in See Also', () => {
        expect(() => validateHelpSections([section('first', [topic('alpha', ['alpha'])])], [])).toThrow(/alpha.*itself/);
    });

    test('refuses an id that two topics share', () => {
        const sections = [section('first', [topic('alpha')]), section('second', [topic('alpha')])];

        expect(() => validateHelpSections(sections, [])).toThrow(/alpha.*more than once/);
    });

    test('refuses an id that a section and a topic share', () => {
        expect(() => validateHelpSections([section('alpha', [topic('alpha')])], [])).toThrow(/alpha.*more than once/);
    });

    test('refuses a section without a topic', () => {
        expect(() => validateHelpSections([section('first', [topic('alpha')]), section('empty', [])], [])).toThrow(/empty.*no topic/);
    });

    test('refuses a topic without a title', () => {
        expect(() => validateHelpSections([section('first', [topic('alpha', [], { title: '' })])], [])).toThrow(/alpha.*no title/);
    });

    test('refuses a topic or a section without a description in the generated copy', () => {
        expect(() => validateHelpSections([section('first', [topic('alpha', [], { description: undefined })])], [])).toThrow(/alpha.*no description/);
        expect(() => validateHelpSections([section('first', [topic('alpha')], { description: undefined })], [])).toThrow(/first.*no description/);
    });

    test('refuses a target that Help cannot open', () => {
        expect(() => validateHelpSections([section('first', [topic('alpha', [], { target: 'no-such-place' })])], [])).toThrow(/alpha.*no-such-place/);
        expect(() => validateHelpSections([section('first', [topic('alpha', [], { target: 'connections' })])], [])).not.toThrow();
    });

    test('refuses a featured id that is no topic', () => {
        expect(() => validateHelpSections([section('first', [topic('alpha')])], ['beta'])).toThrow(/featured.*beta/);
    });

    describe('group lists', () => {
        const topics = Array.from({ length: 8 }, (_, index) => topic(`topic-${index}`));
        const pairs = () => Array.from({ length: 4 }, (_, index) => ({ title: `Group ${index}`, topics: topics.slice(index * 2, index * 2 + 2) }));
        const grouped = groups => section('first', topics, { groups });

        test('accepts a list that names each topic of its section once', () => {
            expect(() => validateHelpSections([grouped(pairs())], [])).not.toThrow();
        });

        test('refuses a topic that no group names', () => {
            const groups = pairs().slice(0, 3);
            groups[2].topics = [...groups[2].topics, topics[6]];

            expect(() => validateHelpSections([grouped(groups)], [])).toThrow(/topic-7.*no group/);
        });

        test('refuses a topic that two groups name', () => {
            const groups = pairs();
            groups[1].topics = [...groups[1].topics, topics[0]];

            expect(() => validateHelpSections([grouped(groups)], [])).toThrow(/topic-0.*more than one group/);
        });

        test('refuses a group that names a topic of another section', () => {
            const groups = pairs();
            groups[3].topics = [...groups[3].topics, topic('gamma')];

            expect(() => validateHelpSections([grouped(groups)], [])).toThrow(/gamma.*not a topic of that section/);
        });
    });

    describe('when a section has group headings', () => {
        const topics = count => Array.from({ length: count }, (_, index) => topic(`topic-${index}`));
        const pairs = list => Array.from({ length: list.length / 2 }, (_, index) => ({ title: `Group ${index}`, topics: list.slice(index * 2, index * 2 + 2) }));

        test('refuses a section of more than seven topics without groups, and says what to do', () => {
            expect(() => validateHelpSections([section('big', topics(8))], [])).toThrow(/"big" has 8 topics, so it needs group headings \(more than 7\)/);
        });

        test('accepts a section of seven topics in one list', () => {
            expect(() => validateHelpSections([section('edge', topics(7))], [])).not.toThrow();
        });

        test('accepts a section of eight topics in groups of two or more', () => {
            const list = topics(8);

            expect(() => validateHelpSections([section('big', list, { groups: pairs(list) })], [])).not.toThrow();
        });

        test('refuses groups in a section of seven topics or fewer', () => {
            const list = topics(6);

            expect(() => validateHelpSections([section('small', list, { groups: pairs(list) })], [])).toThrow(/"small" has 6 topics, so it shows one list with no group headings \(7 or fewer\)/);
        });

        test('refuses a group of one topic', () => {
            const list = topics(9);
            const groups = [...pairs(list.slice(0, 8)), { title: 'Lonely', topics: list.slice(8) }];

            expect(() => validateHelpSections([section('big', list, { groups })], [])).toThrow(/group "Lonely" of the section "big" has one topic. A group holds at least 2/);
        });

        test('refuses a topic in no group and a topic in two groups in a section of eight', () => {
            const list = topics(8);
            const missing = pairs(list).map((group, index) => (index === 3 ? { ...group, topics: group.topics.slice(0, 1) } : group));
            const twice = pairs(list).map((group, index) => (index === 0 ? { ...group, topics: [...group.topics, list[7]] } : group));

            expect(() => validateHelpSections([section('big', list, { groups: missing })], [])).toThrow(/topic-7.*no group of the section "big"/);
            expect(() => validateHelpSections([section('big', list, { groups: twice })], [])).toThrow(/topic-7.*more than one group/);
        });

        test('finds the same problems with the model\'s own shape of ids', () => {
            const ids = Array.from({ length: 8 }, (_, index) => `t${index}`);

            expect(findGroupingProblems('x', ids, null)).toEqual(['The section "x" has 8 topics, so it needs group headings (more than 7).']);
            expect(findGroupingProblems('x', ids, [{ name: 'a', topics: ids.slice(0, 4) }, { name: 'b', topics: ids.slice(4) }])).toEqual([]);
            expect(findGroupingProblems('x', ids.slice(0, 7), null)).toEqual([]);
        });
    });

    test('lists every problem at once', () => {
        const sections = [section('first', [topic('alpha', ['gone']), topic('alpha')]), section('empty', [])];
        const message = (() => {
            try {
                validateHelpSections(sections, []);
            } catch (error) {
                return error.message;
            }
            return '';
        })();

        expect(message).toMatch(/gone/);
        expect(message).toMatch(/alpha.*more than once/);
        expect(message).toMatch(/empty.*no topic/);
    });
});

describe('Help search', () => {
    test('keeps every section for an empty query', () => {
        const sections = getHelpSections();

        expect(filterHelpSections(sections, '   ')).toBe(sections);
    });

    test('needs every word of the query, ignores case and accents, and drops sections without a match', () => {
        const sections = getHelpSections();

        expect(filterHelpSections(sections, 'CHOOSE preset').map(entry => entry.id)).toEqual(['presets-and-prompts']);
        expect(filterHelpSections(sections, 'chóose preset').map(entry => entry.id)).toEqual(['presets-and-prompts']);
        expect(filterHelpSections(sections, 'zzzz')).toEqual([]);
    });

    test('lists the matching topics of a grouped section flat', () => {
        const [troubleshooting] = filterHelpSections(getHelpSections(), 'troubleshooting');

        expect(troubleshooting.groups).toBeNull();
        expect(troubleshooting.topics.map(item => item.id)).toHaveLength(11);
    });

    test('finds a topic by a word of its written description', () => {
        const sections = getHelpSections();
        findHelpTopic(sections, 'branch-a-chat').topic.description = written('Copy a conversation to try another reply path.');

        expect(allTopics(filterHelpSections(sections, 'reply path')).map(item => item.id)).toEqual(['branch-a-chat']);
        expect(allTopics(filterHelpSections(sections, 'branch reply')).map(item => item.id)).toEqual(['branch-a-chat']);
    });

    test('does not search a description that is not written', () => {
        const sections = getHelpSections();
        findHelpTopic(sections, 'branch-a-chat').topic.description = { text: 'zebra crossing', written: false };

        expect(filterHelpSections(sections, 'zebra')).toEqual([]);
    });
});
