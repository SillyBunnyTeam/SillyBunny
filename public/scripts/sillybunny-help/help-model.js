/**
 * The structure of Help: sections, their group headings and their topics, with no titles. `topics.js` adds the
 * titles, which go through the translation function. This module imports nothing, so `scripts/help-sync.js` can read
 * it in Node.js to check and build the topic bodies from `docs/help/`.
 */

/** @typedef {'task' | 'concept' | 'problem' | 'reference'} HelpTopicType */

/**
 * @typedef {object} HelpModelTopic
 * @property {string} id Stable kebab-case id. Code and tests open a topic by it, and it names `docs/help/<id>.md`, so it never changes.
 * @property {HelpTopicType} type Decides the fixed headings of the topic's source file.
 * @property {string[]} seeAlso Ids of related topics, in display order.
 * @property {string | null} target The place the topic's open-page button opens, or null for no button.
 */

/**
 * @typedef {object} HelpModelGroup
 * @property {string} key Names the group's title in `topics.js`.
 * @property {string[]} topics Topic ids, in reading order.
 */

/**
 * @typedef {object} HelpModelSection
 * @property {string} id Stable kebab-case id.
 * @property {string} icon Font Awesome icon name without the fa- prefix.
 * @property {HelpModelGroup[] | null} groups Group headings of the section page, or null for one untitled list. A section has them when it has more than `HELP_MAX_UNGROUPED_TOPICS` topics.
 * @property {HelpModelTopic[]} topics In reading order. With groups, every topic is in exactly one group.
 */

export const HELP_TOPIC_TYPES = Object.freeze(['task', 'concept', 'problem', 'reference']);

/** A section with more topics than this shows group headings. A section with this many or fewer shows one list. */
export const HELP_MAX_UNGROUPED_TOPICS = 7;

/** The fewest topics a group holds. */
export const HELP_MIN_GROUP_TOPICS = 2;

/**
 * The one rule for when a section has group headings. `topics.js` (the window) and `scripts/help-sync.js` (`help:check`)
 * both call it, so the model, the check and the window cannot disagree. It reads no model itself, because each caller
 * holds the section in its own shape.
 * @param {string} sectionId
 * @param {string[]} topicIds The ids of the topics of the section.
 * @param {{ name: string, topics: string[] }[] | null} groups The groups of the section, with each group's name and topic ids, or null for one untitled list.
 * @returns {string[]} The problems of the grouping of this section, each a sentence that says what to do. Empty when the grouping is valid.
 */
export function findGroupingProblems(sectionId, topicIds, groups) {
    if (!groups) {
        return topicIds.length > HELP_MAX_UNGROUPED_TOPICS
            ? [`The section "${sectionId}" has ${topicIds.length} topics, so it needs group headings (more than ${HELP_MAX_UNGROUPED_TOPICS}).`]
            : [];
    }
    const problems = [];
    if (topicIds.length <= HELP_MAX_UNGROUPED_TOPICS) {
        problems.push(`The section "${sectionId}" has ${topicIds.length} topics, so it shows one list with no group headings (${HELP_MAX_UNGROUPED_TOPICS} or fewer). Remove its groups.`);
    }
    const counts = new Map();
    for (const group of groups) {
        if (group.topics.length < HELP_MIN_GROUP_TOPICS) {
            const size = group.topics.length === 1 ? 'one topic' : `${group.topics.length} topics`;
            problems.push(`The group "${group.name}" of the section "${sectionId}" has ${size}. A group holds at least ${HELP_MIN_GROUP_TOPICS}.`);
        }
        for (const id of group.topics) {
            counts.set(id, (counts.get(id) ?? 0) + 1);
        }
    }
    const inSection = new Set(topicIds);
    return [
        ...problems,
        ...topicIds.filter(id => !counts.has(id)).map(id => `The topic "${id}" is in no group of the section "${sectionId}".`),
        ...[...counts].filter(([, count]) => count > 1).map(([id]) => `The topic "${id}" is in more than one group of the section "${sectionId}".`),
        ...[...counts.keys()].filter(id => !inSection.has(id)).map(id => `A group of the section "${sectionId}" names "${id}", which is not a topic of that section.`),
    ];
}

/** The front page's Featured Topics, in the order of the Getting Started steps, which open the same topics. */
export const HELP_FEATURED_TOPICS = Object.freeze(['connect-to-a-model', 'choose-a-preset', 'add-a-character', 'start-a-chat']);

/**
 * @param {string} id
 * @param {HelpTopicType} type
 * @param {string[]} seeAlso
 * @param {{ target?: string | null }} [options]
 * @returns {HelpModelTopic}
 */
const topic = (id, type, seeAlso, { target = null } = {}) => ({ id, type, seeAlso, target });

/** @type {HelpModelSection[]} */
export const HELP_MODEL = [
    {
        id: 'getting-around',
        icon: 'compass',
        groups: [
            { key: 'the-interface', topics: ['find-your-way-around', 'find-a-setting', 'check-your-notifications', 'use-sillybunny-on-a-phone', 'keyboard-shortcuts'] },
            { key: 'modes-and-assistants', topics: ['how-chat-modes-differ', 'switch-chat-mode', 'ask-an-assistant'] },
        ],
        topics: [
            topic('find-your-way-around', 'concept', ['switch-chat-mode', 'find-a-setting']),
            topic('how-chat-modes-differ', 'concept', ['switch-chat-mode', 'start-a-conversation', 'start-a-chat']),
            topic('switch-chat-mode', 'task', ['start-a-chat', 'start-a-conversation'], { target: 'mode-menu' }),
            topic('find-a-setting', 'task', ['find-your-way-around']),
            topic('check-your-notifications', 'task', ['find-your-way-around', 'arrange-the-interface', 'change-conversation-preferences']),
            topic('ask-an-assistant', 'task', ['use-a-temporary-chat', 'start-a-chat', 'get-more-help']),
            topic('use-sillybunny-on-a-phone', 'concept', ['find-your-way-around', 'the-page-does-not-load-on-iphone-or-ipad', 'arrange-the-interface']),
            topic('keyboard-shortcuts', 'reference', ['find-a-setting', 'find-your-way-around'], { target: 'shortcuts' }),
        ],
    },
    {
        id: 'models-and-connections',
        icon: 'plug',
        groups: null,
        topics: [
            topic('connect-to-a-model', 'task', ['choose-a-preset', 'fix-a-connection-problem'], { target: 'connections' }),
            topic('models-providers-and-api-keys', 'concept', ['connect-to-a-model', 'manage-api-keys', 'use-a-local-model']),
            topic('manage-api-keys', 'task', ['models-providers-and-api-keys', 'where-your-data-is-kept'], { target: 'connections' }),
            topic('use-a-local-model', 'task', ['connect-to-a-model', 'models-providers-and-api-keys'], { target: 'connections' }),
            topic('save-a-connection-profile', 'task', ['connect-to-a-model', 'choose-a-preset'], { target: 'connections' }),
        ],
    },
    {
        id: 'characters-and-personas',
        icon: 'masks-theater',
        groups: null,
        topics: [
            topic('add-a-character', 'task', ['start-a-chat', 'import-from-sillytavern'], { target: 'characters' }),
            topic('edit-a-character', 'task', ['add-a-character', 'link-a-lorebook'], { target: 'characters' }),
            topic('set-up-a-persona', 'task', ['add-a-character', 'start-a-chat'], { target: 'personas' }),
            topic('sort-characters-with-tags-and-folders', 'task', ['add-a-character', 'edit-a-character', 'use-folders'], { target: 'characters' }),
            topic('use-folders', 'task', ['sort-characters-with-tags-and-folders', 'manage-the-conversation-list', 'change-the-background']),
        ],
    },
    {
        id: 'chatting',
        icon: 'comments',
        groups: null,
        topics: [
            topic('start-a-chat', 'task', ['add-a-character', 'switch-chat-mode'], { target: 'characters' }),
            topic('retry-or-change-a-reply', 'task', ['replies-repeat', 'branch-a-chat', 'adjust-sampling']),
            topic('manage-your-chats', 'task', ['branch-a-chat', 'back-up-and-restore-your-data']),
            topic('chat-with-a-group', 'task', ['start-a-group', 'start-a-chat'], { target: 'groups' }),
            topic('branch-a-chat', 'task', ['manage-your-chats', 'retry-or-change-a-reply']),
            topic('use-a-temporary-chat', 'task', ['ask-an-assistant', 'manage-your-chats']),
        ],
    },
    {
        id: 'conversations',
        icon: 'message',
        groups: [
            { key: 'starting', topics: ['start-a-conversation', 'start-a-group'] },
            { key: 'the-list', topics: ['manage-the-conversation-list', 'delete-a-chat-or-conversation'] },
            { key: 'details-and-profiles', topics: ['use-conversation-details', 'open-a-character-profile', 'change-conversation-preferences'] },
            { key: 'character-behaviour', topics: ['let-characters-message-first', 'let-characters-react'] },
            { key: 'messages', topics: ['insert-an-emoji', 'react-to-a-message', 'select-and-delete-messages'] },
        ],
        topics: [
            topic('start-a-conversation', 'task', ['start-a-group', 'switch-chat-mode']),
            topic('start-a-group', 'task', ['start-a-conversation', 'use-conversation-details']),
            topic('manage-the-conversation-list', 'task', ['use-folders', 'start-a-conversation', 'delete-a-chat-or-conversation']),
            topic('delete-a-chat-or-conversation', 'task', ['select-and-delete-messages', 'manage-the-conversation-list']),
            topic('use-conversation-details', 'task', ['open-a-character-profile', 'delete-a-chat-or-conversation']),
            topic('open-a-character-profile', 'task', ['let-characters-message-first', 'use-conversation-details']),
            topic('change-conversation-preferences', 'task', ['let-characters-message-first', 'insert-an-emoji']),
            topic('let-characters-message-first', 'task', ['open-a-character-profile', 'change-conversation-preferences']),
            topic('let-characters-react', 'task', ['react-to-a-message', 'use-conversation-details']),
            topic('insert-an-emoji', 'task', ['react-to-a-message', 'change-conversation-preferences']),
            topic('react-to-a-message', 'task', ['insert-an-emoji', 'let-characters-react']),
            topic('select-and-delete-messages', 'task', ['delete-a-chat-or-conversation']),
        ],
    },
    {
        id: 'presets-and-prompts',
        icon: 'sliders',
        groups: null,
        topics: [
            topic('choose-a-preset', 'task', ['connect-to-a-model'], { target: 'presets' }),
            topic('how-presets-work', 'concept', ['choose-a-preset', 'adjust-sampling', 'edit-the-prompt']),
            topic('adjust-sampling', 'task', ['how-presets-work', 'replies-repeat'], { target: 'sampling' }),
            topic('edit-the-prompt', 'task', ['how-presets-work', 'set-formatting-templates', 'the-model-ignores-the-character'], { target: 'prompt-editor' }),
            topic('set-formatting-templates', 'task', ['adjust-formatting', 'use-a-local-model'], { target: 'presets' }),
            topic('adjust-formatting', 'task', ['set-formatting-templates', 'replies-are-empty-or-cut-off'], { target: 'formatting' }),
            topic('use-prompt-caching', 'task', ['how-presets-work', 'replies-are-slow'], { target: 'presets' }),
        ],
    },
    {
        id: 'world-info',
        icon: 'book',
        groups: null,
        topics: [
            topic('add-world-info', 'task', ['add-a-character'], { target: 'world-info' }),
            topic('how-world-info-works', 'concept', ['add-world-info', 'link-a-lorebook', 'use-pathfinder']),
            topic('link-a-lorebook', 'task', ['add-world-info', 'edit-a-character'], { target: 'characters' }),
        ],
    },
    {
        id: 'agents',
        icon: 'robot',
        groups: null,
        topics: [
            topic('turn-on-an-agent', 'task', ['connect-to-a-model'], { target: 'agents' }),
            topic('how-agents-work', 'concept', ['turn-on-an-agent', 'use-companions', 'use-agent-groups']),
            topic('create-or-edit-an-agent', 'task', ['turn-on-an-agent', 'how-agents-work'], { target: 'agents' }),
            topic('use-agent-groups', 'task', ['turn-on-an-agent', 'create-or-edit-an-agent'], { target: 'agents' }),
            topic('use-companions', 'task', ['how-agents-work', 'create-or-edit-an-agent'], { target: 'agents' }),
            topic('use-pathfinder', 'task', ['how-world-info-works', 'how-agents-work'], { target: 'extensions' }),
        ],
    },
    {
        id: 'appearance',
        icon: 'palette',
        groups: null,
        topics: [
            topic('change-the-theme', 'task', ['add-custom-css', 'change-the-chat-style'], { target: 'ui-theme' }),
            topic('change-the-chat-style', 'task', ['change-the-theme', 'use-custom-fonts'], { target: 'chat-style' }),
            topic('use-custom-fonts', 'task', ['change-the-chat-style', 'change-the-theme'], { target: 'appearance' }),
            topic('add-custom-css', 'task', ['change-the-theme', 'get-bundled-extras'], { target: 'appearance' }),
            topic('change-the-background', 'task', ['change-the-theme', 'change-the-chat-style'], { target: 'backgrounds' }),
            topic('arrange-the-interface', 'task', ['use-sillybunny-on-a-phone', 'change-the-theme'], { target: 'interface' }),
        ],
    },
    {
        id: 'extensions',
        icon: 'puzzle-piece',
        groups: null,
        topics: [
            topic('install-an-extension', 'task', ['update-or-remove-an-extension', 'get-bundled-extras'], { target: 'extensions' }),
            topic('update-or-remove-an-extension', 'task', ['install-an-extension', 'an-extension-breaks-the-interface'], { target: 'extensions' }),
            topic('get-bundled-extras', 'task', ['install-an-extension', 'built-in-extensions'], { target: 'bundled-extras' }),
            topic('built-in-extensions', 'reference', ['install-an-extension', 'get-bundled-extras'], { target: 'extensions' }),
            topic('slash-commands-stscript-and-macros', 'reference', ['keyboard-shortcuts', 'built-in-extensions']),
        ],
    },
    {
        id: 'data-and-updates',
        icon: 'file-import',
        groups: null,
        topics: [
            topic('import-from-sillytavern', 'task', ['add-a-character'], { target: 'data-security' }),
            topic('back-up-and-restore-your-data', 'task', ['import-from-sillytavern', 'where-your-data-is-kept'], { target: 'data-security' }),
            topic('update-sillybunny', 'task', ['an-update-fails', 'back-up-and-restore-your-data'], { target: 'server' }),
            topic('where-your-data-is-kept', 'concept', ['back-up-and-restore-your-data', 'use-accounts']),
            topic('use-accounts', 'task', ['where-your-data-is-kept', 'import-from-sillytavern'], { target: 'server' }),
            topic('use-the-android-app', 'task', ['back-up-and-restore-your-data', 'use-sillybunny-on-a-phone']),
        ],
    },
    {
        id: 'troubleshooting',
        icon: 'life-ring',
        groups: [
            { key: 'connection-and-sending', topics: ['fix-a-connection-problem', 'a-message-does-not-send'] },
            { key: 'replies', topics: ['replies-are-empty-or-cut-off', 'the-context-is-too-long', 'replies-repeat', 'the-model-ignores-the-character', 'replies-are-slow'] },
            { key: 'the-program', topics: ['the-page-does-not-load-on-iphone-or-ipad', 'an-update-fails', 'an-extension-breaks-the-interface', 'get-more-help'] },
        ],
        topics: [
            topic('fix-a-connection-problem', 'problem', ['connect-to-a-model']),
            topic('a-message-does-not-send', 'problem', ['fix-a-connection-problem', 'connect-to-a-model']),
            topic('replies-are-empty-or-cut-off', 'problem', ['the-context-is-too-long', 'adjust-formatting']),
            topic('the-context-is-too-long', 'problem', ['replies-are-empty-or-cut-off', 'how-world-info-works']),
            topic('replies-repeat', 'problem', ['adjust-sampling', 'retry-or-change-a-reply']),
            topic('the-model-ignores-the-character', 'problem', ['edit-the-prompt', 'edit-a-character']),
            topic('replies-are-slow', 'problem', ['use-prompt-caching', 'use-a-local-model']),
            topic('the-page-does-not-load-on-iphone-or-ipad', 'problem', ['use-sillybunny-on-a-phone', 'get-more-help']),
            topic('an-update-fails', 'problem', ['update-sillybunny', 'get-more-help']),
            topic('an-extension-breaks-the-interface', 'problem', ['update-or-remove-an-extension', 'get-more-help']),
            topic('get-more-help', 'reference', ['find-your-way-around', 'keyboard-shortcuts']),
        ],
    },
];
