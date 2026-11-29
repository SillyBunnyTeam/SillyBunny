import { expect, test } from '@playwright/test';
import { testSetup } from './frontend/frontent-test-utils.js';
import { protectMaintainerServer } from './helpers/maintainer-server.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';
import {
    BUNDLED_INSTRUCT_MATRIX,
    GOLDEN_FIXTURE_MARKERS,
    GOLDEN_SCENARIOS,
    assertGoldenPrompt,
    extractPromptText,
    formatGoldenJson,
    loadGoldenFixture,
    shouldUpdateGoldenPrompts,
} from './util/golden-prompts.js';

test.use({
    serviceWorkers: 'block',
    contextOptions: {
        reducedMotion: 'reduce',
        timezoneId: 'UTC',
        locale: 'en-US',
    },
    viewport: { width: 1440, height: 900 },
});
test.describe.configure({ timeout: 120_000 });

const STARTUP_TIMEOUT = 30_000;
const GENERATION_TIMEOUT = 30_000;
const LOREBOOK_NAME = 'Golden Prompt Lorebook';
const POSITIONS_LOREBOOK_NAME = 'Golden Prompt Positions Lorebook';
const MOCK_REPLY = 'Golden mock reply acknowledged.';
const FIXTURE_SEND_EPOCH = Date.UTC(2026, 0, 15, 12, 0, 0);
const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

const SCENARIO_BY_ID = Object.fromEntries(GOLDEN_SCENARIOS.map(scenario => [scenario.id, scenario]));
const MATRIX_WITHOUT_LLAMA3 = BUNDLED_INSTRUCT_MATRIX.filter(
    entry => entry.instructPresetName !== 'Llama 3 Instruct',
);
const INSTRUCT_MATRIX_BATCHES = [
    MATRIX_WITHOUT_LLAMA3.slice(0, 10),
    MATRIX_WITHOUT_LLAMA3.slice(10, 20),
    MATRIX_WITHOUT_LLAMA3.slice(20, 29),
    MATRIX_WITHOUT_LLAMA3.slice(29),
];

const FULL_CHARACTER = Object.freeze({
    avatar: 'golden_lyra.png',
    name: GOLDEN_FIXTURE_MARKERS.charName,
    description: GOLDEN_FIXTURE_MARKERS.charDescription,
    personality: GOLDEN_FIXTURE_MARKERS.charPersonality,
    scenario: 'Rain taps against the leaded glass of Lyra\'s workshop while {{user}} brings a torn star chart to her bench.',
    first_mes: 'Lyra sets her loupe beside the brass compass and looks up at {{user}}. "Put the chart under the amber lamp before the ink runs."',
    mes_example: [
        '<START>',
        `{{user}}: ${GOLDEN_FIXTURE_MARKERS.charExampleUser}`,
        `{{char}}: ${GOLDEN_FIXTURE_MARKERS.charExampleAssistant}`,
    ].join('\n'),
    system_prompt: 'Stay strictly in character as {{char}}, grounding scenes in tactile workshop detail. {{original}}',
    post_history_instructions: 'End {{char}}\'s reply with a concrete physical action inside the workshop.',
});

const MINIMAL_CHARACTER = Object.freeze({
    avatar: 'golden_bramwell.png',
    name: GOLDEN_FIXTURE_MARKERS.minimalCharName,
    description: GOLDEN_FIXTURE_MARKERS.minimalDescription,
    personality: '',
    scenario: '',
    first_mes: GOLDEN_FIXTURE_MARKERS.minimalTurn0,
    mes_example: '',
    system_prompt: '',
    post_history_instructions: '',
});

const GOLDEN_GROUP = Object.freeze({
    id: 'golden-group-harbor',
    name: GOLDEN_FIXTURE_MARKERS.groupName,
    members: [FULL_CHARACTER.avatar, MINIMAL_CHARACTER.avatar],
    avatar_url: '',
    allow_self_responses: false,
    hideMutedSprites: false,
    // LIST strategy with APPEND mode produces one deterministic speaker turn with both member cards joined.
    activation_strategy: 1,
    generation_mode: 1,
    generation_mode_join_prefix: '',
    generation_mode_join_suffix: '',
    disabled_members: [],
    fav: false,
    chat_id: 'golden-chat-group-chat',
    chats: ['golden-chat-group-chat'],
});

function buildLorebookEntry({ uid, key, comment, content, order, position, depth = 4, outletName = '' }) {
    return {
        uid,
        key,
        keysecondary: [],
        comment,
        content,
        constant: false,
        vectorized: false,
        selective: false,
        selectiveLogic: 0,
        addMemo: false,
        order,
        position,
        disable: false,
        excludeRecursion: false,
        preventRecursion: false,
        delayUntilRecursion: false,
        probability: 100,
        useProbability: true,
        depth,
        outletName,
        group: '',
        groupOverride: false,
        groupWeight: 100,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        useGroupScoring: null,
        automationId: '',
        role: 0,
        sticky: 0,
        cooldown: 0,
        delay: 0,
    };
}

const GOLDEN_LOREBOOK = Object.freeze({
    entries: {
        0: buildLorebookEntry({
            uid: 0,
            key: ['astrolabe'],
            comment: 'Before char triggered by astrolabe',
            content: GOLDEN_FIXTURE_MARKERS.worldInfoBefore,
            order: 100,
            position: 0,
        }),
        1: buildLorebookEntry({
            uid: 1,
            key: ['lantern'],
            comment: 'After char triggered by lantern',
            content: GOLDEN_FIXTURE_MARKERS.worldInfoAfter,
            order: 90,
            position: 1,
        }),
        2: buildLorebookEntry({
            uid: 2,
            key: ['beacon'],
            comment: 'At depth 1 triggered by beacon in sent message',
            content: GOLDEN_FIXTURE_MARKERS.worldInfoAtDepth,
            order: 80,
            position: 4,
            depth: 1,
        }),
        3: buildLorebookEntry({
            uid: 3,
            key: ['glacier'],
            comment: 'Untriggered control entry',
            content: GOLDEN_FIXTURE_MARKERS.worldInfoUntriggered,
            order: 70,
            position: 0,
        }),
    },
});

const WORLD_INFO_POSITIONS_LOREBOOK = Object.freeze({
    entries: {
        ...GOLDEN_LOREBOOK.entries,
        4: buildLorebookEntry({
            uid: 4,
            key: ['parchment'],
            comment: 'Before Author Note triggered by parchment',
            content: GOLDEN_FIXTURE_MARKERS.worldInfoAnTop,
            order: 85,
            position: 2,
        }),
        5: buildLorebookEntry({
            uid: 5,
            key: ['divider'],
            comment: 'After Author Note triggered by divider',
            content: GOLDEN_FIXTURE_MARKERS.worldInfoAnBottom,
            order: 84,
            position: 3,
        }),
        6: buildLorebookEntry({
            uid: 6,
            key: ['squall'],
            comment: 'Outlet harbor_dossier triggered by squall',
            content: GOLDEN_FIXTURE_MARKERS.worldInfoOutlet,
            order: 83,
            position: 7,
            outletName: GOLDEN_FIXTURE_MARKERS.worldInfoOutletName,
        }),
    },
});

const FULL_AUTHORS_NOTE_METADATA = Object.freeze({
    note_prompt: GOLDEN_FIXTURE_MARKERS.authorsNote,
    note_depth: 2,
    note_interval: 1,
    note_position: 1,
    note_role: 0,
});

const FULL_CHAT_HISTORY = Object.freeze([
    {
        name: GOLDEN_FIXTURE_MARKERS.charName,
        is_user: false,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH,
        mes: GOLDEN_FIXTURE_MARKERS.chatTurn0,
        extra: {},
    },
    {
        name: GOLDEN_FIXTURE_MARKERS.userName,
        is_user: true,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH + 60_000,
        mes: GOLDEN_FIXTURE_MARKERS.chatTurn1,
        extra: {},
    },
    {
        name: GOLDEN_FIXTURE_MARKERS.charName,
        is_user: false,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH + 120_000,
        mes: GOLDEN_FIXTURE_MARKERS.chatTurn2,
        extra: {},
    },
]);

const EXTENDED_CHAT_HISTORY = Object.freeze([
    ...FULL_CHAT_HISTORY,
    {
        name: GOLDEN_FIXTURE_MARKERS.userName,
        is_user: true,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH + 180_000,
        mes: GOLDEN_FIXTURE_MARKERS.chatTurn3,
        extra: {},
    },
    {
        name: GOLDEN_FIXTURE_MARKERS.charName,
        is_user: false,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH + 240_000,
        mes: GOLDEN_FIXTURE_MARKERS.chatTurn4,
        extra: {},
    },
]);

const MINIMAL_CHAT_HISTORY = Object.freeze([
    {
        name: GOLDEN_FIXTURE_MARKERS.minimalCharName,
        is_user: false,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH,
        mes: GOLDEN_FIXTURE_MARKERS.minimalTurn0,
        extra: {},
    },
]);

const GROUP_CHAT_HISTORY = Object.freeze([
    {
        name: GOLDEN_FIXTURE_MARKERS.charName,
        is_user: false,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH,
        mes: GOLDEN_FIXTURE_MARKERS.chatTurn0,
        original_avatar: FULL_CHARACTER.avatar,
        extra: {},
    },
    {
        name: GOLDEN_FIXTURE_MARKERS.minimalCharName,
        is_user: false,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH + 60_000,
        mes: GOLDEN_FIXTURE_MARKERS.groupBramwellTurn,
        original_avatar: MINIMAL_CHARACTER.avatar,
        extra: {},
    },
    {
        name: GOLDEN_FIXTURE_MARKERS.userName,
        is_user: true,
        is_system: false,
        send_date: FIXTURE_SEND_EPOCH + 120_000,
        mes: GOLDEN_FIXTURE_MARKERS.chatTurn1,
        extra: {},
    },
]);

function buildCharacterCard(card, chatId) {
    const data = {
        name: card.name,
        description: card.description,
        personality: card.personality,
        scenario: card.scenario,
        first_mes: card.first_mes,
        mes_example: card.mes_example,
        creator_notes: '',
        system_prompt: card.system_prompt,
        post_history_instructions: card.post_history_instructions,
        alternate_greetings: [],
        group_only_greetings: [],
        tags: [],
        creator: 'GoldenPromptSuite',
        character_version: '1.0',
        extensions: {
            fav: false,
            talkativeness: 0.5,
            depth_prompt: {
                prompt: '',
                depth: 4,
                role: 'system',
            },
        },
    };
    return {
        ...data,
        avatar: card.avatar,
        chat: chatId,
        create_date: '2026-01-15@12h00m00s000ms',
        data,
        shallow: false,
        json_data: JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data }),
    };
}

function buildDeterministicOaiSettings(serverData, overrides = {}, promptTransform = null) {
    const defaultIndex = Array.isArray(serverData.openai_setting_names)
        ? serverData.openai_setting_names.indexOf('Default')
        : serverData.openai_setting_names?.Default;
    const rawPreset = defaultIndex !== undefined && defaultIndex >= 0
        ? serverData.openai_settings?.[defaultIndex]
        : null;
    const parsedPreset = typeof rawPreset === 'string' ? JSON.parse(rawPreset) : (rawPreset ?? {});
    const basePrompts = structuredClone(parsedPreset.prompts ?? []);
    const prompts = typeof promptTransform === 'function' ? promptTransform(basePrompts) : basePrompts;

    return {
        preset_settings_openai: 'Default',
        temp_openai: 0.8,
        freq_pen_openai: 0,
        pres_pen_openai: 0,
        top_p_openai: 0.95,
        top_k_openai: 0,
        min_p_openai: 0,
        top_a_openai: 0,
        repetition_penalty_openai: 1,
        stream_openai: false,
        openai_max_context: 8192,
        openai_max_tokens: 300,
        prompts,
        prompt_order: structuredClone(parsedPreset.prompt_order ?? []),
        send_if_empty: '',
        impersonation_prompt: parsedPreset.impersonation_prompt ?? '',
        new_chat_prompt: parsedPreset.new_chat_prompt ?? '[Start a new Chat]',
        new_group_chat_prompt: parsedPreset.new_group_chat_prompt ?? '[Start a new group chat. Group members: {{group}}]',
        new_example_chat_prompt: parsedPreset.new_example_chat_prompt ?? '[Example Chat]',
        continue_nudge_prompt: parsedPreset.continue_nudge_prompt ?? '[Continue your last message without repeating its original content.]',
        bias_preset_selected: 'Default (none)',
        bias_presets: { 'Default (none)': [] },
        wi_format: parsedPreset.wi_format ?? '{0}',
        scenario_format: parsedPreset.scenario_format ?? '{{scenario}}',
        personality_format: parsedPreset.personality_format ?? '{{personality}}',
        group_nudge_prompt: parsedPreset.group_nudge_prompt ?? '[Write the next reply only as {{char}}.]',
        chat_completion_source: 'openai',
        openai_model: 'gpt-4o',
        claude_model: 'claude-sonnet-4-5-20250929',
        claude_disable_temperature: false,
        claude_disable_top_p: false,
        reverse_proxy: '',
        proxy_password: '',
        max_context_unlocked: true,
        show_external_models: false,
        assistant_prefill: '',
        assistant_impersonation: '',
        use_sysprompt: false,
        squash_system_messages: false,
        media_inlining: true,
        bypass_status_check: false,
        continue_prefill: false,
        continue_postfix: ' ',
        function_calling: false,
        names_behavior: 0,
        custom_prompt_post_processing: '',
        show_thoughts: false,
        auto_append_reasoning_tags: false,
        reasoning_effort: 'none',
        verbosity: 'auto',
        enable_web_search: false,
        request_images: false,
        request_image_resolution: '1K',
        request_image_aspect_ratio: '1:1',
        seed: 42,
        n: 1,
        model_sampling_policies: { version: 1, targets: {} },
        ...overrides,
    };
}

function buildDeterministicTextGenSettings(overrides = {}) {
    return {
        type: 'llamacpp',
        preset: 'Default',
        llamacpp_model: 'llama-3.1-8b-instruct',
        server_urls: {
            llamacpp: 'http://127.0.0.1:8080',
        },
        streaming: false,
        temp: 0.8,
        temperature_last: true,
        top_p: 0.95,
        top_k: 40,
        top_a: 0,
        tfs: 1,
        epsilon_cutoff: 0,
        eta_cutoff: 0,
        typical_p: 1,
        min_p: 0.05,
        rep_pen: 1.1,
        rep_pen_range: 1024,
        rep_pen_decay: 0,
        rep_pen_slope: 1,
        no_repeat_ngram_size: 0,
        penalty_alpha: 0,
        num_beams: 1,
        length_penalty: 1,
        min_length: 0,
        encoder_rep_pen: 1,
        freq_pen: 0,
        presence_pen: 0,
        skew: 0,
        do_sample: true,
        early_stopping: false,
        dynatemp: false,
        min_temp: 0,
        max_temp: 2,
        dynatemp_exponent: 1,
        smoothing_factor: 0,
        smoothing_curve: 1,
        dry_allowed_length: 2,
        dry_multiplier: 0,
        dry_base: 1.75,
        dry_sequence_breakers: '["\\n", ":", "\\"", "*"]',
        dry_penalty_last_n: 0,
        max_tokens_second: 0,
        seed: 42,
        add_bos_token: true,
        stopping_strings: [],
        ban_eos_token: false,
        skip_special_tokens: true,
        include_reasoning: false,
        mirostat_mode: 0,
        mirostat_tau: 5,
        mirostat_eta: 0.1,
        guidance_scale: 1,
        negative_prompt: '',
        grammar_string: '',
        json_schema: null,
        json_schema_allow_empty: false,
        banned_tokens: '',
        global_banned_tokens: '',
        send_banned_tokens: true,
        samplers: ['top_k', 'tfs_z', 'typical_p', 'top_p', 'min_p', 'temperature'],
        ignore_eos_token: false,
        spaces_between_special_tokens: true,
        speculative_ngram: false,
        logit_bias: [],
        n: 1,
        bypass_status_check: false,
        xtc_threshold: 0.1,
        xtc_probability: 0,
        nsigma: 0,
        min_keep: 0,
        adaptive_target: -0.01,
        adaptive_decay: 0.9,
        ...overrides,
    };
}

/**
 * Boots SillyBunny with fixed clock, mocked persistence routes, and deterministic settings,
 * then opens the fixture character or group and returns the captured generation buffer.
 * @param {import('@playwright/test').Page} page
 * @param {object} config
 */
async function bootGoldenPage(page, config) {
    const {
        mainApi,
        chatId,
        character = FULL_CHARACTER,
        extraCharacters = [],
        group = null,
        chatHistory,
        chatMetadata = {},
        personaDescription = GOLDEN_FIXTURE_MARKERS.personaDescription,
        useWorldInfo = true,
        worldInfoDepth = 4,
        lorebookName = LOREBOOK_NAME,
        lorebookData = GOLDEN_LOREBOOK,
        oaiOverrides = {},
        oaiPromptTransform = null,
        textGenOverrides = {},
        powerUserOverrides = {},
        instructEnabled = false,
        instructPresetName = 'Alpaca',
        instructOverrides = {},
        contextPresetName = 'Default',
        contextOverrides = {},
        syspromptOverrides = {},
        customStoppingStrings = '',
        onlineModelLabel,
    } = config;

    const captured = [];
    const fixtureCards = [
        buildCharacterCard(character, chatId),
        ...extraCharacters.map(extra => buildCharacterCard(extra, `${chatId}-${extra.avatar}`)),
    ];
    const fixtureAvatars = new Set(fixtureCards.map(card => card.avatar));
    const cardByAvatar = new Map(fixtureCards.map(card => [card.avatar, card]));

    await protectMaintainerServer(page);
    // Freeze Date.now() / new Date() before boot so time macros stay stable while real UI timers still fire.
    await page.clock.setFixedTime(new Date(FIXTURE_SEND_EPOCH));

    await page.route('**/api/settings/get', async (route) => {
        const data = await fetchJsonOrSkip(route);
        if (!data) return;

        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        applyWelcomeSettings(settings);

        settings.username = GOLDEN_FIXTURE_MARKERS.userName;
        settings.user_avatar = 'user-default.png';
        settings.active_character = null;
        settings.active_group = null;
        settings.main_api = mainApi;
        settings.amount_gen = 300;
        settings.max_context = 8192;

        settings.world_info_settings = {
            world_info: {
                globalSelect: useWorldInfo ? [lorebookName] : [],
            },
            world_info_depth: worldInfoDepth,
            world_info_min_activations: 0,
            world_info_min_activations_depth_max: 0,
            world_info_budget: 25,
            world_info_include_names: true,
            world_info_recursive: false,
            world_info_overflow_alert: false,
            world_info_case_sensitive: false,
            world_info_match_whole_words: true,
            world_info_use_group_scoring: false,
            world_info_character_strategy: 1,
            world_info_budget_cap: 0,
            world_info_max_recursion_steps: 0,
            world_info_timed_effects: false,
        };

        const instructPreset = data.instruct?.find(entry => entry.name === instructPresetName);
        const contextPreset = data.context?.find(entry => entry.name === contextPresetName);
        if (!instructPreset) {
            throw new Error(`Bundled instruct preset "${instructPresetName}" not found in /api/settings/get.`);
        }
        if (!contextPreset) {
            throw new Error(`Bundled context preset "${contextPresetName}" not found in /api/settings/get.`);
        }

        const instructFields = { ...instructPreset };
        delete instructFields.name;
        const contextFields = { ...contextPreset };
        delete contextFields.name;

        settings.power_user = {
            ...settings.power_user,
            world_import_dialog: false,
            reduced_motion: true,
            tokenizer: 99,
            token_padding: 64,
            collapse_newlines: false,
            pin_examples: false,
            strip_examples: false,
            trim_sentences: false,
            always_force_name2: true,
            user_prompt_bias: '',
            show_user_prompt_bias: true,
            console_log_prompts: false,
            prefer_character_prompt: true,
            prefer_character_jailbreak: true,
            continue_on_send: false,
            trim_spaces: true,
            request_token_probabilities: false,
            experimental_macro_engine: true,
            auto_fix_generated_markdown: false,
            custom_stopping_strings: customStoppingStrings,
            custom_stopping_strings_macro: true,
            instruct_derived: false,
            context_derived: false,
            context_size_derived: false,
            model_templates_mappings: {},
            start_reply_with: '',
            personas: {
                'user-default.png': GOLDEN_FIXTURE_MARKERS.userName,
            },
            default_persona: 'user-default.png',
            persona_descriptions: {
                'user-default.png': {
                    description: personaDescription,
                    position: 0,
                    depth: 2,
                    role: 0,
                    lorebook: '',
                    title: '',
                    appendices: [],
                    activeAppendices: {},
                },
            },
            persona_description: personaDescription,
            persona_description_position: 0,
            persona_description_depth: 2,
            persona_description_role: 0,
            persona_description_lorebook: '',
            instruct: {
                ...instructFields,
                preset: instructPresetName,
                enabled: instructEnabled,
                bind_to_context: false,
                ...instructOverrides,
            },
            context: {
                ...contextFields,
                preset: contextPresetName,
                ...contextOverrides,
            },
            sysprompt: {
                enabled: true,
                name: 'Neutral - Chat',
                content: 'Write {{char}}\'s next reply in a fictional chat between {{char}} and {{user}}.',
                post_history: '',
                ...syspromptOverrides,
            },
            reasoning: {
                ...(settings.power_user?.reasoning ?? {}),
                auto_parse: false,
                auto_expand: false,
                show_hidden: false,
                add_to_prompts: false,
                max_additions: 0,
                prefix: '',
                suffix: '',
                separator: '\n\n',
                name: 'Blank',
            },
            ...powerUserOverrides,
        };

        settings.oai_settings = buildDeterministicOaiSettings(data, oaiOverrides, oaiPromptTransform);
        settings.textgenerationwebui_settings = buildDeterministicTextGenSettings(textGenOverrides);
        settings.extension_settings = {
            ...(settings.extension_settings ?? {}),
            note: {
                default: '',
                chara: [],
                wiAddition: [],
                allowWIScan: false,
            },
            cfg: {
                global: { guidance_scale: 1, negative_prompt: '' },
                chara: [],
            },
            vectors: {
                ...(settings.extension_settings?.vectors ?? {}),
                enabled: false,
                enabled_chats: false,
            },
            regex: [],
        };

        const worldNames = Array.isArray(data.world_names) ? [...data.world_names] : [];
        if (!worldNames.includes(lorebookName)) {
            worldNames.push(lorebookName);
        }

        return route.fulfill({
            json: {
                ...data,
                world_names: worldNames,
                settings: JSON.stringify(settings),
            },
        });
    });

    await page.route('**/api/characters/all', async (route) => {
        const data = await fetchJsonOrSkip(route);
        if (!data) return;
        const filtered = data.filter(entry => !fixtureAvatars.has(entry.avatar));
        return route.fulfill({ json: [...filtered, ...fixtureCards] });
    });

    await page.route('**/api/characters/get', async (route) => {
        const body = route.request().postDataJSON();
        const card = cardByAvatar.get(body?.avatar_url);
        if (card) {
            return route.fulfill({ json: card });
        }
        return route.fallback();
    });

    for (const card of fixtureCards) {
        await page.route(`**/characters/${card.avatar}*`, route => route.fulfill({
            status: 200,
            contentType: 'image/png',
            body: TINY_PNG,
        }));
    }

    await page.route(/\/thumbnail\?/, (route) => {
        const url = route.request().url();
        for (const avatar of fixtureAvatars) {
            if (url.includes(encodeURIComponent(avatar)) || url.includes(avatar)) {
                return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
            }
        }
        return route.fallback();
    });

    await page.route('**/api/chats/get', (route) => {
        const body = route.request().postDataJSON();
        const card = cardByAvatar.get(body?.avatar_url);
        if (card) {
            return route.fulfill({
                json: [
                    {
                        chat_metadata: chatMetadata,
                        user_name: GOLDEN_FIXTURE_MARKERS.userName,
                        character_name: card.name,
                        create_date: '2026-01-15@12h00m00s000ms',
                    },
                    ...chatHistory,
                ],
            });
        }
        return route.fallback();
    });

    await page.route('**/api/characters/chats', (route) => {
        const body = route.request().postDataJSON();
        if (fixtureAvatars.has(body?.avatar_url)) {
            return route.fulfill({
                json: [{
                    file_name: `${chatId}.jsonl`,
                    file_id: chatId,
                    file_size: '1kb',
                    chat_items: chatHistory.length,
                    mes: chatHistory.at(-1)?.mes ?? '',
                    last_mes: FIXTURE_SEND_EPOCH,
                }],
            });
        }
        return route.fallback();
    });

    if (group) {
        await page.route('**/api/groups/all', async (route) => {
            const data = await fetchJsonOrSkip(route);
            if (!data) return;
            const filtered = data.filter(entry => entry.id !== group.id);
            return route.fulfill({ json: [...filtered, group] });
        });

        await page.route('**/api/chats/group/info', (route) => {
            const body = route.request().postDataJSON();
            if (body?.id === group.chat_id) {
                return route.fulfill({
                    status: 200,
                    json: {
                        file_name: `${group.chat_id}.jsonl`,
                        file_size: '1kb',
                        chat_items: chatHistory.length,
                        last_mes: FIXTURE_SEND_EPOCH,
                    },
                });
            }
            return route.fallback();
        });

        // Registered after protectMaintainerServer so this fixture handler wins via Playwright LIFO routing.
        await page.route('**/api/chats/group/get', (route) => {
            const body = route.request().postDataJSON();
            if (body?.id === group.chat_id) {
                return route.fulfill({
                    json: [
                        {
                            chat_metadata: chatMetadata,
                            user_name: GOLDEN_FIXTURE_MARKERS.userName,
                            character_name: group.name,
                            create_date: '2026-01-15@12h00m00s000ms',
                        },
                        ...chatHistory,
                    ],
                });
            }
            return route.fallback();
        });
    }

    await page.route('**/api/worldinfo/get', (route) => {
        const body = route.request().postDataJSON();
        if (body?.name === lorebookName) {
            return route.fulfill({ json: lorebookData });
        }
        return route.fallback();
    });

    await page.route('**/api/vector/**', route => route.fulfill({
        json: route.request().url().endsWith('/list') ? [] : { hashes: [], metadata: [] },
    }));

    await page.route('**/api/backends/chat-completions/status', route => route.fulfill({
        json: { data: [{ id: onlineModelLabel }] },
    }));

    await page.route('**/api/backends/text-completions/status', route => route.fulfill({
        json: { result: onlineModelLabel, data: [{ id: onlineModelLabel }] },
    }));

    await page.route('**/api/backends/text-completions/props', route => route.fulfill({ json: {} }));

    await page.route('**/api/backends/chat-completions/generate', (route) => {
        const body = route.request().postDataJSON();
        captured.push({ endpoint: '/api/backends/chat-completions/generate', body });

        if (body?.chat_completion_source === 'claude') {
            return route.fulfill({
                json: {
                    id: 'msg_golden_mock',
                    type: 'message',
                    role: 'assistant',
                    model: body.model,
                    content: [{ type: 'text', text: MOCK_REPLY }],
                    stop_reason: 'end_turn',
                },
            });
        }

        return route.fulfill({
            json: {
                id: 'chatcmpl_golden_mock',
                object: 'chat.completion',
                model: body?.model ?? onlineModelLabel,
                choices: [{
                    index: 0,
                    message: { role: 'assistant', content: MOCK_REPLY },
                    finish_reason: 'stop',
                }],
            },
        });
    });

    await page.route('**/api/backends/text-completions/generate', (route) => {
        const body = route.request().postDataJSON();
        captured.push({ endpoint: '/api/backends/text-completions/generate', body });
        return route.fulfill({
            json: {
                id: 'cmpl_golden_mock',
                object: 'text_completion',
                model: body?.model ?? onlineModelLabel,
                choices: [{
                    index: 0,
                    text: MOCK_REPLY,
                    finish_reason: 'stop',
                }],
            },
        });
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await testSetup.waitForAppReady({ page });

    await page.evaluate(() => {
        window.__goldenErrors = [];
        const originalError = window.toastr.error.bind(window.toastr);
        window.toastr.error = (...args) => {
            window.__goldenErrors.push(args.map(arg => String(arg ?? '')).join(' '));
            return originalError(...args);
        };
    });

    await page.waitForFunction(({ avatars, groupId }) => {
        const context = window.SillyTavern?.getContext?.();
        if (!Array.isArray(context?.characters)) return false;
        const hasChars = avatars.every(avatar => context.characters.some(entry => entry.avatar === avatar));
        if (!hasChars) return false;
        if (groupId) {
            return Array.isArray(context.groups) && context.groups.some(entry => entry.id === groupId);
        }
        return true;
    }, { avatars: [...fixtureAvatars], groupId: group?.id ?? null }, { timeout: STARTUP_TIMEOUT });

    if (group) {
        await page.evaluate(async ({ groupId, modelLabel }) => {
            const [script, groupChats] = await Promise.all([
                import('/script.js'),
                import('/scripts/group-chats.js'),
            ]);
            const opened = await groupChats.openGroupById(groupId, { switchMenu: false });
            if (!opened) {
                throw new Error(`Fixture group "${groupId}" could not be opened.`);
            }
            script.setOnlineStatus(modelLabel);
        }, { groupId: group.id, modelLabel: onlineModelLabel });
    } else {
        await page.evaluate(async ({ avatar, modelLabel }) => {
            const script = await import('/script.js');
            const characterId = script.characters.findIndex(entry => entry.avatar === avatar);
            if (characterId < 0) {
                throw new Error(`Fixture character "${avatar}" was not loaded.`);
            }
            await script.selectCharacterById(characterId, { switchMenu: false });
            script.setOnlineStatus(modelLabel);
        }, { avatar: character.avatar, modelLabel: onlineModelLabel });
    }

    await expect(page.locator('#send_textarea')).toBeVisible({ timeout: STARTUP_TIMEOUT });
    await expect(page.locator('#send_but')).toBeVisible({ timeout: STARTUP_TIMEOUT });
    await expect.poll(
        () => page.evaluate(() => window.SillyTavern.getContext().chat.length),
        { timeout: STARTUP_TIMEOUT },
    ).toBe(chatHistory.length);

    return { captured };
}

function assertCapturedScenario(caseId, captured, { writeFixture = true } = {}) {
    const scenario = SCENARIO_BY_ID[caseId];
    expect(scenario, `missing scenario registration for ${caseId}`).toBeDefined();
    expect(captured).toHaveLength(1);
    expect(captured[0].endpoint).toBe(scenario.endpoint);

    const requestBody = captured[0].body;
    const promptText = extractPromptText(requestBody);
    expect(promptText.length).toBeGreaterThan(0);

    for (const snippet of scenario.requiredSnippets) {
        expect(promptText, `expected snippet in ${caseId}`).toContain(snippet);
    }
    for (const forbidden of scenario.forbiddenSnippets) {
        expect(promptText, `unexpected snippet in ${caseId}`).not.toContain(forbidden);
    }

    if (writeFixture) {
        const result = assertGoldenPrompt(caseId, requestBody);
        expect(result.matched).toBe(true);
    }
    return requestBody;
}

async function runGoldenScenario(page, config) {
    const { captured } = await bootGoldenPage(page, config);
    const expectedTotalMessages = config.chatHistory.length + 2;

    await page.locator('#send_textarea').fill(config.userMessage);
    await page.locator('#send_but').click();

    await expect.poll(() => captured.length, { timeout: GENERATION_TIMEOUT }).toBe(1);
    await expect.poll(
        () => page.evaluate(() => ({
            length: window.SillyTavern.getContext().chat.length,
            lastMessage: window.SillyTavern.getContext().chat.at(-1)?.mes ?? '',
            generating: document.body.dataset.generating === 'true',
        })),
        { timeout: GENERATION_TIMEOUT },
    ).toEqual({
        length: expectedTotalMessages,
        lastMessage: MOCK_REPLY,
        generating: false,
    });

    const errors = await page.evaluate(() => window.__goldenErrors);
    expect(errors).toEqual([]);

    return assertCapturedScenario(config.caseId, captured);
}

/**
 * Resets chat, metadata, and baseline power_user settings on a booted Text Completion page,
 * then applies the requested context and instruct presets through the real select handlers.
 * @param {import('@playwright/test').Page} page
 * @param {{ instructPresetName: string, contextPresetName: string }} target
 * @param {Array<Record<string, any>>} captured
 */
async function runBatchedInstructTemplate(page, target, captured) {
    captured.length = 0;

    await page.evaluate(async ({ instructPresetName, contextPresetName, initialChat, initialMetadata }) => {
        window.__goldenErrors = [];
        const [script, powerUserMod] = await Promise.all([
            import('/script.js'),
            import('/scripts/power-user.js'),
        ]);

        const baseline = window.__goldenBaselinePowerUser;
        const { power_user } = powerUserMod;
        Object.assign(power_user, structuredClone(baseline));
        // Clear selected preset names so the real select change handlers always re-apply every control.
        power_user.context.preset = '';
        power_user.instruct.preset = '';

        $('#context_presets').val(contextPresetName).trigger('change');
        $('#instruct_presets').val(instructPresetName).trigger('change');

        if (power_user.context.preset !== contextPresetName) {
            throw new Error(`Failed to apply context preset "${contextPresetName}" (got "${power_user.context.preset}").`);
        }
        if (power_user.instruct.preset !== instructPresetName) {
            throw new Error(`Failed to apply instruct preset "${instructPresetName}" (got "${power_user.instruct.preset}").`);
        }
        if (!power_user.instruct.enabled) {
            throw new Error(`Instruct mode was not enabled for preset "${instructPresetName}".`);
        }

        script.chat.splice(0, script.chat.length, ...structuredClone(initialChat));
        $('#chat').empty();
        await script.printMessages();
        script.updateChatMetadata(structuredClone(initialMetadata), true);
    }, {
        instructPresetName: target.instructPresetName,
        contextPresetName: target.contextPresetName,
        initialChat: FULL_CHAT_HISTORY,
        initialMetadata: FULL_AUTHORS_NOTE_METADATA,
    });

    await page.locator('#send_textarea').fill(GOLDEN_FIXTURE_MARKERS.chatTurn3);
    await page.locator('#send_but').click();

    await expect.poll(() => captured.length, { timeout: GENERATION_TIMEOUT }).toBe(1);
    await expect.poll(
        () => page.evaluate(() => ({
            length: window.SillyTavern.getContext().chat.length,
            lastMessage: window.SillyTavern.getContext().chat.at(-1)?.mes ?? '',
            generating: document.body.dataset.generating === 'true',
        })),
        { timeout: GENERATION_TIMEOUT },
    ).toEqual({
        length: FULL_CHAT_HISTORY.length + 2,
        lastMessage: MOCK_REPLY,
        generating: false,
    });

    const errors = await page.evaluate(() => window.__goldenErrors);
    expect(errors).toEqual([]);

    return captured[0].body;
}

async function runInstructMatrixBatch(page, batchIndex, batchEntries, { verifyParity = false } = {}) {
    const { captured } = await bootGoldenPage(page, {
        mainApi: 'textgenerationwebui',
        chatId: `golden-chat-tc-matrix-batch-${batchIndex + 1}`,
        character: FULL_CHARACTER,
        chatHistory: FULL_CHAT_HISTORY,
        chatMetadata: FULL_AUTHORS_NOTE_METADATA,
        personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
        useWorldInfo: true,
        instructEnabled: true,
        instructPresetName: 'Llama 3 Instruct',
        contextPresetName: 'Llama 3 Instruct',
        onlineModelLabel: 'llama-3.1-8b-instruct',
    });

    await page.evaluate(async () => {
        const { power_user } = await import('/scripts/power-user.js');
        window.__goldenBaselinePowerUser = structuredClone(power_user);
    });

    let preBatchLlama3Json = null;
    if (verifyParity) {
        const preBody = await runBatchedInstructTemplate(
            page,
            { instructPresetName: 'Llama 3 Instruct', contextPresetName: 'Llama 3 Instruct' },
            captured,
        );
        preBatchLlama3Json = formatGoldenJson(preBody);
    }

    for (const entry of batchEntries) {
        const body = await runBatchedInstructTemplate(page, entry, captured);
        assertCapturedScenario(entry.id, captured);
        expect(typeof body.prompt).toBe('string');
        expect(body.api_type).toBe('llamacpp');
        expect(Array.isArray(body.stop)).toBe(true);
        expect(Array.isArray(body.stopping_strings)).toBe(true);
    }

    if (verifyParity) {
        // Re-running Llama 3 Instruct after templates with single_line, names_behavior, and alignment
        // overrides proves the batch reset leaks zero state and matches the standalone fixture byte for byte.
        const postBody = await runBatchedInstructTemplate(
            page,
            { instructPresetName: 'Llama 3 Instruct', contextPresetName: 'Llama 3 Instruct' },
            captured,
        );
        const postBatchLlama3Json = formatGoldenJson(postBody);
        expect(postBatchLlama3Json).toBe(preBatchLlama3Json);

        if (!shouldUpdateGoldenPrompts()) {
            const standaloneLlama3Json = formatGoldenJson(loadGoldenFixture('text-completion-instruct-llama3'));
            expect(postBatchLlama3Json).toBe(standaloneLlama3Json);
        }
    }

    return batchEntries.length;
}

test.describe('Golden prompt assembly', () => {
    test('Chat Completion: Standard OpenAI (full assembly) @smoke', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-openai-full',
            mainApi: 'openai',
            chatId: 'golden-chat-openai-full',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            oaiOverrides: {
                chat_completion_source: 'openai',
                openai_model: 'gpt-4o',
                use_sysprompt: false,
                squash_system_messages: false,
            },
            onlineModelLabel: 'gpt-4o',
        });

        expect(Array.isArray(body.messages)).toBe(true);
        expect(body.chat_completion_source).toBe('openai');
        expect(body.model).toBe('gpt-4o');
    });

    test('Chat Completion: Claude / Anthropic source', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-claude-anthropic',
            mainApi: 'openai',
            chatId: 'golden-chat-claude-anthropic',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            oaiOverrides: {
                chat_completion_source: 'claude',
                claude_model: 'claude-sonnet-4-5-20250929',
                top_k_openai: 40,
                use_sysprompt: true,
                squash_system_messages: true,
                assistant_prefill: '{{char}} sets the divider down and replies:',
            },
            customStoppingStrings: JSON.stringify(['\n{{user}}:', '###']),
            onlineModelLabel: 'claude-sonnet-4-5-20250929',
        });

        expect(Array.isArray(body.messages)).toBe(true);
        expect(body.chat_completion_source).toBe('claude');
        expect(body.use_sysprompt).toBe(true);
        expect(body.assistant_prefill).toBe(GOLDEN_FIXTURE_MARKERS.claudePrefill);
        expect(body.stop).toEqual(['\nRowan Hale:', '###']);
    });

    test('Chat Completion: Minimal / Clean defaults', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-minimal-defaults',
            mainApi: 'openai',
            chatId: 'golden-chat-minimal-defaults',
            character: MINIMAL_CHARACTER,
            chatHistory: MINIMAL_CHAT_HISTORY,
            chatMetadata: {},
            userMessage: GOLDEN_FIXTURE_MARKERS.minimalTurn1,
            personaDescription: '',
            useWorldInfo: false,
            oaiOverrides: {
                chat_completion_source: 'openai',
                openai_model: 'gpt-4o',
                use_sysprompt: false,
                squash_system_messages: false,
            },
            onlineModelLabel: 'gpt-4o',
        });

        expect(Array.isArray(body.messages)).toBe(true);
        expect(body.messages.every(message => typeof message.content === 'string' && message.content.trim().length > 0)).toBe(true);
    });

    test('Chat Completion: Author\'s Note at depth 0', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-authors-note-depth-0',
            mainApi: 'openai',
            chatId: 'golden-chat-an-depth-0',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: { ...FULL_AUTHORS_NOTE_METADATA, note_depth: 0 },
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            onlineModelLabel: 'gpt-4o',
        });

        const promptText = extractPromptText(body);
        expect(promptText.indexOf(GOLDEN_FIXTURE_MARKERS.chatTurn3)).toBeLessThan(
            promptText.indexOf(GOLDEN_FIXTURE_MARKERS.authorsNote),
        );
    });

    test('Chat Completion: Author\'s Note at depth 1', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-authors-note-depth-1',
            mainApi: 'openai',
            chatId: 'golden-chat-an-depth-1',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: { ...FULL_AUTHORS_NOTE_METADATA, note_depth: 1 },
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            onlineModelLabel: 'gpt-4o',
        });

        const promptText = extractPromptText(body);
        expect(promptText.indexOf(GOLDEN_FIXTURE_MARKERS.chatTurn2)).toBeLessThan(
            promptText.indexOf(GOLDEN_FIXTURE_MARKERS.authorsNote),
        );
        expect(promptText.indexOf(GOLDEN_FIXTURE_MARKERS.authorsNote)).toBeLessThan(
            promptText.indexOf(GOLDEN_FIXTURE_MARKERS.chatTurn3),
        );
    });

    test('Chat Completion: Author\'s Note at depth 4', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-authors-note-depth-4',
            mainApi: 'openai',
            chatId: 'golden-chat-an-depth-4',
            character: FULL_CHARACTER,
            chatHistory: EXTENDED_CHAT_HISTORY,
            chatMetadata: { ...FULL_AUTHORS_NOTE_METADATA, note_depth: 4 },
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn5,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            worldInfoDepth: 6,
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            onlineModelLabel: 'gpt-4o',
        });

        const promptText = extractPromptText(body);
        expect(promptText.indexOf(GOLDEN_FIXTURE_MARKERS.chatTurn1)).toBeLessThan(
            promptText.indexOf(GOLDEN_FIXTURE_MARKERS.authorsNote),
        );
        expect(promptText.indexOf(GOLDEN_FIXTURE_MARKERS.authorsNote)).toBeLessThan(
            promptText.indexOf(GOLDEN_FIXTURE_MARKERS.chatTurn2),
        );
    });

    test('Chat Completion: World Info positions (before, after, AN, depth, outlet)', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-world-info-positions',
            mainApi: 'openai',
            chatId: 'golden-chat-wi-positions',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            lorebookName: POSITIONS_LOREBOOK_NAME,
            lorebookData: WORLD_INFO_POSITIONS_LOREBOOK,
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            // Place the outlet macro in the enabled `nsfw` Prompt Manager slot so it renders after `scenario`.
            oaiPromptTransform: (prompts) => prompts.map(prompt => (
                prompt.identifier === 'nsfw'
                    ? { ...prompt, content: `{{outlet::${GOLDEN_FIXTURE_MARKERS.worldInfoOutletName}}}` }
                    : prompt
            )),
            onlineModelLabel: 'gpt-4o',
        });

        const promptText = extractPromptText(body);
        const positions = [
            GOLDEN_FIXTURE_MARKERS.worldInfoBefore,
            GOLDEN_FIXTURE_MARKERS.charDescription,
            GOLDEN_FIXTURE_MARKERS.worldInfoOutlet,
            GOLDEN_FIXTURE_MARKERS.worldInfoAfter,
            GOLDEN_FIXTURE_MARKERS.worldInfoAnTop,
            GOLDEN_FIXTURE_MARKERS.authorsNote,
            GOLDEN_FIXTURE_MARKERS.worldInfoAnBottom,
            GOLDEN_FIXTURE_MARKERS.worldInfoAtDepth,
        ].map(marker => promptText.indexOf(marker));

        let cursor = -1;
        for (const position of positions) {
            expect(position).toBeGreaterThan(cursor);
            cursor = position;
        }
    });

    test('Chat Completion: Example dialogue pinned', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-examples-pinned',
            mainApi: 'openai',
            chatId: 'golden-chat-examples-pinned',
            character: FULL_CHARACTER,
            chatHistory: EXTENDED_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn5,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            powerUserOverrides: {
                pin_examples: true,
                strip_examples: false,
            },
            // Tight context budget forces examples and early chat turns to compete, proving pinned examples survive.
            oaiOverrides: {
                chat_completion_source: 'openai',
                openai_model: 'gpt-4o',
                openai_max_context: 680,
                openai_max_tokens: 300,
            },
            onlineModelLabel: 'gpt-4o',
        });

        const promptText = extractPromptText(body);
        expect(promptText).toContain('[Example Chat]');
        expect(promptText).toContain(GOLDEN_FIXTURE_MARKERS.charExampleUser);
        expect(promptText).toContain(GOLDEN_FIXTURE_MARKERS.chatTurn5);
        expect(promptText).not.toContain(GOLDEN_FIXTURE_MARKERS.chatTurn0);
    });

    test('Chat Completion: Example dialogue stripped', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-examples-stripped',
            mainApi: 'openai',
            chatId: 'golden-chat-examples-stripped',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            powerUserOverrides: {
                pin_examples: false,
                strip_examples: true,
            },
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            onlineModelLabel: 'gpt-4o',
        });

        const promptText = extractPromptText(body);
        expect(promptText).not.toContain('[Example Chat]');
        expect(promptText).not.toContain(GOLDEN_FIXTURE_MARKERS.charExampleUser);
        expect(promptText).not.toContain(GOLDEN_FIXTURE_MARKERS.charExampleAssistant);
    });

    test('Chat Completion: Small context budget trimming', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-small-context-trim',
            mainApi: 'openai',
            chatId: 'golden-chat-small-context-trim',
            character: FULL_CHARACTER,
            chatHistory: EXTENDED_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn5,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            powerUserOverrides: {
                pin_examples: false,
                strip_examples: false,
            },
            // Same tight budget as the pinned-examples scenario so unpinned examples and earliest turns trim out.
            oaiOverrides: {
                chat_completion_source: 'openai',
                openai_model: 'gpt-4o',
                openai_max_context: 680,
                openai_max_tokens: 300,
            },
            onlineModelLabel: 'gpt-4o',
        });

        const promptText = extractPromptText(body);
        expect(promptText).toContain(GOLDEN_FIXTURE_MARKERS.charDescription);
        expect(promptText).toContain(GOLDEN_FIXTURE_MARKERS.chatTurn5);
        expect(promptText).not.toContain(GOLDEN_FIXTURE_MARKERS.chatTurn0);
    });

    test('Chat Completion: Group chat', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'chat-completion-group-chat',
            mainApi: 'openai',
            chatId: GOLDEN_GROUP.chat_id,
            character: FULL_CHARACTER,
            extraCharacters: [MINIMAL_CHARACTER],
            group: GOLDEN_GROUP,
            chatHistory: GROUP_CHAT_HISTORY,
            chatMetadata: {},
            userMessage: GOLDEN_FIXTURE_MARKERS.groupUserTurn,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: false,
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            onlineModelLabel: 'gpt-4o',
        });

        expect(body.group_names).toEqual([
            GOLDEN_FIXTURE_MARKERS.charName,
            GOLDEN_FIXTURE_MARKERS.minimalCharName,
        ]);
        expect(body.char_name).toBe(GOLDEN_FIXTURE_MARKERS.charName);
    });

    test('Chat Completion: Continue generation mode', async ({ page }) => {
        const { captured } = await bootGoldenPage(page, {
            mainApi: 'openai',
            chatId: 'golden-chat-continue',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            onlineModelLabel: 'gpt-4o',
        });

        await page.evaluate(async () => {
            const script = await import('/script.js');
            void script.Generate('continue');
        });

        await expect.poll(() => captured.length, { timeout: GENERATION_TIMEOUT }).toBe(1);
        await expect.poll(
            () => page.evaluate(() => ({
                length: window.SillyTavern.getContext().chat.length,
                lastMessage: window.SillyTavern.getContext().chat.at(-1)?.mes ?? '',
                generating: document.body.dataset.generating === 'true',
            })),
            { timeout: GENERATION_TIMEOUT },
        ).toEqual({
            length: FULL_CHAT_HISTORY.length,
            lastMessage: `${GOLDEN_FIXTURE_MARKERS.chatTurn2} ${MOCK_REPLY}`,
            generating: false,
        });

        const errors = await page.evaluate(() => window.__goldenErrors);
        expect(errors).toEqual([]);

        const body = assertCapturedScenario('chat-completion-continue', captured);
        expect(body.type).toBe('continue');
    });

    test('Chat Completion: Impersonate generation mode', async ({ page }) => {
        const { captured } = await bootGoldenPage(page, {
            mainApi: 'openai',
            chatId: 'golden-chat-impersonate',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            onlineModelLabel: 'gpt-4o',
        });

        await page.evaluate(async () => {
            const script = await import('/script.js');
            void script.Generate('impersonate');
        });

        await expect.poll(() => captured.length, { timeout: GENERATION_TIMEOUT }).toBe(1);
        await expect.poll(
            () => page.evaluate(() => ({
                length: window.SillyTavern.getContext().chat.length,
                draft: document.querySelector('#send_textarea')?.value ?? '',
                generating: document.body.dataset.generating === 'true',
            })),
            { timeout: GENERATION_TIMEOUT },
        ).toEqual({
            length: FULL_CHAT_HISTORY.length,
            draft: MOCK_REPLY,
            generating: false,
        });

        const errors = await page.evaluate(() => window.__goldenErrors);
        expect(errors).toEqual([]);

        const body = assertCapturedScenario('chat-completion-impersonate', captured);
        expect(body.type).toBe('impersonate');
    });

    test('Chat Completion: Quiet prompt generation mode', async ({ page }) => {
        const { captured } = await bootGoldenPage(page, {
            mainApi: 'openai',
            chatId: 'golden-chat-quiet-prompt',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            oaiOverrides: { chat_completion_source: 'openai', openai_model: 'gpt-4o' },
            onlineModelLabel: 'gpt-4o',
        });

        const quietReply = await page.evaluate(async (quietPrompt) => {
            const script = await import('/script.js');
            return script.generateQuietPrompt({ quietPrompt });
        }, GOLDEN_FIXTURE_MARKERS.quietPromptInput);

        expect(quietReply).toBe(MOCK_REPLY);
        const errors = await page.evaluate(() => window.__goldenErrors);
        expect(errors).toEqual([]);

        const body = assertCapturedScenario('chat-completion-quiet-prompt', captured);
        expect(body.type).toBe('quiet');
        expect(extractPromptText(body)).toContain(GOLDEN_FIXTURE_MARKERS.quietPromptResolved);
    });

    test('Text Completion: Instruct Mode (Llama 3 Instruct) @smoke', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'text-completion-instruct-llama3',
            mainApi: 'textgenerationwebui',
            chatId: 'golden-chat-tc-instruct-llama3',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            instructEnabled: true,
            instructPresetName: 'Llama 3 Instruct',
            contextPresetName: 'Llama 3 Instruct',
            onlineModelLabel: 'llama-3.1-8b-instruct',
        });

        expect(typeof body.prompt).toBe('string');
        expect(body.api_type).toBe('llamacpp');
        expect(Array.isArray(body.stop)).toBe(true);
        expect(body.stop).toContain('<|eot_id|>');
    });

    test('Text Completion: Story / Non-Instruct Mode', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'text-completion-story-non-instruct',
            mainApi: 'textgenerationwebui',
            chatId: 'golden-chat-tc-story-non-instruct',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            instructEnabled: false,
            instructPresetName: 'Alpaca',
            contextPresetName: 'Default',
            onlineModelLabel: 'llama-3.1-8b-instruct',
        });

        expect(typeof body.prompt).toBe('string');
        expect(body.api_type).toBe('llamacpp');
        expect(Array.isArray(body.stop)).toBe(true);
        expect(body.stop).toContain('\nRowan Hale:');
    });

    test('Text Completion: Instruct Mode (System Prompt Off)', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'text-completion-instruct-sysprompt-off',
            mainApi: 'textgenerationwebui',
            chatId: 'golden-chat-tc-instruct-sysprompt-off',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            instructEnabled: true,
            instructPresetName: 'Llama 3 Instruct',
            contextPresetName: 'Llama 3 Instruct',
            syspromptOverrides: { enabled: false },
            onlineModelLabel: 'llama-3.1-8b-instruct',
        });

        expect(body.prompt).not.toContain(GOLDEN_FIXTURE_MARKERS.charSystemPrompt);
        expect(body.prompt).not.toContain(GOLDEN_FIXTURE_MARKERS.mainPromptOriginal);
        expect(body.prompt).not.toContain(GOLDEN_FIXTURE_MARKERS.charPostHistory);
    });

    test('Text Completion: Instruct Mode (Names Off)', async ({ page }) => {
        const body = await runGoldenScenario(page, {
            caseId: 'text-completion-instruct-names-off',
            mainApi: 'textgenerationwebui',
            chatId: 'golden-chat-tc-instruct-names-off',
            character: FULL_CHARACTER,
            chatHistory: FULL_CHAT_HISTORY,
            chatMetadata: FULL_AUTHORS_NOTE_METADATA,
            userMessage: GOLDEN_FIXTURE_MARKERS.chatTurn3,
            personaDescription: GOLDEN_FIXTURE_MARKERS.personaDescription,
            useWorldInfo: true,
            instructEnabled: true,
            instructPresetName: 'Llama 3 Instruct',
            instructOverrides: { names_behavior: 'none' },
            contextPresetName: 'Llama 3 Instruct',
            contextOverrides: { names_as_stop_strings: false },
            powerUserOverrides: { always_force_name2: false },
            onlineModelLabel: 'llama-3.1-8b-instruct',
        });

        expect(body.prompt).not.toContain(`Rowan Hale: ${GOLDEN_FIXTURE_MARKERS.charExampleUser}`);
        expect(body.stop).not.toContain('\nRowan Hale:');
        expect(body.stop).toContain('<|eot_id|>');
    });

    for (const [batchIndex, batchEntries] of INSTRUCT_MATRIX_BATCHES.entries()) {
        test(`Text Completion: Bundled Instruct Matrix Batch ${batchIndex + 1} (${batchEntries.length} templates)`, async ({ page }) => {
            const completedCount = await runInstructMatrixBatch(page, batchIndex, batchEntries, {
                verifyParity: batchIndex === 0,
            });
            expect(completedCount).toBe(batchEntries.length);
        });
    }
});
