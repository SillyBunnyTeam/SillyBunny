/* global globalThis, AggregateError */
/* eslint-disable playwright/no-standalone-expect -- Jest contracts of the sync module do not use a browser. */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';

const originalFetch = globalThis.fetch;

const STEP_ORDER = [
    'latestTemplateUpdates',
    'latestTemplateDuplicates',
    'cyoaChoiceRegex',
    'templateCredits',
    'trackerPromptPass',
    'regexPostDefaults',
    'pathfinderTools',
    'promptTransformImpersonate',
    'promptTransformTokens',
    'removedBundledAgents',
    'redundantDuplicates',
    'trackerAutoLoop',
    'levelUpLinks',
];

let store;
let sync;
let calls;
let failNextSave;

const regexScript = (id, scriptName = id) => ({ id, scriptName, findRegex: '/a/g', replaceString: 'b' });

function template(overrides = {}) {
    return {
        id: 'tpl-plain',
        name: 'Plain helper',
        author: 'SillyBunny',
        category: 'content',
        version: 1,
        prompt: 'Plain prompt',
        phase: 'pre',
        execution: 'inline',
        ...overrides,
    };
}

function savedAgent(overrides = {}) {
    return {
        id: 'saved-plain',
        sourceTemplateId: 'tpl-plain',
        name: 'Plain helper',
        author: 'SillyBunny',
        category: 'content',
        version: 1,
        prompt: 'Plain prompt',
        phase: 'pre',
        enabled: false,
        ...overrides,
    };
}

// The entry builds its template list from index.json and the bundles with the same merge that Add and Update use.
function loadTemplatesLikeTheEntry(rawTemplates, regexBundles) {
    return rawTemplates.map(raw => sync.mergeTemplateDefaults(raw, { regexBundles }));
}

const readTemplateAsset = name => JSON.parse(readFileSync(new URL(`../../../public/scripts/extensions/in-chat-agents/templates/${name}`, import.meta.url), 'utf8'));

async function importModules() {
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
        regexFromString: jest.fn(value => new RegExp(String(value ?? ''))),
        uuidv4: jest.fn(() => 'test-uuid'),
    }));
    await jest.unstable_mockModule('../../../public/scripts/extensions/in-chat-agents/pathfinder/tool-definitions.js', () => ({
        getPathfinderToolDefinitions: () => [{ name: 'pf_search' }, { name: 'pf_remember' }],
    }));
    store = await import('../../../public/scripts/extensions/in-chat-agents/agent-store.js');
    sync = await import('../../../public/scripts/extensions/in-chat-agents/catalogue.js');
}

async function runSync({ templates = [], regexBundles = {}, agents = [], settings = {} } = {}) {
    store.loadAgents(agents.map(agent => structuredClone(agent)));
    store.setGlobalSettings(settings);
    const context = { templates, regexBundles, persistState: jest.fn() };
    const reported = [];
    await sync.syncBundledAgents(context, (step, count) => reported.push([step, count]));
    return { context, reported, counts: Object.fromEntries(reported) };
}

const writes = () => calls.map(call => `${call.kind}:${call.id}`);
const saveCount = id => calls.filter(call => call.kind === 'save' && call.id === id).length;
const savedCopy = id => calls.findLast(call => call.kind === 'save' && call.id === id)?.body;

beforeEach(async () => {
    calls = [];
    failNextSave = false;
    globalThis.fetch = jest.fn(async (url, request) => {
        const body = JSON.parse(request.body);
        if (failNextSave && String(url).endsWith('/save')) {
            failNextSave = false;
            return { ok: false };
        }
        calls.push({ kind: String(url).endsWith('/save') ? 'save' : 'delete', id: body.id, body });
        return { ok: true };
    });
    await importModules();
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe('syncing saved agents with the bundled templates', () => {
    test('every step reports in the same order, and the Pathfinder step reports only while the submodule is on', async () => {
        const on = await runSync({ settings: { pathfinderEnabled: true } });
        expect(on.reported.map(([step]) => step)).toEqual(STEP_ORDER);

        const off = await runSync({ settings: { pathfinderEnabled: false } });
        expect(off.reported.map(([step]) => step)).toEqual(STEP_ORDER.filter(step => step !== 'pathfinderTools'));
    });

    test('a run on agents that are already current saves nothing, and a second run saves nothing either', async () => {
        const templates = [template()];
        const agents = [savedAgent(), savedAgent({ id: 'custom', sourceTemplateId: '', name: 'Mine', prompt: 'Mine' })];
        const settings = { trackerCompanionAutoLoopVersion: 4, levelUpStatsContextLinksVersion: 2 };

        const first = await runSync({ templates, agents, settings });
        expect(writes()).toEqual([]);
        expect(first.context.persistState).not.toHaveBeenCalled();
        expect(first.reported.filter(([, count]) => count > 0)).toEqual([]);

        await runSync({ templates, agents, settings });
        expect(writes()).toEqual([]);
    });

    test('a run that changed agents changes nothing when it runs again on the result', async () => {
        const templates = [template({ regexScripts: [regexScript('r1')], author: 'Alice' })];
        const agents = [savedAgent({ author: 'Bob' })];

        const first = await runSync({ templates, agents });
        expect(first.counts.templateCredits).toBe(1);
        expect(first.context.persistState).toHaveBeenCalled();
        calls.length = 0;

        const second = await runSync({ templates, agents: store.getAgents() });
        expect(writes()).toEqual([]);
        expect(second.reported.filter(([, count]) => count > 0)).toEqual([]);
        expect(second.context.persistState).not.toHaveBeenCalled();
    });

    test('an agent with phaseLocked is skipped by the template steps', async () => {
        const templates = [template({ id: 'tpl-prose-polisher', name: 'Prose Polisher', prompt: 'Polish', author: 'Alice', regexScripts: [regexScript('r1')] })];
        const locked = savedAgent({
            id: 'locked', sourceTemplateId: 'tpl-prose-polisher', name: 'Prose Polisher', prompt: 'Polish', author: 'Bob',
            phaseLocked: true, regexScripts: [], conditions: { runOnImpersonate: true },
            postProcess: { promptTransformMaxTokens: store.LEGACY_AGENT_MAX_TOKENS },
        });
        const result = await runSync({ templates, agents: [locked] });

        expect(writes()).toEqual([]);
        expect(result.counts).toMatchObject({ cyoaChoiceRegex: 0, templateCredits: 0, promptTransformImpersonate: 0, promptTransformTokens: 0 });
        expect(store.getAgentById('locked').phaseLocked).toBe(true);
    });

    describe('the steps, one at a time', () => {
        test('an agent without regex scripts gets those of its template, and one that has some keeps them', async () => {
            const templates = [template({ regexScripts: [regexScript('r1')] })];
            await runSync({
                templates,
                agents: [savedAgent({ id: 'empty' }), savedAgent({ id: 'has', regexScripts: [regexScript('own')] })],
            });

            expect(savedCopy('empty').regexScripts.map(script => script.id)).toEqual(['r1']);
            expect(saveCount('has')).toBe(0);
        });

        test('the bundled CYOA agent gets the empty row cleanup script, and a renamed one does not', async () => {
            const cleanup = regexScript('9fa2958c-215f-4fef-9a3e-804c0846f4fb', 'Remove empty choice rows');
            const regexBundles = { 'tpl-cyoa-choices': [regexScript('keep'), cleanup] };
            const templates = loadTemplatesLikeTheEntry([template({ id: 'tpl-cyoa-choices', name: 'CYOA Choices', prompt: 'Offer choices' })], regexBundles);
            const base = { sourceTemplateId: 'tpl-cyoa-choices', name: 'CYOA Choices', prompt: 'Offer choices', regexScripts: [regexScript('keep')] };
            const result = await runSync({
                templates,
                regexBundles,
                agents: [savedAgent({ ...base, id: 'bundled' }), savedAgent({ ...base, id: 'renamed', name: 'My choices' })],
            });

            expect(result.counts.cyoaChoiceRegex).toBe(1);
            expect(savedCopy('bundled').regexScripts.map(script => script.id)).toContain(cleanup.id);
            expect(saveCount('renamed')).toBe(0);
        });

        test('a version bump of a template whose regex scripts live in the bundle keeps those scripts on an unlocked agent', async () => {
            const rawTemplates = readTemplateAsset('index.json');
            const regexBundles = readTemplateAsset('regex-bundles.json');
            const templates = loadTemplatesLikeTheEntry(rawTemplates, regexBundles);
            const bundleOnly = rawTemplates.filter(raw => !raw.regexScripts?.length && regexBundles[raw.id]?.length > 0);
            expect(bundleOnly.length).toBeGreaterThan(0);

            const agents = bundleOnly.map(raw => ({
                ...sync.buildAgentFromTemplate({ ...raw, version: raw.version - 1 }, { regexBundles }),
                id: `saved-${raw.id}`,
            }));
            const result = await runSync({ templates, regexBundles, agents });

            expect(result.counts.latestTemplateUpdates).toBe(bundleOnly.length);
            for (const raw of bundleOnly) {
                const scriptIds = store.getAgentById(`saved-${raw.id}`).regexScripts.map(script => script.id);
                expect(scriptIds).toEqual(regexBundles[raw.id].map(script => script.id));
            }
        });

        test('the CYOA cleanup script comes from the bundle, and a second run reports no change', async () => {
            const rawTemplates = readTemplateAsset('index.json');
            const regexBundles = readTemplateAsset('regex-bundles.json');
            const templates = loadTemplatesLikeTheEntry(rawTemplates, regexBundles);
            const cyoa = rawTemplates.find(raw => raw.id === 'tpl-cyoa-choices');
            const cleanupId = '9fa2958c-215f-4fef-9a3e-804c0846f4fb';
            const withoutCleanup = regexBundles['tpl-cyoa-choices'].filter(script => script.id !== cleanupId);
            const agent = {
                ...sync.buildAgentFromTemplate(cyoa, { regexBundles: { 'tpl-cyoa-choices': withoutCleanup } }),
                id: 'saved-cyoa',
            };

            const first = await runSync({ templates, regexBundles, agents: [agent] });
            expect(first.counts.cyoaChoiceRegex).toBe(1);
            expect(store.getAgentById('saved-cyoa').regexScripts.map(script => script.id)).toContain(cleanupId);

            const second = await runSync({ templates, regexBundles, agents: store.getAgents() });
            expect(second.counts.cyoaChoiceRegex).toBe(0);
        });

        test('the credit of the template replaces a different credit', async () => {
            const result = await runSync({ templates: [template({ author: 'Alice' })], agents: [savedAgent({ author: 'Bob' })] });

            expect(result.counts.templateCredits).toBe(1);
            expect(savedCopy('saved-plain').author).toBe('Alice');
        });

        test('a bundled tracker agent moves to pre-generation defaults, and an edited prompt stops that', async () => {
            const templates = [template({ id: 'tpl-tracker', name: 'Tracker', category: 'tracker', prompt: 'Track', phase: 'post' })];
            const base = { sourceTemplateId: 'tpl-tracker', name: 'Tracker', category: 'tracker', phase: 'post' };
            const result = await runSync({
                templates,
                agents: [savedAgent({ ...base, id: 'plain', prompt: 'Track' }), savedAgent({ ...base, id: 'edited', prompt: 'Track more' })],
            });

            expect(result.counts.trackerPromptPass).toBe(1);
            expect(savedCopy('plain').phase).toBe('pre');
            expect(saveCount('edited')).toBe(0);
        });

        test('a bundled regex agent moves to post-generation defaults', async () => {
            const templates = [template({ id: 'tpl-regexy', name: 'Regexy', prompt: 'Rewrite' })];
            const regexBundles = { 'tpl-regexy': [regexScript('r1')] };
            const result = await runSync({
                templates,
                regexBundles,
                agents: [savedAgent({ sourceTemplateId: 'tpl-regexy', name: 'Regexy', prompt: 'Rewrite', phase: 'pre', regexScripts: [regexScript('r1')] })],
            });

            expect(result.counts.regexPostDefaults).toBe(1);
            expect(savedCopy('saved-plain').phase).toBe('post');
        });

        test('the Pathfinder agent gets the missing tools and tool toggles only while the submodule is on', async () => {
            const templates = [template({ id: 'tpl-pathfinder', name: 'Pathfinder', prompt: 'Find', tools: [{ name: 'own_tool' }] })];
            const agent = savedAgent({ sourceTemplateId: 'tpl-pathfinder', name: 'Pathfinder', prompt: 'Find', tools: [], settings: {} });

            const off = await runSync({ templates, agents: [agent], settings: { pathfinderEnabled: false } });
            expect(off.counts.pathfinderTools).toBeUndefined();
            expect(saveCount('saved-plain')).toBe(0);

            const on = await runSync({ templates, agents: [agent], settings: { pathfinderEnabled: true } });
            expect(on.counts.pathfinderTools).toBe(1);
            expect(savedCopy('saved-plain').tools.map(tool => tool.name).sort()).toEqual(['own_tool', 'pf_remember', 'pf_search']);
            expect(Object.keys(savedCopy('saved-plain').settings.toolStates).sort()).toEqual(['own_tool', 'pf_remember', 'pf_search']);
        });

        test('the exported Pathfinder step does not need the submodule setting and does not run the other steps', async () => {
            store.loadAgents([structuredClone(savedAgent({ sourceTemplateId: 'tpl-pathfinder', name: 'Pathfinder', prompt: 'Find', tools: [], settings: {}, author: 'Bob' }))]);
            store.setGlobalSettings({ pathfinderEnabled: false });
            const templates = [template({ id: 'tpl-pathfinder', name: 'Pathfinder', prompt: 'Find', author: 'Alice' })];

            const count = await sync.migratePathfinderAgentTools({ templates, regexBundles: {}, persistState: jest.fn() });

            expect(count).toBe(1);
            expect(savedCopy('saved-plain').author).toBe('Bob');
        });

        test('the bundled prompt pass agent follows the template for impersonations', async () => {
            const templates = [template({ id: 'tpl-prose-polisher', name: 'Prose Polisher', prompt: 'Polish', conditions: { runOnImpersonate: true } })];
            const result = await runSync({
                templates,
                agents: [savedAgent({ sourceTemplateId: 'tpl-prose-polisher', name: 'Prose Polisher', prompt: 'Polish', conditions: { runOnImpersonate: false } })],
            });

            expect(result.counts.promptTransformImpersonate).toBe(1);
            expect(savedCopy('saved-plain').conditions.runOnImpersonate).toBe(true);
        });

        test('the old prompt transform token limit becomes the new default', async () => {
            const result = await runSync({
                agents: [
                    savedAgent({ id: 'old', sourceTemplateId: '', postProcess: { promptTransformMaxTokens: store.LEGACY_AGENT_MAX_TOKENS } }),
                    savedAgent({ id: 'chosen', sourceTemplateId: '', postProcess: { promptTransformMaxTokens: 3000 } }),
                ],
            });

            expect(result.counts.promptTransformTokens).toBe(1);
            expect(savedCopy('old').postProcess.promptTransformMaxTokens).toBe(store.DEFAULT_AGENT_MAX_TOKENS);
            expect(saveCount('chosen')).toBe(0);
        });

        test('a bundled agent that the catalogue removed is deleted, and a custom agent stays', async () => {
            const result = await runSync({
                agents: [
                    savedAgent({ id: 'gone', sourceTemplateId: 'tpl-nsfw-mode', name: 'NSFW Mode', prompt: 'x' }),
                    savedAgent({ id: 'mine', sourceTemplateId: '', name: 'Mine', prompt: 'Mine' }),
                ],
            });

            expect(result.counts.removedBundledAgents).toBe(1);
            expect(writes()).toEqual(['delete:gone']);
            expect(store.getAgentById('gone')).toBeUndefined();
        });

        test('a copy without a source template is deleted when the template-backed agent exists', async () => {
            const templates = [template()];
            const result = await runSync({
                templates,
                agents: [savedAgent(), savedAgent({ id: 'copy', sourceTemplateId: '' })],
            });

            // The latest-template step plans the removal of the copy, so the later duplicate step finds none.
            expect(result.counts.latestTemplateDuplicates).toBe(1);
            expect(result.counts.redundantDuplicates).toBe(0);
            expect(writes()).toEqual(['delete:copy']);
            expect(store.getAgentById('saved-plain')).toBeDefined();
        });

        test('the latest template version replaces an older saved agent and keeps its id and enabled state', async () => {
            const templates = [template({ version: 3, prompt: 'New prompt' })];
            const result = await runSync({ templates, agents: [savedAgent({ enabled: true, version: 1, prompt: 'Old prompt' })] });

            expect(result.counts.latestTemplateUpdates).toBe(1);
            expect(savedCopy('saved-plain')).toMatchObject({ id: 'saved-plain', enabled: true, prompt: 'New prompt', version: 3 });
        });
    });

    test('a step that runs after the templates were replaced reads the new templates', async () => {
        let templates = [];
        const context = {
            get templates() { return templates; },
            regexBundles: {},
            persistState: jest.fn(),
        };
        store.loadAgents([structuredClone(savedAgent())]);
        store.setGlobalSettings({});

        // The entry loads the templates again while the run is under way, as after a failed boot load.
        await sync.syncBundledAgents(context, step => {
            if (step === 'latestTemplateDuplicates') {
                templates = [template({ regexScripts: [regexScript('r1')] })];
            }
        });

        expect(savedCopy('saved-plain').regexScripts.map(script => script.id)).toEqual(['r1']);
    });

    describe('the steps that a stored version gates', () => {
        const trackerCompanion = (overrides = {}) => savedAgent({
            id: 'tracker', sourceTemplateId: '', name: 'Tracker', prompt: 'Track', category: 'tracker', execution: 'companion',
            companion: { trigger: 'manual', displayMode: 'card' }, ...overrides,
        });
        const levelUp = (id, templateId) => savedAgent({
            id, sourceTemplateId: templateId, name: id, prompt: id, category: 'companion', execution: 'companion',
            companion: { trigger: 'auto', displayMode: 'panel' },
        });

        test('the tracker auto-loop step runs below version 4, stores the version and the legacy flag, and saves the settings once', async () => {
            const result = await runSync({ agents: [trackerCompanion()], settings: { levelUpStatsContextLinksVersion: 2 } });

            expect(result.counts.trackerAutoLoop).toBe(1);
            expect(savedCopy('tracker').companion).toMatchObject({ trigger: 'auto', displayMode: 'panel', rawPrompt: true });
            expect(store.getGlobalSettings()).toMatchObject({ trackerCompanionAutoLoopVersion: 4, trackerCompanionAutoLoopApplied: true });
            expect(result.context.persistState).toHaveBeenCalledTimes(1);
        });

        test('the tracker auto-loop step does not run at version 4', async () => {
            const result = await runSync({
                agents: [trackerCompanion()],
                settings: { trackerCompanionAutoLoopVersion: 4, levelUpStatsContextLinksVersion: 2 },
            });

            expect(result.counts.trackerAutoLoop).toBe(0);
            expect(writes()).toEqual([]);
            expect(result.context.persistState).not.toHaveBeenCalled();
        });

        test('a settings record with only the legacy flag counts as version 1 and runs the step', async () => {
            const result = await runSync({
                agents: [trackerCompanion()],
                settings: { trackerCompanionAutoLoopApplied: true, levelUpStatsContextLinksVersion: 2 },
            });

            expect(result.counts.trackerAutoLoop).toBe(1);
            expect(store.getGlobalSettings().trackerCompanionAutoLoopVersion).toBe(4);
        });

        test('the level-up link step runs below version 2, links the two templates both ways and stores the version', async () => {
            const result = await runSync({
                agents: [levelUp('level', 'tpl-level-up-companion'), levelUp('stats', 'tpl-user-based-stats-generator')],
                settings: { trackerCompanionAutoLoopVersion: 4, levelUpStatsContextLinksVersion: 1 },
            });

            expect(result.counts.levelUpLinks).toBe(2);
            expect(savedCopy('level').companion).toMatchObject({ sendContextToCompanions: true, contextRecipientAgentIds: ['tpl-user-based-stats-generator'] });
            expect(savedCopy('stats').companion).toMatchObject({
                sendContextToCompanions: true,
                contextRecipientAgentIds: ['tpl-level-up-companion'],
                dependencies: ['tpl-level-up-companion'],
                waitForDependencies: true,
            });
            expect(store.getGlobalSettings().levelUpStatsContextLinksVersion).toBe(2);
            expect(result.context.persistState).toHaveBeenCalledTimes(1);
        });

        test('the level-up link step does not run at version 2', async () => {
            const result = await runSync({
                agents: [levelUp('level', 'tpl-level-up-companion')],
                settings: { trackerCompanionAutoLoopVersion: 4, levelUpStatsContextLinksVersion: 2 },
            });

            expect(result.counts.levelUpLinks).toBe(0);
            expect(writes()).toEqual([]);
            expect(result.context.persistState).not.toHaveBeenCalled();
        });
    });

    describe('the order of the steps', () => {
        test('the saves and deletes follow the order of the steps', async () => {
            const cleanup = regexScript('9fa2958c-215f-4fef-9a3e-804c0846f4fb', 'Remove empty choice rows');
            const templates = [
                template({ id: 'tpl-regex', name: 'Regex helper', prompt: 'R', regexScripts: [regexScript('r1')] }),
                template({ id: 'tpl-credit', name: 'Credit helper', prompt: 'C', author: 'Alice' }),
                template({ id: 'tpl-prose-polisher', name: 'Prose Polisher', prompt: 'Polish', conditions: { runOnImpersonate: true } }),
                template({ id: 'tpl-cyoa-choices', name: 'CYOA Choices', prompt: 'Offer', regexScripts: [regexScript('keep'), cleanup] }),
            ];
            const agents = [
                savedAgent({ id: 'z-tracker', sourceTemplateId: '', name: 'Tracker', prompt: 'Track', category: 'tracker', execution: 'companion', companion: { trigger: 'manual', displayMode: 'card' } }),
                savedAgent({ id: 'y-purged', sourceTemplateId: 'tpl-nsfw-mode', name: 'NSFW Mode', prompt: 'x' }),
                savedAgent({ id: 'x-impersonate', sourceTemplateId: 'tpl-prose-polisher', name: 'Prose Polisher', prompt: 'Polish', conditions: { runOnImpersonate: false } }),
                savedAgent({ id: 'w-credit', sourceTemplateId: 'tpl-credit', name: 'Credit helper', prompt: 'C', author: 'Bob' }),
                savedAgent({ id: 'v-cyoa', sourceTemplateId: 'tpl-cyoa-choices', name: 'CYOA Choices', prompt: 'Offer', regexScripts: [regexScript('keep')] }),
                savedAgent({ id: 'u-regex', sourceTemplateId: 'tpl-regex', name: 'Regex helper', prompt: 'R', regexScripts: [] }),
            ];
            const result = await runSync({ templates, agents, settings: { levelUpStatsContextLinksVersion: 2 } });

            expect(writes()).toEqual([
                'save:u-regex',
                'save:v-cyoa',
                'save:w-credit',
                'save:x-impersonate',
                'delete:y-purged',
                'save:z-tracker',
            ]);
            expect(result.reported.filter(([, count]) => count > 0).map(([step]) => step)).toEqual([
                'cyoaChoiceRegex', 'templateCredits', 'promptTransformImpersonate', 'removedBundledAgents', 'trackerAutoLoop',
            ]);
        });

        test('a step that throws still lets later steps run and rejects with AggregateError', async () => {
            const templates = [template({ regexScripts: [regexScript('r1')], author: 'Alice' })];
            failNextSave = true;
            store.loadAgents([structuredClone(savedAgent({ author: 'Bob' }))]);
            const reported = [];
            const context = { templates, regexBundles: {}, persistState: jest.fn() };

            let caught = null;
            try {
                await sync.syncBundledAgents(context, (step, count) => reported.push([step, count]));
            } catch (error) {
                caught = error;
            }

            expect(caught).toBeInstanceOf(AggregateError);
            expect(caught.errors).toHaveLength(1);
            expect(caught.errors[0].message).toContain('Failed to save agent');
            expect(Object.fromEntries(reported)).toMatchObject({
                latestTemplateUpdates: 0,
                latestTemplateDuplicates: 0,
                cyoaChoiceRegex: 0,
                templateCredits: 1,
                trackerAutoLoop: 0,
                levelUpLinks: 0,
            });
            expect(savedCopy('saved-plain').author).toBe('Alice');
            expect(savedCopy('saved-plain').regexScripts).toEqual([]);
            expect(store.getAgentById('saved-plain').regexScripts).toEqual([]);
            expect(store.getGlobalSettings().trackerCompanionAutoLoopVersion).toBe(4);
            expect(store.getGlobalSettings().levelUpStatsContextLinksVersion).toBe(2);
            expect(context.persistState).toHaveBeenCalledTimes(2);
        });

        test('a failed version-gated step leaves its marker unwritten and retries cleanly on the next sync', async () => {
            const templates = [template({ id: 'tpl-regex', name: 'Regex helper', prompt: 'R', author: 'Alice', regexScripts: [regexScript('r1')] })];
            const trackerCompanion = savedAgent({
                id: 'tracker-fail', sourceTemplateId: '', name: 'Tracker', prompt: 'Track', category: 'tracker', execution: 'companion',
                companion: { trigger: 'manual', displayMode: 'card' },
            });
            const levelUp = savedAgent({
                id: 'level', sourceTemplateId: 'tpl-level-up-companion', name: 'level', prompt: 'level', category: 'companion', execution: 'companion',
                companion: { trigger: 'auto', displayMode: 'panel' },
            });
            store.loadAgents([
                structuredClone(savedAgent({ id: 'a-regex', sourceTemplateId: 'tpl-regex', name: 'Regex helper', prompt: 'R', author: 'Bob' })),
                structuredClone(trackerCompanion),
                structuredClone(levelUp),
            ]);
            store.setGlobalSettings({});
            const reported = [];
            const persistState = jest.fn();
            // Fail the credit save (save #2) and the tracker auto-loop save (save #3), while regex (save #1) and levelUp (save #4) succeed.
            let saves = 0;
            const okFetch = globalThis.fetch;
            globalThis.fetch = jest.fn(async (url, request) => {
                if (String(url).endsWith('/save')) {
                    saves++;
                    if (saves === 2 || saves === 3) return { ok: false };
                }
                return okFetch(url, request);
            });

            let caught = null;
            try {
                await sync.syncBundledAgents(
                    { templates, regexBundles: {}, persistState },
                    (step, count) => reported.push([step, count]),
                );
            } catch (error) {
                caught = error;
            }

            expect(caught).toBeInstanceOf(AggregateError);
            expect(caught.errors).toHaveLength(2);
            expect(writes()).toEqual(['save:a-regex', 'save:level']);
            const reportedSteps = reported.map(([step]) => step);
            expect(reportedSteps).not.toContain('templateCredits');
            expect(reportedSteps).not.toContain('trackerAutoLoop');
            expect(reportedSteps).toContain('cyoaChoiceRegex');
            expect(reportedSteps).toContain('levelUpLinks');
            expect(store.getAgentById('a-regex').author).toBe('Bob');
            expect(store.getAgentById('tracker-fail').companion.trigger).toBe('manual');
            expect(store.getGlobalSettings().trackerCompanionAutoLoopVersion).toBeUndefined();
            expect(store.getGlobalSettings().levelUpStatsContextLinksVersion).toBe(2);
            expect(persistState).toHaveBeenCalledTimes(1);

            globalThis.fetch = okFetch;
            const retryReported = [];
            await sync.syncBundledAgents(
                { templates, regexBundles: {}, persistState },
                (step, count) => retryReported.push([step, count]),
            );
            expect(writes()).toEqual(['save:a-regex', 'save:level', 'save:a-regex', 'save:tracker-fail']);
            expect(savedCopy('a-regex').author).toBe('Alice');
            expect(savedCopy('tracker-fail').companion.trigger).toBe('auto');
            expect(store.getGlobalSettings().trackerCompanionAutoLoopVersion).toBe(4);
            expect(Object.fromEntries(retryReported)).toMatchObject({
                templateCredits: 1,
                trackerAutoLoop: 1,
                levelUpLinks: 0,
            });
            expect(persistState).toHaveBeenCalledTimes(2);
        });
    });

    describe('the toasts of the extension entry', () => {
        // The tables sit in the entry file, which cannot be imported here.
        const readMessages = () => {
            const calls = [];
            const say = kind => (...args) => { calls.push([kind, ...args]); };
            const context = vm.createContext({ t: createI18nMock().t, toastr: { success: say('success'), warning: say('warning') } });
            loadDeclarations(context, 'scripts/extensions/in-chat-agents/index.js', ['BUNDLED_AGENT_SYNC_TOASTS', 'BUNDLED_AGENT_SYNC_NOTICES', 'announceBundledAgentSync']);
            return { calls, announce: context.announceBundledAgentSync, steps: vm.runInContext('[...Object.keys(BUNDLED_AGENT_SYNC_TOASTS), ...Object.keys(BUNDLED_AGENT_SYNC_NOTICES)]', context) };
        };
        const stepsWithoutToast = ['levelUpLinks'];

        test('every step that the module reports has a toast, and every toast belongs to a reported step', async () => {
            const { reported } = await runSync({ settings: { pathfinderEnabled: true } });
            const steps = reported.map(([step]) => step);
            const messages = readMessages();

            for (const step of steps) messages.announce(step, 2);
            expect(messages.calls).toHaveLength(steps.length - stepsWithoutToast.length);
            expect([...messages.steps].filter(step => !steps.includes(step))).toEqual([]);
            expect(steps.filter(step => !messages.steps.includes(step))).toEqual(stepsWithoutToast);
        });

        test('the notification centre keeps what an update did to the agents of the user, and a count of 1 reads as one', () => {
            const messages = readMessages();
            messages.announce('removedBundledAgents', 3);
            messages.announce('trackerAutoLoop', 1);
            messages.announce('removedBundledAgents', 0);
            expect(messages.calls).toEqual([
                ['warning', 'SillyBunny no longer includes these by default', '3 of your agents were deleted due to an update'],
                ['warning', 'Trackers among them now run after each reply', '1 companion agent has new settings due to an update'],
            ]);
        });
    });
});
