import fs from 'node:fs';
import { describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
    regexFromString: jest.fn(value => {
        const match = String(value ?? '').match(/^\/([\s\S]*)\/([a-z]*)$/i);
        return match ? new RegExp(match[1], match[2]) : new RegExp(String(value ?? ''));
    }),
    uuidv4: jest.fn(() => 'test-uuid'),
}));

const {
    AGENT_REGEX_PLACEMENT,
    applyRegexScriptList,
} = await import('../../../public/scripts/extensions/in-chat-agents/regex-scripts.js');

const templateDir = new URL('../../../public/scripts/extensions/in-chat-agents/templates/', import.meta.url);
const sourceFilenames = [
    'achievements-tracker.json',
    'actor-interview-companion.json',
    'afflictions-blessings.json',
    'almanac-generator.json',
    'beat-planner.json',
    'character-authenticity.json',
    'chat-only-companion.json',
    'chatroom-companion.json',
    'clock-is-lying.json',
    'continuity-companion.json',
    'continuity-corrector.json',
    'continuity-pins.json',
    'cyoa-choices-skill-checks.json',
    'dialogue-humaniser.json',
    'directors-commentary-companion.json',
    'doors-fate-checks.json',
    'doors.json',
    'drift-tracker.json',
    'entanglement-tracker.json',
    'event-tracker.json',
    'format-fixer.json',
    'four-winds.json',
    'friction-keeper.json',
    'improbable-effects.json',
    'intent-reader.json',
    'item-tracker.json',
    'knowledge-guard.json',
    'length-trimmer.json',
    'lorebook-scout-companion.json',
    'meanwhile-impossibly.json',
    'memory-shard-companion.json',
    'message-inbox-companion.json',
    'motif-tracker.json',
    'npc-motivator.json',
    'npc-profiles.json',
    'nsfw-enhancer.json',
    'omen-tracker.json',
    'pace-setter.json',
    'parallel-tracker-extended.json',
    'parallel-tracker.json',
    'plot-compass-companion.json',
    'prompt-adherence-checker.json',
    'proofreader.json',
    'relationship-lens-companion.json',
    'relationship-tracker.json',
    'repeat-spotter.json',
    'repetition-breaker.json',
    'reputation-tracker.json',
    'scene-tracker.json',
    'secrets-tracker.json',
    'small-miracles.json',
    'status-tracker.json',
    'the-becoming.json',
    'the-census.json',
    'the-committee.json',
    'the-ledger.json',
    'the-turning.json',
    'thin-places-tracker.json',
    'thought-cabinet.json',
    'time-tracker.json',
    'translator.json',
    'unscheduled-phenomena.json',
    'user-agency-guard.json',
    'what-the-town-knows.json',
    'world-detail.json',
];

function readTemplate(filename) {
    return JSON.parse(fs.readFileSync(new URL(filename, templateDir), 'utf8'));
}

async function importCatalogue() {
    await importAgentStore();
    // The real tool definitions import the Pathfinder tool tree, which needs a browser environment.
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-definitions.js', () => ({
        getPathfinderToolDefinitions: () => [],
    }));
    return await import('../../../public/scripts/extensions/in-chat-agents/catalogue.js');
}

async function importAgentStore() {
    jest.resetModules();

    await jest.unstable_mockModule('../../../public/script.js', () => ({
        getRequestHeaders: jest.fn(() => ({})),
        saveSettingsDebounced: jest.fn(),
    }));

    await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
        extension_settings: {},
        getContext: jest.fn(() => ({ groupId: null })),
    }));

    await jest.unstable_mockModule('../../../public/scripts/utils.js', () => ({
        regexFromString: jest.fn(value => {
            const match = String(value ?? '').match(/^\/([\s\S]*)\/([a-z]*)$/i);
            return match ? new RegExp(match[1], match[2]) : new RegExp(String(value ?? ''));
        }),
        uuidv4: jest.fn(() => 'test-uuid'),
    }));

    return await import('../../../public/scripts/extensions/in-chat-agents/agent-store.js');
}

function findCatalogTemplate(catalog, templateId) {
    const template = catalog.find(template => template.id === templateId);

    if (!template) {
        throw new Error(`Missing catalog template: ${templateId}`);
    }

    return template;
}

function renderChatroomOutput(source) {
    const chatroom = readTemplate('chatroom-companion.json');
    return applyRegexScriptList(source, chatroom.regexScripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, {
        isMarkdown: true,
    });
}

const updatingExistingStatsSection = '## Updating Existing Stats\n\nIf an existing [USER_STATS] block is provided, update it instead of generating a new one.\n\nWhen applying a [LEVEL_UP]:\n- Increase Level by 1.\n- Apply skill increases.\n- Add earned perk, if any.\n- Preserve existing traits, perks, weaknesses, and notes unless changed.\n- Keep stats consistent and setting-specific.\n[/USER_STATS]';

function expectLevelUpStatsDefaults(levelUp, stats) {
    expect(levelUp.companion).toEqual(expect.objectContaining({
        batch: true,
    }));
    expect(levelUp.companion.batchAgentIds).toContain('tpl-user-based-stats-generator');
    expect(levelUp.companion.sendContextToCompanions).toBe(true);
    expect(levelUp.companion.contextRecipientAgentIds).toContain('tpl-user-based-stats-generator');
    expect(stats.companion).toEqual(expect.objectContaining({
        batch: true,
    }));
    expect(stats.companion.batchAgentIds).toContain('tpl-level-up-companion');
    expect(stats.companion.sendContextToCompanions).toBe(true);
    expect(stats.companion.contextRecipientAgentIds).toContain('tpl-level-up-companion');
    expect(stats.companion.dependencies).toContain('tpl-level-up-companion');
    expect(stats.companion.waitForDependencies).toBe(true);
}

function expectExistingStatsSectionOnStatsTemplate(levelUp, stats) {
    expect(levelUp.prompt).not.toContain('## Updating Existing Stats');
    expect(stats.prompt).toContain(updatingExistingStatsSection);
    expect(stats.prompt.endsWith(updatingExistingStatsSection)).toBe(true);
}

describe('in-chat agent bundled templates', () => {
    test('keeps source files synced with the template browser catalog', () => {
        const catalog = readTemplate('index.json');

        for (const filename of sourceFilenames) {
            const source = readTemplate(filename);
            const catalogTemplate = catalog.find(template => template.id === source.id);
            expect(catalogTemplate).toEqual(source);
        }
    });

    test('tracker extractors compile and retain complete canonical blocks', () => {
        const examples = new Map([
            ['tpl-achievements-tracker', '[ACH|First Step|COMMON|Started]\nunlocked: began\n[/ACH]'],
            ['tpl-direction-menu', '[DIRECTIONS]\n1. Continue\n[/DIRECTIONS]'],
            ['tpl-event-tracker', '[EVENT|QUEST|Find it|Soon]\ncontext: stakes\n[/EVENT]'],
            ['tpl-item-tracker', '[ITEM|GAINED|Key|Brass]\nnote: found\n[/ITEM]'],
            ['tpl-npc-profiles', '[NPC:REF|Ava|red scarf|wary][/NPC]'],
            ['tpl-parallel-tracker', '[PARALLEL|Background|threat]\n- A\n- B\n- C\n[/PARALLEL]'],
            ['tpl-relationship-tracker', '[METER|Ava|Friendly|STABLE|WARMING]\nroute: Slow Burn\n[/METER]'],
            ['tpl-reputation-tracker', '[REP|Town|Helpful|RISING]\ncause: rescue\n[/REP]'],
            ['tpl-scene-tracker', '[SCENE|Harbor|Dusk|Foggy]\ndetail: bells\n[/SCENE]'],
            ['tpl-secrets-tracker', '[SECRET|Ava|Map|No one]\ncontext: hidden\n[/SECRET]'],
            ['tpl-status-tracker', '[STATUS|Ava|Tired|MILD]\nnote: travel\n[/STATUS]'],
            ['tpl-time-tracker', '[TIME|Day 2|Tuesday|Dusk]\nnote: later\n[/TIME]'],
            ['tpl-world-detail', '[WORLD|CULTURE|Harbor]\ndetail: bells\n[/WORLD]'],
            ['tpl-cyoa-choices-skill-checks', '[CHOICES]\n1. Continue\n[/CHOICES]'],
            ['tpl-afflictions-blessings', '[AFFLICT|Ava|Weightless|WORSENING]\nnote: rising\n[/AFFLICT]'],
            ['tpl-almanac-generator', '[ALMANAC]\nName: Ava\n[/ALMANAC]'],
            ['tpl-clock-is-lying', '[HOUR|Noon|Dusk|LOOSE]\nnote: slipping\n[/HOUR]'],
            ['tpl-doors', '[DOORS]\n1. Continue\n[/DOORS]'],
            ['tpl-doors-fate-checks', '[DOORS]\n1. Continue\n[/DOORS]'],
            ['tpl-drift-tracker', '[DRIFT|3|RISING]\nnote: odd\n[/DRIFT]'],
            ['tpl-entanglement-tracker', '[THREAD|Ava and Ben|Rope|Fraying]\nnote: strain\n[/THREAD]'],
            ['tpl-four-winds', '[WINDS]\nA. North\n[/WINDS]'],
            ['tpl-improbable-effects', '[EFFECT|Held|Brass Key|Smug]\nnote: hums\n[/EFFECT]'],
            ['tpl-meanwhile-impossibly', '[ELSEWHERE|Harbor|Closing]\n- A\n- B\n- C\n[/ELSEWHERE]'],
            ['tpl-motif-tracker', '[MOTIF|Bells|3|Warning]\nnote: heard\n[/MOTIF]'],
            ['tpl-omen-tracker', '[OMEN|Crows|Ill|Soon]\ncontext: dusk\n[/OMEN]'],
            ['tpl-small-miracles', '[CERT|First Door|MINOR|Section 3]\nstamp: sealed\n[/CERT]'],
            ['tpl-the-becoming', '[BECOMING|Ava|The Quiet One|Rising]\nnote: earned\n[/BECOMING]'],
            ['tpl-the-census', '[CENSUS:PASSERBY|Ava]\nb: Ava | 30s | Courier\na: Red scarf\np: Wary\n[/CENSUS]'],
            ['tpl-the-committee', '[VOICE|Logic|Doubt|FAIL]\nsays: no\n[/VOICE]'],
            ['tpl-the-ledger', '[LEDGER|Ava|One name|Dusk]\ncontext: bargain\n[/LEDGER]'],
            ['tpl-the-turning', '[TURNING]\nAva reaches 2\n[/TURNING]'],
            ['tpl-thin-places-tracker', '[THIN|Harbor|Bells|OPEN]\nnote: leaks\n[/THIN]'],
            ['tpl-thought-cabinet', '[THOUGHT|The Bells|Forming|2 of 3]\nnote: settling\n[/THOUGHT]'],
            ['tpl-unscheduled-phenomena', '[UNSCHEDULED|Vector|Scope|MILD]\nwas: a\nnow: b\nnote: c\n[/UNSCHEDULED]'],
            ['tpl-what-the-town-knows', '[RUMOR|Ava|Walks on water|GROWING]\ncause: witness\n[/RUMOR]'],
        ]);
        const catalog = readTemplate('index.json');

        for (const [templateId, example] of examples) {
            const template = findCatalogTemplate(catalog, templateId);
            const pattern = new RegExp(template.postProcess.extractPattern, 'g');
            expect(example.match(pattern)).toEqual([example]);

            const closingTag = example.match(/\[\/([A-Z]+)\]$/)?.[0];
            const malformedThenComplete = `${example.slice(0, -closingTag.length)}\n${example}`;
            expect(malformedThenComplete.match(pattern)).toEqual([example]);
        }

        const skillChecks = findCatalogTemplate(catalog, 'tpl-cyoa-choices-skill-checks');
        const trimScript = skillChecks.regexScripts.find(script => script.scriptName === 'Trim Choices');
        expect(() => new RegExp(trimScript.findRegex.slice(1, trimScript.findRegex.lastIndexOf('/')), 'g')).not.toThrow();
    });

    test('renders NPC blocks without leaving closing tags behind', () => {
        const scripts = readTemplate('regex-bundles.json')['tpl-npc-profiles'];
        const samples = [
            '[NPC:REF|Ava|red scarf|wary][/NPC]',
            '[NPC:REF|Ava|red scarf|wary]\n[/NPC]',
            '[NPC:REL|Ava|now trusts him][/NPC]',
            '[NPC:REL|Ava|now trusts him]\n[/NPC]',
            '[NPC:MINOR|Ava]\nb: Ava | 30s | Courier\na: Red scarf\np: Wary\n[/NPC]',
        ];

        for (const sample of samples) {
            const html = applyRegexScriptList(sample, scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, {
                isMarkdown: true,
            });

            expect(html).toContain('Ava');
            expect(html).not.toContain('[/NPC]');
        }
    });

    test('renders Ethereality blocks without leaving closing tags behind', () => {
        const bundles = readTemplate('regex-bundles.json');
        const samples = [
            ['tpl-drift-tracker', '[DRIFT|3|RISING]\nnote: odd\n[/DRIFT]'],
            ['tpl-the-census', '[CENSUS:PASSERBY|Ava]\nb: Ava | 30s | Courier\na: Red scarf\np: Wary\n[/CENSUS]'],
            ['tpl-the-census', '[CENSUS:SIGHTING|Ava|red scarf|wary]'],
            ['tpl-the-census', '[CENSUS:AMENDED|Ava|now trusts him]'],
            ['tpl-doors', '[DOORS]\n1. Continue\n2. Wait\n[/DOORS]'],
            ['tpl-doors-fate-checks', '[DOORS]\n1. Continue\n2. Wait\n[/DOORS]'],
            ['tpl-four-winds', '[WINDS]\nA. North\nB. South\nC. East\nD. West\n[/WINDS]'],
            ['tpl-the-turning', '[TURNING]\nAva reaches 2\n[/TURNING]'],
            ['tpl-almanac-generator', '[ALMANAC]\nName: Ava\n[/ALMANAC]'],
            ['tpl-unscheduled-phenomena', '[UNSCHEDULED|Vector|Scope|MILD]\nwas: a\nnow: b\nnote: c\n[/UNSCHEDULED]'],
        ];

        for (const [templateId, sample] of samples) {
            const scripts = bundles[templateId];
            expect(Array.isArray(scripts)).toBe(true);

            const html = applyRegexScriptList(sample, scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, {
                isMarkdown: true,
            });

            expect(html).not.toMatch(/\[\/?[A-Z]+[:|\]]/);
            expect(html).toContain('<');
        }
    });

    test('keeps Level Up and User-based Stats connected by default', () => {
        const catalog = readTemplate('index.json');
        expect(catalog.length).toBeGreaterThan(0);

        expectLevelUpStatsDefaults(
            findCatalogTemplate(catalog, 'tpl-level-up-companion'),
            findCatalogTemplate(catalog, 'tpl-user-based-stats-generator'),
        );
        expectLevelUpStatsDefaults(
            readTemplate('level-up-companion.json'),
            readTemplate('user-based-stats-generator.json'),
        );
    });

    test('keeps existing stat update instructions on User-based Stats', () => {
        const catalog = readTemplate('index.json');
        expect(catalog.length).toBeGreaterThan(0);

        expectExistingStatsSectionOnStatsTemplate(
            findCatalogTemplate(catalog, 'tpl-level-up-companion'),
            findCatalogTemplate(catalog, 'tpl-user-based-stats-generator'),
        );
        expectExistingStatsSectionOnStatsTemplate(
            readTemplate('level-up-companion.json'),
            readTemplate('user-based-stats-generator.json'),
        );
    });

    test('keeps bundled companion prompts free of negative wrappers and uppercase protocols', () => {
        const companionFilenames = sourceFilenames.filter(filename => filename.includes('companion') || filename === 'npc-motivator.json');
        const negativeWrapperPattern = /\b(?:Do not|Don't|Never|Return only|Output only|strictly|AI agent|as an AI|LLM)\b/i;
        const uppercaseProtocolPattern = /\b(?:CHATROOM_STYLE|CHATROOM_END|PHONE_NONE|PHONE_START|PHONE_TEXT|PHONE_END|LETTER_START|LETTER_TEXT|LETTER_END|OBJECTIVE:|## TIMELINE|## CHARACTERS|## RELATIONSHIPS|## EVENTS|## DIALOGUE KEYS|## THREADS|## NOW)\b/;
        const vagueCompanionPromptPattern = /\b(?:shape|shapes|pressure|pressures|beat|beats)\b/i;

        for (const filename of companionFilenames) {
            const template = readTemplate(filename);
            const prompt = String(template.prompt ?? '');
            expect(prompt).not.toMatch(negativeWrapperPattern);
            expect(prompt).not.toMatch(uppercaseProtocolPattern);
            expect(prompt).not.toMatch(vagueCompanionPromptPattern);
        }
    });

    test('keeps draft companion template versions at v1', () => {
        // Memory Shard shipped a full prompt rewrite, Level Up added a -webkit-user-select companion and the
        // Director's Commentary prompt took a new voice, so each carries a real version bump to hand installed
        // copies the update pill. Everything else is still a v1 draft.
        const bumpedCompanionVersions = new Map([
            ['memory-shard-companion.json', 2],
            ['level-up-companion.json', 3],
            ['directors-commentary-companion.json', 2],
        ]);
        const companionFilenames = sourceFilenames.filter(filename => filename.includes('companion') || filename === 'npc-motivator.json');

        for (const filename of companionFilenames) {
            const template = readTemplate(filename);
            expect(template.version).toBe(bumpedCompanionVersions.get(filename) ?? 1);
        }
    });

    test('bundles NPC Motivator as an auto-loop companion agent', () => {
        const template = readTemplate('npc-motivator.json');

        expect(template).toEqual(expect.objectContaining({
            id: 'tpl-npc-motivator',
            name: 'NPC Motivator',
            author: 'Sheep',
            version: 1,
            phase: 'post',
            execution: 'companion',
            enabled: false,
        }));
        expect(template.preProcess).toBeUndefined();
        expect(template.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            rawPrompt: true,
            inlinePhase: 'pre',
            feedback: { enabled: true, depth: 1 },
            maxTokens: 64000,
        }));
        expect(template.conditions.generationTypes).toEqual(['normal', 'continue', 'impersonate']);
    });

    test('keeps choice-menu templates from including the system prompt by default', () => {
        const catalog = readTemplate('index.json');

        for (const templateId of ['tpl-cyoa-choices', 'tpl-direction-menu']) {
            const template = findCatalogTemplate(catalog, templateId);
            expect(template.companion).toEqual(expect.objectContaining({
                includeSystemPrompt: false,
            }));
            expect(template.prompt).toContain('repair task');
            expect(template.prompt).not.toContain('End EVERY');
            expect(template.prompt).not.toContain('EXACT');
        }
    });

    test('teaches the empty-output sentinel to conditional trackers only', () => {
        // Trackers that report a change report nothing on a quiet turn, which the companion layer
        // renders as literally nothing. Templates that emit output every scene are excluded, since a
        // sentinel there would give the model permission to skip work it is supposed to do.
        const sentinelTemplates = [
            'achievements-tracker.json',
            'event-tracker.json',
            'item-tracker.json',
            'npc-profiles.json',
            'relationship-tracker.json',
            'reputation-tracker.json',
            'scene-tracker.json',
            'secrets-tracker.json',
            'status-tracker.json',
            'time-tracker.json',
        ];
        const alwaysEmittingTemplates = [
            'parallel-tracker.json',
            'world-detail.json',
            'cyoa-choices.json',
            'cyoa-choices-skill-checks.json',
            'direction-menu.json',
        ];
        const catalog = readTemplate('index.json');

        for (const filename of sentinelTemplates) {
            const template = readTemplate(filename);
            expect(template.prompt).toContain('tracker-none');
            expect(findCatalogTemplate(catalog, template.id).prompt).toContain('tracker-none');
        }

        for (const filename of alwaysEmittingTemplates) {
            expect(readTemplate(filename).prompt).not.toContain('tracker-none');
        }
    });

    test('keeps tracker templates from including the system prompt by default', () => {
        const catalog = readTemplate('index.json');

        for (const template of catalog.filter(template => template.category === 'tracker')) {
            expect(template.companion).toEqual(expect.objectContaining({
                includeSystemPrompt: false,
            }));
        }
    });

    test('keeps Prose Polisher enabled for impersonation prompt rewrites in the catalog', () => {
        const catalog = readTemplate('index.json');
        const template = findCatalogTemplate(catalog, 'tpl-prose-polisher');

        expect(template.postProcess).toEqual(expect.objectContaining({
            promptTransformEnabled: true,
            promptTransformMode: 'rewrite',
        }));
        expect(template.conditions).toEqual(expect.objectContaining({
            runOnImpersonate: true,
        }));
    });

    test('bundles companion templates as sidecar execution agents', async () => {
        const catalog = readTemplate('index.json');
        const continuity = findCatalogTemplate(catalog, 'tpl-continuity-companion');
        const relationship = findCatalogTemplate(catalog, 'tpl-relationship-lens-companion');

        expect(continuity).toEqual(expect.objectContaining({
            category: 'companion',
            execution: 'companion',
            phase: 'post',
        }));
        expect(continuity.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            format: 'markdown',
            feedback: { enabled: true, depth: 2 },
            batch: false,
            maxTokens: 64000,
        }));
        expect(relationship.companion).toEqual(expect.objectContaining({
            trigger: 'manual',
            displayMode: 'panel',
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            feedback: { enabled: false, depth: 1 },
        }));

        const commentary = findCatalogTemplate(catalog, 'tpl-directors-commentary-companion');
        const interview = findCatalogTemplate(catalog, 'tpl-actor-interview-companion');
        const lorebookScout = findCatalogTemplate(catalog, 'tpl-lorebook-scout-companion');
        const memoryShard = findCatalogTemplate(catalog, 'tpl-memory-shard-companion');
        const chatroom = findCatalogTemplate(catalog, 'tpl-chatroom-companion');
        const chatOnly = findCatalogTemplate(catalog, 'tpl-chat-only-companion');
        const messageInbox = findCatalogTemplate(catalog, 'tpl-message-inbox-companion');

        for (const template of [commentary, interview, lorebookScout, memoryShard, chatroom, chatOnly, messageInbox]) {
            expect(template).toEqual(expect.objectContaining({
                category: 'companion',
                execution: 'companion',
                phase: 'post',
                enabled: false,
            }));
        }
        expect(commentary.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            batch: false,
        }));
        expect(commentary.prompt).toContain('[Selected Director Commentary Voice]');
        expect(commentary.prompt).toContain('[Director Commentary Voice]');
        expect(interview.companion).toEqual(expect.objectContaining({
            trigger: 'manual',
            includeCharacterCard: true,
        }));
        expect(lorebookScout.companion).toEqual(expect.objectContaining({
            trigger: 'manual',
            includeWorldInfo: true,
        }));
        expect(memoryShard.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            minContextTokens: 30000,
            contextMessages: 30,
            includeHistory: true,
            feedback: { enabled: true, depth: 1 },
            maxTokens: 64000,
            // Every shard stays in context, including ones whose host message the shard's own
            // "hide story above this shard" button has since hidden.
            includeInChatHistory: true,
            includeAllChatHistory: true,
            keepInChatHistoryWhenHostHidden: true,
        }));
        expect(memoryShard.prompt).toContain('# MEMORY SHARD: [ID]-[NEXT NUM]');
        expect(memoryShard.prompt).toContain('# CONSOLIDATED MEMORY SHARD: [ID]-MASTER');
        expect(memoryShard.prompt).toContain('## Shard Reference Key');
        expect(chatroom.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            format: 'html',
            rawPrompt: true,
            includeWorldInfo: true,
            includeHistory: true,
            historyDepth: 1,
            feedback: { enabled: false, depth: 1 },
            maxTokens: 64000,
        }));
        expect(chatroom.regexScripts).toHaveLength(6);
        expect(chatroom.prompt).toContain('chatroom-style|active-style');
        expect(chatroom.prompt).toContain('chatroom|Username|label|tone|Post/comment');
        expect(chatroom.prompt).toContain('post/comment field on one line');
        expect(chatroom.prompt).toContain('Keep the post/comment field clean');
        expect(chatroom.prompt).toContain('[Chatroom Extra Character Cards]');
        expect(chatroom.prompt).toContain('[Custom Chatroom Style]');
        expect(chatroom.prompt).toContain('- custom: follow [Custom Chatroom Style]');
        expect(chatroom.prompt).toContain('thread-board/4chan');
        expect(chatroom.prompt).toContain('Use unique post labels instead of repeating Anon');
        expect(chatroom.prompt).toContain('- reddit:');
        expect(chatroom.regexScripts.map(script => script.id)).toContain('chatroom-message-row-greentext');
        expect(chatroom.regexScripts.map(script => script.id)).toContain('chatroom-greentext-continuation');
        expect(chatroom.prompt).not.toContain('No NSFW chat styles');
        expect(chatroom.prompt).not.toContain('targeted slurs');

        expect(chatOnly.companion).toEqual(expect.objectContaining({
            trigger: 'manual',
            displayMode: 'panel',
            format: 'markdown',
            rawPrompt: true,
            includeCharacterCard: true,
            includePersona: true,
            includeWorldInfo: true,
            includeAuthorsNote: true,
            includeHistory: true,
            historyDepth: 6,
            feedback: { enabled: false, depth: 1 },
            maxTokens: 64000,
        }));
        expect(chatOnly.prompt).toContain('private side-channel conversation');
        expect(chatOnly.prompt).toContain('[Your previous notes]');
        expect(chatOnly.prompt).toContain('Chat Only textbox');
        expect(chatOnly.prompt).toContain('[Chat Only side chat]');
        expect(chatOnly.prompt).toContain('You: the user\'s newest aside');
        expect(chatOnly.prompt).toContain('Actions appear as plain prose');
        expect(chatOnly.prompt).not.toContain('**You:**');
        expect(chatOnly.regexScripts).toHaveLength(1);
        expect(chatOnly.regexScripts[0]).toEqual(expect.objectContaining({
            id: 'chat-only-transcript-row',
            placement: [AGENT_REGEX_PLACEMENT.AI_OUTPUT],
            markdownOnly: true,
        }));
        expect(chatOnly.regexScripts[0].replaceString).toContain('ica--chatonly-turn');
        expect(chatOnly.regexScripts[0].replaceString).toContain('ica--chatonly-speaker');
        expect(chatOnly.regexScripts[0].replaceString).toContain('ica--chatonly-message');
        expect(chatOnly.regexScripts[0].replaceString).toContain('white-space:pre-wrap');

        expect(messageInbox.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            format: 'html',
            rawPrompt: true,
            includeWorldInfo: true,
            includeAuthorsNote: true,
            includeHistory: false,
            feedback: { enabled: false, depth: 1 },
            maxTokens: 64000,
        }));
        expect(messageInbox.regexScripts).toHaveLength(6);
        expect(messageInbox.prompt).toContain('phone-none');
        expect(messageInbox.prompt).toContain('phone-start|thread-title|status');
        expect(messageInbox.prompt).toContain('letter-start|title-or-seal|status');
        expect(messageInbox.prompt).toContain('fantasy, medieval');
        expect(messageInbox.regexScripts.map(script => script.id)).toEqual(expect.arrayContaining([
            'message-inbox-phone-shell-open',
            'message-inbox-phone-text-row',
            'message-inbox-letter-shell-open',
            'message-inbox-letter-text-row',
        ]));

        const plotCompass = findCatalogTemplate(catalog, 'tpl-plot-compass-companion');
        expect(plotCompass).toEqual(expect.objectContaining({
            category: 'companion',
            execution: 'companion',
            phase: 'post',
            enabled: false,
        }));
        expect(plotCompass.companion).toEqual(expect.objectContaining({
            trigger: 'auto',
            displayMode: 'panel',
            rawPrompt: true,
            includeHistory: true,
            historyDepth: 1,
            feedback: { enabled: true, depth: 1 },
            maxTokens: 64000,
        }));
        expect(plotCompass.prompt).toContain('[Plot Compass Objective]');
        expect(plotCompass.prompt).not.toContain('first line of [Your previous notes]');

        const { isCompanionAgent, normalizeAgent } = await importAgentStore();
        const saved = normalizeAgent({
            ...continuity,
            id: 'saved-continuity-companion',
            sourceTemplateId: continuity.id,
        });

        expect(saved.category).toBe('companion');
        expect(saved.execution).toBe('companion');
        expect(isCompanionAgent(saved)).toBe(true);
        expect(saved.companion.maxTokens).toBe(64000);
    });

    test('renders orphan greentext continuation lines inside the Chatroom interface', () => {
        const html = renderChatroomOutput([
            'chatroom-style|thread-board/4chan',
            'chatroom|Anon #009|checked|18|>be the Martyred Maiden',
            '>spend your free time sharpening a sword and eating sweets',
            'chatroom-end',
        ].join('\n'));

        expect(html).toContain('>be the Martyred Maiden');
        expect(html).toContain('>spend your free time sharpening a sword and eating sweets');
        expect(html).toContain('font-family:ui-monospace');
        expect(html).toContain('display:flex;flex-direction:column');
        expect(html).not.toContain('grid-template-columns:minmax(86px,auto) 1fr');
        expect(html).not.toMatch(/^>spend your free time/m);
    });

    test('uses only known modal subcategories in the catalog', async () => {
        const { AGENT_SUBCATEGORIES } = await importAgentStore();
        const knownSubcategories = new Set(Object.keys(AGENT_SUBCATEGORIES));
        const catalog = readTemplate('index.json');
        const unknownSubcategories = catalog
            .map(template => template.subcategory)
            .filter(subcategory => subcategory !== undefined && subcategory !== null)
            .filter(subcategory => !knownSubcategories.has(subcategory));

        expect(unknownSubcategories).toEqual([]);
    });

    test('assigns tracker and content templates to modal subcategories', () => {
        const catalog = readTemplate('index.json');

        for (const template of catalog.filter(template => ['tracker', 'content'].includes(template.category))) {
            expect(typeof template.subcategory).toBe('string');
            expect(template.subcategory.trim()).not.toBe('');
        }
    });

    test('does not keep modal subcategory metadata on saved agent shapes', async () => {
        const { normalizeAgent } = await importAgentStore();
        const agent = normalizeAgent({
            id: 'saved-scene-tracker',
            name: 'Scene Tracker',
            category: 'tracker',
            subcategory: 'world',
            sourceTemplateId: 'tpl-scene-tracker',
        });

        expect(agent).not.toHaveProperty('subcategory');
    });

    test('hides Pathfinder from the in-chat template browser without purging the internal agent', async () => {
        const catalogue = await importCatalogue();
        const catalog = readTemplate('index.json');
        const pathfinderTemplateId = 'tpl-pathfinder';

        expect(catalogue.HIDDEN_TEMPLATE_BROWSER_IDS.has(pathfinderTemplateId)).toBe(true);
        expect(catalogue.INTERNAL_BUNDLED_TEMPLATE_IDS.has(pathfinderTemplateId)).toBe(true);
        expect(catalogue.REMOVED_BUNDLED_TEMPLATE_IDS.has(pathfinderTemplateId)).toBe(false);
        expect(catalogue.DEFAULT_BUNDLED_TEMPLATE_IDS.has(pathfinderTemplateId)).toBe(false);

        const entries = catalogue.listAgentEntries({ agents: [], templates: catalog });
        expect(entries.some(entry => entry.template?.id === pathfinderTemplateId)).toBe(false);
        expect(catalogue.getDefaultBundledTemplates(catalog).some(template => template.id === pathfinderTemplateId)).toBe(true);
    });

    test('keeps every catalog template category renderable in the browser', async () => {
        const { AGENT_CATEGORIES } = await importAgentStore();
        const catalog = readTemplate('index.json');
        const knownCategories = Object.keys(AGENT_CATEGORIES);

        const unknownCategories = catalog
            .map(template => template.category)
            .filter(category => !knownCategories.includes(category));

        expect(unknownCategories).toEqual([]);
    });

    test('lists every template file in the catalogue and every catalogue entry in a file', () => {
        const catalog = readTemplate('index.json');
        const metaFiles = new Set(['index.json', 'groups.json', 'regex-bundles.json']);
        const templates = fs.readdirSync(templateDir)
            .filter(filename => filename.endsWith('.json') && !metaFiles.has(filename))
            .map(filename => readTemplate(filename));

        expect(catalog.map(entry => entry.id).sort()).toEqual(templates.map(template => template.id).sort());
        for (const template of templates) {
            expect(findCatalogTemplate(catalog, template.id)).toEqual(template);
        }
    });

    test('bundles the contributor inline agents as credited v1 templates without companion blocks', () => {
        const inlineFilenames = [
            'beat-planner.json', 'continuity-pins.json', 'intent-reader.json', 'pace-setter.json',
            'repeat-spotter.json', 'dialogue-humaniser.json', 'format-fixer.json', 'friction-keeper.json',
            'nsfw-enhancer.json', 'repetition-breaker.json', 'user-agency-guard.json', 'proofreader.json',
        ];

        for (const filename of [...inlineFilenames, 'parallel-tracker-extended.json']) {
            const template = readTemplate(filename);
            expect(template.author).toBe('Purachina');
            expect(template.version).toBe(1);
        }

        for (const filename of inlineFilenames) {
            const template = readTemplate(filename);
            expect(template).not.toHaveProperty('companion');
            expect(template).not.toHaveProperty('execution');
            expect(template.prompt).not.toContain('{{//');
        }
    });

    test('lets Proofreader rewrite impersonation output and no other new inline agent', () => {
        expect(readTemplate('proofreader.json').conditions.runOnImpersonate).toBe(true);

        for (const filename of ['dialogue-humaniser.json', 'format-fixer.json', 'friction-keeper.json', 'nsfw-enhancer.json', 'repetition-breaker.json', 'user-agency-guard.json']) {
            expect(readTemplate(filename).conditions.runOnImpersonate).toBe(false);
        }
    });

    test('bundles the contributor rewrite agents as credited v1 templates with their editor settings', async () => {
        const { DEFAULT_LENGTH_TARGET, DEFAULT_TARGET_LANGUAGE } = await import('../../../public/scripts/extensions/in-chat-agents/agent-prompt-context.js');
        const { AGENT_SUBCATEGORIES } = await importAgentStore();
        const rewriteFilenames = [
            'character-authenticity.json', 'continuity-corrector.json', 'knowledge-guard.json',
            'prompt-adherence-checker.json', 'length-trimmer.json', 'translator.json',
        ];

        for (const filename of rewriteFilenames) {
            const template = readTemplate(filename);
            expect(template.author).toBe('Purachina');
            expect(template.version).toBe(1);
            expect(template).not.toHaveProperty('companion');
            expect(template).not.toHaveProperty('execution');
            expect(Object.keys(AGENT_SUBCATEGORIES)).toContain(template.subcategory);
            expect(template.postProcess).toEqual(expect.objectContaining({
                promptTransformEnabled: true,
                promptTransformMode: 'rewrite',
            }));
            expect(template.postProcess.promptTransformContextMessages).toBeGreaterThanOrEqual(0);
        }

        expect(readTemplate('length-trimmer.json').settings).toEqual({ lengthTarget: DEFAULT_LENGTH_TARGET });
        expect(readTemplate('translator.json').settings).toEqual({ targetLanguage: DEFAULT_TARGET_LANGUAGE });
    });

    test('limits the prompt adherence checker to enabled preset prompts', () => {
        const template = readTemplate('prompt-adherence-checker.json');

        expect(template.description).toBe('Check the reply against your enabled Chat Completion preset prompts');
        expect(template.prompt).toContain('received instructions from the user\'s preset. Make the message');
        expect(template.prompt).not.toMatch(/injected|Agent instructions|Author's Note/);
    });

    test('uses only context macros the runner provides in bundled templates', async () => {
        const { buildAgentContextMacros } = await import('../../../public/scripts/extensions/in-chat-agents/agent-prompt-context.js');
        const providedMacros = new Set(Object.keys(buildAgentContextMacros({})));
        const contextMacroPattern = /\{\{\s*([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+|lengthTarget|targetLanguage)\s*\}\}/g;
        const unknownMacros = [];

        for (const template of readTemplate('index.json')) {
            for (const match of String(template.prompt ?? '').matchAll(contextMacroPattern)) {
                if (!providedMacros.has(match[1])) {
                    unknownMacros.push(`${template.id}: ${match[0]}`);
                }
            }
        }

        expect(unknownMacros).toEqual([]);
    });

    test('keeps the memory extension macros out of bundled templates', () => {
        // The name is built from two parts so a repository search for the retired extension finds no match here.
        const retiredMacroName = new RegExp(`mew${'mory'}`, 'i');
        const mentioning = fs.readdirSync(templateDir)
            .filter(filename => filename.endsWith('.json'))
            .filter(filename => retiredMacroName.test(fs.readFileSync(new URL(filename, templateDir), 'utf8')));

        expect(mentioning).toEqual([]);
    });

    test('renders the relationship bond card and keeps the 5-field tracker for old chats', () => {
        const scripts = readTemplate('regex-bundles.json')['tpl-relationship-tracker'];
        expect(scripts.map(script => script.scriptName)).toEqual(['Replace Relationship Bond', 'Replace Relationship Tracker']);
        expect(scripts[1].id).toBe('2ed3a072-ebe8-48aa-a36b-62b7c284ae8a');

        const card = applyRegexScriptList([
            '[METER|Ava|Friendly|💚 STABLE|🌅 WARMING]',
            'route: 🌱 Slow Burn',
            'path: Acquaintance > Friendly > Close',
            'heart: Laughs easier around {{user}}.',
            'trust: Would share a map, not a name.',
            'want: A quiet evening.',
            'guard: An old betrayal.',
            'likes: Tea.',
            'dislikes: Being rushed.',
            'tell: Taps the table.',
            'unsaid: Stay.',
            'memory: The Bridge: sharing an umbrella.',
            'date: A walk by the harbor.',
            'turn: The umbrella.',
            'next: A kept secret.',
            '[/METER]',
        ].join('\n'), scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isMarkdown: true });

        expect(card).toContain('ROUTE');
        expect(card).toContain('NEXT THRESHOLD');
        expect(card).toContain('A kept secret.');
        expect(card).not.toContain('[/METER]');
        expect(card).not.toContain('AFFECTION');

        const emojiCard = applyRegexScriptList(
            ['[METER|🦊 Fox|Friendly|💚 STABLE|🌅 WARMING]', 'route: 🌱 Slow Burn', 'path: Acquaintance > Friendly > Close', 'heart: a', 'trust: b', 'want: c', 'guard: d', 'likes: e', 'dislikes: f', 'tell: g', 'unsaid: h', 'memory: i', 'date: j', 'turn: k', 'next: l', '[/METER]'].join('\n'),
            scripts,
            AGENT_REGEX_PLACEMENT.AI_OUTPUT,
            { isMarkdown: true },
        );
        // The portrait holds the first character of the name; a name that starts with an emoji must not be cut in half.
        expect(emojiCard).toContain('overflow:hidden">🦊</span>');
        expect(emojiCard).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);

        const oldBlock = applyRegexScriptList('[METER|Ava|5/10|6/10|Friendly|STABLE]\nreason\n[/METER]', scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isMarkdown: true });
        expect(oldBlock).toContain('AFFECTION');
        expect(oldBlock).not.toContain('[/METER]');
    });

    test('renders the extended parallel tracker without leaving tags behind', () => {
        const scripts = readTemplate('regex-bundles.json')['tpl-parallel-tracker-extended'];
        const html = applyRegexScriptList('[OFFSCREEN|Harbor|Dusk]\nScene 1: Docks\nBen mends a net.\nScene 2: Market\nAva haggles over fish.\n[/OFFSCREEN]', scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, {
            isMarkdown: true,
        });

        expect(html).toContain('Docks');
        expect(html).toContain('Ava haggles over fish.');
        expect(html).not.toMatch(/\[\/?OFFSCREEN/);
    });

    test('keeps bundled content metadata such as HTML Toggle after retiring the install browser', async () => {
        const catalog = readTemplate('index.json');
        const htmlToggle = findCatalogTemplate(catalog, 'tpl-html-toggle');

        expect(htmlToggle.category).toBe('content');
        expect(htmlToggle.subcategory).toBe('behaviour');

        const catalogue = await importCatalogue();
        const entries = catalogue.listAgentEntries({ agents: [], templates: catalog });
        const htmlEntry = entries.find(entry => entry.template?.id === 'tpl-html-toggle');
        expect(htmlEntry).toBeDefined();
        expect(htmlEntry.agent.category).toBe('content');
    });
});
